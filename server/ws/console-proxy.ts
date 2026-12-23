import type { IncomingMessage } from "node:http";
import { WebSocket, type WebSocketServer } from "ws";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/db";
import { SESSION_COOKIE } from "@/lib/env";
import { AUDIT_ACTIONS } from "@/lib/audit-actions";
import { HostOrigin } from "@prisma/client";
import { userHasPermission } from "@/lib/permissions";
import { parseShareLevel, shareHasPermission } from "@/lib/federation-access";
import { getSessionFromToken, assertGuestAccess, canAccessHost } from "@/server/auth/session-core";
import { writeAuditLog } from "@/server/services/audit-service";
import { clientForHost } from "@/server/services/host-service";
import { handleFederationWebsocket } from "@/server/ws/federation-ws";
import { isAllowedOrigin } from "@/server/http/respond";
import { browserGone, dropUpstreamIfBrowserGone, headerRequest } from "@/server/ws/request-headers";
import { consumeProxmoxVncHandshake, wsPayloadToBuffer } from "@/lib/vnc-handshake";
import { rfbPasswordFromVncProxy } from "@/lib/vnc-password";
import { isTermproxySerialError, vmHasGraphics, vmHasSerialSocket } from "@/lib/guest-console";
import { cookieValue } from "@/server/ws/request-cookie";

export type ConsoleKind = "vm" | "lxc" | "node";

function asBuffer(data: WebSocket.RawData): Buffer {
  return wsPayloadToBuffer(data as Buffer | ArrayBuffer | Buffer[] | string);
}

export function attachConsoleProxy(wss: WebSocketServer) {
  wss.on("connection", (client, req) => {
    // Until pipeTerm/pipeVnc attach their own listeners, a reset or malformed frame
    // would emit 'error' with no listener and crash the process.
    client.on("error", (err) => logger.debug({ err }, "Console client socket error"));
    handleConnection(client, req).catch((err) => {
      logger.error({ err }, "Console connection failed");
      if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) {
        client.close(1011, "Console error");
      }
    });
  });
}

async function handleConnection(browser: WebSocket, req: IncomingMessage) {
  const url = new URL(req.url ?? "", "http://localhost");
  if (url.pathname === "/api/federation/ws") {
    await handleFederationWebsocket(browser, req);
    return;
  }
  // Browser consoles authenticate by cookie, so a cross-site page must not be able to open one.
  const origin = req.headers.origin;
  if (!origin || !isAllowedOrigin(headerRequest(req), origin)) {
    browser.close(4403, "Invalid origin");
    return;
  }
  const hostId = url.searchParams.get("hostId") ?? "";
  const node = url.searchParams.get("node") ?? "";
  const kindRaw = url.searchParams.get("kind") ?? "node";
  if (kindRaw !== "node" && kindRaw !== "vm" && kindRaw !== "lxc") {
    browser.close(4400, "Invalid console kind");
    return;
  }
  const kind = kindRaw as ConsoleKind;
  const vmid = url.searchParams.get("vmid");
  const cols = Number(url.searchParams.get("cols") ?? 80);
  const rows = Number(url.searchParams.get("rows") ?? 24);
  const cmd = url.searchParams.get("cmd");
  const display = url.pathname.endsWith("/vnc") || url.searchParams.get("display") === "vga" ? "vga" : "serial";
  if (cmd && (kind !== "node" || cmd !== "upgrade")) {
    browser.close(4400, "Invalid console command");
    return;
  }
  if (display === "vga" && kind !== "vm") {
    browser.close(4400, "VGA console is only available for VMs");
    return;
  }
  if ((kind === "vm" || kind === "lxc") && !(vmid && Number.isInteger(Number(vmid)) && Number(vmid) >= 1)) {
    browser.close(4400, "Invalid vmid");
    return;
  }

  const session = await getSessionFromToken(cookieValue(req, SESSION_COOKIE));
  if (!session) {
    browser.close(4401, "Unauthorized");
    return;
  }

  const permission =
    cmd === "upgrade"
      ? "updates.upgrade"
      : kind === "node"
        ? "hosts.console"
        : kind === "vm"
          ? "vm.console"
          : "lxc.console";
  const guestVmid = Number(vmid);
  const guest =
    (kind === "vm" || kind === "lxc") && Number.isInteger(guestVmid) && guestVmid >= 1
      ? { hostId, kind, vmid: guestVmid }
      : null;
  if (!userHasPermission(session.user, permission, hostId, guest)) {
    browser.close(4403, "Forbidden");
    return;
  }

  try {
    const host = await prisma.host.findUnique({ where: { id: hostId } });
    if (!host) {
      browser.close(4404, "Host not found");
      return;
    }
    if (!canAccessHost(session.user, hostId)) {
      browser.close(4404, "Host not found");
      return;
    }
    // A plain shell needs console access locally and, for shared hosts, on the peer.
    // Upgrade-only grants keep the built-in Proxmox command without injected input.
    let upgradeShell = cmd === "upgrade" && userHasPermission(session.user, "hosts.console", hostId, null);
    if (host.origin === HostOrigin.PEER) {
      const level = parseShareLevel(host.peerShareLevel) ?? "view";
      if (!shareHasPermission(level, host.peerSharePermissions, permission)) {
        browser.close(4403, "Forbidden");
        return;
      }
      if (!shareHasPermission(level, host.peerSharePermissions, "hosts.console")) upgradeShell = false;
    }
    if ((kind === "vm" || kind === "lxc") && vmid) {
      try {
        assertGuestAccess(session.user, hostId, kind, Number(vmid));
      } catch {
        browser.close(4404, "Guest not found");
        return;
      }
    }

    const proxmox = await clientForHost(host);
    if (kind === "vm" && vmid) {
      let cfg: Awaited<ReturnType<typeof proxmox.vms.config>>;
      try {
        cfg = await proxmox.vms.config(node, Number(vmid));
      } catch (error) {
        logger.warn({ err: error instanceof Error ? error.message : error }, "VM console config check failed");
        sendBrowserError(browser, "Could not read VM config for the console.", "config");
        browser.close(1011, "VM config unavailable");
        return;
      }
      if (display === "vga" && !vmHasGraphics(cfg.vga)) {
        sendBrowserError(browser, "This VM has no display (vga=none). Use serial or set VGA in the config.", "no-vga");
        browser.close(4400, "VM has no VGA");
        return;
      }
      if (display === "serial" && !vmHasSerialSocket(cfg.serial0)) {
        sendBrowserError(
          browser,
          "This VM has no serial socket (serial0=socket). Add it in the VM config, then open serial again.",
          "no-serial",
        );
        browser.close(4400, "No serial interface");
        return;
      }
    }

    if (browserGone(browser)) return;
    const term =
      display === "vga"
        ? await openVmVncProxy(proxmox, node, Number(vmid))
        : kind === "node"
          ? await proxmox.nodes.termproxy(node, cmd === "upgrade" && !upgradeShell ? { cmd: "upgrade" } : undefined)
          : kind === "vm"
            ? await proxmox.vms.termproxy(node, Number(vmid))
            : await proxmox.lxc.termproxy(node, Number(vmid));

    const path =
      kind === "node"
        ? `/nodes/${encodeURIComponent(node)}/vncwebsocket`
        : kind === "vm"
          ? `/nodes/${encodeURIComponent(node)}/qemu/${vmid}/vncwebsocket`
          : `/nodes/${encodeURIComponent(node)}/lxc/${vmid}/vncwebsocket`;

    const wsUrl = proxmox.http.websocketUrl(path, {
      port: term.port,
      vncticket: term.ticket,
    });
    const headers = await proxmox.http.authHeaders();

    const remote = new WebSocket(wsUrl, ["binary"], {
      headers,
      rejectUnauthorized: !host.allowInsecureTls,
      perMessageDeflate: false,
    } as import("ws").ClientOptions);
    if (dropUpstreamIfBrowserGone(browser, remote)) return;

    const closeBoth = (code?: number, reason?: string) => {
      try {
        remote.close(code);
      } catch {
        /* ignore */
      }
      try {
        browser.close(code, reason);
      } catch {
        /* ignore */
      }
    };

    if (display === "vga") {
      const password = rfbPasswordFromVncProxy(term);
      // PVE 9 starts RFB immediately when generate-password produced a VNC password.
      // Sending `{user}:{ticket}` into that stream kills QEMU (1006).
      pipeVnc(browser, remote, password ? null : `${term.user}:${term.ticket}\n`, password, closeBoth);
    } else {
      pipeTerm(browser, remote, term, cols, rows, closeBoth, upgradeShell);
    }

    await writeAuditLog({
      userId: session.user.id,
      action: AUDIT_ACTIONS.CONSOLE_OPENED,
      target: `${kind}:${display}:${node}:${vmid ?? ""}`,
      hostId: host.id,
      result: "SUCCESS",
      metadata: cmd === "upgrade" ? { purpose: "host-upgrade", mode: upgradeShell ? "shell" : "pveupgrade" } : undefined,
    });
  } catch (error) {
    logger.error({ err: error }, "Failed to open console");
    const message = error instanceof Error ? error.message : "Failed to open console";
    if (browser.readyState === WebSocket.OPEN) {
      try {
        browser.send(JSON.stringify({ type: "status", status: "error", message }));
      } catch {
        /* ignore */
      }
    }
    browser.close(1011, "Failed to open console");
  }
}

function sendBrowserError(browser: WebSocket, message: string, code?: string) {
  if (browser.readyState === WebSocket.OPEN) {
    try {
      browser.send(JSON.stringify({ type: "status", status: "error", message, code }));
    } catch {
      /* ignore */
    }
  }
}

function pipeTerm(
  browser: WebSocket,
  remote: WebSocket,
  term: { user: string; ticket: string },
  cols: number,
  rows: number,
  closeBoth: (code?: number, reason?: string) => void,
  upgradeShell = false,
) {
  let handshake = true;
  let handshakeBuf = Buffer.alloc(0);
  const finish = (code?: number, reason?: string) => {
    clearTimeout(handshakeTimer);
    closeBoth(code, reason);
  };
  const handshakeTimer = setTimeout(() => {
    if (!handshake) return;
    sendBrowserError(browser, "Console handshake timed out.", "timeout");
    finish(1011, "Console handshake timeout");
  }, 15_000);

  remote.on("open", () => {
    remote.send(`${term.user}:${term.ticket}\n`);
  });

  remote.on("message", (data) => {
    const chunk = asBuffer(data);
    if (handshake) {
      handshakeBuf = Buffer.concat([handshakeBuf, chunk]);
      const text = handshakeBuf.toString("latin1");
      if (!text.startsWith("OK") && handshakeBuf.length < 2) return;
      handshake = false;
      clearTimeout(handshakeTimer);
      if (browser.readyState === WebSocket.OPEN) {
        browser.send(JSON.stringify({ type: "status", status: "connected", ...(upgradeShell ? { upgradeShell: true } : {}) }));
      }
      const rest = text.replace(/^OK\r?\n?/, "");
      if (isTermproxySerialError(text)) {
        sendBrowserError(browser, "unable to find a serial interface", "no-serial");
        finish(1011, "No serial interface");
        return;
      }
      if (rest && browser.readyState === WebSocket.OPEN) browser.send(Buffer.from(rest, "latin1"));
      if (remote.readyState === WebSocket.OPEN) {
        remote.send(`1:${cols}:${rows}:`);
      }
      return;
    }
    if (isTermproxySerialError(chunk.toString("latin1"))) {
      sendBrowserError(browser, "unable to find a serial interface", "no-serial");
      finish(1011, "No serial interface");
      return;
    }
    if (browser.readyState === WebSocket.OPEN) browser.send(data);
  });

  browser.on("message", (data) => {
    if (remote.readyState !== WebSocket.OPEN) return;
    const text = typeof data === "string" ? data : asBuffer(data).toString();
    try {
      const parsed = JSON.parse(text) as {
        type?: string;
        cols?: number;
        rows?: number;
        data?: string;
      };
      if (parsed.type === "resize" && parsed.cols && parsed.rows) {
        remote.send(`1:${parsed.cols}:${parsed.rows}:`);
        return;
      }
      if (parsed.type === "input" && parsed.data !== undefined) {
        remote.send(`0:${Buffer.byteLength(parsed.data)}:${parsed.data}`);
        return;
      }
      if (parsed.type === "ping") {
        remote.send("2");
      }
    } catch {
      remote.send(`0:${Buffer.byteLength(text)}:${text}`);
    }
  });

  remote.on("close", () => finish());
  browser.on("close", () => finish());
  remote.on("error", (err) => {
    logger.warn({ err: err.message }, "Console upstream error");
    finish(1011, "Upstream error");
  });
  browser.on("error", () => finish());
}

async function openVmVncProxy(
  proxmox: Awaited<ReturnType<typeof clientForHost>>,
  node: string,
  vmid: number,
) {
  try {
    return await proxmox.vms.vncproxy(node, vmid, { "generate-password": 1 });
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error, node, vmid }, "vncproxy generate-password failed, retrying");
    return proxmox.vms.vncproxy(node, vmid);
  }
}

function pipeVnc(
  browser: WebSocket,
  remote: WebSocket,
  ticketLine: string | null,
  password: string,
  closeBoth: (code?: number, reason?: string) => void,
) {
  let handshake: Buffer = Buffer.alloc(0);
  let upstreamReady = false;
  let clientReady = false;
  const toRemote: Buffer[] = [];
  let leftover = Buffer.alloc(0);

  const handshakeTimer = setTimeout(() => {
    if (!upstreamReady || !clientReady) closeBoth(1011, "VNC handshake timeout");
  }, 15_000);

  const sendRfb = (target: WebSocket, chunk: Buffer) => {
    if (target.readyState === WebSocket.OPEN) target.send(chunk, { binary: true });
  };

  const flush = () => {
    if (!upstreamReady || !clientReady) return;
    clearTimeout(handshakeTimer);
    if (leftover.length) {
      sendRfb(browser, leftover);
      leftover = Buffer.alloc(0);
    }
    if (remote.readyState !== WebSocket.OPEN) return;
    for (const chunk of toRemote.splice(0)) sendRfb(remote, chunk);
  };

  // Modern PVE (generate-password) already authenticated the WS via vncticket
  // and starts RFB immediately. Only older PVE waits for `{user}:{ticket}` first.
  let ticketTimer: ReturnType<typeof setTimeout> | undefined;
  remote.on("open", () => {
    if (!ticketLine) return;
    ticketTimer = setTimeout(() => {
      if (upstreamReady || handshake.length || remote.readyState !== WebSocket.OPEN) return;
      remote.send(ticketLine);
    }, 800);
  });

  remote.on("message", (data) => {
    const chunk = asBuffer(data);
    if (!upstreamReady) {
      const next = consumeProxmoxVncHandshake(handshake, chunk);
      handshake = Buffer.from(next.rest);
      if (!next.done) return;
      if (ticketTimer) clearTimeout(ticketTimer);
      if ("error" in next && next.error) {
        logger.warn({ err: next.error }, "VNC handshake failed");
        closeBoth(1011, "VNC handshake failed");
        return;
      }
      upstreamReady = true;
      leftover = Buffer.from(next.rest);
      if (browser.readyState === WebSocket.OPEN) {
        browser.send(JSON.stringify({ type: "vnc-auth", password }));
      }
      flush();
      return;
    }
    if (!clientReady) {
      leftover = Buffer.concat([leftover, chunk]);
      return;
    }
    sendRfb(browser, chunk);
  });

  browser.on("message", (data) => {
    if (!clientReady) {
      const text = typeof data === "string" ? data : asBuffer(data).toString();
      try {
        const parsed = JSON.parse(text) as { type?: string };
        if (parsed.type === "vnc-ready") {
          clientReady = true;
          flush();
          return;
        }
      } catch {
        /* RFB bytes before the client is attached */
      }
      toRemote.push(asBuffer(data));
      flush();
      return;
    }
    sendRfb(remote, asBuffer(data));
  });

  remote.on("close", () => closeBoth());
  browser.on("close", () => closeBoth());
  remote.on("error", (err) => {
    logger.warn({ err: err.message }, "VNC upstream error");
    closeBoth(1011, "Upstream error");
  });
  browser.on("error", () => closeBoth());
}

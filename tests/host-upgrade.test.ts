import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Terminal } from "@xterm/xterm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { HOST_UPGRADE_LINE, hostRootPrompt, hostUpgradeCheck, hostUpgradeTyped, type HostUpgradeGate } from "@/lib/lxc-apt";

describe.skipIf(process.platform === "win32")("host upgrade line in bash", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "host-upgrade-"));
    // Stand-in for apt: asks like the real one unless -y is given, exits 1 on "n" and 100 on errors.
    writeFileSync(
      join(dir, "apt"),
      `#!/bin/bash
echo "$*" >> "${dir}/calls"
if [ "$1" = dist-upgrade ]; then
  read -r answer
  [ "$answer" = y ] || exit 1
  exit "\${UPGRADE_EXIT:-0}"
fi
`,
    );
    chmodSync(join(dir, "apt"), 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function run(answer: string, upgradeExit = "0") {
    const result = spawnSync("bash", ["-c", HOST_UPGRADE_LINE], {
      input: answer,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, UPGRADE_EXIT: upgradeExit },
    });
    const calls = existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : [];
    return { status: result.status, calls };
  }

  it("runs autoremove right after a confirmed, successful upgrade", () => {
    expect(run("y\n")).toEqual({ status: 0, calls: ["dist-upgrade", "autoremove -y"] });
  });

  it("skips autoremove when the user declines", () => {
    expect(run("n\n")).toEqual({ status: 1, calls: ["dist-upgrade"] });
  });

  it("skips autoremove when the input ends without an answer", () => {
    expect(run("")).toEqual({ status: 1, calls: ["dist-upgrade"] });
  });

  it("skips autoremove when the upgrade fails", () => {
    expect(run("y\n", "100")).toEqual({ status: 100, calls: ["dist-upgrade"] });
  });
});

/** Replays console output through the real terminal buffer, like the browser console does. */
function session(gate: HostUpgradeGate = "waiting") {
  const term = new Terminal({ cols: 80, rows: 10 });
  let sent = 0;
  const row = () => {
    const buffer = term.buffer.active;
    return buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(false, 0, buffer.cursorX) ?? "";
  };
  return {
    output: (text: string) => new Promise<void>((resolve) => term.write(text, resolve)),
    type: (data: string) => {
      gate = hostUpgradeTyped(gate, row(), data);
    },
    checks: (count = 5) => {
      for (let i = 0; i < count; i += 1) {
        const next = hostUpgradeCheck(gate, row());
        gate = next.gate;
        if (next.send) sent += 1;
      }
    },
    get sent() {
      return sent;
    },
    get gate() {
      return gate;
    },
  };
}

const PROMPT = "\x1b[?2004hroot@pve:~# ";

describe("host upgrade gate", () => {
  it.each(["root@pve:~# ", "root@pve:/etc# ", "\x1b[01;31mroot@pve\x1b[0m:~# ", `${"motd\r\n".repeat(30)}root@pve:~# `])(
    "sends once at a root prompt",
    async (output) => {
      const s = session();
      await s.output(output);
      s.checks();
      expect(s.sent).toBe(1);
    },
  );

  it.each([
    "",
    "pve login: ",
    "Password: ",
    "admin@pve:~$ ",
    "Do you want to continue? [Y/n] ",
    "Continue? [Y/n]\r\n> ",
    "################ ",
    "Enter account number# ",
    "admin@node:~# ",
    "# ",
    "root@pve:~# apt list",
    "root@pve:~# \r\nrunning",
    "Progress: [ 40%] [#####.....] ",
  ])("never sends into %j", async (output) => {
    const s = session();
    await s.output(output);
    s.checks();
    expect(s.sent).toBe(0);
  });

  it("waits for the prompt to stay before sending", async () => {
    const s = session();
    await s.output(PROMPT);
    s.checks(1);
    expect(s.sent).toBe(0);
    await s.output("reboot\r\n");
    s.checks();
    await s.output(PROMPT);
    s.checks();
    expect(s.sent).toBe(0);
  });

  it("does not inject when the prompt changes between checks", async () => {
    const s = session();
    await s.output(PROMPT);
    s.checks(1);
    await s.output("\r\nroot@other:~# ");
    s.checks();
    expect(s.sent).toBe(0);
  });

  it("waits through a login and sends afterwards", async () => {
    const s = session();
    await s.output("pve login: ");
    s.type("root");
    await s.output("root\r\nPassword: ");
    s.type("secret\r");
    s.checks();
    expect(s.sent).toBe(0);
    await s.output(`\r\n${PROMPT}`);
    s.checks();
    expect(s.sent).toBe(1);
  });

  it("does not send again at later prompts or after a reconnect", async () => {
    const first = session();
    await first.output(PROMPT);
    first.checks();
    await first.output(`${HOST_UPGRADE_LINE}\r\nAbort.\r\n${PROMPT}`);
    first.checks();
    expect(first.sent).toBe(1);
    const reconnected = session(first.gate);
    await reconnected.output(PROMPT);
    reconnected.checks();
    expect(reconnected.sent).toBe(0);
  });

  it("leaves the shell to a user who types first", async () => {
    for (const prompt of [PROMPT, "admin@pve:~$ "]) {
      const s = session();
      await s.output(prompt);
      s.type("s");
      s.checks();
      await s.output(`\r\n${PROMPT}`);
      s.checks();
      expect(s.sent).toBe(0);
    }
  });

  it("ignores automatic terminal replies", async () => {
    const s = session();
    await s.output(PROMPT);
    s.type("\x1b[?1;2c");
    s.checks();
    expect(s.sent).toBe(1);
  });

  it("needs the trailing space of a prompt", () => {
    expect(hostRootPrompt("root@pve:~#")).toBe(false);
  });
});

const host = { id: "h1", origin: "LOCAL", peerShareLevel: null as string | null, peerSharePermissions: null as string[] | null, allowInsecureTls: false };
const allowed = new Set<string>();
const writeAuditLog = vi.fn(async (_entry: unknown) => undefined);
const termproxy = vi.fn(async (_node: string, _extra?: unknown) => ({ user: "root@pam", ticket: "ticket", port: 5900 }));
let upstreamUrl = "";

vi.mock("@/lib/db", () => ({ prisma: { host: { findUnique: vi.fn(async () => host) } } }));
vi.mock("@/lib/permissions", async (original) => ({
  ...(await original<typeof import("@/lib/permissions")>()),
  userHasPermission: (_user: unknown, permission: string) => allowed.has(permission),
}));
vi.mock("@/server/auth/session-core", () => ({
  getSessionFromToken: vi.fn(async () => ({ user: { id: "u1" } })),
  assertGuestAccess: vi.fn(),
  canAccessHost: () => true,
}));
vi.mock("@/server/services/audit-service", () => ({ writeAuditLog }));
vi.mock("@/server/services/host-service", () => ({
  clientForHost: vi.fn(async () => ({
    nodes: { termproxy },
    http: { websocketUrl: () => upstreamUrl, authHeaders: async () => ({}) },
  })),
}));
vi.mock("@/server/ws/federation-ws", () => ({ handleFederationWebsocket: vi.fn() }));
vi.mock("@/server/http/respond", () => ({ isAllowedOrigin: () => true }));

const { attachConsoleProxy } = await import("@/server/ws/console-proxy");

describe("host upgrade console proxy", () => {
  // Loopback stand-in for termproxy: accepts the ticket line and records what the proxy sends on.
  let upstream: WebSocketServer;
  let received: string[] = [];
  beforeAll(async () => {
    upstream = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise((resolve) => upstream.once("listening", resolve));
    upstreamUrl = `ws://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    upstream.on("connection", (socket) => {
      socket.once("message", () => socket.send("OK"));
      socket.on("message", (data) => received.push(data.toString()));
    });
  });
  afterAll(() => new Promise((resolve) => upstream.close(resolve)));
  beforeEach(() => {
    received = [];
    allowed.clear();
    termproxy.mockClear();
    writeAuditLog.mockClear();
    Object.assign(host, { origin: "LOCAL", peerShareLevel: null, peerSharePermissions: null });
  });

  async function open(query: string) {
    const messages: Array<Record<string, unknown>> = [];
    const wss = new EventEmitter();
    attachConsoleProxy(wss as unknown as WebSocketServer);
    let closed: number | undefined;
    const browser = Object.assign(new EventEmitter(), {
      readyState: WebSocket.OPEN as number,
      send: (data: string | Buffer) => {
        if (typeof data === "string") messages.push(JSON.parse(data));
      },
      close: (code?: number) => {
        if (browser.readyState !== WebSocket.OPEN) return;
        browser.readyState = WebSocket.CLOSED;
        closed = code;
        browser.emit("close");
      },
    });
    wss.emit("connection", browser, { url: `/api/console?hostId=h1&node=pve&${query}`, headers: { origin: "https://proxora.test" } });
    await vi.waitFor(() => {
      if (closed === undefined) expect(messages.length && writeAuditLog.mock.calls.length).toBeTruthy();
    });
    const code = closed;
    browser.close();
    return { status: messages[0], code };
  }

  it("opens a plain node shell and tells the client to type the line", async () => {
    allowed.add("updates.upgrade");
    allowed.add("hosts.console");
    const { status } = await open("kind=node&cmd=upgrade");
    expect(termproxy).toHaveBeenCalledExactlyOnceWith("pve", undefined);
    expect(status).toEqual({ type: "status", status: "connected", upgradeShell: true });
    expect(writeAuditLog).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ userId: "u1", hostId: "h1", target: "node:serial:pve:", metadata: { purpose: "host-upgrade", mode: "shell" } }),
    );
    expect(received.filter((line) => line.startsWith("0:"))).toEqual([]);
  });

  it("keeps local upgrade-only access on the built-in command", async () => {
    allowed.add("updates.upgrade");
    const { status } = await open("kind=node&cmd=upgrade");
    expect(termproxy).toHaveBeenCalledExactlyOnceWith("pve", { cmd: "upgrade" });
    expect(status).toEqual({ type: "status", status: "connected" });
  });

  it("still needs updates.upgrade", async () => {
    allowed.add("hosts.console");
    expect((await open("kind=node&cmd=upgrade")).code).toBe(4403);
    expect(termproxy).not.toHaveBeenCalled();
  });

  it("does not open other node consoles with updates.upgrade alone", async () => {
    allowed.add("updates.upgrade");
    expect((await open("kind=node")).code).toBe(4403);
    expect(termproxy).not.toHaveBeenCalled();
  });

  it("leaves normal node consoles unflagged", async () => {
    allowed.add("hosts.console");
    const { status } = await open("kind=node");
    expect(termproxy).toHaveBeenCalledExactlyOnceWith("pve", undefined);
    expect(status).toEqual({ type: "status", status: "connected" });
    expect(writeAuditLog.mock.calls[0]?.[0]).toMatchObject({ metadata: undefined });
  });

  it("uses the plain shell on a peer that also shares the host console", async () => {
    allowed.add("updates.upgrade");
    allowed.add("hosts.console");
    Object.assign(host, { origin: "PEER", peerShareLevel: "view", peerSharePermissions: ["updates.upgrade", "hosts.console"] });
    const { status } = await open("kind=node&cmd=upgrade");
    expect(termproxy).toHaveBeenCalledExactlyOnceWith("pve", undefined);
    expect(status).toMatchObject({ upgradeShell: true });
  });

  it("keeps pveupgrade without typed input on a peer that shares only upgrades", async () => {
    allowed.add("updates.upgrade");
    allowed.add("hosts.console");
    Object.assign(host, { origin: "PEER", peerShareLevel: "view", peerSharePermissions: ["updates.upgrade"] });
    const { status } = await open("kind=node&cmd=upgrade");
    expect(termproxy).toHaveBeenCalledExactlyOnceWith("pve", { cmd: "upgrade" });
    expect(status).toEqual({ type: "status", status: "connected" });
    expect(writeAuditLog.mock.calls[0]?.[0]).toMatchObject({ metadata: { mode: "pveupgrade" } });
  });

  it("refuses a peer that does not share upgrades", async () => {
    allowed.add("updates.upgrade");
    allowed.add("hosts.console");
    Object.assign(host, { origin: "PEER", peerShareLevel: "view", peerSharePermissions: ["hosts.console"] });
    expect((await open("kind=node&cmd=upgrade")).code).toBe(4403);
    expect(termproxy).not.toHaveBeenCalled();
  });
});

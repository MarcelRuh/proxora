"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ClipboardCopy, Maximize2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/components/i18n/locale-provider";
import { disableQemuExtendedKeys, grabRfbKeyboard, rfbKeysymFromKeyboardEvent, sendClipboardAsKeys } from "@/lib/vnc-input";
import { parseQemuKeyboard, QEMU_KEYBOARD_LAYOUTS } from "@/lib/guest-console";
import { cn } from "@/lib/utils";

type Props = {
  hostId: string;
  node: string;
  vmid: number;
  running: boolean;
  fill?: boolean;
  keyboard?: string;
  canSetKeyboard?: boolean;
  onKeyboardChange?: (layout: string) => Promise<void>;
};

type RfbInstance = InstanceType<typeof import("@novnc/novnc/lib/rfb.js").default>;

function applyScale(rfb: RfbInstance | null) {
  if (!rfb) return;
  rfb.scaleViewport = true;
}

function focusRfb(container: HTMLElement | null, rfb: RfbInstance | null) {
  if (!rfb) return;
  const canvas = container?.querySelector("canvas");
  if (canvas instanceof HTMLCanvasElement) canvas.tabIndex = 0;
  rfb.focus();
}

const toolbarSelectClass =
  "h-7 max-w-[11rem] rounded border border-input bg-card px-1.5 text-[11px] text-foreground disabled:opacity-50";

export function VncConsole(props: Props) {
  const { hostId, node, vmid, running } = props;
  return <VncSession key={JSON.stringify([hostId, node, vmid, running])} {...props} />;
}

function VncSession({
  hostId,
  node,
  vmid,
  running,
  fill,
  keyboard,
  canSetKeyboard,
  onKeyboardChange,
}: Props) {
  const { t } = useI18n();
  const shellRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const rfbRef = useRef<RfbInstance | null>(null);
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const [status, setStatus] = useState<"connecting" | "connected" | "disconnected" | "error">(running ? "connecting" : "disconnected");
  const [detail, setDetail] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [savingKeyboard, setSavingKeyboard] = useState(false);
  const layout = parseQemuKeyboard(keyboard);

  useEffect(() => {
    if (!running) return;
    const target = containerRef.current;
    if (!target) return;
    let cancelled = false;
    let socket: WebSocket | null = null;
    let attached = false;
    let releaseKeyboard: (() => void) | undefined;

    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    const wsBase = process.env.NEXT_PUBLIC_WS_URL || `${proto}://${window.location.host}`;
    const params = new URLSearchParams({
      hostId,
      node,
      kind: "vm",
      vmid: String(vmid),
    });
    const url = `${wsBase}/ws/vnc?${params.toString()}`;

    const onLayout = () => {
      if (cancelled) return;
      applyScale(rfbRef.current);
    };

    void import("@novnc/novnc/lib/rfb.js").then(({ default: RFB }) => {
      if (cancelled || !containerRef.current) return;
      const ws = new WebSocket(url);
      socket = ws;
      ws.binaryType = "arraybuffer";

      const fail = (message: string) => {
        if (cancelled) return;
        setStatus("error");
        setDetail(message);
      };

      ws.addEventListener("close", (event) => {
        if (cancelled || attached) return;
        fail(event.reason || tRef.current("guest.consoleDisconnected"));
      });

      const onAuth = (event: MessageEvent) => {
        if (typeof event.data !== "string") return;
        let msg: { type?: string; password?: string; status?: string; message?: string; code?: string };
        try {
          msg = JSON.parse(event.data) as typeof msg;
        } catch {
          return;
        }
        if (msg.type === "status" && msg.status === "error") {
          if (msg.code === "no-vga") fail(tRef.current("guest.consoleNoVga"));
          else fail(msg.message || tRef.current("guest.consoleError"));
          return;
        }
        if (msg.type !== "vnc-auth") return;
        ws.removeEventListener("message", onAuth);
        if (cancelled || !containerRef.current) return;
        const password = msg.password ?? "";
        const rfb = new RFB(containerRef.current, ws, {
          credentials: password ? { password } : undefined,
        });
        rfb.scaleViewport = true;
        rfb.clipViewport = false;
        rfb.resizeSession = false;
        rfb.viewOnly = false;
        rfb.showDotCursor = true;
        rfb.qualityLevel = 6;
        disableQemuExtendedKeys(rfb);
        rfb.addEventListener("connect", () => {
          if (cancelled) return;
          attached = true;
          setStatus("connected");
          releaseKeyboard?.();
          releaseKeyboard = grabRfbKeyboard(
            rfb,
            () => !cancelled && rfbRef.current === rfb,
            (keyEvent, down) => {
              const keysym = rfbKeysymFromKeyboardEvent(keyEvent);
              if (!keysym) return;
              rfb.sendKey(keysym, keyEvent.code || null, down);
            },
            (text) => {
              const { truncated } = sendClipboardAsKeys(
                (keysym, code, down) => rfb.sendKey(keysym, code, down),
                text,
              );
              toast.success(
                truncated ? tRef.current("guest.consoleClipboardTruncated") : tRef.current("guest.consoleClipboardSent"),
              );
            },
          );
          requestAnimationFrame(() => {
            applyScale(rfb);
            focusRfb(containerRef.current, rfb);
          });
        });
        rfb.addEventListener("disconnect", () => {
          if (!cancelled) setStatus("disconnected");
        });
        rfb.addEventListener("securityfailure", () => fail(tRef.current("guest.consoleError")));
        rfb.addEventListener("credentialsrequired", () => {
          if (password) rfb.sendCredentials({ password });
        });
        rfb.addEventListener("clipboard", (clipEvent) => {
          const text = String((clipEvent as CustomEvent<{ text?: string }>).detail?.text ?? "");
          if (!text) return;
          void navigator.clipboard.writeText(text).catch(() => undefined);
        });
        rfbRef.current = rfb;
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "vnc-ready" }));
        }
      };

      ws.addEventListener("message", onAuth);
    });

    document.addEventListener("fullscreenchange", onLayout);
    window.addEventListener("resize", onLayout);

    return () => {
      cancelled = true;
      releaseKeyboard?.();
      document.removeEventListener("fullscreenchange", onLayout);
      window.removeEventListener("resize", onLayout);
      try {
        rfbRef.current?.disconnect();
      } catch {
        /* ignore */
      }
      rfbRef.current = null;
      try {
        socket?.close();
      } catch {
        /* ignore */
      }
      target.replaceChildren();
    };
  }, [hostId, node, vmid, nonce, running]);

  async function changeKeyboard(next: string) {
    if (!onKeyboardChange || next === layout) return;
    setSavingKeyboard(true);
    try {
      await onKeyboardChange(next);
      toast.success(t("guest.consoleKeyboardSaved"));
    } catch {
      toast.error(t("guest.consoleError"));
    } finally {
      setSavingKeyboard(false);
    }
  }

  async function pasteIntoGuest(rfb: RfbInstance) {
    try {
      const text = await navigator.clipboard.readText();
      if (!text) {
        toast.error(t("guest.consoleClipboardEmpty"));
        return;
      }
      const { truncated } = sendClipboardAsKeys(
        (keysym, code, down) => rfb.sendKey(keysym, code, down),
        text,
      );
      toast.success(truncated ? t("guest.consoleClipboardTruncated") : t("guest.consoleClipboardSent"));
    } catch {
      toast.error(t("guest.consoleClipboardDenied"));
    }
  }

  async function pasteClipboard() {
    const rfb = rfbRef.current;
    if (!rfb) return;
    await pasteIntoGuest(rfb);
  }

  async function toggleFullscreen() {
    const shell = shellRef.current;
    if (!shell) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await shell.requestFullscreen();
    } catch {
      /* browser blocked fullscreen */
    }
    window.setTimeout(() => applyScale(rfbRef.current), 80);
  }

  const statusLabel =
    status === "connected"
      ? t("guest.consoleConnected")
      : status === "error"
        ? t("guest.consoleError")
        : status === "connecting"
          ? t("guest.consoleConnecting")
          : t("guest.consoleDisconnected");

  return (
    <div
      ref={shellRef}
      className={cn(
        "vnc-shell relative flex flex-col overflow-hidden rounded-[var(--ui-radius)] border border-border bg-card",
        fill ? "h-full min-h-0" : "h-[min(70vh,720px)] min-h-[240px] md:min-h-[420px]",
      )}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs text-foreground">
        <span
          className={
            !running || status === "error"
              ? "text-danger"
              : status === "connected"
                ? "text-success"
                : "text-warning"
          }
        >
          ● {running ? statusLabel : t("guest.consoleVmStopped")}
        </span>
        <span className="text-muted-foreground">VGA {vmid} @ {node}</span>
        {status === "connected" ? (
          <span className="hidden text-muted-foreground sm:inline">{t("guest.consoleInputGrabbed")}</span>
        ) : null}
        {detail && status === "error" ? <span className="text-danger">{detail}</span> : null}
        <div className="ml-auto flex flex-wrap items-center gap-1">
          <label className="flex items-center gap-1 text-muted-foreground">
            <span className="sr-only">{t("guest.consoleLayout")}</span>
            <select
              className={toolbarSelectClass}
              value={layout}
              title={t("guest.consoleLayout")}
              disabled={!canSetKeyboard || savingKeyboard || !onKeyboardChange}
              onChange={(e) => void changeKeyboard(e.target.value)}
            >
              {QEMU_KEYBOARD_LAYOUTS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <Button
            size="sm"
            variant="ghost"
            disabled={!running || status !== "connected"}
            onClick={() => rfbRef.current?.sendCtrlAltDel()}
          >
            {t("guest.consoleCad")}
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t("guest.consoleClipboard")}
            title={t("guest.consoleClipboard")}
            disabled={!running || status !== "connected"}
            onClick={() => void pasteClipboard()}
          >
            <ClipboardCopy className="h-3 w-3" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t("console.reconnect")}
            title={t("console.reconnect")}
            disabled={!running}
            onClick={() => {
              setStatus("connecting");
              setDetail(null);
              setNonce((n) => n + 1);
            }}
          >
            <RefreshCw className="h-3 w-3" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label={t("console.fullscreen")}
            title={t("console.fullscreen")}
            disabled={!running}
            onClick={() => void toggleFullscreen()}
          >
            <Maximize2 className="h-3 w-3" />
          </Button>
        </div>
      </div>
      {running ? (
        <div className="flex shrink-0 flex-wrap gap-1 border-b border-border px-2 py-1 md:hidden">
          <Button
            size="sm"
            variant="outline"
            className="h-8 px-2 text-[11px]"
            disabled={status !== "connected"}
            onPointerDown={(event) => {
              event.preventDefault();
              rfbRef.current?.sendKey(0xff1b, "Escape", true);
            }}
            onPointerUp={() => rfbRef.current?.sendKey(0xff1b, "Escape", false)}
          >
            {t("guest.consoleEsc")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-8 px-2 text-[11px]"
            disabled={status !== "connected"}
            onPointerDown={(event) => {
              event.preventDefault();
              rfbRef.current?.sendKey(0xff09, "Tab", true);
            }}
            onPointerUp={() => rfbRef.current?.sendKey(0xff09, "Tab", false)}
          >
            {t("guest.consoleTab")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-8 px-2 text-[11px]"
            disabled={status !== "connected"}
            onPointerDown={(event) => {
              event.preventDefault();
              rfbRef.current?.sendKey(0xffe3, "ControlLeft", true);
            }}
            onPointerUp={() => rfbRef.current?.sendKey(0xffe3, "ControlLeft", false)}
          >
            {t("guest.consoleCtrl")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-8 px-2 text-[11px]"
            disabled={status !== "connected"}
            onPointerDown={(event) => {
              event.preventDefault();
              rfbRef.current?.sendKey(0xffe9, "AltLeft", true);
            }}
            onPointerUp={() => rfbRef.current?.sendKey(0xffe9, "AltLeft", false)}
          >
            {t("guest.consoleAlt")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-8 px-2 text-[11px]"
            disabled={status !== "connected"}
            onClick={() => {
              const input = shellRef.current?.querySelector("textarea[data-vnc-kb]");
              if (input instanceof HTMLTextAreaElement) input.focus();
            }}
          >
            {t("guest.consoleKeyboard")}
          </Button>
        </div>
      ) : null}
      {running ? (
        <>
          <textarea
            data-vnc-kb=""
            aria-hidden
            autoCapitalize="off"
            autoCorrect="off"
            className="pointer-events-none absolute h-px w-px opacity-0"
            tabIndex={-1}
            onKeyDown={(event) => {
              const rfb = rfbRef.current;
              if (!rfb || event.key.length !== 1 && event.key !== "Backspace" && event.key !== "Enter") return;
              if (event.key.length === 1) return;
              event.preventDefault();
              const keysym = rfbKeysymFromKeyboardEvent(event);
              if (!keysym) return;
              rfb.sendKey(keysym, event.code || null, true);
              rfb.sendKey(keysym, event.code || null, false);
            }}
            onInput={(event) => {
              const rfb = rfbRef.current;
              const text = event.currentTarget.value;
              event.currentTarget.value = "";
              if (!rfb || !text) return;
              sendClipboardAsKeys((keysym, code, down) => rfb.sendKey(keysym, code, down), text);
            }}
          />
          <div
            ref={containerRef}
            className="vnc-console-screen min-h-0 flex-1 touch-none select-none"
            onPointerDown={() => focusRfb(containerRef.current, rfbRef.current)}
          />
        </>
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-center text-sm text-muted-foreground">
          {t("guest.consoleVmStoppedHint")}
        </div>
      )}
    </div>
  );
}

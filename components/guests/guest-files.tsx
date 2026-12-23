"use client";

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  ChevronRight,
  Download,
  File,
  FilePlus,
  Folder,
  FolderPlus,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
  AlignLeft,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { ConfirmAction } from "@/components/confirm-action";
import { GuestFileEditor } from "@/components/guests/guest-file-editor";
import { useI18n } from "@/components/i18n/locale-provider";
import { useCan } from "@/components/auth/session-user";
import { api, ApiRequestError } from "@/lib/api";
import { bytesToSize, formatPercent } from "@/lib/utils";
import { formatGuestFileText, prettyGuestFileOnOpen } from "@/lib/guest-file-format";
import { FILE_ROW_ESTIMATE_PX, GUEST_TABLE_OVERSCAN, windowRows } from "@/lib/table-window";
import {
  createRateTracker,
  formatByteRate,
  formatEtaSeconds,
  isAbortError,
  isGuestUploadWsError,
  putBlobWithProgress,
  saveUrlWithProgress,
  canStreamDownloadProgress,
  triggerBrowserDownload,
} from "@/lib/guest-file-transfer";
import {
  AGENT_FILE_MAX_BYTES,
  GUEST_FILE_EDITOR_WARN_BYTES,
  GUEST_FILE_SHORTCUTS,
  GUEST_SSH_KEY_MAX,
  guestPathCrumbs,
  guestPathParent,
  guestRenameDest,
  hasGuestSshAuth,
  isProbablyTextFile,
  looksLikeSshPrivateKey,
  resolveGuestPath,
  uploadNameConflicts,
  guestUploadResumeOffset,
  guestUploadIdentitiesMatch,
  guestUploadIdentityFromBlob,
  type GuestFileEntry,
  type GuestFileResult,
  type GuestTransferMode,
  type GuestUploadPartial,
} from "@/lib/guest-files";
import { guestFilePermission } from "@/lib/permissions";

type Session = {
  target: string;
  port: number;
  username: string;
  password: string;
  privateKey: string;
  passphrase: string;
};

function sshBody(creds: Session) {
  return {
    target: creds.target,
    port: creds.port,
    username: creds.username,
    ...(creds.password ? { password: creds.password } : {}),
    ...(creds.privateKey ? { privateKey: creds.privateKey } : {}),
    ...(creds.passphrase ? { passphrase: creds.passphrase } : {}),
  };
}

type Transfer = {
  name: string;
  sent: number;
  total: number;
  bytesPerSec: number;
  etaSeconds: number | null;
};

function transferPercent(transfer: Transfer): number {
  return transfer.total ? Math.min(100, (transfer.sent / transfer.total) * 100) : 0;
}

const selectClass =
  "mt-1 h-9 w-full rounded-[var(--ui-radius)] border border-input bg-foreground/[0.03] px-2 text-sm";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function downloadBytes(name: string, bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const url = URL.createObjectURL(new Blob([copy]));
  triggerBrowserDownload(url, name);
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function formatMtime(value: number | null): string {
  if (!value) return "—";
  try {
    return new Date(value).toLocaleString();
  } catch {
    return "—";
  }
}

/** Limits progress renders during a transfer; forced updates always pass. */
function createProgressGate(intervalMs = 150) {
  let last = 0;
  return {
    pass(force: boolean): boolean {
      const now = Date.now();
      if (!force && now - last < intervalMs) return false;
      last = now;
      return true;
    },
  };
}

export function GuestFilesPanel({
  hostId,
  node,
  vmid,
  kind,
  ips,
  running,
  agentEnabled,
  windows,
  fill,
}: {
  hostId: string;
  node: string;
  vmid: number;
  kind: "vm" | "lxc";
  ips: string[];
  running: boolean;
  agentEnabled?: boolean;
  windows?: boolean;
  fill?: boolean;
}) {
  const { t } = useI18n();
  const fileRef = useRef<HTMLInputElement>(null);
  const keyFileRef = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState(ips[0] ?? "");
  const [port, setPort] = useState("22");
  const [username, setUsername] = useState("root");
  const [password, setPassword] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [via, setVia] = useState<"agent" | "sftp" | null>(null);
  const [path, setPath] = useState("/");
  const [entries, setEntries] = useState<GuestFileEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [mkdirName, setMkdirName] = useState("");
  const [newFileName, setNewFileName] = useState("");
  const [editor, setEditor] = useState<{ path: string; name: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [showSsh, setShowSsh] = useState(kind === "lxc");
  const [agentError, setAgentError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const [rename, setRename] = useState<{ path: string; name: string } | null>(null);
  const [renameTo, setRenameTo] = useState("");
  const [overwrite, setOverwrite] = useState<{ files: File[]; conflicts: string[] } | null>(null);
  const [partials, setPartials] = useState<GuestUploadPartial[]>([]);
  const [resumeAsk, setResumeAsk] = useState<{ name: string; done: number; total: number } | null>(null);
  const resumeRef = useRef<{
    resolve: (choice: "resume" | "restart") => void;
    reject: (error: unknown) => void;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const rateRef = useRef<ReturnType<typeof createRateTracker> | null>(null);
  const progressGateRef = useRef<ReturnType<typeof createProgressGate> | null>(null);
  const opened = useRef(false);
  const [listScroll, setListScroll] = useState({ top: 0, height: 480 });

  const apiPath = `/api/hosts/${hostId}/${kind === "vm" ? "vms" : "lxc"}/${encodeURIComponent(node)}/${vmid}/files`;
  const ipOptions = useMemo(() => Array.from(new Set(ips.filter(Boolean))), [ips]);
  const crumbs = guestPathCrumbs(path);
  const parent = guestPathParent(path);
  const connected = via !== null;
  const agentOpens = kind === "vm" && running && Boolean(agentEnabled) && !windows;
  const sshVisible = showSsh || !agentOpens;
  const maxBytes = via === "agent" ? AGENT_FILE_MAX_BYTES : null;
  const transferring = Boolean(transfer);
  const canWrite = useCan(guestFilePermission(kind, "write"), hostId, { hostId, kind, vmid });
  const entryWindow = useMemo(
    () =>
      entries.length > 80
        ? windowRows(
            entries,
            // A shorter listing must not leave the window behind the last row.
            Math.min(listScroll.top, Math.max(0, entries.length * FILE_ROW_ESTIMATE_PX - listScroll.height)),
            listScroll.height,
            FILE_ROW_ESTIMATE_PX,
            GUEST_TABLE_OVERSCAN,
          )
        : {
            start: 0,
            end: entries.length,
            padTop: 0,
            padBottom: 0,
            slice: entries,
          },
    [entries, listScroll],
  );

  // The list element is keyed by path, so every directory starts at the top and is measured anew.
  const measureList = useCallback((el: HTMLDivElement) => {
    const measure = () => setListScroll({ top: el.scrollTop, height: el.clientHeight || 480 });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  async function request(op: "list" | "read" | "write" | "mkdir" | "delete" | "rename" | "transfer-ticket", extra: Record<string, unknown> = {}) {
    const mode = extra.via === "sftp" || session ? "sftp" : "agent";
    const creds = session;
    if (mode === "sftp" && !creds && extra.via !== "sftp") {
      throw new Error(t("files.needConnect"));
    }
    return api<GuestFileResult>(apiPath, {
      method: "POST",
      body: JSON.stringify({
        op,
        via: mode,
        ...(mode === "sftp" && creds ? sshBody(creds) : mode === "sftp" ? sshBody({
          target: target.trim(),
          port: Number(port) || 22,
          username: username.trim(),
          password,
          privateKey,
          passphrase,
        }) : {}),
        ...extra,
      }),
    });
  }

  async function loadDir(nextPath: string, mode: "agent" | "sftp", creds?: Session | null) {
    setBusy(true);
    return listDir(nextPath, mode, creds);
  }

  async function listDir(nextPath: string, mode: "agent" | "sftp", creds?: Session | null) {
    try {
      const result = await api<GuestFileResult>(apiPath, {
        method: "POST",
        body: JSON.stringify({
          op: "list",
          path: nextPath,
          via: mode,
          ...(mode === "sftp" && creds ? sshBody(creds) : {}),
        }),
      });
      setVia(mode);
      setPath(result.path || nextPath);
      setEntries(result.entries ?? []);
      setPartials(result.partials ?? []);
      setAgentError("");
      if (mode === "agent") setShowSsh(false);
      return true;
    } catch (error) {
      const message = error instanceof ApiRequestError || error instanceof Error ? error.message : t("common.failed");
      if (mode === "agent") {
        setAgentError(message);
        setShowSsh(true);
        setVia(null);
      } else {
        toast.error(message);
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  const openWithAgent = useEffectEvent(() => {
    void listDir("/", "agent");
  });

  // Open once per guest, and never replace a connection that already exists.
  useEffect(() => {
    if (!agentOpens || connected || opened.current) return;
    opened.current = true;
    openWithAgent();
  }, [agentOpens, connected]);

  async function connect() {
    const next: Session = {
      target: target.trim(),
      port: Number(port) || 22,
      username: username.trim() || "root",
      password,
      privateKey: privateKey.trim(),
      passphrase,
    };
    if (!next.target || !hasGuestSshAuth(next)) {
      toast.error(t("files.needAuth"));
      return;
    }
    const ok = await loadDir("/", "sftp", next);
    if (ok) setSession(next);
  }

  async function openDir(next: string) {
    if (!via) return;
    await loadDir(resolveGuestPath(next), via, session);
  }

  async function call(op: "read" | "write" | "mkdir" | "delete" | "rename", extra: Record<string, unknown> = {}) {
    return request(op, extra);
  }

  async function transferTicket(mode: GuestTransferMode, filePath: string) {
    const creds = session;
    if (!creds) throw new Error(t("files.needConnect"));
    const result = await api<GuestFileResult>(apiPath, {
      method: "POST",
      body: JSON.stringify({
        op: "transfer-ticket",
        mode,
        via: "sftp",
        path: filePath,
        ...sshBody(creds),
      }),
    });
    if (!result.ticket) throw new Error(t("common.failed"));
    return result;
  }

  function beginTransfer(name: string, total: number) {
    rateRef.current = createRateTracker();
    progressGateRef.current = createProgressGate();
    setTransfer({ name, sent: 0, total, bytesPerSec: 0, etaSeconds: null });
  }

  function reportProgress(name: string, sent: number, total: number, force = false) {
    const sample = rateRef.current?.update(sent, total) ?? { bytesPerSec: 0, etaSeconds: null };
    if (progressGateRef.current?.pass(force || sent >= total) === false) return;
    setTransfer({ name, sent, total, bytesPerSec: sample.bytesPerSec, etaSeconds: sample.etaSeconds });
  }

  async function sftpPut(filePath: string, body: Blob, name: string) {
    const ticketResult = await transferTicket("upload", filePath);
    const ticket = ticketResult.ticket;
    if (!ticket) throw new Error(t("common.failed"));
    const fileSize = body.size;
    const identity = body.size > 0 ? await guestUploadIdentityFromBlob(body) : { size: body.size, prefix: "" };
    const stored = ticketResult.partPrefix
      ? { size: Number(ticketResult.partExpectedSize ?? fileSize), prefix: ticketResult.partPrefix }
      : null;
    const resumable = guestUploadResumeOffset(Number(ticketResult.partSize ?? 0) || 0, fileSize);
    let offset = 0;
    if (resumable != null && resumable > 0 && fileSize > 0 && guestUploadIdentitiesMatch(stored, identity)) {
      offset = (await askResume(name, resumable, fileSize)) === "resume" ? resumable : 0;
    }
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    beginTransfer(name, fileSize);
    reportProgress(name, offset, fileSize, true);
    const chunk = offset > 0 && offset < fileSize ? body.slice(offset) : offset >= fileSize ? new Blob([]) : body;
    try {
      await putBlobWithProgress(`${apiPath}/upload?ticket=${encodeURIComponent(ticket)}`, chunk, {
        signal: abort.signal,
        offset,
        total: fileSize,
        prefix: identity.prefix || undefined,
        onProgress: (sent, total) => reportProgress(name, sent, total),
      });
      reportProgress(name, fileSize, fileSize, true);
    } finally {
      if (abortRef.current === abort) abortRef.current = null;
      setTransfer(null);
    }
  }

  function askResume(name: string, done: number, total: number): Promise<"resume" | "restart"> {
    resumeRef.current?.reject(new DOMException("Aborted", "AbortError"));
    return new Promise((resolve, reject) => {
      resumeRef.current = { resolve, reject };
      setResumeAsk({ name, done, total });
    });
  }

  function answerResume(choice: "resume" | "restart" | "abort") {
    const pending = resumeRef.current;
    resumeRef.current = null;
    setResumeAsk(null);
    if (!pending) return;
    if (choice === "abort") pending.reject(new DOMException("Aborted", "AbortError"));
    else pending.resolve(choice);
  }

  async function sftpGetBytes(filePath: string) {
    const issued = await transferTicket("download", filePath);
    const response = await fetch(`${apiPath}/download?ticket=${encodeURIComponent(issued.ticket!)}`, { credentials: "include" });
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error || t("common.failed"));
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  async function download(entry: GuestFileEntry) {
    if (via === "sftp") {
      try {
        const issued = await transferTicket("download", entry.path);
        const url = `${apiPath}/download?ticket=${encodeURIComponent(issued.ticket!)}`;
        if (!canStreamDownloadProgress(entry.size)) {
          triggerBrowserDownload(url, entry.name);
          toast.success(t("files.downloadInBrowser"));
          return;
        }
        abortRef.current?.abort();
        const abort = new AbortController();
        abortRef.current = abort;
        beginTransfer(entry.name, entry.size);
        try {
          const result = await saveUrlWithProgress(url, entry.name, entry.size, {
            signal: abort.signal,
            onProgress: (sent, total) => reportProgress(entry.name, sent, total),
          });
          if (result === "browser") {
            triggerBrowserDownload(url, entry.name);
            toast.success(t("files.downloadInBrowser"));
          }
        } finally {
          if (abortRef.current === abort) abortRef.current = null;
          setTransfer(null);
        }
      } catch (error) {
        toastTransferError(error);
      }
      return;
    }
    setBusy(true);
    try {
      const result = await call("read", { path: entry.path });
      downloadBytes(entry.name, decodeBase64(result.contentBase64 ?? ""));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function edit(entry: GuestFileEntry) {
    if (via === "sftp") {
      if (entry.size > GUEST_FILE_EDITOR_WARN_BYTES) {
        toast.message(t("files.editorHuge", { size: bytesToSize(entry.size) }));
      }
      setBusy(true);
      try {
        const bytes = await sftpGetBytes(entry.path);
        if (!isProbablyTextFile(entry.name, bytes)) {
          downloadBytes(entry.name, bytes);
          toast.message(t("files.binary"));
          return;
        }
        setEditor({
          path: entry.path,
          name: entry.name,
          text: prettyGuestFileOnOpen(entry.name, new TextDecoder().decode(bytes)),
        });
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t("common.failed"));
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    try {
      const result = await call("read", { path: entry.path });
      const bytes = decodeBase64(result.contentBase64 ?? "");
      if (!isProbablyTextFile(entry.name, bytes)) {
        downloadBytes(entry.name, bytes);
        toast.message(t("files.binary"));
        return;
      }
      setEditor({
        path: entry.path,
        name: entry.name,
        text: prettyGuestFileOnOpen(entry.name, new TextDecoder().decode(bytes)),
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function formatEditor() {
    if (!editor) return;
    try {
      const next = formatGuestFileText(editor.name, editor.text);
      setEditor({ ...editor, text: next });
      toast.success(t("files.formatted"));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("files.formatFailed"));
    }
  }

  async function saveEditor() {
    if (!editor) return;
    setSaving(true);
    try {
      const bytes = new TextEncoder().encode(editor.text);
      if (via === "sftp") {
        await sftpPut(editor.path, new Blob([bytes]), editor.name);
      } else {
        await call("write", { path: editor.path, contentBase64: bytesToBase64(bytes) });
      }
      toast.success(t("files.saved"));
      setEditor(null);
      if (via) await loadDir(path, via, session);
    } catch (error) {
      toastTransferError(error);
    } finally {
      setSaving(false);
    }
  }

  function toastTransferError(error: unknown) {
    if (isAbortError(error)) toast.message(t("files.transferCancelled"));
    else if (isGuestUploadWsError(error)) toast.error(t("files.uploadNeedsWs"));
    else toast.error(error instanceof Error ? error.message : t("common.failed"));
  }

  async function uploadFiles(files: File[], policy?: "overwrite" | "skip") {
    if (!files.length) return;
    const conflicts = uploadNameConflicts(entries, files);
    if (conflicts.length && !policy) {
      setOverwrite({ files, conflicts });
      return;
    }
    const skip = new Set(policy === "skip" ? conflicts : []);
    const queued = files.filter((file) => !skip.has(file.name));
    if (!queued.length) {
      setOverwrite(null);
      return;
    }
    setOverwrite(null);
    if (via === "agent") {
      const file = queued[0];
      if (!file) return;
      if (maxBytes && file.size > maxBytes) {
        toast.error(t("files.tooLarge", { size: bytesToSize(maxBytes) }));
        return;
      }
      setBusy(true);
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        await call("write", { path: resolveGuestPath(path, file.name), contentBase64: bytesToBase64(buf) });
        toast.success(t("files.uploaded"));
        await loadDir(path, "agent", session);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : t("common.failed"));
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      for (const file of queued) {
        await sftpPut(resolveGuestPath(path, file.name), file, file.name);
      }
      toast.success(queued.length > 1 ? t("files.uploadedMany", { count: queued.length }) : t("files.uploaded"));
      if (via) await loadDir(path, via, session);
    } catch (error) {
      toastTransferError(error);
    }
  }

  async function makeDir() {
    const name = mkdirName.trim();
    if (!name) return;
    setBusy(true);
    try {
      await call("mkdir", { path: resolveGuestPath(path, name) });
      setMkdirName("");
      toast.success(t("files.mkdirOk"));
      if (via) await loadDir(path, via, session);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function makeFile() {
    const name = newFileName.trim();
    if (!name) return;
    if (entries.some((entry) => entry.name === name)) {
      toast.error(t("files.exists"));
      return;
    }
    setBusy(true);
    try {
      const dest = resolveGuestPath(path, name);
      if (via === "sftp") {
        await sftpPut(dest, new Blob([]), name);
      } else {
        await call("write", { path: dest, contentBase64: "" });
      }
      setNewFileName("");
      toast.success(t("files.saved"));
      if (via) await loadDir(path, via, session);
      setEditor({ path: dest, name, text: "" });
    } catch (error) {
      toastTransferError(error);
    } finally {
      setBusy(false);
    }
  }

  async function remove(entry: GuestFileEntry) {
    setBusy(true);
    try {
      await call("delete", { path: entry.path });
      toast.success(t("files.deleted"));
      if (via) await loadDir(path, via, session);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function discardPartial(item: GuestUploadPartial) {
    setBusy(true);
    try {
      await call("delete", { path: item.path });
      toast.success(t("files.partialCleared"));
      if (via) await loadDir(path, via, session);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function applyRename() {
    if (!rename) return;
    const name = renameTo.trim();
    if (!name || name === rename.name) {
      setRename(null);
      return;
    }
    let dest: string;
    try {
      dest = guestRenameDest(rename.path, name);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("common.failed"));
      return;
    }
    if (entries.some((entry) => entry.name === name)) {
      toast.error(t("files.exists"));
      return;
    }
    setBusy(true);
    try {
      await call("rename", { path: rename.path, to: dest });
      toast.success(t("files.renameOk"));
      setRename(null);
      if (via) await loadDir(path, via, session);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function loadKeyFile(file: File | undefined) {
    if (!file) return;
    if (file.size > GUEST_SSH_KEY_MAX) {
      toast.error(t("files.keyTooLarge"));
      return;
    }
    const text = await file.text();
    if (!looksLikeSshPrivateKey(text)) {
      toast.error(t("files.badKey"));
      return;
    }
    setPrivateKey(text);
  }

  return (
    <Card className={fill ? "flex h-full min-h-0 flex-col overflow-hidden rounded-none border-0 shadow-none" : "overflow-hidden"}>
      {windows ? (
        <CardContent className="p-4">
          <p className="text-sm text-muted-foreground">{t("files.windowsUnsupported")}</p>
        </CardContent>
      ) : (
      <>
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div>
          {fill ? null : <h2 className="text-base font-semibold">{t("files.title")}</h2>}
          <p className="text-xs text-muted-foreground">
            {via === "agent"
              ? t("files.viaAgent")
              : via === "sftp"
                ? t("files.viaSftp")
                : kind === "vm"
                  ? t("files.bodyAgent")
                  : t("files.bodyLxc")}
          </p>
        </div>
        {connected ? (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={busy || transferring} onClick={() => via && void loadDir(path, via, session)}>
              <RefreshCw className="h-4 w-4" />
              {t("common.refresh")}
            </Button>
            {via === "sftp" ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  abortRef.current?.abort();
                  setSession(null);
                  setVia(null);
                  setEntries([]);
                  setPath("/");
                  setShowSsh(true);
                  setTransfer(null);
                }}
              >
                {t("files.disconnect")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      <CardContent className={fill ? "flex min-h-0 flex-1 flex-col overflow-hidden p-0" : "p-0"}>
        {!running ? <p className="px-4 py-3 text-sm text-muted-foreground">{t("files.stopped")}</p> : null}
        {kind === "vm" && running && !agentEnabled && !connected ? (
          <p className="px-4 py-3 text-sm text-muted-foreground">{t("files.agentOff")}</p>
        ) : null}
        {agentError && !connected ? <p className="px-4 py-3 text-sm text-destructive">{agentError}</p> : null}

        {!connected && sshVisible ? (
          <div className="grid gap-3 border-b border-border p-4 sm:grid-cols-2">
            <p className="text-sm text-muted-foreground sm:col-span-2">
              {kind === "lxc" ? t("files.lxcNeedsSsh") : t("files.sshFallback")}
            </p>
            <label className="text-sm">
              {t("files.host")}
              {ipOptions.length ? (
                <select className={selectClass} value={ipOptions.includes(target) ? target : ""} onChange={(e) => setTarget(e.target.value)}>
                  <option value="">{t("files.chooseIp")}</option>
                  {ipOptions.map((ip) => (
                    <option key={ip} value={ip}>
                      {ip}
                    </option>
                  ))}
                </select>
              ) : null}
              <Input className="mt-1" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="192.168.178.50" />
            </label>
            <label className="text-sm">
              {t("files.port")}
              <Input className="mt-1" value={port} onChange={(e) => setPort(e.target.value)} />
            </label>
            <label className="text-sm">
              {t("files.user")}
              <Input className="mt-1" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
            </label>
            <label className="text-sm">
              {t("files.passwordOptional")}
              <Input
                className="mt-1"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                onKeyDown={(e) => {
                  if (e.key === "Enter") void connect();
                }}
              />
            </label>
            <label className="text-sm sm:col-span-2">
              {t("files.privateKey")}
              <Textarea
                className="mt-1 min-h-24 font-mono text-xs"
                value={privateKey}
                onChange={(e) => setPrivateKey(e.target.value)}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                autoComplete="off"
                spellCheck={false}
              />
              <span className="mt-1 block text-xs text-muted-foreground">{t("files.privateKeyHint")}</span>
              <input
                ref={keyFileRef}
                type="file"
                className="hidden"
                accept=".pem,.key,text/plain"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  void loadKeyFile(file);
                }}
              />
              <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => keyFileRef.current?.click()}>
                {t("files.loadKey")}
              </Button>
            </label>
            <label className="text-sm">
              {t("files.passphrase")}
              <Input
                className="mt-1"
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                autoComplete="off"
                onKeyDown={(e) => {
                  if (e.key === "Enter") void connect();
                }}
              />
            </label>
            <div className="sm:col-span-2">
              <Button disabled={busy} onClick={() => void connect()}>
                {busy ? t("common.loading") : t("files.connect")}
              </Button>
            </div>
          </div>
        ) : null}

        {!connected && !sshVisible && !agentError ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">{t("files.opening")}</p>
        ) : null}

        {!connected && !sshVisible && agentError ? (
          <div className="px-4 py-3">
            <Button size="sm" variant="outline" onClick={() => setShowSsh(true)}>
              {t("files.useSsh")}
            </Button>
          </div>
        ) : null}

        {connected ? (
          <div className={`flex flex-col md:flex-row ${fill ? "min-h-0 flex-1" : "min-h-[28rem]"}`}>
            <nav className="w-full shrink-0 border-b border-border p-2 md:w-44 md:border-b-0 md:border-r">
              {GUEST_FILE_SHORTCUTS.map((item) => (
                <button
                  key={item}
                  type="button"
                  disabled={busy}
                  onClick={() => void openDir(item)}
                  className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-primary/10 ${
                    path === item ? "bg-primary/15 text-foreground" : "text-muted-foreground"
                  }`}
                >
                  <Folder className="h-4 w-4 shrink-0" />
                  <span className="truncate font-mono">{item === "/" ? t("files.root") : item}</span>
                </button>
              ))}
            </nav>
            <div
              className={`flex min-w-0 flex-1 flex-col ${fill ? "min-h-0" : ""} ${dragging ? "bg-primary/5" : ""}`}
              onDragEnter={(e) => {
                e.preventDefault();
                if (canWrite && via === "sftp") setDragging(true);
              }}
              onDragOver={(e) => e.preventDefault()}
              onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                setDragging(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                if (!canWrite || via !== "sftp" || transferring) return;
                const files = Array.from(e.dataTransfer.files);
                if (files.length) void uploadFiles(files);
              }}
            >
              <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-2">
                <Button
                  size="icon"
                  variant="ghost"
                  disabled={busy || parent === null}
                  onClick={() => parent && void openDir(parent)}
                  aria-label={t("files.parent")}
                >
                  <ArrowUp className="h-4 w-4" />
                </Button>
                {crumbs.map((crumb, index) => (
                  <span key={crumb.path} className="flex items-center text-sm">
                    {index > 0 ? <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" /> : null}
                    <button
                      type="button"
                      className="rounded px-1.5 py-0.5 font-mono hover:bg-primary/10"
                      disabled={busy}
                      onClick={() => void openDir(crumb.path)}
                    >
                      {crumb.name}
                    </button>
                  </span>
                ))}
              </div>
              <div className="flex flex-wrap gap-2 border-b border-border px-3 py-2">
                {canWrite ? (
                  <>
                <input
                  ref={fileRef}
                  type="file"
                  multiple={via === "sftp"}
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = "";
                    if (files.length) void uploadFiles(files);
                  }}
                />
                <Button size="sm" disabled={busy || transferring} onClick={() => fileRef.current?.click()}>
                  <Upload className="h-4 w-4" />
                  {t("files.upload")}
                </Button>
                <div className="flex gap-1">
                  <Input
                    className="h-8 w-32"
                    placeholder={t("files.folderName")}
                    value={mkdirName}
                    onChange={(e) => setMkdirName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void makeDir();
                    }}
                  />
                  <Button size="sm" variant="outline" disabled={busy || transferring || !mkdirName.trim()} onClick={() => void makeDir()}>
                    <FolderPlus className="h-4 w-4" />
                    {t("files.mkdir")}
                  </Button>
                </div>
                <div className="flex gap-1">
                  <Input
                    className="h-8 w-32"
                    placeholder={t("files.fileName")}
                    value={newFileName}
                    onChange={(e) => setNewFileName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void makeFile();
                    }}
                  />
                  <Button size="sm" variant="outline" disabled={busy || transferring || !newFileName.trim()} onClick={() => void makeFile()}>
                    <FilePlus className="h-4 w-4" />
                    {t("files.newFile")}
                  </Button>
                </div>
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">{t("files.readOnly")}</p>
                )}
              </div>
              {transfer ? (
                <div className="flex items-center gap-3 border-b border-border px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs text-muted-foreground">
                      {t("files.transferring", {
                        name: transfer.name,
                        done: bytesToSize(transfer.sent, 2),
                        total: bytesToSize(transfer.total, 2),
                        percent: formatPercent(transferPercent(transfer)),
                      })}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {t("files.transferMeta", {
                        rate: formatByteRate(transfer.bytesPerSec),
                        eta: formatEtaSeconds(transfer.etaSeconds, t),
                      })}
                    </p>
                    <div className="mt-1 h-1 overflow-hidden rounded bg-muted">
                      <div
                        className="h-full bg-primary transition-[width]"
                        style={{
                          width: `${Math.min(100, Math.round(transferPercent(transfer) * 10) / 10)}%`,
                        }}
                      />
                    </div>
                  </div>
                  <span className="shrink-0 text-sm font-medium tabular-nums">{formatPercent(transferPercent(transfer))}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => abortRef.current?.abort()}
                  >
                    {t("files.cancelTransfer")}
                  </Button>
                </div>
              ) : via === "sftp" && canWrite ? (
                <p className="border-b border-border px-3 py-1.5 text-xs text-muted-foreground">{t("files.dropHint")}</p>
              ) : null}
              {via === "sftp" && partials.length
                ? partials.map((item) => (
                    <div
                      key={item.path}
                      className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs text-muted-foreground"
                    >
                      <p className="min-w-0 flex-1 truncate">
                        {t("files.partialHint", {
                          name: item.name,
                          size: bytesToSize(item.partSize, 2),
                        })}
                      </p>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || transferring}
                        onClick={() => void discardPartial(item)}
                      >
                        {t("files.partialDiscard")}
                      </Button>
                    </div>
                  ))
                : null}
              <div
                key={path}
                ref={measureList}
                className={fill ? "min-h-0 flex-1 overflow-auto" : "max-h-[28rem] overflow-auto"}
                onScroll={(event) => {
                  const el = event.currentTarget;
                  setListScroll({ top: el.scrollTop, height: el.clientHeight });
                }}
              >
                <div className="sticky top-0 z-[1] grid grid-cols-[1fr_8rem_10rem_auto] gap-2 border-b border-border bg-card px-3 py-1.5 text-xs text-muted-foreground">
                  <span>{t("files.colName")}</span>
                  <span>{t("files.colSize")}</span>
                  <span>{t("files.colMtime")}</span>
                  <span />
                </div>
                {entries.length === 0 ? (
                  <p className="px-3 py-8 text-sm text-muted-foreground">{busy ? t("common.loading") : t("files.empty")}</p>
                ) : (
                  <>
                    {entryWindow.padTop ? <div style={{ height: entryWindow.padTop }} aria-hidden /> : null}
                    {entryWindow.slice.map((entry) => (
                    <div
                      key={entry.path}
                      className="grid grid-cols-[1fr_8rem_10rem_auto] items-center gap-2 border-b border-border/60 px-3 py-1.5 text-sm hover:bg-primary/5"
                      style={{ height: FILE_ROW_ESTIMATE_PX }}
                    >
                      <button
                        type="button"
                        className="flex min-w-0 items-center gap-2 text-left"
                        disabled={busy}
                        onClick={() => {
                          if (entry.type === "dir") void openDir(entry.path);
                          else void edit(entry);
                        }}
                      >
                        {entry.type === "dir" ? (
                          <Folder className="h-4 w-4 shrink-0 text-primary" />
                        ) : (
                          <File className="h-4 w-4 shrink-0 text-muted-foreground" />
                        )}
                        <span className="truncate">{entry.type === "dir" ? `${entry.name}/` : entry.name}</span>
                      </button>
                      <span className="text-xs text-muted-foreground">
                        {entry.type === "dir" ? t("files.dir") : bytesToSize(entry.size, 2)}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">{formatMtime(entry.mtime)}</span>
                      <div className="flex justify-end gap-1">
                        {canWrite ? (
                          <Button
                            size="icon"
                            variant="ghost"
                            disabled={busy || transferring}
                            onClick={() => {
                              setRename({ path: entry.path, name: entry.name });
                              setRenameTo(entry.name);
                            }}
                            aria-label={t("files.rename")}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                        ) : null}
                        {entry.type === "file" ? (
                          <Button size="icon" variant="ghost" disabled={busy || transferring} onClick={() => void download(entry)} aria-label={t("files.download")}>
                            <Download className="h-4 w-4" />
                          </Button>
                        ) : null}
                        {canWrite ? (
                          <ConfirmAction
                            title={t("files.deleteTitle", { name: entry.name })}
                            description={entry.path}
                            actionLabel={t("files.delete")}
                            destructive
                            onConfirm={() => remove(entry)}
                          >
                            <Button size="icon" variant="ghost" disabled={busy} aria-label={t("files.delete")}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </ConfirmAction>
                        ) : null}
                      </div>
                    </div>
                    ))}
                    {entryWindow.padBottom ? <div style={{ height: entryWindow.padBottom }} aria-hidden /> : null}
                  </>
                )}
              </div>
            </div>
          </div>
        ) : null}
      </CardContent>

      <Dialog open={Boolean(editor)} onOpenChange={(open) => !open && !saving && setEditor(null)}>
        <DialogContent className={fill ? "flex h-[min(96dvh,56rem)] max-w-5xl flex-col" : "max-w-3xl"}>
          <DialogHeader>
            <DialogTitle>{editor?.name}</DialogTitle>
            <DialogDescription className="font-mono">{editor?.path}</DialogDescription>
          </DialogHeader>
            <GuestFileEditor
            value={editor?.text ?? ""}
            disabled={saving || !canWrite}
            onChange={(text) => setEditor((cur) => (cur ? { ...cur, text } : cur))}
          />
          <div className="mt-3 flex items-center justify-end gap-2">
            {saving && transfer ? (
              <span className="mr-auto truncate text-xs text-muted-foreground">
                {bytesToSize(transfer.sent, 2)} / {bytesToSize(transfer.total, 2)} · {formatPercent(transferPercent(transfer))} ·{" "}
                {t("files.transferMeta", {
                  rate: formatByteRate(transfer.bytesPerSec),
                  eta: formatEtaSeconds(transfer.etaSeconds, t),
                })}
              </span>
            ) : (
              <Button variant="outline" className="mr-auto" disabled={saving || !editor} onClick={() => formatEditor()}>
                <AlignLeft className="h-4 w-4" />
                {t("files.format")}
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => {
                if (saving) abortRef.current?.abort();
                else setEditor(null);
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button disabled={saving || !canWrite} onClick={() => void saveEditor()}>
              {t("files.saveFile")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(rename)}
        onOpenChange={(open) => {
          if (!open && !busy) setRename(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("files.renameTitle", { name: rename?.name ?? "" })}</DialogTitle>
            <DialogDescription className="font-mono">{rename?.path}</DialogDescription>
          </DialogHeader>
          <Input
            value={renameTo}
            onChange={(e) => setRenameTo(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void applyRename();
            }}
            autoFocus
          />
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setRename(null)}>
              {t("common.cancel")}
            </Button>
            <Button disabled={busy || !renameTo.trim()} onClick={() => void applyRename()}>
              {t("files.rename")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(overwrite)}
        onOpenChange={(open) => {
          if (!open) setOverwrite(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("files.overwriteTitle")}</DialogTitle>
            <DialogDescription>
              {t("files.overwriteBody", { names: overwrite?.conflicts.join(", ") ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => setOverwrite(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="outline"
              onClick={() => overwrite && void uploadFiles(overwrite.files, "skip")}
            >
              {t("files.skipExisting")}
            </Button>
            <Button onClick={() => overwrite && void uploadFiles(overwrite.files, "overwrite")}>
              {t("files.overwrite")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(resumeAsk)}
        onOpenChange={(open) => {
          if (!open && resumeRef.current) answerResume("abort");
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("files.resumeTitle")}</DialogTitle>
            <DialogDescription>
              {t("files.resumeBody", {
                name: resumeAsk?.name ?? "",
                done: bytesToSize(resumeAsk?.done ?? 0, 2),
                total: bytesToSize(resumeAsk?.total ?? 0, 2),
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => answerResume("abort")}>
              {t("common.cancel")}
            </Button>
            <Button variant="outline" onClick={() => answerResume("restart")}>
              {t("files.resumeRestart")}
            </Button>
            <Button onClick={() => answerResume("resume")}>
              {t("files.resume")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      </>
      )}
    </Card>
  );
}

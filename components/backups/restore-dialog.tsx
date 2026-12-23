"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { ProxmoxTaskProgress } from "@/components/backups/task-progress";
import { api, isNetworkFetchError } from "@/lib/api";
import { backupsForGuestNewestFirst, guestNeedsStopForRestore, parseBackupVolid } from "@/lib/backup";
import { isReservedRestoreTarget } from "@/lib/next-vmid";
import { bytesToSize } from "@/lib/utils";
import { useI18n } from "@/components/i18n/locale-provider";
import { SELECT_CLASS, type BackupFile, type BackupOverview } from "@/components/backups/types";
import { useBackupTask } from "@/components/backups/use-backup-task";
import { useDialogSession } from "@/components/ui/use-dialog-session";

type RestoreDialogProps = {
  hostId: string;
  overview?: BackupOverview;
  file?: BackupFile | null;
  pickFor?: { vmid: number; kind: "vm" | "lxc" };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
};

export function RestoreDialog(props: RestoreDialogProps) {
  const { hostId, file, pickFor, open } = props;
  const session = useDialogSession(
    open,
    [hostId, file?.volid ?? "", pickFor?.kind ?? "", pickFor?.vmid ?? ""].join("|"),
  );
  // The chosen target storage is kept from one restore to the next.
  const [storageChoice, setStorageChoice] = useState("");
  return (
    <RestoreDialogSession
      key={session}
      {...props}
      storageChoice={storageChoice}
      onStorageChoice={setStorageChoice}
    />
  );
}

function RestoreDialogSession({
  hostId,
  overview: overviewProp,
  file: initialFile,
  pickFor: initialPickFor,
  open,
  onOpenChange,
  onDone,
  storageChoice,
  onStorageChoice,
}: RestoreDialogProps & { storageChoice: string; onStorageChoice: (storage: string) => void }) {
  const { t, locale } = useI18n();
  const [{ file: fileProp, pickFor }] = useState({ file: initialFile ?? null, pickFor: initialPickFor });
  const [vmid, setVmid] = useState(String(pickFor?.vmid ?? fileProp?.vmid ?? ""));
  const [nodeChoice, setNodeChoice] = useState<string | null>(null);
  const [force, setForce] = useState(false);
  const [startAfter, setStartAfter] = useState(false);
  const [busy, setBusy] = useState(false);
  const [task, setTask] = useState<{ upid: string; node: string } | null>(null);
  const [pickedVolid, setPickedVolid] = useState<string | null>(fileProp?.volid ?? null);
  const settledUpidRef = useRef<string | null>(null);
  const picking = Boolean(pickFor);

  const { data: fetchedOverview } = useQuery({
    queryKey: ["backups", hostId],
    queryFn: () => api<BackupOverview>(`/api/hosts/${hostId}/backups`),
    enabled: open,
    staleTime: 60_000,
  });
  const overview = overviewProp ?? fetchedOverview;

  const { data: filesPayload, isLoading: filesLoading } = useQuery({
    queryKey: ["backup-files", hostId],
    queryFn: () => api<{ files: BackupFile[] }>(`/api/hosts/${hostId}/backups/files`),
    enabled: open && picking,
    staleTime: 30_000,
  });

  const guestFiles = useMemo(() => {
    if (!pickFor) return fileProp ? [fileProp] : [];
    return backupsForGuestNewestFirst(filesPayload?.files ?? [], pickFor.vmid, pickFor.kind);
  }, [fileProp, filesPayload?.files, pickFor]);

  const file = useMemo(
    () => guestFiles.find((entry) => entry.volid === pickedVolid) ?? (!picking ? (fileProp ?? null) : null),
    [fileProp, guestFiles, pickedVolid, picking],
  );

  // Preselect the newest backup once; a later refetch must not switch the selection.
  if (open && picking && !pickedVolid && guestFiles.length) setPickedVolid(guestFiles[0].volid);

  const node = nodeChoice ?? (file?.node || overview?.primaryNode || overview?.nodes[0] || "");
  const storage = overview?.diskStorages.includes(storageChoice)
    ? storageChoice
    : (overview?.diskStorages[0] ?? "");

  const target = useMemo(() => {
    const id = Number(vmid);
    if (!id) return null;
    return overview?.guests.find((g) => g.vmid === id) ?? null;
  }, [overview?.guests, vmid]);

  const reservedTarget = isReservedRestoreTarget(Number(vmid), file?.vmid, Boolean(target));
  const kind = target?.kind ?? pickFor?.kind ?? (file?.kind === "vm" ? "vm" : "lxc");
  const kindLabel = t(kind === "vm" ? "backup.kind.vm" : "backup.kind.lxc");
  const running = guestNeedsStopForRestore(target?.status);
  const shutdownRestore = force && running;
  const dateLocale = locale === "en" ? "en-GB" : "de-DE";

  const { logLines, finished, errorMsg } = useBackupTask({
    hostId,
    node: task?.node ?? "",
    upid: task?.upid ?? null,
    open,
    failedFallback: t("backup.restoreFailed"),
  });
  const showProgress = busy || Boolean(task);

  const settle = useEffectEvent((upid: string) => {
    if (settledUpidRef.current === upid) return;
    settledUpidRef.current = upid;
    if (errorMsg) {
      toast.error(errorMsg);
      return;
    }
    toast.success(t("backup.restoreDone"));
    onDone();
  });
  useEffect(() => {
    if (task && (finished || errorMsg)) settle(task.upid);
  }, [task, finished, errorMsg]);

  async function submit() {
    if (!file || reservedTarget) return;
    setBusy(true);
    setTask(null);
    try {
      const started = await api<{ upid?: string; jobId?: string; phase?: string }>(`/api/hosts/${hostId}/backups`, {
        method: "POST",
        body: JSON.stringify({
          action: "restore",
          node,
          volid: file.volid,
          vmid: Number(vmid),
          storage,
          force,
          startAfter,
        }),
      });
      let nextUpid = started.upid;
      if (!nextUpid && started.jobId) {
        for (let attempt = 0; attempt < 80 && !nextUpid; attempt++) {
          await new Promise((resolve) => window.setTimeout(resolve, 1500));
          const job = await api<{ phase?: string; upid?: string; error?: string }>(
            `/api/hosts/${hostId}/backups/restore?job=${encodeURIComponent(started.jobId)}`,
          );
          if (job.phase === "error") throw new Error(job.error || t("backup.restoreFailed"));
          nextUpid = job.upid;
        }
      }
      if (!nextUpid) throw new Error(t("backup.restoreFailed"));
      setTask({ upid: nextUpid, node });
    } catch (e) {
      toast.error(isNetworkFetchError(e) ? t("common.networkFailed") : e instanceof Error ? e.message : t("common.failed"));
    } finally {
      setBusy(false);
    }
  }

  const locked = showProgress && !finished && !errorMsg;
  const nodes = overview?.nodes ?? [];
  const diskStorages = overview?.diskStorages ?? [];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && locked) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className={showProgress ? "max-w-2xl" : undefined}>
        <DialogHeader>
          <DialogTitle>{t("backup.restoreTitle")}</DialogTitle>
          <DialogDescription>
            {showProgress
              ? finished
                ? t("backup.restoreDone")
                : errorMsg
                  ? t("backup.restoreFailed")
                  : task
                    ? t("backup.restoreWorking")
                    : t("backup.restoreShutdownWait")
              : shutdownRestore
                ? t("backup.restoreRunningBody", { kind: kindLabel, id: vmid })
                : t("backup.restoreBody")}
          </DialogDescription>
        </DialogHeader>
        {picking ? null : <p className="break-all text-xs text-muted-foreground">{file?.volid}</p>}
        {showProgress ? (
          <div className="mt-3 grid gap-3">
            {errorMsg ? <p className="text-sm text-danger">{errorMsg}</p> : null}
            <ProxmoxTaskProgress
              lines={logLines}
              running={!finished && !errorMsg}
              fallbackDetail={task ? t("backup.restoreWorking") : t("backup.restoreShutdownWait")}
            />
            <div className="flex items-center justify-end gap-3">
              {locked ? (
                <p className="text-sm text-muted-foreground">{t("guest.taskContinues")}</p>
              ) : (
                <Button variant="outline" onClick={() => onOpenChange(false)}>
                  {t("common.close")}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-3 grid gap-3">
            {picking ? (
              <div className="space-y-2">
                <p className="text-sm font-medium">{t("backup.restorePick")}</p>
                <p className="text-xs text-muted-foreground">{t("backup.restorePickHint")}</p>
                {filesLoading ? (
                  <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
                ) : guestFiles.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("backup.noFiles")}</p>
                ) : (
                  <ul className="max-h-48 space-y-1 overflow-auto rounded-md border border-border p-2">
                    {guestFiles.map((entry, index) => {
                      const parsed = parseBackupVolid(entry.volid);
                      const when = entry.ctime ? new Date(entry.ctime).toLocaleString(dateLocale) : "—";
                      return (
                        <li key={entry.volid}>
                          <label className="flex cursor-pointer items-start gap-2 rounded-md px-1 py-1 text-sm hover:bg-foreground/[0.04]">
                            <input
                              type="radio"
                              className="mt-1"
                              name="restore-backup"
                              checked={pickedVolid === entry.volid}
                              onChange={() => {
                                setPickedVolid(entry.volid);
                                if (entry.node !== file?.node) setNodeChoice(null);
                              }}
                            />
                            <span className="min-w-0">
                              <span className="block truncate font-mono text-xs">
                                {parsed.filename}
                                {index === 0 ? ` · ${t("backup.restoreLatest")}` : ""}
                              </span>
                              <span className="text-xs text-muted-foreground">
                                {when} · {bytesToSize(entry.size)} · {entry.storage}
                              </span>
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : null}
            <div className="space-y-1">
              <Label htmlFor="restore-vmid">{t("create.id")}</Label>
              <Input
                id="restore-vmid"
                aria-invalid={reservedTarget}
                value={vmid}
                readOnly={Boolean(pickFor?.vmid || file?.vmid)}
                onChange={(e) => setVmid(e.target.value)}
              />
              {reservedTarget && <p role="alert" className="text-sm text-destructive">{t("create.vmidReserved")}</p>}
            </div>
            <label className="text-sm">
              {t("backup.node")}
              <select className={SELECT_CLASS} value={node} onChange={(e) => setNodeChoice(e.target.value)}>
                {nodes.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              {t("backup.targetStorage")}
              <select className={SELECT_CLASS} value={storage} onChange={(e) => onStorageChoice(e.target.value)}>
                {diskStorages.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
              {t("backup.force")}
            </label>
            {force ? (
              <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
                {running
                  ? t("backup.restoreRunningBody", { kind: kindLabel, id: vmid })
                  : t("backup.restoreForceHint")}
              </p>
            ) : running ? (
              <p className="text-xs text-muted-foreground">{t("backup.restoreRunningBody", { kind: kindLabel, id: vmid })}</p>
            ) : null}
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={startAfter} onChange={(e) => setStartAfter(e.target.checked)} />
              {t("backup.startAfter")}
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant={force ? "destructive" : "default"}
                onClick={() => void submit()}
                disabled={!file || reservedTarget || !Number(vmid) || !node || !storage || (running && !force)}
              >
                {shutdownRestore
                  ? t("backup.restoreRunningAction", { kind: kindLabel })
                  : t("backup.restoreAction")}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

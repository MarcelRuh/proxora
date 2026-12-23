"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { api } from "@/lib/api";
import { isUpid } from "@/lib/guest-task";
import { useProxmoxTask } from "@/components/tasks/use-proxmox-task";

export type CreateTaskPhase = "create" | "start";

async function nudgeCdBoot(hostId: string, node: string, vmid: number) {
  const path = `/api/hosts/${hostId}/vms/${encodeURIComponent(node)}/${vmid}`;
  await api(path, {
    method: "POST",
    body: JSON.stringify({ action: "nudge-cd-boot", wait: false }),
  });
}

export function useCreateTaskFollow({
  kind,
  hostId,
  node,
  vmid,
  createUpid,
  startAfter,
  open,
  failedFallback,
  nudgeCdBoot: nudgeCdBootEnabled = false,
  onAllDone,
  onFailed,
}: {
  kind: "vm" | "lxc";
  hostId: string;
  node: string;
  vmid: number;
  createUpid: string | null;
  startAfter: boolean;
  open: boolean;
  failedFallback: string;
  /** After start, send Space/Enter so Windows UEFI CD boot does not time out into PXE. */
  nudgeCdBoot?: boolean;
  onAllDone: () => void;
  onFailed: (message: string) => void;
}) {
  const [startTask, setStartTask] = useState<{ createUpid: string; upid: string } | null>(null);
  const startUpid = startTask?.createUpid === createUpid ? startTask.upid : null;
  const phase: CreateTaskPhase = startUpid ? "start" : "create";
  const upid = startUpid ?? createUpid;
  const started = useRef<string | null>(null);
  const settled = useRef<string | null>(null);
  const active = useRef<string | null>(null);
  const finish = useEffectEvent(onAllDone);
  const fail = useEffectEvent(onFailed);

  useEffect(() => {
    active.current = open ? createUpid : null;
    return () => { active.current = null; };
  }, [open, createUpid]);

  const task = useProxmoxTask({
    hostId,
    node,
    upid,
    open,
    failedFallback,
  });

  useEffect(() => {
    if (!open || !createUpid || settled.current === createUpid) return;
    if (task.errorMsg) {
      settled.current = createUpid;
      fail(task.errorMsg);
      return;
    }
    if (!task.finished) return;
    if (phase === "create" && startAfter) {
      if (started.current === createUpid) return;
      started.current = createUpid;
      const path = `/api/hosts/${hostId}/${kind === "lxc" ? "lxc" : "vms"}/${encodeURIComponent(node)}/${vmid}`;
      void api<{ upid?: unknown }>(path, {
        method: "POST",
        body: JSON.stringify({ action: "start", wait: false }),
      })
        .then((res) => {
          if (active.current !== createUpid) return;
          if (isUpid(res.upid)) {
            setStartTask({ createUpid, upid: res.upid });
          } else {
            settled.current = createUpid;
            finish();
          }
        })
        .catch((err: unknown) => {
          if (active.current !== createUpid) return;
          settled.current = createUpid;
          fail(err instanceof Error ? err.message : failedFallback);
        });
      return;
    }
    settled.current = createUpid;
    if (kind === "vm" && nudgeCdBootEnabled) {
      void nudgeCdBoot(hostId, node, vmid);
    }
    finish();
  }, [open, createUpid, task.errorMsg, task.finished, phase, startAfter, hostId, kind, node, vmid, failedFallback, nudgeCdBootEnabled]);

  return { logLines: task.logLines, phase };
}

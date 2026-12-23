"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { normalizeProxmoxTaskLog } from "@/lib/backup";
import { isTaskSettled, taskOutcome, type TaskStatus } from "@/components/tasks/task-outcome";

export type BackupTaskPayload = {
  status: TaskStatus;
  log: Array<{ n: number; t: string }>;
};

export function useBackupTask({
  hostId,
  node,
  upid,
  open,
  failedFallback,
}: {
  hostId: string;
  node: string;
  upid: string | null;
  open: boolean;
  failedFallback: string;
}) {
  // No placeholder data here: a previous task's end state must never count for a new upid.
  const { data: task } = useQuery({
    queryKey: ["backup-task", hostId, node, upid],
    enabled: Boolean(open && upid),
    queryFn: () =>
      api<BackupTaskPayload>(
        `/api/hosts/${hostId}/backups/task?node=${encodeURIComponent(node)}&upid=${encodeURIComponent(upid!)}`,
      ),
    refetchInterval: (query) => (isTaskSettled(query.state.data?.status) ? false : 1200),
    retry: 3,
    retryDelay: 400,
  });

  const { finished, errorMsg } = taskOutcome(upid ? task?.status : undefined, failedFallback);

  return {
    logLines: normalizeProxmoxTaskLog(task?.log).map((l) => l.t),
    finished,
    errorMsg,
    tracking: Boolean(upid) && !finished && !errorMsg,
  };
}

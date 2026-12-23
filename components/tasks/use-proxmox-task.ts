"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { isTaskSettled, taskOutcome, type TaskStatus } from "./task-outcome";
import { normalizeProxmoxTaskLog } from "@/lib/backup";

export type ProxmoxTaskPayload = {
  status: TaskStatus;
  log: Array<{ n: number; t: string }>;
};

export function useProxmoxTask({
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
  const { data: task } = useQuery({
    queryKey: ["proxmox-task", hostId, node, upid],
    enabled: Boolean(open && upid),
    queryFn: () =>
      api<ProxmoxTaskPayload>(
        `/api/hosts/${hostId}/task?node=${encodeURIComponent(node)}&upid=${encodeURIComponent(upid!)}&limit=2000`,
      ),
    refetchInterval: (query) => isTaskSettled(query.state.data?.status) ? false : 1200,
    staleTime: (query) => isTaskSettled(query.state.data?.status) ? Infinity : 0,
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

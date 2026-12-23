import { isFailedTaskExit } from "@/lib/backup-tasks";

export type TaskStatus = { status?: string; exitstatus?: string };

export type TaskOutcome = { finished: boolean; errorMsg: string | null };

/** Whether Proxmox reports an end state; a missing status counts as still running. */
export function isTaskSettled(status: TaskStatus | undefined): boolean {
  return Boolean(status?.status) && status?.status !== "running";
}

export function taskOutcome(status: TaskStatus | undefined, failedFallback: string): TaskOutcome {
  if (!status || !isTaskSettled(status)) return { finished: false, errorMsg: null };
  if (isFailedTaskExit(status)) return { finished: false, errorMsg: status.exitstatus || failedFallback };
  return { finished: true, errorMsg: null };
}

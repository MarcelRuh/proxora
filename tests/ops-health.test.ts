import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupHealth, monitorBackups } from "@/server/services/backup-health";
import { notifyTopic } from "@/server/notifications/dispatch";

vi.mock("@/server/notifications/dispatch", () => ({ notifyTopic: vi.fn() }));
let dir: string;
const mark = (name: string) => writeFile(join(dir, name), "");
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "ops-check-"));
  vi.stubEnv("BACKUP_STATUS_DIR", dir);
  vi.clearAllMocks();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it("distinguishes unmanaged, pending, overdue and failed backups", async () => {
  expect((await backupHealth())?.backup.state).toBe("pending");
  await mark("backup-ok");
  await mark("restore-ok");
  await utimes(join(dir, "backup-ok"), 1, 1);
  expect(await backupHealth()).toMatchObject({ backup: { state: "overdue" }, restore: { state: "ok" } });
  await mark("backup-failed");
  expect((await backupHealth())?.backup).toMatchObject({ state: "failed", lastSuccess: 1000 });
  vi.stubEnv("BACKUP_STATUS_DIR", "");
  expect(await backupHealth()).toBeNull();
});

it("reports an incident and recovery once, with restore independent of backup", async () => {
  await mark("backup-ok");
  await mark("restore-ok");
  await mark("restore-failed");
  await monitorBackups();
  await monitorBackups();
  expect(notifyTopic).toHaveBeenCalledTimes(1);
  expect(notifyTopic).toHaveBeenCalledWith("backup.failed", expect.objectContaining({ level: "error" }));
  await rm(join(dir, "restore-failed"));
  await monitorBackups();
  await monitorBackups();
  expect(notifyTopic).toHaveBeenCalledTimes(2);
  expect(notifyTopic).toHaveBeenLastCalledWith("backup.failed", expect.objectContaining({ level: "info" }));
});

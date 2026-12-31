import { stat } from "node:fs/promises";
import { join } from "node:path";
import { notifyTopic } from "@/server/notifications/dispatch";

const labels = { backup: "Datenbanksicherung", restore: "Wiederherstellungstest" };
type Check = keyof typeof labels;
const alarm = new Set<Check>();

async function timestamp(file: string) {
  try {
    return Math.floor((await stat(file)).mtimeMs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function check(dir: string, key: Check) {
  try {
    const [lastSuccess, failure] = await Promise.all([
      timestamp(join(dir, key + "-ok")), timestamp(join(dir, key + "-failed")),
    ]);
    const late = lastSuccess === null ? process.uptime() > 3600 : Date.now() - lastSuccess >= 30 * 3600_000;
    const state = failure !== null ? "failed" : late ? "overdue" : lastSuccess === null ? "pending" : "ok";
    return { state, lastSuccess } as const;
  } catch {
    return { state: "unknown", lastSuccess: null } as const;
  }
}

export async function backupHealth() {
  const dir = process.env.BACKUP_STATUS_DIR;
  if (!dir) return null;
  const [backup, restore] = await Promise.all([check(dir, "backup"), check(dir, "restore")]);
  return { backup, restore };
}

export async function monitorBackups() {
  const health = await backupHealth();
  if (!health) return;
  for (const key of ["backup", "restore"] as const) {
    const { state } = health[key];
    if (state === "pending") continue;
    const failed = state !== "ok";
    if (failed === alarm.has(key)) continue;
    if (failed) alarm.add(key);
    else alarm.delete(key);
    const reason = { ok: "wieder erfolgreich", unknown: "Status nicht lesbar", failed: "fehlgeschlagen", overdue: "überfällig" }[state];
    notifyTopic("backup.failed", {
      level: failed ? "error" : "info",
      title: `Proxora – ${labels[key]} ${reason}`,
      message: failed ? "Bitte Speicherplatz und Logs von proxora-backup prüfen." : "Die letzte Prüfung war erfolgreich.",
      name: "Proxora",
    });
  }
}

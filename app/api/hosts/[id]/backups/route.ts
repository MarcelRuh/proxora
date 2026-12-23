import { z } from "zod";
import { after } from "next/server";
import { apiRoute } from "@/server/http/api-route";
import { json } from "@/server/http/respond";
import { clientIp } from "@/server/auth/session";
import { writeAuditLog } from "@/server/services/audit-service";
import { AUDIT_ACTIONS } from "@/lib/audit-actions";
import { withHostClient } from "@/server/services/host-service";
import { compactProxmoxBody } from "@/lib/lxc-net";
import { newBackupJobId, normalizeBackupJob, parseBackupVolid } from "@/lib/backup";
import {
  cleanupOrphanBackupFiles,
  listHostBackups,
  runBackupJob,
  upsertBackupJob,
} from "@/server/services/backup-service";
import { enqueueRestoreJob } from "@/server/services/restore-jobs";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { lookupGuestName, lookupGuestStatus, pickGuestName } from "@/server/notifications/guest-name";
import { isReservedRestoreTarget } from "@/lib/next-vmid";
import { notifyTopic } from "@/server/notifications/dispatch";
import { backupPermissionForAction, userHasPermission } from "@/lib/permissions";
import { TASK_TIMEOUT, isUpid, waitUpid } from "@/server/proxmox/task-wait";
import { durationLabel } from "@/lib/duration";
import {
  assertBackupJobAccess,
  assertHostWideBackupAction,
  assertVmidListAccess,
  assertVolidAccess,
  canAccessVmid,
  isGuestScoped,
} from "@/lib/backup-scope";
import type { ProxmoxClient } from "@/server/proxmox/client";
import type { SessionUser } from "@/server/auth/session";

/** Guest-scoped users may only touch jobs that list nothing but their own guests. */
async function assertExistingJobAccess(client: ProxmoxClient, user: SessionUser, hostId: string, jobId: string) {
  if (!isGuestScoped(user)) return;
  const jobs = await client.backup.jobs();
  const raw = (Array.isArray(jobs) ? jobs : []).find((j) => String(j.id) === jobId);
  if (!raw) throw new NotFoundError("Backup-Job nicht gefunden");
  assertBackupJobAccess(user, hostId, normalizeBackupJob(raw));
}

export const maxDuration = 900;

const jobFields = {
  enabled: z.boolean().optional(),
  schedule: z.string().min(1),
  storage: z.string().min(1),
  mode: z.enum(["snapshot", "suspend", "stop"]).optional(),
  compress: z.string().optional(),
  all: z.boolean().optional(),
  vmid: z.string().optional(),
  node: z.string().optional(),
  keepLast: z.number().int().min(0).nullable().optional(),
};

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create-job"), id: z.string().optional(), ...jobFields }),
  z.object({ action: z.literal("update-job"), id: z.string().min(1), ...jobFields }),
  z.object({ action: z.literal("delete-job"), id: z.string().min(1) }),
  z.object({ action: z.literal("run-job"), id: z.string().min(1), node: z.string().optional() }),
  z.object({
    action: z.literal("run"),
    node: z.string().min(1),
    vmid: z.string().min(1),
    storage: z.string().min(1),
    mode: z.enum(["snapshot", "suspend", "stop"]).optional(),
    compress: z.string().optional(),
  }),
  z.object({
    action: z.literal("restore"),
    node: z.string().min(1),
    volid: z.string().min(1),
    vmid: z.number().int().positive(),
    storage: z.string().min(1),
    force: z.boolean().optional(),
    startAfter: z.boolean().optional(),
    attempt: z.number().int().min(1).optional(),
  }),
  z.object({
    action: z.literal("delete-file"),
    node: z.string().min(1),
    volid: z.string().min(1),
  }),
  z.object({
    action: z.literal("cleanup-orphans"),
  }),
]);

export const GET = apiRoute("backup.view", async (_req, session, params) => {
  return json(await listHostBackups(params.id, session.user));
});

export const POST = apiRoute(
  ["backup.run", "backup.restore", "backup.delete", "backup.job.create", "backup.job.update", "backup.job.delete"],
  async (req, session, params) => {
  const body = schema.parse(await req.json());
  if (!userHasPermission(session.user, backupPermissionForAction(body.action), params.id)) {
    throw new ForbiddenError();
  }
  let hostName = "";
  let notifyName: string | undefined;
  let notifyId: string | undefined;
  let notifyNode: string | undefined;
  let result: Record<string, unknown>;
  try {
    if (body.action === "cleanup-orphans") {
      assertHostWideBackupAction(session.user);
      result = await cleanupOrphanBackupFiles(params.id, session.user);
    } else {
    result = await withHostClient(params.id, session.user, async (client, host) => {
    hostName = host.name;
    switch (body.action) {
      case "create-job": {
        assertBackupJobAccess(session.user, params.id, body);
        const id = body.id?.trim() || newBackupJobId();
        await upsertBackupJob(client, { ...body, id, update: false });
        return { id };
      }
      case "update-job":
        await assertExistingJobAccess(client, session.user, params.id, body.id);
        assertBackupJobAccess(session.user, params.id, body);
        await upsertBackupJob(client, { ...body, id: body.id, update: true });
        return { id: body.id };
      case "delete-job":
        await assertExistingJobAccess(client, session.user, params.id, body.id);
        await client.backup.deleteJob(body.id);
        return { id: body.id };
      case "run-job": {
        await assertExistingJobAccess(client, session.user, params.id, body.id);
        const started = await runBackupJob(client, params.id, body.id, body.node);
        notifyName = started.job.all ? "Alle Gäste" : started.job.vmid || started.job.id;
        notifyId = started.job.all ? started.job.id : started.job.vmid || started.job.id;
        notifyNode = started.node;
        return { upid: started.upid, node: started.node };
      }
      case "run": {
        assertVmidListAccess(session.user, params.id, body.vmid);
        const first = Number(body.vmid.split(/[,\s]+/).find(Boolean));
        notifyName = await lookupGuestName(client, body.node, first);
        notifyId = body.vmid;
        notifyNode = body.node;
        const upid = await client.backup.start(
          body.node,
          compactProxmoxBody({
            vmid: body.vmid.replace(/\s+/g, ""),
            storage: body.storage,
            mode: body.mode ?? "snapshot",
            compress: body.compress ?? "zstd",
          }),
        );
        return { upid, node: body.node };
      }
      case "restore": {
        assertVolidAccess(session.user, params.id, body.volid);
        const backup = parseBackupVolid(body.volid);
        if (isGuestScoped(session.user) && !canAccessVmid(session.user, params.id, body.vmid, backup.kind)) {
          throw new NotFoundError("Guest not found");
        }
        const target = await lookupGuestStatus(client, body.node, body.vmid);
        if (isReservedRestoreTarget(body.vmid, backup.vmid, Boolean(target))) {
          throw new ValidationError(`VMID ${body.vmid} ist reserviert und für neue Gäste gesperrt`);
        }
        notifyName = pickGuestName(target) || backup.filename;
        notifyId = String(body.vmid);
        notifyNode = body.node;
        const jobId = enqueueRestoreJob({
          user: session.user,
          hostId: params.id,
          hostName,
          node: body.node,
          volid: body.volid,
          vmid: body.vmid,
          storage: body.storage,
          force: body.force,
          startAfter: body.startAfter,
          name: notifyName,
        });
        return { jobId, phase: "accepted" as const };
      }
      case "delete-file": {
        const parsed = parseBackupVolid(body.volid);
        if (!parsed.storage || !parsed.volume) throw new ValidationError("Ungültiges Backup-Volume");
        assertVolidAccess(session.user, params.id, body.volid);
        await client.storage.deleteContent(body.node, parsed.storage, parsed.volume);
        return { volid: body.volid };
      }
      default:
        throw new ValidationError("Unbekannte Aktion");
    }
    });
    }
  } catch (error) {
    if (body.action === "run" || body.action === "run-job") {
      notifyTopic("backup.failed", {
        level: "error",
        title: "Backup fehlgeschlagen",
        message: `${notifyName ?? params.id} — fehlgeschlagen: ${error instanceof Error ? error.message : "unbekannt"}`,
        hostId: params.id,
        name: notifyName,
        id: notifyId,
        host: hostName,
        node: notifyNode,
      });
    }
    if (body.action === "restore") {
      notifyTopic("backup.restored", {
        level: "error",
        title: "Restore fehlgeschlagen",
        message: `VM/CT ${body.vmid} — fehlgeschlagen: ${error instanceof Error ? error.message : "unbekannt"}`,
        hostId: params.id,
        name: notifyName,
        id: notifyId,
        host: hostName,
        node: notifyNode,
      });
    }
    throw error;
  }

  if (body.action === "restore" && (result.phase === "stopping" || result.phase === "accepted")) {
    await writeAuditLog({
      userId: session.user.id,
      ip: await clientIp(),
      action: AUDIT_ACTIONS.BACKUP_RESTORED,
      target: "volid" in body ? body.volid : params.id,
      hostId: params.id,
      result: "SUCCESS",
      metadata: { action: body.action, ...result },
    });
    return json(result);
  }

  const audit =
    body.action === "create-job"
      ? AUDIT_ACTIONS.BACKUP_JOB_CREATED
      : body.action === "update-job"
        ? AUDIT_ACTIONS.BACKUP_JOB_UPDATED
        : body.action === "delete-job"
          ? AUDIT_ACTIONS.BACKUP_JOB_DELETED
          : body.action === "restore"
            ? AUDIT_ACTIONS.BACKUP_RESTORED
            : body.action === "delete-file" || body.action === "cleanup-orphans"
              ? AUDIT_ACTIONS.BACKUP_FILE_DELETED
              : AUDIT_ACTIONS.BACKUP_STARTED;

  await writeAuditLog({
    userId: session.user.id,
    ip: await clientIp(),
    action: audit,
    target:
      "id" in body
        ? String(body.id ?? ("volid" in body ? body.volid : ""))
        : "volid" in body
          ? body.volid
          : "vmid" in body
            ? String(body.vmid)
            : params.id,
    hostId: params.id,
    result: "SUCCESS",
    metadata: { action: body.action, ...result },
  });
  if (body.action === "run" || body.action === "run-job") {
    const backupUpid = typeof result.upid === "string" ? result.upid : "";
    const backupNode = (typeof result.node === "string" && result.node) || notifyNode || "";
    const backupHost = hostName;
    const backupName = notifyName;
    const backupId = notifyId;
    const backupLabel =
      body.action === "run-job" ? `Job ${"id" in body ? body.id : ""}` : `VM/CT ${"vmid" in body ? body.vmid : ""}`;
    after(async () => {
      const started = Date.now();
      try {
        if (isUpid(backupUpid) && backupNode) {
          await withHostClient(params.id, session.user, async (client) => {
            await waitUpid(client, backupNode, backupUpid, TASK_TIMEOUT.backup);
          });
        }
        notifyTopic("backup.started", {
          level: "success",
          title: "Backup fertig",
          message: `${backupLabel} — fertig in ${durationLabel(Date.now() - started)}`,
          hostId: params.id,
          name: backupName,
          id: backupId,
          host: backupHost,
          node: backupNode,
        });
      } catch (error) {
        notifyTopic("backup.failed", {
          level: "error",
          title: "Backup fehlgeschlagen",
          message: `${backupName ?? params.id} — fehlgeschlagen: ${error instanceof Error ? error.message : "unbekannt"}`,
          hostId: params.id,
          name: backupName,
          id: backupId,
          host: backupHost,
          node: backupNode,
        });
      }
    });
  }
  if (body.action === "restore") {
    const restoreUpid = typeof result.upid === "string" ? result.upid : "";
    const restoreNode = body.node;
    const restoreHost = hostName;
    const restoreName = notifyName;
    const restoreId = notifyId;
    after(async () => {
      const started = Date.now();
      try {
        if (isUpid(restoreUpid)) {
          await withHostClient(params.id, session.user, async (client) => {
            await waitUpid(client, restoreNode, restoreUpid, TASK_TIMEOUT.backup);
          });
        }
        notifyTopic("backup.restored", {
          level: "success",
          title: "Backup eingespielt",
          message: `VM/CT ${body.vmid} ← ${body.volid} — fertig in ${durationLabel(Date.now() - started)}`,
          hostId: params.id,
          name: restoreName,
          id: restoreId,
          host: restoreHost,
          node: restoreNode,
        });
      } catch (error) {
        notifyTopic("backup.restored", {
          level: "error",
          title: "Restore fehlgeschlagen",
          message: `VM/CT ${body.vmid} — fehlgeschlagen: ${error instanceof Error ? error.message : "unbekannt"}`,
          hostId: params.id,
          name: restoreName,
          id: restoreId,
          host: restoreHost,
          node: restoreNode,
        });
      }
    });
  }
  return json(result);
});

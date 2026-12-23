import { z } from "zod";
import { apiRoute } from "@/server/http/api-route";
import { json } from "@/server/http/respond";
import { clientIp } from "@/server/auth/session";
import { writeAuditLog } from "@/server/services/audit-service";
import { AUDIT_ACTIONS } from "@/lib/audit-actions";
import { notifyTopic } from "@/server/notifications/dispatch";
import { pickGuestName } from "@/server/notifications/guest-name";
import { permissionForGuestAction, userHasPermission } from "@/lib/permissions";
import { ForbiddenError, ValidationError } from "@/lib/errors";
import { isResizeDiskKey } from "@/lib/proxmox-disk";
import { assertGuestAccess } from "@/server/auth/session-core";
import { assertGuestIdentityFree } from "@/server/services/guest-ips";
import { withHostClient } from "@/server/services/host-service";
import { waitGuestAction } from "@/server/proxmox/task-wait";
import { guestIsRunning, inventoryNodesForMigrate, lxcMigrateParams, migrateTargetAllowed } from "@/lib/guest-migrate";
import { parseGuestConfigIps } from "@/lib/create-ip";
import { rememberGuestIpCache } from "@/server/services/guest-ip-cache";
import { durationLabel } from "@/lib/duration";
import { notifyGuestTaskFailed } from "@/server/notifications/guest-task-fail";
import { invalidateInventoryCache, loadHostInventory } from "@/server/services/inventory-cache";
import { shutdownThenDeleteGuest, startGuestDelete } from "@/server/services/guest-delete";

export const maxDuration = 800;

const actionSchema = z.object({
  action: z.enum([
    "start",
    "stop",
    "shutdown",
    "reboot",
    "delete",
    "clone",
    "migrate",
    "snapshot",
    "snapshot-delete",
    "snapshot-rollback",
    "config",
    "resize",
  ]),
  confirm: z.boolean().optional(),
  confirmId: z.number().int().positive().optional(),
  newid: z.number().int().positive().optional(),
  hostname: z.string().optional(),
  target: z.string().optional(),
  snapname: z.string().optional(),
  description: z.string().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  disk: z.string().optional(),
  size: z.string().optional(),
  backupVolids: z.array(z.string().min(1)).max(50).optional(),
  wait: z.boolean().optional(),
  phase: z.enum(["shutdown", "stop", "delete"]).optional(),
});

const ACTION_AUDIT: Record<string, string> = {
  start: AUDIT_ACTIONS.LXC_STARTED,
  stop: AUDIT_ACTIONS.LXC_STOPPED,
  shutdown: AUDIT_ACTIONS.LXC_SHUTDOWN,
  reboot: AUDIT_ACTIONS.LXC_REBOOT,
  delete: AUDIT_ACTIONS.LXC_DELETED,
  clone: AUDIT_ACTIONS.LXC_CLONED,
  migrate: AUDIT_ACTIONS.LXC_MIGRATED,
  snapshot: AUDIT_ACTIONS.LXC_SNAPSHOT_CREATED,
  "snapshot-delete": AUDIT_ACTIONS.LXC_SNAPSHOT_DELETED,
  "snapshot-rollback": AUDIT_ACTIONS.LXC_SNAPSHOT_RESTORED,
  config: AUDIT_ACTIONS.LXC_CONFIG_UPDATED,
  resize: AUDIT_ACTIONS.LXC_DISK_RESIZED,
};

export const GET = apiRoute("lxc.view", async (req, session, params) => {
  const vmid = Number(params.vmid);
  assertGuestAccess(session.user, params.id, "lxc", vmid);
  const light = new URL(req.url).searchParams.get("light") === "1";
  const data = await withHostClient(params.id, session.user, async (client) => {
    if (light) {
      const status = await client.lxc.status(params.node, vmid);
      return { status };
    }
    const [status, config, snapshots] = await Promise.all([
      client.lxc.status(params.node, vmid),
      client.lxc.config(params.node, vmid),
      client.lxc.snapshots(params.node, vmid).catch(() => []),
    ]);
    const ips = parseGuestConfigIps(config);
    rememberGuestIpCache(client, "lxc", params.node, vmid, ips);
    return { status, config, snapshots, ips };
  });
  return json(data);
});

export const POST = apiRoute("lxc.view", async (req, session, params) => {
  const body = actionSchema.parse(await req.json());
  const needed = permissionForGuestAction("lxc", body.action);
  const vmid = Number(params.vmid);
  if (!userHasPermission(session.user, needed, params.id, { hostId: params.id, kind: "lxc", vmid })) {
    throw new ForbiddenError();
  }
  if (body.action === "delete" && body.confirm !== true) {
    throw new ValidationError("Confirmation required");
  }
  if (body.action === "delete" && body.confirmId !== vmid) {
    throw new ValidationError("VMID confirmation does not match");
  }
  assertGuestAccess(session.user, params.id, "lxc", vmid);
  let hostName = "";
  let guestName: string | undefined;
  const t0 = Date.now();
  let upid: unknown;
  let taskUpid: unknown;
  let deletePhase: "shutdown" | "stop" | "delete" | undefined;
  try {
    upid = await withHostClient(params.id, session.user, async (client, host) => {
      hostName = host.name;
      const node = params.node;
      if (body.action === "delete") {
        const status = await client.lxc.status(node, vmid).catch(() => null);
        guestName = pickGuestName(status);
      }
      let result: unknown;
      switch (body.action) {
        case "start":
          result = await client.lxc.start(node, vmid);
          break;
        case "stop":
          result = await client.lxc.stop(node, vmid);
          break;
        case "shutdown":
          result = await client.lxc.shutdown(node, vmid);
          break;
        case "reboot":
          result = await client.lxc.reboot(node, vmid);
          break;
        case "delete":
          if (body.wait === false) {
            const started = await startGuestDelete(client, {
              kind: "lxc",
              node,
              vmid,
              backupVolids: body.backupVolids,
              canDeleteBackups: userHasPermission(session.user, "backup.delete", params.id),
              phase: body.phase,
            });
            deletePhase = started.phase;
            result = started.upid;
          } else {
            result = await shutdownThenDeleteGuest(client, {
              kind: "lxc",
              node,
              vmid,
              backupVolids: body.backupVolids,
              canDeleteBackups: userHasPermission(session.user, "backup.delete", params.id),
            });
          }
          break;
        case "clone":
          if (!body.newid) throw new ValidationError("Zum Klonen ist eine neue VMID erforderlich");
          await assertGuestIdentityFree(host, body.newid);
          result = await client.lxc.clone(node, vmid, { newid: body.newid, hostname: body.hostname });
          break;
        case "migrate": {
          const target = body.target?.trim() ?? "";
          if (!target) throw new ValidationError("Ziel-Node fehlt");
          if (target === node) throw new ValidationError("Ziel-Node ist der aktuelle Node");
          const inv = await loadHostInventory(client, params.id);
          if (!migrateTargetAllowed(inventoryNodesForMigrate(inv.nodes), node, target)) {
            throw new ValidationError("Migration braucht ein Cluster mit einem anderen Online-Node");
          }
          const live = await client.lxc.status(node, vmid).catch(() => null);
          result = await client.lxc.migrate(node, vmid, lxcMigrateParams(target, guestIsRunning(String(live?.status ?? ""))));
          break;
        }
        case "snapshot":
          result = await client.lxc.createSnapshot(node, vmid, body.snapname ?? `snap-${Date.now()}`, body.description);
          break;
        case "snapshot-delete":
          result = await client.lxc.deleteSnapshot(node, vmid, body.snapname ?? "");
          break;
        case "snapshot-rollback":
          result = await client.lxc.rollbackSnapshot(node, vmid, body.snapname ?? "");
          break;
        case "config":
          result = await client.lxc.updateConfig(node, vmid, body.config ?? {});
          break;
        case "resize": {
          const disk = body.disk?.trim() ?? "";
          const size = body.size?.trim() ?? "";
          if (!isResizeDiskKey(disk) || !size) throw new ValidationError("Disk und Größe fehlen");
          result = await client.lxc.resize(node, vmid, disk, size);
          break;
        }
        default:
          result = null;
      }
      taskUpid = result;
      if (body.wait !== false) {
        await waitGuestAction(client, node, result, body.action);
      }
      return result;
    });
  } catch (error) {
    notifyGuestTaskFailed({
      kind: "lxc",
      action: body.action,
      vmid,
      name: guestName,
      hostId: params.id,
      hostName,
      node: params.node,
      error,
      upid: taskUpid,
    });
    if (body.action === "delete") {
      notifyTopic("lxc.deleted", {
        level: "error",
        title: "Container löschen fehlgeschlagen",
        message: `LXC ${vmid}${guestName ? ` (${guestName})` : ""} — fehlgeschlagen: ${error instanceof Error ? error.message : "unbekannt"}`,
        hostId: params.id,
        name: guestName,
        id: String(vmid),
        host: hostName,
        node: params.node,
      });
    }
    throw error;
  }
  invalidateInventoryCache(params.id);
  if (!(body.action === "delete" && body.wait === false && deletePhase && deletePhase !== "delete")) {
    await writeAuditLog({
      userId: session.user.id,
      ip: await clientIp(),
      action: ACTION_AUDIT[body.action],
      target: `LXC ${vmid}`,
      hostId: params.id,
      result: "SUCCESS",
      metadata: { upid: typeof upid === "string" ? upid : null },
    });
  }
  if (body.action === "delete" && body.wait !== false) {
    notifyTopic("lxc.deleted", {
      level: "warning",
      title: "Container gelöscht",
      message: `LXC ${vmid}${guestName ? ` (${guestName})` : ""} — fertig in ${durationLabel(Date.now() - t0)}`,
      hostId: params.id,
      name: guestName,
      id: String(vmid),
      host: hostName,
      node: params.node,
    });
  }
  return json({ upid, phase: deletePhase });
});

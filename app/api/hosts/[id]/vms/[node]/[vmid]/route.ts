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
import { durationLabel } from "@/lib/duration";
import { notifyGuestTaskFailed } from "@/server/notifications/guest-task-fail";
import { isQemuAgentEnabled, vmDiskFromAgent } from "@/server/services/guest-disk";
import { rememberGuestIpCache } from "@/server/services/guest-ip-cache";
import { parseAgentNetworkIps, parseGuestConfigIps } from "@/lib/create-ip";
import { invalidateInventoryCache, loadHostInventory } from "@/server/services/inventory-cache";
import { guestIsRunning, inventoryNodesForMigrate, migrateTargetAllowed, qemuMigrateParams } from "@/lib/guest-migrate";
import { shutdownThenDeleteGuest, startGuestDelete } from "@/server/services/guest-delete";
import { scheduleVmCdBootNudge } from "@/server/services/vm-cd-boot-nudge";

export const maxDuration = 800;

const actionSchema = z.object({
  action: z.enum([
    "start",
    "stop",
    "shutdown",
    "reboot",
    "reset",
    "pause",
    "resume",
    "delete",
    "clone",
    "migrate",
    "snapshot",
    "snapshot-delete",
    "snapshot-rollback",
    "config",
    "resize",
    "sendkey",
    "nudge-cd-boot",
  ]),
  confirm: z.boolean().optional(),
  confirmId: z.number().int().positive().optional(),
  newid: z.number().int().positive().optional(),
  name: z.string().optional(),
  target: z.string().optional(),
  snapname: z.string().optional(),
  description: z.string().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  disk: z.string().optional(),
  size: z.string().optional(),
  backupVolids: z.array(z.string().min(1)).max(50).optional(),
  wait: z.boolean().optional(),
  phase: z.enum(["shutdown", "stop", "delete"]).optional(),
  key: z.string().min(1).max(32).optional(),
});

const ACTION_AUDIT: Record<string, string> = {
  start: AUDIT_ACTIONS.VM_STARTED,
  stop: AUDIT_ACTIONS.VM_STOPPED,
  shutdown: AUDIT_ACTIONS.VM_SHUTDOWN,
  reboot: AUDIT_ACTIONS.VM_REBOOT,
  reset: AUDIT_ACTIONS.VM_RESET,
  pause: AUDIT_ACTIONS.VM_PAUSED,
  resume: AUDIT_ACTIONS.VM_RESUMED,
  delete: AUDIT_ACTIONS.VM_DELETED,
  clone: AUDIT_ACTIONS.VM_CLONED,
  migrate: AUDIT_ACTIONS.VM_MIGRATED,
  snapshot: AUDIT_ACTIONS.VM_SNAPSHOT_CREATED,
  "snapshot-delete": AUDIT_ACTIONS.VM_SNAPSHOT_DELETED,
  "snapshot-rollback": AUDIT_ACTIONS.VM_SNAPSHOT_RESTORED,
  config: AUDIT_ACTIONS.VM_CONFIG_UPDATED,
  resize: AUDIT_ACTIONS.VM_DISK_RESIZED,
};

function permissionFor(action: string) {
  return permissionForGuestAction("vm", action);
}

export const GET = apiRoute("vm.view", async (req, session, params) => {
  const vmid = Number(params.vmid);
  assertGuestAccess(session.user, params.id, "vm", vmid);
  const light = new URL(req.url).searchParams.get("light") === "1";
  const data = await withHostClient(params.id, session.user, async (client) => {
    if (light) {
      const status = await client.vms.status(params.node, vmid);
      const running = String(status.status ?? "") === "running";
      const agentDisk = running ? await vmDiskFromAgent(client, params.node, vmid).catch(() => null) : null;
      if (agentDisk) {
        status.disk = agentDisk.used;
        status.maxdisk = agentDisk.total;
      }
      return { status, agentDisk };
    }
    const [status, config, snapshots] = await Promise.all([
      client.vms.status(params.node, vmid),
      client.vms.config(params.node, vmid),
      client.vms.snapshots(params.node, vmid).catch(() => []),
    ]);
    const running = String(status.status ?? "") === "running";
    const agentDisk = running ? await vmDiskFromAgent(client, params.node, vmid).catch(() => null) : null;
    if (agentDisk) {
      status.disk = agentDisk.used;
      status.maxdisk = agentDisk.total;
    }
    const configIps = parseGuestConfigIps(config);
    let ips = configIps;
    if (running && !ips.length) {
      const net = await client.vms.agentNetworkInterfaces(params.node, vmid).catch(() => null);
      ips = parseAgentNetworkIps(net);
    }
    rememberGuestIpCache(client, "vm", params.node, vmid, ips);
    return { status, config, snapshots, agentDisk, agentEnabled: isQemuAgentEnabled(config), ips };
  });
  return json(data);
});

export const POST = apiRoute("vm.view", async (req, session, params) => {
  const body = actionSchema.parse(await req.json());
  const needed = permissionFor(body.action);
  const vmid = Number(params.vmid);
  if (!userHasPermission(session.user, needed, params.id, { hostId: params.id, kind: "vm", vmid })) {
    throw new ForbiddenError();
  }
  if (["delete", "reset"].includes(body.action) && body.confirm !== true) {
    throw new ValidationError("Confirmation required");
  }
  if (body.action === "delete" && body.confirmId !== vmid) {
    throw new ValidationError("VMID confirmation does not match");
  }
  assertGuestAccess(session.user, params.id, "vm", vmid);
  let hostName = "";
  let guestName: string | undefined;
  const t0 = Date.now();
  let upid: unknown;
  let taskUpid: unknown;
  let deletePhase: "shutdown" | "stop" | "delete" | undefined;
  try {
    upid = await withHostClient(params.id, session.user, async (client, host) => {
    hostName = host.name;
    const vm = client.vms;
    const node = params.node;
    if (body.action === "delete") {
      const status = await vm.status(node, vmid).catch(() => null);
      guestName = pickGuestName(status);
    }
    let result: unknown;
    switch (body.action) {
      case "start":
        result = await vm.start(node, vmid);
        break;
      case "sendkey":
        await vm.sendkey(node, vmid, body.key?.trim() || "spc");
        // No UPID — return immediately without task wait.
        return { ok: true };
      case "nudge-cd-boot":
        scheduleVmCdBootNudge(client, node, vmid);
        return { ok: true, scheduled: true };

      case "stop":
        result = await vm.stop(node, vmid);
        break;
      case "shutdown":
        result = await vm.shutdown(node, vmid);
        break;
      case "reboot":
        result = await vm.reboot(node, vmid);
        break;
      case "reset":
        result = await vm.reset(node, vmid);
        break;
      case "pause":
        result = await vm.suspend(node, vmid);
        break;
      case "resume":
        result = await vm.resume(node, vmid);
        break;
      case "delete":
        if (body.wait === false) {
          const started = await startGuestDelete(client, {
            kind: "vm",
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
            kind: "vm",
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
        result = await vm.clone(node, vmid, { newid: body.newid, name: body.name, full: 1 });
        break;
      case "migrate": {
        const target = body.target?.trim() ?? "";
        if (!target) throw new ValidationError("Ziel-Node fehlt");
        if (target === node) throw new ValidationError("Ziel-Node ist der aktuelle Node");
        const inv = await loadHostInventory(client, params.id);
        if (!migrateTargetAllowed(inventoryNodesForMigrate(inv.nodes), node, target)) {
          throw new ValidationError("Migration braucht ein Cluster mit einem anderen Online-Node");
        }
        const live = await vm.status(node, vmid).catch(() => null);
        result = await vm.migrate(node, vmid, qemuMigrateParams(target, guestIsRunning(String(live?.status ?? ""))));
        break;
      }
      case "snapshot":
        result = await vm.createSnapshot(node, vmid, body.snapname ?? `snap-${Date.now()}`, body.description);
        break;
      case "snapshot-delete":
        result = await vm.deleteSnapshot(node, vmid, body.snapname ?? "");
        break;
      case "snapshot-rollback":
        result = await vm.rollbackSnapshot(node, vmid, body.snapname ?? "");
        break;
      case "config":
        result = await vm.updateConfig(node, vmid, body.config ?? {});
        break;
      case "resize": {
        const disk = body.disk?.trim() ?? "";
        const size = body.size?.trim() ?? "";
        if (!isResizeDiskKey(disk) || !size) throw new ValidationError("Disk und Größe fehlen");
        result = await vm.resize(node, vmid, disk, size);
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
      kind: "vm",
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
      notifyTopic("vm.deleted", {
        level: "error",
        title: "VM löschen fehlgeschlagen",
        message: `VM ${vmid}${guestName ? ` (${guestName})` : ""} — fehlgeschlagen: ${error instanceof Error ? error.message : "unbekannt"}`,
        hostId: params.id,
        name: guestName,
        id: String(vmid),
        host: hostName,
        node: params.node,
      });
    }
    throw error;
  }
  if (body.action !== "sendkey" && body.action !== "nudge-cd-boot") invalidateInventoryCache(params.id);
  if (
    body.action !== "sendkey" &&
    body.action !== "nudge-cd-boot" &&
    !(body.action === "delete" && body.wait === false && deletePhase && deletePhase !== "delete")
  ) {
    await writeAuditLog({
      userId: session.user.id,
      ip: await clientIp(),
      action: ACTION_AUDIT[body.action],
      target: `VM ${vmid}`,
      hostId: params.id,
      result: "SUCCESS",
      metadata: { upid: typeof upid === "string" ? upid : null, action: body.action },
    });
  }
  if (body.action === "delete" && body.wait !== false) {
    notifyTopic("vm.deleted", {
      level: "warning",
      title: "VM gelöscht",
      message: `VM ${vmid}${guestName ? ` (${guestName})` : ""} — fertig in ${durationLabel(Date.now() - t0)}`,
      hostId: params.id,
      name: guestName,
      id: String(vmid),
      host: hostName,
      node: params.node,
    });
  }
  return json({ upid, phase: deletePhase });
});

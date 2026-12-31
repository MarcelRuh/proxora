import { parseGuestIpSettings, GUEST_IP_SETTING_KEY, type GuestIpNetwork } from "@/lib/create-ip";
import { cidrContainsIpv4 } from "@/lib/wireguard-conf";
import { mapPool } from "@/lib/async-pool";
import { ipsFromGuest, peekGuestIpCache } from "@/server/services/guest-ip-cache";
import { hostsInGuestIdentityScope, identityConflict } from "@/lib/guest-identity";
import { prisma } from "@/lib/db";
import { AppError, ConflictError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { isReservedVmid, mergeUsedGuestSets, MIN_VMID } from "@/lib/next-vmid";
import type { ProxmoxClient } from "@/server/proxmox/client";
import { clientForHost } from "@/server/services/host-service";
import { loadHostInventory } from "@/server/services/inventory-cache";
import { HostOrigin, type Host } from "@prisma/client";

/** Cap on-demand config reads so opening Create with static IP cannot fan out forever. */
export const GUEST_IP_CONFIG_CONCURRENCY = 2;
export const GUEST_IP_CONFIG_LIMIT = 60;
export const GUEST_IP_HOST_CONCURRENCY = 2;
const GUEST_IP_BUDGET_MS = 8_000;

async function listedGuests(client: ProxmoxClient, hostId: string) {
  const guests = await loadHostInventory(client, hostId);
  return [
    ...guests.vms.map((g) => ({ kind: "vm" as const, ...g })),
    ...guests.containers.map((g) => ({ kind: "lxc" as const, ...g })),
  ];
}

export async function collectUsedVmids(client: ProxmoxClient, hostId: string): Promise<number[]> {
  return listedGuests(client, hostId).then((listed) =>
    listed.map((g) => g.vmid).filter((id) => Number.isInteger(id) && id > 0),
  );
}

export async function collectUsedGuestIps(
  client: ProxmoxClient,
  hostId: string,
  requireComplete = true,
): Promise<{ vmids: number[]; ips: string[]; incomplete?: boolean }> {
  const listed = await listedGuests(client, hostId);
  const vmids = listed.map((g) => g.vmid).filter((id) => Number.isInteger(id) && id > 0);
  const ips = new Set<string>();
  const pending = listed.filter((g) => g.node && g.vmid && !g.template);
  if (pending.length === 0) return { vmids, ips: [] };

  const missing: typeof pending = [];
  for (const g of pending) {
    const cached = peekGuestIpCache(client, g.kind, g.node, g.vmid);
    if (cached) {
      for (const ip of cached) ips.add(ip);
    } else {
      missing.push(g);
    }
  }

  if (!missing.length) return { vmids, ips: [...ips] };

  // A retry can reuse the completed lookups, including late replies. Never
  // schedule another guest after this request's time budget has expired.
  const toFetch = missing.slice(0, GUEST_IP_CONFIG_LIMIT);
  let checked = 0;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => { expired = true; resolve(); }, GUEST_IP_BUDGET_MS);
  });
  const work = mapPool(toFetch, GUEST_IP_CONFIG_CONCURRENCY, async (g) => {
    if (expired) return;
    const found = await ipsFromGuest(client, g.kind, g);
    if (expired || found === null) return;
    checked++;
    for (const ip of found) ips.add(ip);
  });
  try {
    await Promise.race([work, deadline]);
  } finally {
    expired = true;
    clearTimeout(timer);
  }
  if (requireComplete && checked < missing.length) {
    throw new AppError(503, "Gastkonfigurationen noch nicht vollständig geprüft. Bitte erneut versuchen.", "IP_CHECK_INCOMPLETE");
  }
  return { vmids, ips: [...ips], ...(checked < missing.length ? { incomplete: true } : {}) };
}

async function forEachHostInScope<T>(
  target: Host,
  fn: (client: ProxmoxClient, hostId: string, host: Host) => Promise<T>,
  onUnavailable: (host: Host) => T,
): Promise<T[]> {
  const all = await prisma.host.findMany({ orderBy: { name: "asc" } });
  const scopedIds = new Set(
    hostsInGuestIdentityScope(
      { id: target.id, origin: target.origin === HostOrigin.PEER ? "PEER" : "LOCAL" },
      all.map((h) => ({ id: h.id, origin: h.origin === HostOrigin.PEER ? "PEER" : "LOCAL" })),
    ).map((h) => h.id),
  );
  const hosts = all.filter((h) => scopedIds.has(h.id));
  const unavailable = () => new AppError(503, "Gastbelegung des Zielhosts konnte nicht geprüft werden.", "INVENTORY_UNAVAILABLE");
  if (!hosts.some((h) => h.id === target.id)) throw unavailable();
  return mapPool(hosts, GUEST_IP_HOST_CONCURRENCY, async (host) => {
    try {
      const client = await clientForHost(host);
      return await fn(client, host.id, host);
    } catch (error) {
      logger.warn(
        { host: host.name, err: error instanceof Error ? error.message : String(error) },
        "Host unavailable while collecting used guest IDs",
      );
      if (host.id === target.id) {
        if (error instanceof AppError && error.code === "IP_CHECK_INCOMPLETE") throw error;
        throw unavailable();
      }
      return onUnavailable(host);
    }
  });
}

export async function collectUsedVmidsForHost(target: Host): Promise<number[]> {
  const parts = await forEachHostInScope(target, (client, hostId) => collectUsedVmids(client, hostId), () => [] as number[]);
  return mergeUsedGuestSets(parts.map((vmids) => ({ vmids }))).vmids;
}

/** IPv4 address of the Proxmox host itself (from its API URL), so guests never get the host's IP. */
export function hostIpFromUrl(url: string): string | null {
  try {
    const hostname = new URL(url).hostname;
    return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) ? hostname : null;
  } catch {
    return null;
  }
}

/** VMIDs and guest IPs in the create-target scope (local lab or one colleague cluster). */
export async function collectUsedGuestIpsForHost(target: Host) {
  const incomplete = new Set<string>();
  const parts = await forEachHostInScope(
    target,
    async (client, hostId, host) => {
      const used = await collectUsedGuestIps(client, hostId, hostId === target.id);
      if (used.incomplete) incomplete.add(hostId);
      const hostIp = hostIpFromUrl(host.url);
      return hostIp ? { vmids: used.vmids, ips: [...used.ips, hostIp] } : used;
    },
    (host) => {
      incomplete.add(host.id);
      // The API address is known even if the Proxmox client could not be created.
      const hostIp = hostIpFromUrl(host.url);
      return { vmids: [], ips: hostIp ? [hostIp] : [] };
    },
  );
  // Only an explicit per-host subnet list can rule out overlap. Never infer
  // guest networks from a host's management address or send host IDs to clients.
  const ranges: GuestIpNetwork[] = [];
  if (incomplete.size) {
    const row = await prisma.setting.findUnique({ where: { key: GUEST_IP_SETTING_KEY } });
    const { byHost } = parseGuestIpSettings(row?.value);
    for (const id of incomplete) {
      const explicit = byHost[id];
      if (!explicit?.length) {
        ranges.push({ id: "0.0.0.0", prefix: 0, gateway: "" });
        break;
      }
      ranges.push(...explicit);
    }
  }
  return {
    ...mergeUsedGuestSets(parts),
    unchecked: (ip: string, prefix = 32) => ranges.some((net) =>
      cidrContainsIpv4(`${net.id}/${net.prefix}`, ip) || cidrContainsIpv4(`${ip}/${prefix}`, net.id)),
  };
}

export async function assertGuestIdentityFree(host: Host, vmid: number, ip?: string | null) {
  if (isReservedVmid(vmid)) throw new ValidationError(`VMID ${vmid} ist reserviert und für neue Gäste gesperrt`);
  if (!Number.isSafeInteger(vmid) || vmid < MIN_VMID) throw new ValidationError(`VMID muss mindestens ${MIN_VMID} sein`);
  const checked = ip ? await collectUsedGuestIpsForHost(host) : null;
  const used = checked ?? { vmids: await collectUsedVmidsForHost(host) };
  const conflict = identityConflict(used, vmid, ip);
  if (conflict === "vmid") throw new ConflictError(`VMID ${vmid} ist bereits vergeben`);
  if (conflict === "ip") throw new ConflictError(`IPv4 ${ip} ist bereits vergeben`);
  if (ip && checked?.unchecked(ip)) {
    throw new AppError(503, "IP-Prüfung für dieses Netz unvollständig. Bitte erneut versuchen.", "IP_CHECK_INCOMPLETE");
  }
}

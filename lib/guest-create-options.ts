import { nextStaticVmid, type GuestIpNetwork } from "@/lib/create-ip";
import { isAutoVmid } from "@/lib/next-vmid";
import type { StorageOverviewItem } from "@/lib/storage-overview";

export type CreateOptions = {
  nodes: Array<{ node: string }>;
  nextid: number | null;
  storage: StorageOverviewItem[];
  isos: Array<{ volid?: string }>;
  templates: Array<{ volid?: string }>;
  bridges: Array<{ iface?: string; type?: string }>;
  networks?: GuestIpNetwork[];
  usedIps?: string[];
  uncheckedNetworks?: string[];
  usedVmids?: number[];
};

/** Keep cached create-options only when the host id in queryKey[1] still matches. */
export function sameHostPlaceholder<T>(
  hostId: string,
  previous: T | undefined,
  previousQuery: { queryKey: readonly unknown[] } | undefined,
): T | undefined {
  return previousQuery?.queryKey[1] === hostId ? previous : undefined;
}

export function createOptionsPath(
  hostId: string,
  extras?: { node?: string; media?: boolean | "only"; ips?: boolean },
): string {
  const q = new URLSearchParams();
  if (extras?.node) q.set("node", extras.node);
  if (extras?.media) q.set("media", extras.media === "only" ? "only" : "1");
  if (extras?.ips) q.set("ips", "1");
  const qs = q.toString();
  return `/api/hosts/${hostId}/options${qs ? `?${qs}` : ""}`;
}

export function mergeCreateOptions(
  shell: CreateOptions | undefined,
  media?: Pick<CreateOptions, "isos" | "templates">,
  identity?: Pick<CreateOptions, "usedIps" | "usedVmids" | "nextid">,
  networkId?: string,
): CreateOptions | undefined {
  if (!shell) return undefined;
  const nextid = networkId && identity?.usedVmids && identity.usedIps
    ? nextStaticVmid(identity.usedVmids, identity.usedIps, networkId, shell.networks)
    : identity ? identity.nextid : shell.nextid;
  return {
    ...shell,
    isos: media?.isos ?? shell.isos,
    templates: media?.templates ?? shell.templates,
    usedIps: identity?.usedIps ?? shell.usedIps ?? [],
    usedVmids: identity?.usedVmids ?? shell.usedVmids,
    nextid,
  };
}

/** Keep a user-edited VMID; follow server suggestions while the field is still auto-filled. */
export function nextAutoVmid(current: number, suggested: number, lastAuto: number): number {
  if (current > 0 && current !== lastAuto) return current;
  return isAutoVmid(suggested) ? suggested : 0;
}

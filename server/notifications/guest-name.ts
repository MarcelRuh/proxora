export function pickGuestName(record: Record<string, unknown> | null | undefined): string | undefined {
  if (!record) return undefined;
  const name = String(record.name ?? record.hostname ?? "").trim();
  return name || undefined;
}

type GuestLookupClient = {
  vms: { status: (node: string, vmid: number) => Promise<Record<string, unknown>> };
  lxc: { status: (node: string, vmid: number) => Promise<Record<string, unknown>> };
};

export async function lookupGuestStatus(client: GuestLookupClient, node: string, vmid: number) {
  if (!Number.isFinite(vmid) || vmid <= 0 || !node) return null;
  const qemu = await client.vms.status(node, vmid).catch(() => null);
  return qemu ?? client.lxc.status(node, vmid).catch(() => null);
}

export async function lookupGuestName(
  client: GuestLookupClient,
  node: string,
  vmid: number,
): Promise<string | undefined> {
  return pickGuestName(await lookupGuestStatus(client, node, vmid));
}

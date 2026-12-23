export const MIN_VMID = 100;
export const MAX_AUTO_VMID = 253;

/** Reserved for new guests only. Existing guests keep their IDs. */
export function isReservedVmid(id: number): boolean {
  return id === 254 || id === 255;
}

/** A restore may retain a legacy ID, but must not assign it to a new target. */
export function isReservedRestoreTarget(id: number, originalId: number | null | undefined, targetExists: boolean): boolean {
  return isReservedVmid(id) && id !== originalId && !targetExists;
}

export function isValidNewVmid(id: number): boolean {
  return Number.isSafeInteger(id) && id >= MIN_VMID && !isReservedVmid(id);
}

export function mergeUsedGuestSets(
  parts: Array<{ vmids?: Iterable<number>; ips?: Iterable<string> }>,
): { vmids: number[]; ips: string[] } {
  const vmids = new Set<number>();
  const ips = new Set<string>();
  for (const part of parts) {
    for (const id of part.vmids ?? []) {
      if (Number.isInteger(id) && id > 0) vmids.add(id);
    }
    for (const ip of part.ips ?? []) {
      if (ip) ips.add(ip);
    }
  }
  return { vmids: [...vmids], ips: [...ips] };
}

export function isAutoVmid(id: number): boolean {
  return isValidNewVmid(id) && id <= MAX_AUTO_VMID;
}

/** Start at the same upper bound even when larger IDs already exist. Never wrap on exhaustion. */
export function nextDescendingVmid(
  used: Iterable<number>,
  skip?: (id: number) => boolean,
): number | null {
  const taken = new Set(used);
  for (let id = MAX_AUTO_VMID; id >= MIN_VMID; id -= 1) {
    if (!taken.has(id) && !isReservedVmid(id) && !skip?.(id)) return id;
  }
  return null;
}

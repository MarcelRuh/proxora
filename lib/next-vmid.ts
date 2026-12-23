export const MIN_VMID = 100;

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

/**
 * Next free VMID above the highest used ID (all hosts in scope), like "max + 1".
 * `skip` blocks IDs that are free as VMID but unusable otherwise (e.g. implied IP taken).
 * Starts at `min` when nothing is used yet.
 */
export function nextVmidAboveHighest(
  used: Iterable<number>,
  min = MIN_VMID,
  skip?: (id: number) => boolean,
): number {
  let id = min;
  for (const value of used) {
    const current = Number(value);
    if (Number.isSafeInteger(current) && current >= id) id = current + 1;
  }
  while (isReservedVmid(id) || skip?.(id)) id += 1;
  return id;
}

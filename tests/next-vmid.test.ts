import { describe, expect, it } from "vitest";
import { isReservedRestoreTarget, isReservedVmid, isValidNewVmid, mergeUsedGuestSets, nextVmidAboveHighest } from "@/lib/next-vmid";

describe("isReservedRestoreTarget", () => {
  it.each([254, 255])("allows restoring %i only as the original ID or an existing target", (id) => {
    expect(isReservedRestoreTarget(id, null, false)).toBe(true);
    expect(isReservedRestoreTarget(id, 252, false)).toBe(true);
    expect(isReservedRestoreTarget(id, id, false)).toBe(false);
    expect(isReservedRestoreTarget(id, null, true)).toBe(false);
    expect(isReservedRestoreTarget(256, id, false)).toBe(false);
  });
});

describe("nextVmidAboveHighest", () => {
  it("picks the next ID above the highest used, ignoring gaps below", () => {
    expect(nextVmidAboveHighest([243, 244])).toBe(245);
    expect(nextVmidAboveHighest([243, 244, 245, 246, 247, 248, 249, 250, 251])).toBe(252);
    expect(nextVmidAboveHighest([100, 105, 251])).toBe(252);
  });

  it("starts at 100 when nothing is used", () => {
    expect(nextVmidAboveHighest([])).toBe(100);
  });

  it("ignores IDs below the minimum", () => {
    expect(nextVmidAboveHighest([5, 42])).toBe(100);
  });

  it("skips IDs whose implied IP is already used", () => {
    expect(nextVmidAboveHighest([250, 251], 100, (id) => id === 252 || id === 253)).toBe(256);
    expect(nextVmidAboveHighest([253], 100, (id) => id === 256)).toBe(257);
  });

  it.each([254, 255])("skips reserved ID %i even as a cluster fallback", (reserved) => {
    expect(isReservedVmid(reserved)).toBe(true);
    expect(isValidNewVmid(reserved)).toBe(false);
    expect(nextVmidAboveHighest([], reserved)).toBe(256);
    expect(nextVmidAboveHighest([reserved - 1])).toBe(256);
    expect(nextVmidAboveHighest([reserved])).toBe(256);
  });

  it("keeps adjacent and larger IDs available", () => {
    expect(nextVmidAboveHighest([252])).toBe(253);
    expect(nextVmidAboveHighest([256])).toBe(257);
    for (const id of [100, 253, 256, 1254, 1255]) expect(isValidNewVmid(id)).toBe(true);
    for (const id of [-1, 0, 99, 100.5, Infinity, NaN]) expect(isValidNewVmid(id)).toBe(false);
  });

  it("uses the union of IDs from multiple hosts", () => {
    const used = mergeUsedGuestSets([{ vmids: [243, 245] }, { vmids: [244, 249] }]);
    expect(nextVmidAboveHighest(used.vmids)).toBe(250);
  });
});

import { describe, expect, it } from "vitest";
import { isReservedRestoreTarget, isReservedVmid, isValidNewVmid, mergeUsedGuestSets, nextDescendingVmid } from "@/lib/next-vmid";

/** Inclusive ID range, e.g. ids(100, 253) for the whole automatic range. */
const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("isReservedRestoreTarget", () => {
  it.each([254, 255])("allows restoring %i only as the original ID or an existing target", (id) => {
    expect(isReservedRestoreTarget(id, null, false)).toBe(true);
    expect(isReservedRestoreTarget(id, 252, false)).toBe(true);
    expect(isReservedRestoreTarget(id, id, false)).toBe(false);
    expect(isReservedRestoreTarget(id, null, true)).toBe(false);
    expect(isReservedRestoreTarget(256, id, false)).toBe(false);
  });
});

describe("isValidNewVmid", () => {
  it.each([254, 255])("blocks reserved ID %i for manual input", (reserved) => {
    expect(isReservedVmid(reserved)).toBe(true);
    expect(isValidNewVmid(reserved)).toBe(false);
  });

  it("keeps adjacent and larger IDs available for manual input", () => {
    for (const id of [100, 253, 256, 1254, 1255]) expect(isValidNewVmid(id)).toBe(true);
    for (const id of [-1, 0, 99, 100.5, Infinity, NaN]) expect(isValidNewVmid(id)).toBe(false);
  });
});

describe("nextDescendingVmid", () => {
  it("starts at 253 when nothing is used", () => {
    expect(nextDescendingVmid([])).toBe(253);
  });

  it("counts down from 253", () => {
    expect(nextDescendingVmid([253])).toBe(252);
    expect(nextDescendingVmid([251, 252, 253])).toBe(250);
  });

  it("picks the highest gap, regardless of input order", () => {
    expect(nextDescendingVmid([243, 244])).toBe(253);
    expect(nextDescendingVmid([253, 251, 250])).toBe(252);
    expect(nextDescendingVmid([100, 252, 249, 253, 251])).toBe(250);
  });

  it.each([254, 255, 256, 1254])("is not affected by the high ID %i", (high) => {
    expect(nextDescendingVmid([high])).toBe(253);
    expect(nextDescendingVmid([252, 253, high])).toBe(251);
  });

  it("ignores IDs below the minimum", () => {
    expect(nextDescendingVmid([5, 42, 99])).toBe(253);
  });

  it("skips IDs whose implied IP is already used", () => {
    expect(nextDescendingVmid([], (id) => id === 253)).toBe(252);
    expect(nextDescendingVmid([251], (id) => id === 252 || id === 253)).toBe(250);
  });

  it("offers 100 as the last possible ID", () => {
    expect(nextDescendingVmid(ids(101, 253))).toBe(100);
    expect(nextDescendingVmid([], (id) => id > 100)).toBe(100);
  });

  it("returns null when exhausted instead of leaving 100-253", () => {
    expect(nextDescendingVmid(ids(100, 253))).toBeNull();
    expect(nextDescendingVmid([], () => true)).toBeNull();
    expect(nextDescendingVmid(ids(177, 253), (id) => id < 177)).toBeNull();
  });

  it("uses the union of IDs from multiple hosts", () => {
    const used = mergeUsedGuestSets([{ vmids: [253, 251] }, { vmids: [252, 249, 256] }]);
    expect(nextDescendingVmid(used.vmids)).toBe(250);
  });

  it("accepts any iterable, including one that can be read only once", () => {
    expect(nextDescendingVmid(new Set([252, 253]))).toBe(251);
    expect(nextDescendingVmid([251, 252, 253].values())).toBe(250);
  });
});

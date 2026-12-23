import { describe, expect, it } from "vitest";
import { hostAllowsCreate } from "@/components/guests/host-select";
import {
  createOptionsPath,
  mergeCreateOptions,
  nextAutoVmid,
  sameHostPlaceholder,
  type CreateOptions,
} from "@/lib/guest-create-options";
import type { PublicHost } from "@/lib/types";

function peer(permissions: string[] | null): PublicHost {
  return {
    id: "h1",
    name: "shared",
    url: "https://pve.example",
    authType: "API_TOKEN",
    username: "root@pam",
    tokenId: null,
    allowInsecureTls: false,
    connectionState: "ONLINE",
    lastSeenAt: null,
    lastError: null,
    proxmoxVersion: null,
    clusterName: null,
    isClusterMember: false,
    notes: null,
    origin: "PEER",
    shareLevel: "create",
    sharePermissions: permissions,
  };
}

const shell: CreateOptions = {
  nodes: [{ node: "pve" }],
  nextid: 101,
  storage: [],
  isos: [{ volid: "local:iso/a.iso" }],
  templates: [{ volid: "local:vztmpl/old.tar.zst" }],
  bridges: [{ iface: "vmbr0" }],
  usedIps: [],
  usedVmids: [100],
};

describe("create options merge", () => {
  it("drops placeholder data from another host", () => {
    expect(sameHostPlaceholder("b", shell, { queryKey: ["options", "a", ""] })).toBeUndefined();
    expect(sameHostPlaceholder("a", shell, { queryKey: ["options", "a", "pve"] })).toBe(shell);
  });

  it("prefers IP-aware nextid and media catalogs", () => {
    const merged = mergeCreateOptions(
      shell,
      { isos: [{ volid: "local:iso/b.iso" }], templates: [{ volid: "local:vztmpl/new.tar.zst" }] },
      { usedIps: ["192.168.178.101"], usedVmids: [100, 101], nextid: 102 },
    );
    expect(merged?.nextid).toBe(102);
    expect(merged?.usedIps).toEqual(["192.168.178.101"]);
    expect(merged?.usedVmids).toEqual([100, 101]);
    expect(merged?.templates[0]?.volid).toBe("local:vztmpl/new.tar.zst");
  });

  it("updates the suggestion from the selected network without another lookup", () => {
    const identity = { usedIps: ["192.168.178.253"], usedVmids: [252], nextid: 251 };
    expect(mergeCreateOptions(shell, undefined, identity, "192.168.178.0")?.nextid).toBe(251);
    expect(mergeCreateOptions(shell, undefined, identity, "192.168.1.0")?.nextid).toBe(253);
    expect(mergeCreateOptions(shell, undefined, undefined, "192.168.1.0")?.nextid).toBe(101);
    expect(nextAutoVmid(250, 251, 253)).toBe(250);
  });

  it("keeps an explicit null from identity instead of the shell suggestion", () => {
    const exhausted = { usedIps: undefined, usedVmids: undefined, nextid: null };
    expect(mergeCreateOptions(shell, undefined, exhausted)?.nextid).toBeNull();
    expect(mergeCreateOptions(shell, undefined, exhausted, "192.168.1.0")?.nextid).toBeNull();
    expect(mergeCreateOptions(shell, undefined, undefined)?.nextid).toBe(101);
  });

  it("reports an exhausted network without blocking the others", () => {
    const usedIps = Array.from({ length: 154 }, (_, i) => `192.168.178.${100 + i}`); // .100-.253
    const identity = { usedIps, usedVmids: [], nextid: null };
    expect(mergeCreateOptions(shell, undefined, identity, "192.168.178.0")?.nextid).toBeNull();
    expect(mergeCreateOptions(shell, undefined, identity, "192.168.1.0")?.nextid).toBe(253);
  });

  it("keeps the auto VMID in sync, but not a manual edit", () => {
    expect(nextAutoVmid(0, 253, 0)).toBe(253);
    expect(nextAutoVmid(253, 252, 253)).toBe(252);
    expect(nextAutoVmid(200, 252, 253)).toBe(200);
    expect(nextAutoVmid(256, 252, 253)).toBe(256);
  });

  it("rejects out-of-range suggestions from an older server without limiting manual input", () => {
    for (const id of [99, 254, 255, 256, 1254]) {
      expect(nextAutoVmid(0, id, 0)).toBe(0);
      expect(nextAutoVmid(253, id, 253)).toBe(0);
    }
    expect(nextAutoVmid(256, 253, 0)).toBe(256);
  });

  it("clears a stale auto VMID when nothing is left, but keeps a manual edit", () => {
    expect(nextAutoVmid(253, 0, 253)).toBe(0);
    expect(nextAutoVmid(0, 0, 0)).toBe(0);
    expect(nextAutoVmid(200, 0, 253)).toBe(200);
    expect(nextAutoVmid(256, 0, 0)).toBe(256);
    expect(nextAutoVmid(0, 120, 0)).toBe(120);
  });

  it("requests only the shared media catalog without a node", () => {
    expect(createOptionsPath("h1", { media: "only" })).toBe("/api/hosts/h1/options?media=only");
  });

  it("puts node and media on the options path", () => {
    expect(createOptionsPath("h1", { node: "pve2", media: true })).toBe(
      "/api/hosts/h1/options?node=pve2&media=1",
    );
  });
});

describe("hostAllowsCreate", () => {
  it("hides a peer that can only create LXC from VM create", () => {
    const lxcOnly = peer(["hosts.view", "lxc.create"]);
    expect(hostAllowsCreate(lxcOnly, "lxc")).toBe(true);
    expect(hostAllowsCreate(lxcOnly, "vm")).toBe(false);
    expect(hostAllowsCreate(peer(["hosts.view", "vm.create"]), "lxc")).toBe(false);
  });

  it("always allows local hosts", () => {
    expect(hostAllowsCreate({ ...peer(null), origin: "LOCAL" }, "vm")).toBe(true);
  });
});

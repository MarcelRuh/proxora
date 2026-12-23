import { describe, expect, it, vi, beforeEach } from "vitest";
import { hostsInGuestIdentityScope, identityConflict } from "@/lib/guest-identity";
import { mergeUsedGuestSets } from "@/lib/next-vmid";
import { assertGuestIdentityFree, collectUsedGuestIps, hostIpFromUrl } from "@/server/services/guest-ips";
import { clearGuestIpCache, rememberGuestIpCache } from "@/server/services/guest-ip-cache";
import { clearInventoryCache } from "@/server/services/inventory-cache";
import type { ProxmoxClient } from "@/server/proxmox/client";
import type { GuestListItem } from "@/server/proxmox/types";

describe("mergeUsedGuestSets", () => {
  it("unions VMIDs and IPs from every host", () => {
    const merged = mergeUsedGuestSets([
      { vmids: [246, 247, 248, 249], ips: ["192.168.178.246"] },
      { vmids: [243, 244, 245], ips: ["192.168.178.243"] },
    ]);
    expect(merged.vmids.sort((a, b) => a - b)).toEqual([243, 244, 245, 246, 247, 248, 249]);
    expect(merged.ips.sort()).toEqual(["192.168.178.243", "192.168.178.246"]);
  });

  it("ignores empty or unreachable hosts", () => {
    const merged = mergeUsedGuestSets([{ vmids: [100] }, { vmids: [], ips: [] }]);
    expect(merged.vmids).toEqual([100]);
    expect(merged.ips).toEqual([]);
  });
});

describe("new guest identity", () => {
  it.each([254, 255])("rejects reserved VMID %i before inventory access", async (vmid) => {
    const host = {} as Parameters<typeof assertGuestIdentityFree>[0];
    for (const ip of [undefined, "10.0.0.23"]) {
      await expect(assertGuestIdentityFree(host, vmid, ip)).rejects.toMatchObject({
        status: 400, message: expect.stringContaining("reserviert"),
      });
    }
  });
});

describe("identityConflict", () => {
  it("detects a taken VMID without loading configs", () => {
    expect(identityConflict({ vmids: [100, 101] }, 101)).toBe("vmid");
    expect(identityConflict({ vmids: [100] }, 242)).toBeNull();
  });

  it("detects a taken IP only when one is provided", () => {
    expect(identityConflict({ vmids: [100], ips: ["192.168.178.101"] }, 101, "192.168.178.101")).toBe("ip");
    expect(identityConflict({ vmids: [100], ips: ["192.168.178.101"] }, 101)).toBeNull();
  });
});

describe("hostsInGuestIdentityScope", () => {
  const localA = { id: "a", origin: "LOCAL" as const };
  const localB = { id: "b", origin: "LOCAL" as const };
  const peer = { id: "p", origin: "PEER" as const };
  const all = [localA, localB, peer];

  it("uses every local host when creating on a local node", () => {
    expect(hostsInGuestIdentityScope(localA, all).map((h) => h.id)).toEqual(["a", "b"]);
  });

  it("uses only that colleague cluster when creating on a peer host", () => {
    expect(hostsInGuestIdentityScope(peer, all).map((h) => h.id)).toEqual(["p"]);
  });
});

function listedGuest(vmid: number): GuestListItem {
  return {
    name: `vm-${vmid}`,
    node: "pve",
    status: "running",
    cpu: 0,
    cpus: 1,
    mem: 0,
    maxmem: 1,
    disk: 0,
    maxdisk: 1,
    uptime: 1,
    template: false,
    vmid,
  };
}

describe("collectUsedGuestIps cache", () => {
  beforeEach(() => {
    clearGuestIpCache();
    clearInventoryCache();
  });

  it("reuses cached IPs instead of loading every guest config", async () => {
    const config = vi.fn();
    const client = {
      http: { baseUrl: "https://pve.test" },
      listInventory: async () => ({ nodes: [], vms: [listedGuest(100)], containers: [], storage: [] }),
      vms: { config },
      lxc: { config },
    } as unknown as ProxmoxClient;
    rememberGuestIpCache(client, "vm", "pve", 100, ["10.0.0.8"]);
    const used = await collectUsedGuestIps(client, "h1");
    expect(used.vmids).toEqual([100]);
    expect(used.ips).toEqual(["10.0.0.8"]);
    expect(config).not.toHaveBeenCalled();
  });

  it("checks DHCP leases of running containers before caching an empty result", async () => {
    const interfaces = vi.fn(async () => [{ name: "eth0", inet: "10.0.0.253/24" }]);
    const client = {
      http: { baseUrl: "https://pve.test" },
      listInventory: async () => ({ vms: [], containers: [listedGuest(105)] }),
      lxc: { config: async () => ({ net0: "name=eth0,ip=dhcp" }), interfaces },
    } as unknown as ProxmoxClient;
    expect((await collectUsedGuestIps(client, "h1")).ips).toEqual(["10.0.0.253"]);
    expect((await collectUsedGuestIps(client, "h1")).ips).toEqual(["10.0.0.253"]);
    expect(interfaces).toHaveBeenCalledTimes(1);
  });

  it("checks a running VM agent for DHCP and preserves configured IPs", async () => {
    const client = {
      http: { baseUrl: "https://pve.test" },
      listInventory: async () => ({ vms: [listedGuest(105)], containers: [] }),
      vms: {
        config: async () => ({ agent: "enabled=1", ipconfig0: "ip=dhcp", ipconfig1: "ip=10.0.1.105/24" }),
        agentNetworkInterfaces: async () => ({
          result: [{ name: "ens18", "ip-addresses": [{ "ip-address": "10.0.0.252", "ip-address-type": "ipv4" }] }],
        }),
      },
    } as unknown as ProxmoxClient;
    expect((await collectUsedGuestIps(client, "h1")).ips.sort()).toEqual(["10.0.0.252", "10.0.1.105"]);
  });

  it("loads config only for cache misses", async () => {
    const config = vi.fn(async () => ({ ipconfig0: "ip=10.0.0.9/24,gw=10.0.0.1" }));
    const client = {
      http: { baseUrl: "https://pve.test" },
      listInventory: async () => ({ nodes: [], vms: [listedGuest(100), listedGuest(101)], containers: [], storage: [] }),
      vms: { config },
      lxc: { config: vi.fn() },
    } as unknown as ProxmoxClient;
    rememberGuestIpCache(client, "vm", "pve", 100, ["10.0.0.8"]);
    const used = await collectUsedGuestIps(client, "h1");
    expect(used.ips.sort()).toEqual(["10.0.0.8", "10.0.0.9"]);
    expect(config).toHaveBeenCalledTimes(1);
    expect(config).toHaveBeenCalledWith("pve", 101);
  });
});

describe("hostIpFromUrl", () => {
  it("returns the IPv4 of a Proxmox API URL", () => {
    expect(hostIpFromUrl("https://192.168.178.253:8006")).toBe("192.168.178.253");
  });

  it("ignores hostnames and federation URLs", () => {
    expect(hostIpFromUrl("https://pve.local:8006")).toBeNull();
    expect(hostIpFromUrl("federation://peer/host")).toBeNull();
    expect(hostIpFromUrl("not a url")).toBeNull();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Host } from "@prisma/client";
import { assertGuestIdentityFree, collectUsedGuestIpsForHost, collectUsedVmidsForHost } from "@/server/services/guest-ips";
import { clearGuestIpCache } from "@/server/services/guest-ip-cache";
import { loadCreateIdentity } from "@/server/services/create-options";
import { clearInventoryCache } from "@/server/services/inventory-cache";

const { findMany, clientForHost, settings } = vi.hoisted(() => ({ settings: vi.fn(), findMany: vi.fn(), clientForHost: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { setting: { findUnique: settings }, host: { findMany } } }));
vi.mock("@/server/services/host-service", () => ({ clientForHost }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }));

const target = { id: "a", url: "https://10.0.0.1:8006", origin: "LOCAL" } as Host;
const offline = { ...target, id: "b", url: "https://10.0.0.253:8006" };
const peer = { ...target, id: "c", url: "https://10.0.0.252:8006", origin: "PEER" };

describe("identity checks across hosts", () => {
  beforeEach(() => {
    clearInventoryCache();
    clearGuestIpCache();
    settings.mockResolvedValue(null);
    findMany.mockResolvedValue([target, offline, peer]);
    clientForHost.mockImplementation(async (host: Host) => {
      if (host.id === offline.id) throw new Error("offline");
      return { http: { baseUrl: host.url }, listInventory: async () => ({ vms: [], containers: [] }) };
    });
  });

  it("reserves known local IPs even if a client cannot be constructed", async () => {
    const used = await collectUsedGuestIpsForHost(target);
    expect(used.ips.sort()).toEqual(["10.0.0.1", "10.0.0.253"]);
    await expect(assertGuestIdentityFree(target, 140, "10.0.0.253")).rejects.toMatchObject({ status: 409 });
  });

  const network = { id: "10.0.0.0", prefix: 24, gateway: "10.0.0.1" };
  it.each([60, 61, 120, 121])("never offers or accepts an unchecked IP on another host with %i guests", async (count) => {
    const other = { ...offline, url: "https://10.0.0.2:8006" };
    findMany.mockResolvedValue([target, other]);
    const vms = Array.from({ length: count }, (_, i) => ({ node: "pve", vmid: i + 100 }));
    clientForHost.mockImplementation(async (host: Host) => ({
      http: { baseUrl: host.url },
      listInventory: async () => ({ vms: host.id === other.id ? vms : [], containers: [] }),
      vms: { config: async (_: string, id: number) => ({ ipconfig0: `ip=10.0.0.${id === count + 99 ? 253 : id}/24` }) },
    }));
    const first = await loadCreateIdentity(target, [network], true);
    expect(first.nextid).toBe(count > 60 ? null : 252);
    await expect(assertGuestIdentityFree(target, 253, "10.0.0.253")).rejects.toMatchObject({ status: count > 120 ? 503 : 409 });
    expect((await loadCreateIdentity(target, [network], true)).nextid).toBe(252);
  });

  it("blocks uncertain networks only, leaving DHCP and explicitly separate subnets usable", async () => {
    const other = { ...network, id: "10.0.1.0", gateway: "10.0.1.1" };
    settings.mockResolvedValue({ value: { byHost: { b: [network] } } });
    const check = await loadCreateIdentity(target, [network, other], true);
    expect(check).toMatchObject({ nextid: null, uncheckedNetworks: [network.id] });
    await expect(assertGuestIdentityFree(target, 141, "10.0.0.141")).rejects.toMatchObject({ status: 503 });
    await expect(assertGuestIdentityFree(target, 141, "10.0.1.141")).resolves.toBeUndefined();
    await expect(assertGuestIdentityFree(target, 141)).resolves.toBeUndefined();
  });

  it("checks the rest of a large inventory on retry before accepting a static IP", async () => {
    findMany.mockResolvedValue([target]);
    const vms = Array.from({ length: 61 }, (_, i) => ({ node: "pve", vmid: i + 100 }));
    const config = vi.fn(async (_node: string, id: number) => ({ ipconfig0: `ip=10.0.0.${id}/24` }));
    clientForHost.mockResolvedValue({ http: { baseUrl: "https://large.test" }, listInventory: async () => ({ vms, containers: [] }), vms: { config } });
    await expect(assertGuestIdentityFree(target, 220, "10.0.0.160")).rejects.toMatchObject({ status: 503 });
    expect(config).toHaveBeenCalledTimes(60);
    await expect(assertGuestIdentityFree(target, 220, "10.0.0.160")).rejects.toMatchObject({ status: 409 });
    expect(config).toHaveBeenCalledTimes(61);
  });

  it("does not accept an unchecked address when a target config is missing", async () => {
    findMany.mockResolvedValue([target]);
    const vms = [{ node: "pve", vmid: 101 }];
    clientForHost.mockResolvedValue({
      http: { baseUrl: "https://missing.test" }, listInventory: async () => ({ vms, containers: [] }),
      vms: { config: async () => { throw new Error("offline"); } },
    });
    await expect(assertGuestIdentityFree(target, 220, "10.0.0.160")).rejects.toMatchObject({ status: 503 });
    await expect(assertGuestIdentityFree(target, 220)).resolves.toBeUndefined();
  });

  it("bounds slow guest lookups and stops scheduling new ones after the deadline", async () => {
    vi.useFakeTimers();
    try {
      findMany.mockResolvedValue([target]);
      const vms = [101, 102, 103].map((vmid) => ({ node: "pve", vmid, status: "running" }));
      const agentNetworkInterfaces = vi.fn(async () => new Promise<null>((resolve) => setTimeout(() => resolve(null), 12000)));
      clientForHost.mockResolvedValue({
        http: { baseUrl: "https://slow.test" }, listInventory: async () => ({ vms, containers: [] }),
        vms: { config: async () => ({ agent: "1" }), agentNetworkInterfaces },
      });
      const lookup = assertGuestIdentityFree(target, 220, "10.0.0.160").catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(8001);
      expect(await Promise.race([lookup, Promise.resolve("still waiting")])).toMatchObject({ status: 503 });
      await vi.advanceTimersByTimeAsync(30000);
      expect(agentNetworkInterfaces).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not interpret an unavailable target inventory as free IDs", async () => {
    clientForHost.mockResolvedValue({
      http: { baseUrl: target.url },
      listInventory: async () => { throw new Error("unavailable"); },
    });
    await expect(collectUsedVmidsForHost(target)).rejects.toMatchObject({ status: 503 });
    await expect(assertGuestIdentityFree(target, 253, "10.0.0.20")).rejects.toMatchObject({ status: 503 });
  });
});

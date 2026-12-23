import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Host } from "@prisma/client";
import { assertGuestIdentityFree, collectUsedGuestIpsForHost, collectUsedVmidsForHost } from "@/server/services/guest-ips";
import { clearInventoryCache } from "@/server/services/inventory-cache";

const { findMany, clientForHost } = vi.hoisted(() => ({ findMany: vi.fn(), clientForHost: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { host: { findMany } } }));
vi.mock("@/server/services/host-service", () => ({ clientForHost }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }));

const target = { id: "a", url: "https://10.0.0.1:8006", origin: "LOCAL" } as Host;
const offline = { ...target, id: "b", url: "https://10.0.0.253:8006" };
const peer = { ...target, id: "c", url: "https://10.0.0.252:8006", origin: "PEER" };

describe("identity checks across hosts", () => {
  beforeEach(() => {
    clearInventoryCache();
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

import { describe, expect, it } from "vitest";
import {
  DEFAULT_GUEST_NETWORK,
  guestCidrFromVmid,
  guestGateway,
  guestIpFromVmid,
  ipv4Host,
  networksForHost,
  nextStaticVmid,
  parseGuestConfigIps,
  parseLxcInterfaceIps,
  resolveGuestNetworks,
  parseAgentNetworkIps,
  parseGuestIpSettings,
  shouldSyncGuestIp,
} from "@/lib/create-ip";

describe("guest IP from VMID", () => {
  it("fills the last octet from the VMID", () => {
    expect(guestIpFromVmid("192.168.178.0", 242)).toBe("192.168.178.242");
    expect(guestCidrFromVmid(DEFAULT_GUEST_NETWORK, 242)).toBe("192.168.178.242/24");
    expect(guestGateway("192.168.1.0")).toBe("192.168.1.1");
    expect(guestIpFromVmid("192.168.2.0", 100)).toBe("192.168.2.100");
  });

  it("keeps suggestions inside the selected subnet, excluding network and broadcast", () => {
    const net = { id: "10.0.0.0", prefix: 25, gateway: "10.0.0.1" };
    expect(nextStaticVmid([], [], net.id, [net])).toBe(126);
    expect(guestCidrFromVmid(net.id, 127, [net])).toBe("");
    expect(guestCidrFromVmid(net.id, 200, [net])).toBe("");
    expect(nextStaticVmid([], [], net.id, [{ ...net, prefix: 26 }])).toBeNull();
    const upper = { ...net, id: "10.0.0.128", gateway: "10.0.0.253" };
    expect(guestIpFromVmid(upper.id, 128, [upper])).toBeNull();
    expect(nextStaticVmid([], [], upper.id, [upper])).toBe(252);
    expect(guestIpFromVmid(upper.id, 253, [upper])).toBeNull();
  });

  it("respects point-to-point networks and single-host prefixes", () => {
    const net = { id: "10.0.0.120", prefix: 31, gateway: "10.0.0.121" };
    expect(nextStaticVmid([], [], net.id, [net])).toBe(120);
    expect(nextStaticVmid([], [], net.id, [{ ...net, prefix: 32 }])).toBe(120);
    expect(nextStaticVmid([120], [], net.id, [{ ...net, prefix: 32 }])).toBeNull();
  });

  it("skips gateway and host IPs even with no guests", () => {
    const net = { id: "10.0.0.0", prefix: 24, gateway: "10.0.0.253" };
    expect(nextStaticVmid([], [], net.id, [net])).toBe(252);
    expect(nextStaticVmid([], ["10.0.0.252"], net.id, [net])).toBe(251);
    expect(nextStaticVmid([251], ["10.0.0.252"], net.id, [net])).toBe(250);
  });

  it("only blocks IPs and the gateway of the selected network", () => {
    const a = { id: "10.0.0.0", prefix: 24, gateway: "10.0.0.253" };
    const b = { id: "10.0.1.0", prefix: 24, gateway: "10.0.1.1" };
    expect(nextStaticVmid([], ["10.0.1.252"], a.id, [a, b])).toBe(252);
    expect(nextStaticVmid([], ["10.0.1.252"], b.id, [a, b])).toBe(253);
    expect(nextStaticVmid([], ["10.0.0.252", "10.0.1.253"], b.id, [a, b])).toBe(252);
  });

  it("is not affected by high guest IDs or reserved IPs", () => {
    const net = { id: "10.0.0.0", prefix: 24, gateway: "10.0.0.254" };
    expect(nextStaticVmid([254, 255, 256, 1254], ["10.0.0.255"], net.id, [net])).toBe(253);
  });

  it("offers 100 last and returns null once IDs and IPs use up the range", () => {
    const net = { id: "10.0.0.0", prefix: 24, gateway: "10.0.0.1" };
    const vmids = Array.from({ length: 53 }, (_, i) => 201 + i); // 201-253
    const ips = Array.from({ length: 100 }, (_, i) => `10.0.0.${101 + i}`); // .101-.200
    expect(nextStaticVmid(vmids, ips, net.id, [net])).toBe(100);
    expect(nextStaticVmid([...vmids, 100], ips, net.id, [net])).toBeNull();
    expect(nextStaticVmid(vmids, [...ips, "10.0.0.100"], net.id, [net])).toBeNull();
    expect(nextStaticVmid(vmids, ips, net.id, [{ ...net, gateway: "10.0.0.100" }])).toBeNull();
  });

  it("does not derive an IP from reserved IDs or IDs outside the octet range", () => {
    expect(guestIpFromVmid(DEFAULT_GUEST_NETWORK, 254)).toBeNull();
    expect(guestCidrFromVmid(DEFAULT_GUEST_NETWORK, 256)).toBe("");
    expect(guestIpFromVmid("192.168.178.0", 0)).toBeNull();
    expect(guestIpFromVmid("192.168.178.0", 255)).toBeNull();
    expect(guestCidrFromVmid("192.168.178.0", 300)).toBe("");
  });

  it("syncs empty or current auto IP, keeps custom and stale auto IPs", () => {
    expect(shouldSyncGuestIp("", DEFAULT_GUEST_NETWORK, 210)).toBe(true);
    expect(shouldSyncGuestIp("192.168.178.210/24", DEFAULT_GUEST_NETWORK, 210)).toBe(true);
    expect(shouldSyncGuestIp("192.168.178.210", DEFAULT_GUEST_NETWORK, 210)).toBe(true);
    expect(shouldSyncGuestIp("192.168.178.204/24", DEFAULT_GUEST_NETWORK, 210)).toBe(false);
    expect(shouldSyncGuestIp("10.0.0.50/24", DEFAULT_GUEST_NETWORK, 210)).toBe(false);
  });
});

describe("guest IP settings and config parse", () => {
  it("parses host overrides and falls back to defaults", () => {
    const settings = parseGuestIpSettings({
      defaults: [{ id: "10.0.0.0", prefix: 24, gateway: "10.0.0.1" }],
      byHost: { h1: [{ id: "10.1.0.0", prefix: 16, gateway: "10.1.0.1" }] },
    });
    expect(networksForHost(settings, "h1")[0]?.id).toBe("10.1.0.0");
    expect(networksForHost(settings, "other")[0]?.id).toBe("10.0.0.0");
  });

  it("prefers colleague networks over local defaults", () => {
    const settings = parseGuestIpSettings({
      defaults: [{ id: "192.168.178.0", prefix: 24, gateway: "192.168.178.1" }],
    });
    const peer = [{ id: "10.20.0.0", prefix: 24, gateway: "10.20.0.1" }];
    expect(resolveGuestNetworks(settings, "peer-host", peer)[0]?.id).toBe("10.20.0.0");
    expect(resolveGuestNetworks(settings, "peer-host", [])[0]?.id).toBe("192.168.178.0");
  });

  it("reads IPs from LXC net0 and QEMU ipconfig0", () => {
    expect(parseGuestConfigIps({ net0: "name=eth0,bridge=vmbr0,ip=192.168.178.242/24,gw=192.168.178.1" })).toEqual([
      "192.168.178.242",
    ]);
    expect(parseGuestConfigIps({ ipconfig0: "ip=192.168.1.50/24,gw=192.168.1.1" })).toEqual(["192.168.1.50"]);
    expect(parseGuestConfigIps({ net0: "name=eth0,ip=dhcp" })).toEqual([]);
    expect(ipv4Host("10.0.0.8/24")).toBe("10.0.0.8");
  });

  it("reads LXC runtime interfaces", () => {
    expect(
      parseLxcInterfaceIps([
        { name: "lo", inet: "127.0.0.1/8" },
        { name: "eth0", inet: "192.168.178.50/24", inet6: "fe80::1/64" },
      ]),
    ).toEqual(["192.168.178.50"]);
  });

  it("reads QEMU agent interfaces and skips loopback", () => {
    expect(
      parseAgentNetworkIps({
        result: [
          { name: "lo", "ip-addresses": [{ "ip-address": "127.0.0.1", "ip-address-type": "ipv4" }] },
          {
            name: "eth0",
            "ip-addresses": [
              { "ip-address": "192.168.178.10", "ip-address-type": "ipv4" },
              { "ip-address": "fe80::1", "ip-address-type": "ipv6" },
            ],
          },
        ],
      }),
    ).toEqual(["192.168.178.10"]);
  });
});

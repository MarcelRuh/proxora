"use client";

import { useEffect, useId, useRef } from "react";
import {
  DEFAULT_GUEST_NETWORK,
  GUEST_IP_NETWORKS,
  guestCidrFromVmid,
  guestGateway,
  ipv4Host,
  shouldSyncGuestIp,
  type GuestIpNetwork,
} from "@/lib/create-ip";
import { isValidNewVmid } from "@/lib/next-vmid";
import type { LxcIpMode } from "@/lib/lxc-net";
import { Input, Label } from "@/components/ui/input";
import { useI18n } from "@/components/i18n/locale-provider";

const selectClass =
  "mt-1 h-9 w-full rounded-[var(--ui-radius)] border border-input bg-foreground/[0.03] px-2 text-sm";

export type GuestIpFieldsValue = {
  ipMode: LxcIpMode;
  network: string;
  cidr: string;
  gateway: string;
};

export function ipFieldsFromVmid(
  network: string,
  vmid: number,
  networks: GuestIpNetwork[] = GUEST_IP_NETWORKS,
): Pick<GuestIpFieldsValue, "cidr" | "gateway"> {
  return {
    cidr: guestCidrFromVmid(network, vmid, networks),
    gateway: guestGateway(network, networks),
  };
}

export function CreateIpFields({
  value,
  vmid,
  onChange,
  networks = GUEST_IP_NETWORKS,
  usedIps = [],
  hint,
}: {
  value: GuestIpFieldsValue;
  vmid: number;
  onChange: (next: GuestIpFieldsValue) => void;
  networks?: GuestIpNetwork[];
  usedIps?: string[];
  hint?: string;
}) {
  const { t } = useI18n();
  const list = networks.length ? networks : GUEST_IP_NETWORKS;
  const host = ipv4Host(value.cidr);
  const collision = value.ipMode === "static" && ipCollision(value.cidr, usedIps, value.gateway);
  const gatewayConflict = host === value.gateway.trim();
  const needsAddress = !value.cidr.trim() && isValidNewVmid(vmid) && !guestCidrFromVmid(value.network, vmid, list);
  const addressId = useId();
  const gatewayId = useId();
  const prevVmid = useRef<number | null>(null);

  useEffect(() => {
    const prev = prevVmid.current;
    prevVmid.current = vmid;
    if (prev === vmid || value.ipMode !== "static") return;
    const from = prev != null && prev > 0 ? prev : vmid;
    if (value.cidr.trim() && !shouldSyncGuestIp(value.cidr, value.network, from, list)) return;
    const next = ipFieldsFromVmid(value.network, vmid, list);
    if (next.cidr === value.cidr && next.gateway === value.gateway) return;
    onChange({ ...value, ...next });
  }, [vmid, value, list, onChange]);

  function setMode(ipMode: LxcIpMode) {
    if (ipMode === "static") {
      const network = value.network || list[0]?.id || DEFAULT_GUEST_NETWORK;
      onChange({ ipMode, network, ...ipFieldsFromVmid(network, vmid, list) });
      return;
    }
    onChange({ ...value, ipMode });
  }

  function setNetwork(network: string) {
    onChange({ ...value, ipMode: "static", network, ...ipFieldsFromVmid(network, vmid, list) });
  }

  return (
    <>
      <label className="text-sm">
        {t("create.ipv4")}
        <select className={selectClass} value={value.ipMode} onChange={(e) => setMode(e.target.value as LxcIpMode)}>
          <option value="dhcp">{t("create.dhcp")}</option>
          <option value="static">{t("create.static")}</option>
        </select>
      </label>
      {value.ipMode === "static" ? (
        <>
          <label className="text-sm">
            {t("create.network")}
            <select className={selectClass} value={value.network} onChange={(e) => setNetwork(e.target.value)}>
              {list.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.id}/{n.prefix}
                </option>
              ))}
            </select>
          </label>
          <div className="space-y-1">
            <Label htmlFor={addressId}>{t("create.address")}</Label>
            <Input
              id={addressId}
              aria-invalid={collision}
              aria-describedby={collision || needsAddress ? `${addressId}-message` : undefined}
              value={value.cidr}
              onChange={(e) => onChange({ ...value, cidr: e.target.value })}
            />
            {collision ? (
              <p id={`${addressId}-message`} role="alert" className="text-xs text-danger">
                {gatewayConflict ? t("create.gatewayConflict") : t("create.ipTaken", { ip: host ?? "" })}
              </p>
            ) : needsAddress ? (
              <p id={`${addressId}-message`} role="status" className="text-xs text-warning">
                {t(vmid >= 256 ? "create.vmidHigh" : "create.vmidNoAddress")}
              </p>
            ) : null}
          </div>
          <div className="space-y-1">
            <Label htmlFor={gatewayId}>{t("create.gateway")}</Label>
            <Input id={gatewayId} value={value.gateway} onChange={(e) => onChange({ ...value, gateway: e.target.value })} />
          </div>
        </>
      ) : null}
      {hint ? <p className="text-xs text-muted-foreground md:col-span-2">{hint}</p> : null}
    </>
  );
}

export function ipCollision(cidr: string, usedIps: string[], gateway: string): boolean {
  const host = ipv4Host(cidr);
  return Boolean(host && (usedIps.includes(host) || host === gateway.trim()));
}

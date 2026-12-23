import { lxcShellPrompt } from "@/lib/lxc-ssh";

/** Typed into an already open LXC shell. `-y` on autoremove so apt does not wait for a prompt. */
export const LXC_APT_UPGRADE_LINE = "apt update && apt upgrade -y && apt autoremove -y";

export const LXC_APT_UPGRADE_INPUT = `${LXC_APT_UPGRADE_LINE}\r`;

/**
 * Typed once into the plain node shell opened for a host upgrade. dist-upgrade has no `-y`: the user confirms it there.
 * Not chained to `pveupgrade`, which exits 0 even after an aborted or failed upgrade.
 * No `apt update` in front: it fails on hosts without an enterprise subscription and would block the upgrade.
 */
export const HOST_UPGRADE_LINE = "apt dist-upgrade && apt autoremove -y";

export const HOST_UPGRADE_INPUT = `${HOST_UPGRADE_LINE}\r`;

/** waiting: no root prompt yet. prompt: seen once, must still be there on the next check. closed: sent or given up, for good. */
export type HostUpgradeGate = "waiting" | { prompt: string } | "closed";

/** `beforeCursor` is the cursor row up to the cursor. Login prompts, `$` shells, a bare `# ` and `####` banners do not match. */
export function hostRootPrompt(beforeCursor: string): boolean {
  return /^(?:root@[^:\s]+:[^#]*|\[root@[^\s\]]+ [^\]]+\])# $/.test(beforeCursor);
}

/** Sends only into a root prompt that is unchanged since the previous check; a prompt that went away was used by someone. */
export function hostUpgradeCheck(gate: HostUpgradeGate, beforeCursor: string): { gate: HostUpgradeGate; send: boolean } {
  if (gate === "closed") return { gate, send: false };
  if (gate === "waiting") {
    return { gate: hostRootPrompt(beforeCursor) ? { prompt: beforeCursor } : "waiting", send: false };
  }
  return { gate: "closed", send: gate.prompt === beforeCursor };
}

/** Typing at any shell prompt takes over: nothing is sent later. Login input and terminal replies (ESC …) do not count. */
export function hostUpgradeTyped(gate: HostUpgradeGate, beforeCursor: string, data: string): HostUpgradeGate {
  if (gate === "closed" || data.startsWith("\x1b")) return gate;
  return typeof gate === "object" || lxcShellPrompt(beforeCursor) ? "closed" : gate;
}

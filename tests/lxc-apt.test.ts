import { describe, expect, it } from "vitest";
import { HOST_APT_AUTOREMOVE_LINE, HOST_UPGRADE_SHELL_MARKER, LXC_APT_UPGRADE_INPUT, LXC_APT_UPGRADE_LINE } from "@/lib/lxc-apt";

describe("lxc apt upgrade line", () => {
  it("runs update, upgrade, and autoremove without prompts", () => {
    expect(LXC_APT_UPGRADE_LINE).toBe("apt update && apt upgrade -y && apt autoremove -y");
    expect(LXC_APT_UPGRADE_INPUT.endsWith("\r")).toBe(true);
  });
});

describe("host upgrade autoremove", () => {
  it("runs apt autoremove once pveupgrade opens its shell", () => {
    expect(HOST_APT_AUTOREMOVE_LINE).toBe("apt autoremove -y");
    expect(HOST_UPGRADE_SHELL_MARKER).toBe("starting shell");
  });
});

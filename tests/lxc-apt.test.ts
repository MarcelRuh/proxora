import { describe, expect, it } from "vitest";
import { HOST_UPGRADE_INPUT, HOST_UPGRADE_LINE, LXC_APT_UPGRADE_INPUT, LXC_APT_UPGRADE_LINE } from "@/lib/lxc-apt";

describe("lxc apt upgrade line", () => {
  it("runs update, upgrade, and autoremove without prompts", () => {
    expect(LXC_APT_UPGRADE_LINE).toBe("apt update && apt upgrade -y && apt autoremove -y");
    expect(LXC_APT_UPGRADE_INPUT.endsWith("\r")).toBe(true);
  });
});

describe("host upgrade line", () => {
  it("is one line that keeps the dist-upgrade confirmation", () => {
    expect(HOST_UPGRADE_LINE).toBe("apt dist-upgrade && apt autoremove -y");
    expect(HOST_UPGRADE_INPUT).toBe(`${HOST_UPGRADE_LINE}\r`);
  });
});

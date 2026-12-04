/** Typed into an already open LXC shell. `-y` on autoremove so apt does not wait for a prompt. */
export const LXC_APT_UPGRADE_LINE = "apt update && apt upgrade -y && apt autoremove -y";

export const LXC_APT_UPGRADE_INPUT = `${LXC_APT_UPGRADE_LINE}\r`;

/** pveupgrade --shell prints this line after apt dist-upgrade, right before it starts bash. */
export const HOST_UPGRADE_SHELL_MARKER = "starting shell";

/** Typed into the host upgrade shell once pveupgrade is done: drops old kernels and orphaned packages. */
export const HOST_APT_AUTOREMOVE_LINE = "apt autoremove -y";

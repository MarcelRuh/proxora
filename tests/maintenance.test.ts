import { spawnSync } from "node:child_process";
import { parseWgShowDump } from "@/lib/wireguard-status";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe.skipIf(process.platform === "win32")("maintenance scripts", () => {
  let dir: string;
  const file = (name: string) => join(dir, name);
  function stub(name: string, command: string) {
    writeFileSync(file(name), "#!/bin/sh\n" + command + "\n", { mode: 0o700 });
  }
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "proxora-maintenance-"));
    stub("pg_dump", 'for arg do case "$arg" in --file=*) echo test > "${arg#--file=}" ;; esac; done');
    stub("pg_restore", 'test "$1" = --list && test -s "$2"');
    for (const name of ["proxora-2000-01-01.dump", "proxora-2000-01-02.dump", "proxora-manual.dump", "proxora-other.dump.partial"]) {
      writeFileSync(file(name), "old");
    }
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function check(keep: string, monitor = false) {
    return spawnSync("sh", ["scripts/db-backup.sh", "--once"], {
      encoding: "utf8",
      timeout: 5000,
      env: { NODE_ENV: "test", PATH: dir + ":" + process.env.PATH, BACKUP_DIR: dir, BACKUP_KEEP: keep, BACKUP_HOUR: "00", ...(monitor ? { BACKUP_STATUS_DIR: dir } : {}) },
    });
  }
  const daily = () => readdirSync(dir).filter((name) => /^proxora-\d{4}-\d\d-\d\d\.dump$/.test(name));

  it("only expires managed daily files after a verified save and runs once per day", () => {
    expect(check("02").status).toBe(0);
    expect(daily()).toHaveLength(2);
    expect(existsSync(file("proxora-2000-01-01.dump"))).toBe(false);
    expect(existsSync(file("proxora-2000-01-02.dump"))).toBe(true);
    expect(existsSync(file("proxora-manual.dump"))).toBe(true);
    expect(existsSync(file("proxora-other.dump.partial"))).toBe(true);
    expect(check("02").stdout).not.toContain("wrote");
  });

  it("only removes stale managed partials after a successful dump", () => {
    const stale = file("proxora-2000-01-03.dump.partial");
    const fresh = file("proxora-2000-01-04.dump.partial");
    for (const path of [stale, fresh]) writeFileSync(path, "interrupted");
    utimesSync(stale, 1, 1);
    utimesSync(file("proxora-other.dump.partial"), 1, 1);
    stub("pg_restore", "exit 1");
    expect(check("7").status).toBe(1);
    expect(existsSync(stale)).toBe(true);
    stub("pg_restore", "exit 0");
    expect(check("7").status).toBe(0);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(file("proxora-other.dump.partial"))).toBe(true);
  });

  it.each(["0", "00", "-1", "invalid", "99999999999"])("keeps all dumps when retention is %s", (keep) => {
    const result = check(keep);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("invalid BACKUP_KEEP");
    expect(daily()).toHaveLength(3);
  });

  it.each(["pg_dump", "pg_restore", "mv"])("retains old backups and reports failure if %s fails", (command) => {
    stub(command, "exit 1");
    const result = check("1");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("FAILED");
    expect(result.stdout).not.toContain("wrote");
    expect(daily()).toHaveLength(2);
    expect(readdirSync(dir).filter((n) => n.endsWith(".partial"))).toEqual(["proxora-other.dump.partial"]);
  });

  it("preserves older backups on restore failure and retries the actual file before pruning", () => {
    stub("su-exec", "exit 1");
    expect(check("1", true).status).toBe(1);
    expect(existsSync(file("restore-failed"))).toBe(true);
    expect(existsSync(file("backup-ok"))).toBe(true);
    expect(daily()).toHaveLength(3);
    stub("su-exec", 'grep -q test');
    expect(check("1", true).status).toBe(0);
    expect(existsSync(file("restore-failed"))).toBe(false);
    expect(existsSync(file("restore-ok"))).toBe(true);
    expect(daily()).toHaveLength(1);
    stub("su-exec", "exit 1");
    expect(check("1", true).status).toBe(0);
  });

  it("reports failed dumps to the monitor without replacing the last success", () => {
    stub("pg_dump", "exit 1");
    expect(check("1", true).status).toBe(1);
    expect(existsSync(file("backup-failed"))).toBe(true);
    expect(existsSync(file("backup-ok"))).toBe(false);
  });

  it("writes separate WireGuard peers without key material in the status file", () => {
    const script = readFileSync("docker/wireguard/entrypoint.sh", "utf8");
    const functions = script.slice(script.indexOf("json_escape()"), script.indexOf("clamp_wg_mss()"));
    const rows = [
      "private-placeholder\tpub\t123\toff",
      "peerA\tpsk-placeholder\t(none)\t10.0.0.2/32\t0\t101\t200\t25",
      "peerB\t(none)\t(none)\t10.0.0.3/32\t0\t202\t300\toff",
    ];
    stub("wg", "cat <<'EOF'\n" + rows.join("\n") + "\nEOF");
    const result = spawnSync("sh", ["-ec", functions + "\nwrite_status true null"], {
      env: { NODE_ENV: "test", PATH: dir + ":" + process.env.PATH, STATUS: file("status.json") },
    });
    expect(result.status).toBe(0);
    const raw = readFileSync(file("status.json"), "utf8");
    expect(raw).not.toContain("placeholder");
    const peers = parseWgShowDump(JSON.parse(raw).dump);
    expect(peers.map(({ publicKey, transferRx }) => [publicKey, transferRx])).toEqual([["peerA", 101], ["peerB", 202]]);
  });

  it.each([["3000000", 0], ["1000", 1]] as const)("limits cleanup to old release tags with %s KB free", (free, status) => {
    const script = readFileSync("scripts/self-update-apply.sh", "utf8");
    expect(script).not.toMatch(/docker\s+(?:image|container|builder|system|volume|network)\s+prune/);
    const functions = script.slice(script.indexOf("prune_old_proxora_images()"), script.indexOf("detect_lan_ip()"));
    stub("docker", `case "$1" in
      inspect) echo ghcr.io/marcelruh/proxora:2.7.7 ;;
      images) printf '%s\\n' 2.7.6 2.7.7 2.7.8 latest local-build ;;
      *) echo "$*" >> "$CALLS" ;;
    esac`);
    const result = spawnSync("sh", ["-ec", functions + '\nwrite_progress() { :; }\ndisk_avail_kb() { echo "$FREE"; }\nfree_docker_space 6 2.7.8'], {
      env: { NODE_ENV: "test", PATH: dir + ":" + process.env.PATH, CALLS: file("calls"), FREE: free },
    });
    expect(result.status).toBe(status);
    expect(readFileSync(file("calls"), "utf8").trim()).toBe("rmi ghcr.io/marcelruh/proxora:2.7.6");
  });
});

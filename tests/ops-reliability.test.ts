import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseProgressFile } from "@/server/services/self-update-progress";

// Runs the real scripts against a throwaway install folder. Docker, wget and df are
// stubs, and "GitHub" is a local repository, so nothing leaves the temp directory.
const APPLY = resolve("scripts/self-update-apply.sh");
const WATCHER = resolve("scripts/update-watcher.sh");
const TAG = "v9.9.9";
const HOUR = 3600;

describe.skipIf(process.platform === "win32")("update reliability", () => {
  let root: string;
  let env: NodeJS.ProcessEnv;
  const at = (...parts: string[]) => join(root, ...parts);
  const install = (...parts: string[]) => at("install", ...parts);
  const signal = (...parts: string[]) => at("signal", ...parts);
  const lock = (...parts: string[]) => install(".proxora-update.lock", ...parts);
  const dockerCalls = () => (existsSync(at("docker.log")) ? readFileSync(at("docker.log"), "utf8") : "");
  const progress = () => parseProgressFile(readFileSync(signal(".proxora-update-progress"), "utf8"));

  function write(path: string, content = "x\n") {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  function stub(name: string, body: string) {
    write(at("bin", name), `#!/bin/sh\n${body}\n`);
    chmodSync(at("bin", name), 0o700);
  }
  function git(cwd: string, ...args: string[]) {
    const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  }
  function age(path: string, seconds: number) {
    const time = Date.now() / 1000 - seconds;
    utimesSync(path, time, time);
  }
  /** Lock as left behind by a dead updater; older versions did not write a heartbeat. */
  function abandonedLock(kind: string) {
    write(lock("pid"), "7\n");
    if (kind === "current") {
      write(lock("heartbeat"), "");
      age(lock("heartbeat"), 10 * 60);
    }
    age(lock(), 2 * HOUR);
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "proxora-ops-"));
    for (const dir of ["bin", "tmp", "home", "install", "signal"]) mkdirSync(at(dir));
    env = {
      NODE_ENV: "test",
      PATH: `${at("bin")}:${process.env.PATH}`,
      HOME: at("home"),
      TMPDIR: at("tmp"),
      GIT_CONFIG_NOSYSTEM: "1",
      PROXORA_INSTALL_DIR: install(),
      PROXORA_UPDATE_SIGNAL_DIR: signal(),
      PROXORA_REPO: "Test/proxora",
      PROXORA_RELEASE_TAG: TAG,
      PROXORA_SKIP_COMPOSE: "1",
    };
    write(
      at("home", ".gitconfig"),
      `[user]\n\tname = t\n\temail = t@example.invalid\n[init]\n\tdefaultBranch = main\n[url "file://${at("remote")}/"]\n\tinsteadOf = https://github.com/\n`,
    );
    stub("wget", "exit 1");
    stub("df", 'echo header; echo "disk 9 9 99999999 1% /"');
    stub("docker", `echo "$*" >> "${at("docker.log")}"`);

    const remote = at("remote", "Test", "proxora.git");
    write(join(remote, "package.json"), '{\n  "version": "1.0.0"\n}\n');
    write(join(remote, "docker-compose.yml"), "services: {}\n");
    write(join(remote, ".gitignore"), ".env\n/data\n.proxora-*\n");
    write(join(remote, "lib", "app.ts"));
    write(join(remote, "lib", "removed.ts"));
    git(remote, "init", "-q");
    git(remote, "add", "-A");
    git(remote, "commit", "-qm", "1.0.0");
    git(root, "clone", "-q", remote, install());
    write(join(remote, "package.json"), '{\n  "version": "9.9.9"\n}\n');
    rmSync(join(remote, "lib", "removed.ts"));
    git(remote, "add", "-A");
    git(remote, "commit", "-qm", "9.9.9");
    git(remote, "tag", TAG);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

  const apply = () => spawnSync("sh", [APPLY], { env, encoding: "utf8", timeout: 30_000 });

  /** Start an update that stays inside its first network call until release() is called. */
  async function heldUpdate() {
    write(at("hold"));
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    stub("git", `while [ -e "${at("hold")}" ]; do /bin/sleep 0.05; done\nexec ${real} "$@"`);
    stub("sleep", "exec /bin/sleep 0.05");
    const child = spawn("sh", [APPLY], { env, stdio: "ignore" });
    const exited = new Promise<void>((done) => child.once("exit", () => done()));
    await vi.waitFor(() => expect(progress()?.step).toBe("resolve"), { timeout: 5000 });
    return { child, exited, release: () => rmSync(at("hold")) };
  }

  /** Let the endless watcher loop run a few rounds; its own sleep call ends it. */
  function watch(rounds = 3) {
    stub("sleep", `echo x >> "${at("rounds")}"; [ "$(wc -l < "${at("rounds")}")" -lt ${rounds} ] || kill "$PPID"`);
    write(install("scripts", "self-update-apply.sh"));
    return spawnSync("sh", [WATCHER], { env, encoding: "utf8", timeout: 10_000 });
  }

  describe("files in the install folder", () => {
    it("keeps backups and other files the release does not know", () => {
      const own = ["proxora-backups/proxora-2026-01-01.dump", "before-update.sql", "docker-compose.override.yml", ".env.bak", ".env", "data/x"];
      for (const name of own) write(install(name), "mine\n");
      const result = apply();
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(install("package.json"), "utf8")).toContain("9.9.9");
      expect(own.filter((name) => !existsSync(install(name)))).toEqual([]);
    });

    it("still removes leftover source files from release folders", () => {
      write(install("lib", "leftover.ts"));
      write(install("lib", "old", "leftover.ts"));
      expect(apply().status).toBe(0);
      expect(readdirSync(install("lib"))).toEqual(["app.ts"]);
    });
  });

  describe("failure handling in Compose", () => {
    beforeEach(() => {
      env.PROXORA_SKIP_COMPOSE = "0";
      write(install(".env"), "PROXORA_VERSION=1.0.0\n");
    });

    it("protects the gap between creating the lock and writing its heartbeat", () => {
      mkdirSync(lock());
      const result = apply();
      expect(result.stderr).toContain("already running");
      expect(existsSync(lock())).toBe(true);
    });

    it.each(["0", "1"])("keeps the previous pin when compose up fails (build=%s)", (build) => {
      env.PROXORA_BUILD = build;
      stub("docker", 'case " $* " in *" up "*) echo "ERROR: could not start"; exit 1 ;; esac');
      const result = apply();
      expect(result.status).not.toBe(0);
      expect(readFileSync(install(".env"), "utf8")).toContain("PROXORA_VERSION=1.0.0");
      expect(progress()?.step).toBe("error");
      expect(progress()?.detail).toContain("could not start");
    }, 20_000);

    it("keeps the target version if Compose replaced the app before a later failure", () => {
      env.PROXORA_BUILD = "1";
      stub("docker", `case " $* " in
  *" up "*) echo "ERROR: sidecar failed"; exit 1 ;;
  *" inspect "*" proxora "*) echo "ghcr.io/marcelruh/proxora:9.9.9" ;;
esac`);
      expect(apply().status).not.toBe(0);
      expect(progress()?.step).toBe("error");
      expect(readFileSync(install(".env"), "utf8")).toContain("PROXORA_VERSION=9.9.9");
    }, 20_000);

    it.each(["compose", "pull"])("stops an active %s before unlocking on TERM", async (phase) => {
      env.PROXORA_BUILD = phase === "compose" ? "1" : "0";
      const hold = `echo started > "${at("started")}"
trap 'if [ -d "${lock()}" ]; then echo stopped > "${at("stopped")}"; fi; exit 1' TERM
while [ -d "${lock()}" ]; do /bin/sleep 0.05; done`;
      if (phase === "compose") {
        stub("docker", `case " $* " in *" up "*) ${hold} ;; esac`);
      } else {
        const remote = at("remote", "Test", "proxora.git");
        write(join(remote, "scripts", "docker-pull-progress.sh"), hold);
        git(remote, "add", "-A");
        git(remote, "commit", "-qm", "held pull");
        git(remote, "tag", "-f", TAG);
      }
      const child = spawn("sh", [APPLY], { env, stdio: "ignore" });
      const exited = new Promise<void>((done) => child.once("exit", () => done()));
      try {
        await vi.waitFor(() => expect(existsSync(at("started"))).toBe(true), { timeout: 5000 });
      } finally {
        child.kill("SIGTERM");
        await exited;
      }
      expect(existsSync(at("stopped"))).toBe(true);
      expect(existsSync(lock())).toBe(false);
      expect(progress()?.step).toBe("error");
    }, 20_000);

    it("pins the new version only after a successful start", () => {
      env.PROXORA_BUILD = "1";
      stub("docker", 'case " $* " in *" up "*" --build "*) grep -q "^PROXORA_VERSION=1.0.0" .env || exit 1 ;; esac');
      expect(apply().status).toBe(0);
      expect(readFileSync(install(".env"), "utf8")).toContain("PROXORA_VERSION=9.9.9");
    }, 20_000);

    it("enforces the configured timeout with layer progress enabled", () => {
      // The stub replaces the progress helper in the simulated release.
      const remote = at("remote", "Test", "proxora.git");
      write(join(remote, "scripts", "docker-pull-progress.sh"), "exec /bin/sleep 4\n");
      git(remote, "add", "-A");
      git(remote, "commit", "-qm", "layer progress");
      git(remote, "tag", "-f", TAG);
      env.PROXORA_PULL_TIMEOUT_SEC = "1";
      const result = apply();
      expect(result.status).not.toBe(0);
      expect(progress()?.detail).toContain("timed out after 1s");
      expect(readFileSync(install(".env"), "utf8")).toContain("PROXORA_VERSION=1.0.0");
    }, 20_000);
  });

  describe("database smoke test", () => {
    const smoke = () => spawnSync("bash", [resolve("scripts/postgres-backup-smoke.sh")], {
      env, encoding: "utf8", timeout: 10_000,
    });
    it.each(["create", "interrupted", "restore", "ok"])("drops only its own temporary database (%s)", (stage) => {
      env.FAIL_STAGE = stage;
      stub("docker", `echo "$*" >> "${at("docker.log")}"
case "$*" in
  *pg_dump*) printf 'CREATE TABLE example (id int); -- %0200d\\n' 0 ;;
  *"CREATE DATABASE"*) if [ "$FAIL_STAGE" = create ]; then exit 1; fi\n    if [ "$FAIL_STAGE" = interrupted ]; then kill -TERM "$PPID"; fi ;;
  *"DROP DATABASE"*) exit 0 ;;
  *"SELECT count"*) echo 1 ;;
  *) if [ "$FAIL_STAGE" = restore ]; then exit 1; fi ;;
esac`);
      const result = smoke();
      expect(result.status).toBe(stage === "ok" ? 0 : stage === "interrupted" ? 143 : 1);
      const db = dockerCalls().match(/CREATE DATABASE (proxora_smoke_\w+)/)?.[1];
      expect(db).toMatch(/^proxora_smoke_\d+_\d+$/);
      const drops = dockerCalls().split("\n").filter((line) => line.includes("DROP DATABASE"));
      expect(drops).toHaveLength(stage === "create" ? 0 : 1);
      if (stage !== "create") {
        expect(drops[0]).toContain(db);
        expect(dockerCalls().indexOf("DROP DATABASE")).toBeGreaterThan(dockerCalls().indexOf("CREATE DATABASE"));
      }
      expect(readdirSync(at("tmp"))).toEqual([]);
    });
  });

  describe("failed updates", () => {
    it("reports an abort as an error and cleans up", () => {
      env.PROXORA_RELEASE_TAG = "v9.9.10";
      expect(apply().status).toBe(1);
      expect(progress()).toMatchObject({ percent: 8, step: "error" });
      expect(existsSync(lock())).toBe(false);
      expect(readdirSync(at("tmp"))).toEqual([]);
    });

    it("does not report success when the release could not be fetched", () => {
      const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
      stub("git", `case " $* " in *" fetch "*) echo "fatal: network" >&2; exit 128 ;; esac\nexec ${real} "$@"`);
      const result = apply();
      expect(result.stdout).toContain("Downloading source tarball");
      expect(result.status).not.toBe(0);
      expect(progress()?.step).toBe("error");
    });

    it.each(["SIGTERM", "SIGHUP"] as const)("releases the lock and reports the abort on %s", async (name) => {
      const update = await heldUpdate();
      update.child.kill(name);
      update.release();
      await update.exited;
      expect(existsSync(lock())).toBe(false);
      expect(progress()).toMatchObject({ percent: 8, step: "error" });
    });
  });

  describe("update lock", () => {
    it("takes over a lock whose recorded PID is its own", () => {
      // Every updater container starts the script with the same small PID.
      const result = spawnSync("sh", ["-c", 'mkdir "$1" && echo $$ > "$1/pid" && exec sh "$2"', "sh", lock(), APPLY], {
        env,
        encoding: "utf8",
        timeout: 30_000,
      });
      expect(result.stderr).not.toContain("already running");
      expect(result.status).toBe(0);
      expect(existsSync(lock())).toBe(false);
    });

    it.each(["legacy", "current"])("takes over an abandoned %s lock", (kind) => {
      abandonedLock(kind);
      // Alive but unrelated: the PID was reused after a reboot.
      write(lock("pid"), `${process.pid}\n`);
      age(lock(), 2 * HOUR);
      expect(apply().status).toBe(0);
    });

    it("refuses a second update without touching the running one", async () => {
      const update = await heldUpdate();
      // Another container or the host cannot see the PID of the running updater.
      write(lock("pid"), "99999999\n");
      const before = progress();
      const second = apply();
      expect(second.status).toBe(1);
      expect(second.stderr).toContain("already running");
      expect(progress()).toEqual(before);
      expect(existsSync(lock())).toBe(true);
      update.release();
      await update.exited;
      expect(progress()?.step).toBe("done");
      expect(existsSync(lock())).toBe(false);
    });

    it("keeps the heartbeat fresh and stops it when the updater is killed", async () => {
      const update = await heldUpdate();
      const beat = () => Date.now() - statSync(lock("heartbeat")).mtimeMs;
      age(lock("heartbeat"), HOUR);
      await vi.waitFor(() => expect(beat()).toBeLessThan(5000), { timeout: 5000 });
      update.child.kill("SIGKILL");
      await update.exited;
      await new Promise((done) => setTimeout(done, 300));
      age(lock("heartbeat"), HOUR);
      await new Promise((done) => setTimeout(done, 300));
      expect(beat()).toBeGreaterThan(5000);
    });
  });

  describe("update watcher", () => {
    it.each(["legacy", "current"])("starts a requested update despite an abandoned %s lock", (kind) => {
      abandonedLock(kind);
      write(signal("request"));
      expect(watch().stdout).toContain("Update requested");
      expect(dockerCalls()).toMatch(/^run .*proxora-self-updater/m);
      expect(existsSync(signal("request"))).toBe(false);
    });

    it("turns a killed update into a visible error", () => {
      abandonedLock("current");
      write(signal(".proxora-update.lock"), "");
      write(signal(".proxora-update-progress"), "percent=41\nstep=pull\ndetail=Pulling image\n");
      watch();
      expect(progress()).toMatchObject({ percent: 41, step: "error" });
      expect(existsSync(signal(".proxora-update.lock"))).toBe(false);
    });

    it("keeps rejecting requests while an update is alive", () => {
      write(lock("pid"), "7\n");
      write(lock("heartbeat"), "");
      age(lock(), 2 * HOUR);
      write(signal(".proxora-update-progress"), "percent=41\nstep=pull\ndetail=Pulling image\n");
      write(signal("request"));
      expect(watch().stdout).toContain("Update already running");
      expect(dockerCalls()).not.toMatch(/^run /m);
      expect(progress()?.step).toBe("pull");
      expect(existsSync(signal(".proxora-update.lock"))).toBe(true);
    });
  });

  it("only removes old Proxora release images on a shared Docker host", () => {
    env.PROXORA_SKIP_COMPOSE = "0";
    stub(
      "docker",
      `echo "$*" >> "${at("docker.log")}"
case "$1" in
  images) case "$2" in
    ghcr.io/marcelruh/proxora) printf '%s\\n' 9.9.9 1.0.0 0.9.0 latest dev 1.0.0-rc1 '<none>' ;;
    *) printf '%s\\n' postgres:16 nextcloud:30 ;;
  esac ;;
  inspect) echo ghcr.io/marcelruh/proxora:1.0.0 ;;
esac`,
    );
    const result = apply();
    expect(result.status, result.stderr).toBe(0);
    const calls = dockerCalls().split("\n");
    const removed = calls.filter((call) => /^(rmi|image rm)\b/.test(call));
    // The running image survives until the new version is up.
    const started = calls.findIndex((call) => / up -d --no-build --remove-orphans$/.test(call));
    expect(started).toBeGreaterThan(0);
    expect(calls.indexOf("rmi ghcr.io/marcelruh/proxora:1.0.0")).toBeGreaterThan(started);
    expect([...new Set(removed)].sort()).toEqual(["rmi ghcr.io/marcelruh/proxora:0.9.0", "rmi ghcr.io/marcelruh/proxora:1.0.0"]);
    expect(calls.filter((call) => /\bprune\b|\bvolume\b|\bdown\b|--rmi/.test(call))).toEqual([]);
  }, 30_000);
});

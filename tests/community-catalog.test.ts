import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  COMMUNITY_SCRIPTS_CATEGORIES_DB, COMMUNITY_SCRIPTS_DB, COMMUNITY_SCRIPTS_SITE, SCRIPT_TYPE_IDS,
} from "@/lib/community-scripts";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }));

const category = { id: "cat", name: "Media", sort_order: 2 };
const vm = {
  id: "vm1", name: "Sample VM", slug: "sample-vm", type: { id: SCRIPT_TYPE_IDS.vm, type: "vm" },
  description: 'Quotes "and" braces }', categories: ["cat"], architectures: ["arm64"],
  install_command: "ignored", platforms: ["pve"],
};
const site = COMMUNITY_SCRIPTS_SITE + "/scripts";
function page(scripts: unknown[] = [vm], categories: unknown[] = [category]) {
  const initData = { categories, scripts, popularStats: [{ slug: vm.slug, installCount30d: 17 }] };
  const row = '4c:T5,Hello3b:' + JSON.stringify(["$", "$L4b", null, { initData }]) + "\n";
  const chunk = (text: string) => '<script nonce="x">self.__next_f.push(' + JSON.stringify([1, text]) + ")</script>";
  const cut = row.indexOf("initData") + 4;
  return chunk("1:[]\n" + row.slice(0, cut)) + chunk(row.slice(cut));
}

let dir: string;
let file: string;
let html: string;
let records: unknown[];
let categories: unknown[];
let offline: boolean;
let totalItems: number | undefined;
const fetchMock = vi.fn(async (url: string, opts?: RequestInit) => {
  if (opts?.method === "HEAD") return new Response(null);
  if (url === site) return new Response(html);
  if (offline) throw new Error("offline");
  if (url.startsWith(COMMUNITY_SCRIPTS_DB + "?")) return Response.json({ items: records, totalPages: 1, totalItems });
  if (url.startsWith(COMMUNITY_SCRIPTS_CATEGORIES_DB + "?")) return Response.json({ items: categories });
  throw new Error("unexpected request");
});

beforeEach(async () => {
  vi.resetModules();
  dir = await mkdtemp(join(tmpdir(), "proxora-catalog-"));
  file = join(dir, "community-scripts-catalog.json");
  vi.stubEnv("PROXORA_CACHE_DIR", dir);
  vi.stubGlobal("fetch", fetchMock.mockClear());
  html = page();
  records = [];
  categories = [];
  offline = false;
  totalItems = undefined;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

it("recovers immediately from a recent empty v2 cache and HTTP 200 empty collections", async () => {
  await writeFile(file, JSON.stringify({ version: 2, fetchedAt: Date.now(), scripts: [], categories: [] }));
  const { listCommunityScripts, assertCommunityScriptInstallable } = await import("@/server/services/community-scripts");
  const result = await listCommunityScripts();
  expect(result).toMatchObject({
    total: 1, stale: false, hasInstallStats: true, categories: [{ id: "cat" }],
    scripts: [{ kind: "vm", slug: vm.slug, installs30d: 17, description: vm.description, hasArm: true }],
  });
  const install = await assertCommunityScriptInstallable(vm.slug);
  expect(install.command).toContain("/ProxmoxVE/main/vm/sample-vm.sh");
  expect(install.command).not.toContain("ignored");
  expect(await listCommunityScripts({ query: "unknown" })).toMatchObject({ total: 1, scripts: [] });
  expect(fetchMock.mock.calls.filter(([url]) => url === site)).toHaveLength(1);
});

it("uses the page on DB failure, filtering unavailable, duplicate, malformed and Incus-only records", async () => {
  offline = true;
  html = page([null, vm, vm, { ...vm, slug: "gone", is_deleted: true },
    { ...vm, slug: "off", is_disabled: true }, { ...vm, slug: "incus", platforms: ["incus"] },
    { ...vm, slug: "unknown", type: { id: "unrecognized" } }, { ...vm, slug: "../bad" },
    { ...vm, slug: "addon", description: "$4c", platforms: undefined, type: { id: SCRIPT_TYPE_IDS.addon } }]);
  const { listCommunityScripts } = await import("@/server/services/community-scripts");
  const result = await listCommunityScripts();
  expect(result.total).toBe(2);
  expect(result.scripts.find(s => s.slug === "addon")).toMatchObject({ kind: "addon", description: "Hello" });
});

it("keeps the fuller database fields even without the stats page", async () => {
  html = "unavailable";
  categories = [category];
  records = [{ ...vm, type: SCRIPT_TYPE_IDS.vm, port: 8000 }];
  const { listCommunityScripts } = await import("@/server/services/community-scripts");
  expect(await listCommunityScripts()).toMatchObject({ total: 1, hasInstallStats: false, scripts: [{ port: 8000 }] });
});

it("keeps a good cache if the API reports more scripts than it sends", async () => {
  const { listCommunityScripts } = await import("@/server/services/community-scripts");
  await listCommunityScripts();
  const original = await readFile(file, "utf8");
  categories = [category];
  records = [{ ...vm, type: SCRIPT_TYPE_IDS.vm }];
  totalItems = 2;
  html = "";
  expect(await listCommunityScripts({ force: true })).toMatchObject({ stale: true, total: 1 });
  expect(await readFile(file, "utf8")).toBe(original);
});

it("preserves the last working catalog when a refresh returns no usable data", async () => {
  categories = [category];
  records = [{ ...vm, type: SCRIPT_TYPE_IDS.vm }];
  const { listCommunityScripts } = await import("@/server/services/community-scripts");
  await listCommunityScripts();
  const original = await readFile(file, "utf8");
  records = [];
  html = page([]);
  expect(await listCommunityScripts({ force: true })).toMatchObject({ stale: true, total: 1 });
  expect(await readFile(file, "utf8")).toBe(original);
  expect(await listCommunityScripts()).toMatchObject({ stale: true, total: 1 });
  html = page();
  expect(await listCommunityScripts({ force: true })).toMatchObject({ stale: false, total: 1 });
});

it.each(["<html>no data</html>", page([]), page([vm], []), page().slice(0, -25)])(
  "fails without persisting an invalid catalog (case %#)", async (invalid) => {
    html = invalid;
    const { listCommunityScripts } = await import("@/server/services/community-scripts");
    await expect(listCommunityScripts()).rejects.toThrow();
    await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it("requires the exact displayed source before starting a testing script", async () => {
  html = page([{ ...vm, is_dev: true }]);
  const { assertCommunityScriptInstallable } = await import("@/server/services/community-scripts");
  const source = "https://raw.githubusercontent.com/community-scripts/DevScripts/main/vm/sample-vm.sh";
  await expect(assertCommunityScriptInstallable(vm.slug)).rejects.toThrow();
  await expect(assertCommunityScriptInstallable(vm.slug, "https://example.test/untrusted")).rejects.toThrow();
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === "HEAD")).toBe(false);
  const install = await assertCommunityScriptInstallable(vm.slug, source);
  expect(install.sourceUrl).toBe(source);
  expect(install.command).toContain(source);
});

it("does not lose an explicit refresh while the first reader loads a fresh disk cache", async () => {
  const { listCommunityScripts } = await import("@/server/services/community-scripts");
  await listCommunityScripts();
  vi.resetModules();
  const afterRestart = await import("@/server/services/community-scripts");
  html = page([{ ...vm, name: "Updated" }]);
  const [, refreshed] = await Promise.all([
    afterRestart.listCommunityScripts(),
    afterRestart.listCommunityScripts({ force: true }),
  ]);
  expect(refreshed.scripts[0].name).toBe("Updated");
});

it("coalesces overlapping refreshes", async () => {
  const { listCommunityScripts } = await import("@/server/services/community-scripts");
  const results = await Promise.all([true, true, false].map(force => listCommunityScripts({ force })));
  expect(fetchMock.mock.calls.filter(([url]) => url === site)).toHaveLength(1);
  expect(results.map(r => r.total)).toEqual([1, 1, 1]);
});

it("returns a usable page without waiting for a stalled database", async () => {
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    url.startsWith(COMMUNITY_SCRIPTS_DB + "?") ? new Promise(() => {}) : fetchMock(url, init));
  const { listCommunityScripts } = await import("@/server/services/community-scripts");
  expect(await listCommunityScripts()).toMatchObject({ total: 1, stale: false });
}, 2000);

it("returns stale data immediately, backs off after failure and honors manual refresh", async () => {
  const { listCommunityScripts } = await import("@/server/services/community-scripts");
  await listCommunityScripts();
  const old = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...old, fetchedAt: Date.now() - 7 * 3600000 }));
  vi.resetModules();
  const service = await import("@/server/services/community-scripts");
  offline = true;
  html = "";
  fetchMock.mockClear();
  const cached = await service.listCommunityScripts();
  expect(cached).toMatchObject({ total: 1, stale: true, refreshing: true });
  await vi.waitFor(async () => expect((await service.listCommunityScripts()).refreshing).toBe(false));
  for (let n = 0; n < 5; n++) expect((await service.listCommunityScripts()).stale).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect((await service.listCommunityScripts()).retryInMs).toBeGreaterThan(0);
  html = page();
  expect((await service.listCommunityScripts({ force: true })).stale).toBe(false);
});

it("fills in slow statistics without delaying the database catalog", async () => {
  categories = [category];
  records = [{ ...vm, type: SCRIPT_TYPE_IDS.vm }];
  let finish!: (value: Response) => void;
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
    url === site ? new Promise<Response>(resolve => { finish = resolve; }) : fetchMock(url, init));
  const service = await import("@/server/services/community-scripts");
  expect(await service.listCommunityScripts()).toMatchObject({ refreshing: true, hasInstallStats: false });
  expect(await service.catalogHealth()).toMatchObject({ source: "database", state: "ok" });
  finish(new Response(page()));
  await vi.waitFor(async () => expect(await service.listCommunityScripts()).toMatchObject({
    refreshing: false, scripts: [{ installs30d: 17 }],
  }));
}, 2000);

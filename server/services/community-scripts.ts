import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  COMMUNITY_SCRIPTS_CATEGORIES_DB,
  COMMUNITY_SCRIPTS_DB,
  COMMUNITY_SCRIPTS_SITE,
  communityScriptInstallCommand,
  communityScriptPageUrl,
  communityScriptRawUrl,
  filterCommunityScripts,
  isSafeCommunityScriptSlug,
  parseCommunityScriptCategory,
  parseCommunityScriptInstallStats,
  parseCommunityScriptSummary,
  type CommunityScriptCategory,
  type CommunityScriptKind,
  type CommunityScriptSummary,
} from "@/lib/community-scripts";
import { ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { readCommunityScriptsPage } from "./community-scripts-page";

const CACHE_TTL_MS = 6 * 60 * 60_000;
const PER_PAGE = 200;
const MAX_PAGES = 20;
const DISK_CACHE_DIR = process.env.PROXORA_CACHE_DIR ?? "/var/lib/proxora";
const HEALTH_FILE = path.join(DISK_CACHE_DIR, "community-scripts-status.json");
const DISK_CACHE_PATH = path.join(DISK_CACHE_DIR, "community-scripts-catalog.json");

/** Bump when CommunityScriptSummary gains fields so old disk caches get refreshed. */
const CACHE_VERSION = 2;

type CatalogCache = {
  version?: number;
  fetchedAt: number;
  source?: "database" | "page";
  hasInstallStats?: boolean;
  scripts: CommunityScriptSummary[];
  categories: CommunityScriptCategory[];
};

let cache: CatalogCache | null = null;
let diskRead: Promise<void> | undefined;
let inflight: Promise<CatalogCache> | null = null;
let loadingStats = false;
let retryAt = 0;
let failures = 0;

async function readDiskCache(): Promise<CatalogCache | null> {
  try {
    const raw = await readFile(DISK_CACHE_PATH, "utf8");
    const parsed = JSON.parse(raw) as CatalogCache;
    if (!parsed || !Array.isArray(parsed.scripts) || !Array.isArray(parsed.categories)) return null;
    if (!parsed.scripts.length || !parsed.categories.length || typeof parsed.fetchedAt !== "number") return null;
    return parsed;
  } catch {
    return null;
  }
}

async function saveJson(file: string, value: unknown): Promise<void> {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await mkdir(DISK_CACHE_DIR, { recursive: true });
    await writeFile(temp, `${JSON.stringify(value)}\n`, "utf8");
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    logger.warn({ err: error }, "Community Scripts disk cache write failed");
  }
}

async function fetchJson(url: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "Proxora/community-scripts",
    },
    signal,
  });
  if (!res.ok) throw new Error(`Community Scripts API HTTP ${res.status}`);
  return res.json();
}

async function fetchScriptRecords(signal: AbortSignal): Promise<unknown[]> {
  const out: unknown[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const params = new URLSearchParams({
      page: String(page),
      perPage: String(PER_PAGE),
      filter: "(is_deleted=false&&is_disabled=false)",
      sort: "name",
      fields:
        "id,name,slug,description,logo,type,categories,port,privileged,updateable,website,documentation,install_methods,is_deleted,is_disabled,script_created,script_updated,created,updated,has_arm,architectures,is_dev,oidc_url,platforms",
    });
    const data = (await fetchJson(`${COMMUNITY_SCRIPTS_DB}?${params}`, signal)) as {
      items?: unknown[];
      totalPages?: number;
      totalItems?: number;
    };
    if (!Array.isArray(data.items) || !data.items.length) return [];
    out.push(...data.items);
    if (!data.totalPages || page >= data.totalPages) {
      return data.totalItems == null || data.totalItems === out.length ? out : [];
    }
  }
  throw new Error("Too many Community Scripts pages");
}

async function fetchCategoryRecords(signal: AbortSignal): Promise<unknown[]> {
  const params = new URLSearchParams({ perPage: "100", sort: "sort_order" });
  const data = (await fetchJson(`${COMMUNITY_SCRIPTS_CATEGORIES_DB}?${params}`, signal)) as {
    items?: unknown[];
    totalItems?: number;
    totalPages?: number;
  };
  if (!Array.isArray(data.items) || (data.totalPages ?? 1) > 1) return [];
  return data.totalItems == null || data.totalItems === data.items.length ? data.items : [];
}

async function fetchScriptPage(signal: AbortSignal): Promise<string> {
  const res = await fetch(`${COMMUNITY_SCRIPTS_SITE}/scripts`, {
    headers: { Accept: "text/html", "User-Agent": "Proxora/community-scripts" },
    signal,
  });
  if (!res.ok) throw new Error(`Community Scripts page HTTP ${res.status}`);
  const html = await res.text();
  if (html.length > 20_000_000) throw new Error("Community Scripts page too large");
  return html;
}

function parseCatalog(records: unknown[], groups: unknown[]) {
  const scripts: CommunityScriptSummary[] = [];
  const categories: CommunityScriptCategory[] = [];
  const seen = new Set<string>();
  for (const item of records) {
    if (!item || typeof item !== "object" || !("type" in item) || item.type == null) continue;
    const script = parseCommunityScriptSummary(item as Record<string, unknown>);
    if (!script || seen.has(script.slug)) continue;
    seen.add(script.slug);
    scripts.push(script);
  }
  for (const item of groups) {
    if (!item || typeof item !== "object") continue;
    const category = parseCommunityScriptCategory(item as Record<string, unknown>);
    if (category) categories.push(category);
  }
  if (!scripts.length || !categories.length) return null;
  categories.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  return { scripts, categories };
}

async function within<T>(task: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([task, new Promise<T>(resolve => {
      timer = setTimeout(() => resolve(fallback), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function applyStats(catalog: CatalogCache, html: string) {
  const stats = parseCommunityScriptInstallStats(html);
  if (!stats.size) return;
  for (const script of catalog.scripts) script.installs30d = stats.get(script.slug) ?? 0;
  catalog.hasInstallStats = true;
}

async function fetchCatalog() {
  // One deadline across every page. Prefer richer API data, but never let
  // optional statistics or a stalled API hold up an already usable catalog.
  const signal = AbortSignal.timeout(8_000);
  const database = Promise.all([fetchScriptRecords(signal), fetchCategoryRecords(signal)])
    .then(records => parseCatalog(...records)).catch(() => null);
  const page = fetchScriptPage(signal).catch(() => "");
  const first = await Promise.race([database, page]);
  let catalog = typeof first === "string" ? await within(database, 500, null) : first;
  let statsSource = typeof first === "string" ? first : catalog ? await within(page, 150, "") : await page;
  let source: CatalogCache["source"] = "database";
  if (!catalog) {
    try {
      const data = readCommunityScriptsPage(statsSource);
      catalog = parseCatalog(data.scripts, data.categories);
      if (catalog) source = "page";
      statsSource = data.payload;
    } catch {
      // A malformed page must not prevent use of a slower, valid database.
    }
    catalog ??= await database;
    if (!catalog) throw new Error("No usable Community Scripts catalog");
  }
  const next: CatalogCache = { version: CACHE_VERSION, source, fetchedAt: Date.now(), hasInstallStats: false, ...catalog };
  applyStats(next, statsSource);
  return { next, lateStats: statsSource ? null : page };
}

type CatalogStatus = { lastSuccess: number | null; durationMs: number; source: CatalogCache["source"]; failed: boolean };

export async function catalogHealth() {
  try {
    const status = JSON.parse(await readFile(HEALTH_FILE, "utf8")) as CatalogStatus;
    const state = status.failed ? "failed" : !status.lastSuccess || Date.now() - status.lastSuccess >= CACHE_TTL_MS ? "stale" : "ok";
    return { state, lastSuccess: status.lastSuccess, source: status.source, durationMs: status.durationMs } as const;
  } catch {
    return null;
  }
}

async function refreshCatalog(): Promise<CatalogCache> {
  const start = Date.now();
  try {
    const { next, lateStats } = await fetchCatalog();
    cache = next;
    failures = retryAt = 0;
    await saveJson(DISK_CACHE_PATH, next);
    loadingStats = Boolean(lateStats);
    if (lateStats) {
      void lateStats.then(async html => {
        if (next !== cache || !html) return;
        applyStats(next, html);
        if (next.hasInstallStats) await saveJson(DISK_CACHE_PATH, next);
      }).catch(error => {
        logger.warn({ err: error }, "Community Scripts statistics unavailable");
      }).finally(() => {
        if (next === cache) loadingStats = false;
      });
    }
  } catch (error) {
    retryAt = Date.now() + Math.min(300_000, 30_000 * 2 ** failures++);
    if (!cache) throw error;
    logger.warn({ err: error }, "Community Scripts refresh failed; using stale cache");
  } finally {
    await saveJson(HEALTH_FILE, {
      failed: failures > 0, lastSuccess: cache?.fetchedAt || null,
      durationMs: Date.now() - start, source: cache?.source,
    } satisfies CatalogStatus);
  }
  return cache;
}

async function loadCatalog(force = false, background = false): Promise<CatalogCache> {
  // Share the initial disk read, then let each caller decide if it needs a refresh.
  diskRead ??= readDiskCache().then((disk) => {
    if (disk) cache = disk.version === CACHE_VERSION ? disk : { ...disk, fetchedAt: 0 };
  });
  await diskRead;
  if (!force && !failures && cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS) return cache;
  if (!force && Date.now() < retryAt) {
    if (cache) return cache;
    throw new Error("Community Scripts temporarily unavailable");
  }
  inflight ??= refreshCatalog().finally(() => {
    inflight = null;
  });
  return background && cache && !force ? cache : inflight;
}

export async function listCommunityScripts(opts?: {
  query?: string;
  categoryId?: string;
  kind?: CommunityScriptKind | "all";
  force?: boolean;
}): Promise<{
  scripts: CommunityScriptSummary[];
  categories: CommunityScriptCategory[];
  fetchedAt: number;
  total: number;
  stale: boolean;
  refreshing: boolean;
  retryInMs?: number;
  hasInstallStats: boolean;
}> {
  const catalog = await loadCatalog(opts?.force === true, true);
  const filtered = filterCommunityScripts(catalog.scripts, {
    query: opts?.query,
    categoryId: opts?.categoryId,
    kind: opts?.kind,
  });
  return {
    scripts: filtered,
    categories: catalog.categories,
    fetchedAt: catalog.fetchedAt,
    total: catalog.scripts.length,
    hasInstallStats: catalog.hasInstallStats === true,
    retryInMs: failures ? Math.max(1000, retryAt - Date.now()) : undefined,
    refreshing: inflight !== null || loadingStats,
    stale: failures > 0 || Date.now() - catalog.fetchedAt >= CACHE_TTL_MS,
  };
}

export async function getCommunityScript(slug: string): Promise<CommunityScriptSummary | null> {
  if (!isSafeCommunityScriptSlug(slug)) return null;
  const catalog = await loadCatalog();
  return catalog.scripts.find((item) => item.slug === slug) ?? null;
}

export async function assertCommunityScriptInstallable(slug: string, confirmedSource?: string): Promise<{
  script: CommunityScriptSummary;
  command: string;
  sourceUrl: string;
  pageUrl: string;
}> {
  const script = await getCommunityScript(slug);
  if (!script) throw new Error("Script not found");
  const sourceUrl = communityScriptRawUrl(script.kind, script.slug, script.isDev);
  // Never fetch a client-supplied URL. Old clients only previewed stable scripts.
  if ((script.isDev || confirmedSource !== undefined) && confirmedSource !== sourceUrl) {
    throw new ValidationError("Script-Quelle geändert. Bitte den Katalog aktualisieren und die Quelle erneut prüfen.");
  }
  const head = await fetch(sourceUrl, {
    method: "HEAD",
    headers: { "User-Agent": "Proxora/community-scripts" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!head.ok) {
    throw new Error(`Install script missing upstream (${head.status}): ${sourceUrl}`);
  }
  return {
    script,
    command: communityScriptInstallCommand(script.kind, script.slug, script.isDev),
    sourceUrl,
    pageUrl: communityScriptPageUrl(script.slug),
  };
}

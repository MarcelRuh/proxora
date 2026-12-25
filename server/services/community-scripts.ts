import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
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
const DISK_CACHE_PATH = path.join(DISK_CACHE_DIR, "community-scripts-catalog.json");

/** Bump when CommunityScriptSummary gains fields so old disk caches get refreshed. */
const CACHE_VERSION = 2;

type CatalogCache = {
  version?: number;
  fetchedAt: number;
  hasInstallStats?: boolean;
  scripts: CommunityScriptSummary[];
  categories: CommunityScriptCategory[];
};

let cache: CatalogCache | null = null;
let diskRead: Promise<void> | undefined;
let inflight: Promise<CatalogCache> | null = null;
let servedStale = false;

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

async function writeDiskCache(next: CatalogCache): Promise<void> {
  try {
    await mkdir(DISK_CACHE_DIR, { recursive: true });
    const temp = `${DISK_CACHE_PATH}.${randomUUID()}.tmp`;
    await writeFile(temp, `${JSON.stringify(next)}\n`, "utf8");
    await rename(temp, DISK_CACHE_PATH);
  } catch (error) {
    logger.warn({ err: error }, "Community Scripts disk cache write failed");
  }
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "Proxora/community-scripts",
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Community Scripts API HTTP ${res.status}`);
  return res.json();
}

async function fetchScriptRecords(): Promise<unknown[]> {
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
    const data = (await fetchJson(`${COMMUNITY_SCRIPTS_DB}?${params}`)) as {
      items?: unknown[];
      totalPages?: number;
    };
    if (!Array.isArray(data.items) || !data.items.length) return [];
    out.push(...data.items);
    if (!data.totalPages || page >= data.totalPages) return out;
  }
  throw new Error("Too many Community Scripts pages");
}

async function fetchCategoryRecords(): Promise<unknown[]> {
  const params = new URLSearchParams({ perPage: "100", sort: "sort_order" });
  const data = (await fetchJson(`${COMMUNITY_SCRIPTS_CATEGORIES_DB}?${params}`)) as {
    items?: unknown[];
  };
  return Array.isArray(data.items) ? data.items : [];
}

async function fetchScriptPage(): Promise<string> {
  const res = await fetch(`${COMMUNITY_SCRIPTS_SITE}/scripts`, {
    headers: { Accept: "text/html", "User-Agent": "Proxora/community-scripts" },
    signal: AbortSignal.timeout(30_000),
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

async function fetchCatalog(): Promise<CatalogCache> {
  // Prefer the richer records when available. PocketBase can also return HTTP
  // 200 with no rows. Reuse the page already loaded for popularity sorting.
  const [database, page] = await Promise.allSettled([
    Promise.all([fetchScriptRecords(), fetchCategoryRecords()]),
    fetchScriptPage(),
  ]);
  let catalog = database.status === "fulfilled" ? parseCatalog(...database.value) : null;
  let statsSource = page.status === "fulfilled" ? page.value : "";
  if (!catalog) {
    if (page.status === "rejected") throw page.reason;
    const data = readCommunityScriptsPage(page.value);
    catalog = parseCatalog(data.scripts, data.categories);
    if (!catalog) throw new Error("Empty Community Scripts catalog");
    statsSource = data.payload;
  }
  const stats = parseCommunityScriptInstallStats(statsSource);
  if (stats.size) {
    for (const script of catalog.scripts) script.installs30d = stats.get(script.slug) ?? 0;
  }
  return { version: CACHE_VERSION, fetchedAt: Date.now(), hasInstallStats: stats.size > 0, ...catalog };
}

async function refreshCatalog(): Promise<CatalogCache> {
  try {
    cache = await fetchCatalog();
    servedStale = false;
    await writeDiskCache(cache);
  } catch (error) {
    if (!cache) throw error;
    servedStale = true;
    logger.warn({ err: error }, "Community Scripts refresh failed; using stale cache");
  }
  return cache;
}

async function loadCatalog(force = false): Promise<CatalogCache> {
  // Share the initial disk read, then let each caller decide if it needs a refresh.
  diskRead ??= readDiskCache().then((disk) => {
    if (disk) cache = disk.version === CACHE_VERSION ? disk : { ...disk, fetchedAt: 0 };
  });
  await diskRead;
  if (inflight) return inflight;
  if (!force && cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS) return cache;
  inflight = refreshCatalog().finally(() => {
    inflight = null;
  });
  return inflight;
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
  hasInstallStats: boolean;
}> {
  const catalog = await loadCatalog(opts?.force === true);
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
    stale: servedStale || Date.now() - catalog.fetchedAt >= CACHE_TTL_MS,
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

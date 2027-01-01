// Exercise the real CSS, controls and responsive layout, using only local fixtures.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import tailwind from "@tailwindcss/postcss";
import postcss from "postcss";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const themes = ["operator", "atelier", "brutal", "harbor", "atlas", "standard"];
const { outputFiles } = await build({
  entryPoints: ["tests/theme-browser.tsx"], bundle: true, write: false, jsx: "automatic",
  external: ["@novnc/novnc/*"],
  outdir: "dist", loader: { ".module.css": "local-css" },
  define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' },
  plugins: [{
    name: "standalone",
    setup(builder) {
      builder.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "navigation", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
        contents: "export const useRouter = () => ({}), usePathname = () => location.pathname",
      }));
    },
  }],
});
const js = outputFiles.find(file => file.path.endsWith(".js")).text;
const from = resolve("app/globals.css");
const globals = (await postcss([tailwind()]).process(readFileSync(from, "utf8"), { from })).css;
const css = globals + (outputFiles.find(file => file.path.endsWith(".css"))?.text ?? "");

// Use the same injected CSS as the shipped desktop client, including its height rules.
const titlebar = readFileSync("desktop/src-tauri/src/titlebar.rs", "utf8").split('r##"')[1].split('"##;')[0];
const gb = 2 ** 30;
const hosts = ["helios", "nova", "orion"].map((name, i) => ({
  id: name, name, origin: "LOCAL", connectionState: "ONLINE", proxmoxVersion: "9.1",
  cpu: [0.18, 0.47, 0.12][i], cpuCores: 8, cpuTempC: [42, 54, 46][i], cpuTempState: "value",
  memUsed: [12, 21, 9][i] * gb, memTotal: 32 * gb,
  diskUsed: [384, 128, 576][i] * gb, diskTotal: 1024 * gb, uptime: 87000 * (i + 2),
}));
const ok = { state: "ok", lastSuccess: Date.UTC(2026, 11, 31, 2) };
const fixtures = {
  "/api/dashboard": {
    hosts: { items: hosts, total: 3, online: 3 },
    virtualization: { vms: 6, lxc: 12, running: 17 },
    resources: { cpu: 0.26, memUsed: 42 * gb, memTotal: 96 * gb, diskUsed: 1088 * gb, diskTotal: 3072 * gb },
  },
  "/api/updates/summary": { total: 3, hosts: [{ id: "nova", count: 3 }] },
  "/api/system/operations": { catalog: { ...ok, durationMs: 120, source: "database" }, backups: { backup: ok, restore: ok } },
  "/api/system/self-update": { currentVersion: version, remoteVersion: version },
  "/api/embeds": { apps: [{ id: "files", name: "Dateien" }] },
};

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium" });
try {
  const page = await browser.newPage({ reducedMotion: "reduce", timezoneId: "Europe/Berlin" });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    const { pathname } = new URL(route.request().url());
    if (route.request().isNavigationRequest()) {
      return route.fulfill({ contentType: "text/html", body:
        '<!doctype html><html lang="de" class="dark"><title>Proxora</title><style>' + css +
        '</style><body class="antialiased"><div id="root"></div></body></html>' });
    }
    if (/^\/brand\/proxora-(icon|logo)-mark.png$/.test(pathname)) return route.fulfill({ path: "public" + pathname });
    const font = pathname.match(/\/([\w-]+)-latin-wght-normal.woff2$/);
    if (font) return route.fulfill({
      path: "node_modules/@fontsource-variable/" + font[1] + "/files/" + font[0].slice(1),
    });
    return fixtures[pathname] ? route.fulfill({ json: fixtures[pathname] }) : route.abort();
  });
  async function visit(path, width = 1440) {
    await page.setViewportSize({ width, height: 960 });
    await page.goto("http://proxora.test/" + path);
    await page.addScriptTag({ content: js });
    const marker = path === "dashboard" ? 'a[href="/hosts/nova"]' :
      path === "details" ? ".vnc-shell" : "[data-theme-choice]";
    await page.locator(marker).first().waitFor();
    await page.evaluate(() => document.fonts.ready);
  }
  async function checkControls(theme) {
    await page.addScriptTag({ path: "node_modules/axe-core/axe.min.js" });
    const violations = await page.evaluate(async () => (await window.axe.run("main", {
      runOnly: ["button-name", "color-contrast", "label", "aria-progressbar-name"],
    })).violations.map(v => [v.id, v.nodes.map(n => [n.target, n.failureSummary])]));
    assert.deepEqual(violations, [], theme + " " + page.url() + " " + JSON.stringify(violations));
  }
  async function desktop() {
    await page.evaluate(() => {
      window.__TAURI__ = { core: { invoke: async () => {} } };
    });
    await page.addScriptTag({ content: titlebar });
    await page.locator("html[data-desktop-chrome]").waitFor();
  }
  async function fits(theme) {
    const wide = await page.locator("body, .app-main, main, .proxora-panel").evaluateAll(els =>
      els.filter(e => e.scrollWidth > e.clientWidth + 1).map(e => [e.className, e.scrollWidth, e.clientWidth]));
    assert.deepEqual(wide, [], theme + " overflow " + JSON.stringify(wide));
  }

  for (const theme of themes) {
    await visit("settings");
    const button = page.locator('[data-theme-choice="' + theme + '"]');
    await button.focus();
    await page.keyboard.press("Enter");
    await page.locator('html[data-ui="' + theme + '"]').waitFor();
    assert.equal(await button.getAttribute("aria-pressed"), "true");
    await fits(theme);
    await visit("details");
    await checkControls(theme);
    await visit("login", 320);
    assert.equal(await button.getAttribute("aria-pressed"), "true");
    await fits(theme);
    await checkControls(theme);
    await page.setViewportSize({ width: 1100, height: 750 });
    await page.getByRole("heading", { name: /proxora/i, level: 1 }).waitFor();
    if (["atlas", "atelier", "brutal"].includes(theme)) {
      const title = await page.locator("h1").boundingBox();
      const input = await page.locator("#username").boundingBox();
      assert.ok(title.x + title.width < input.x);
    }
    await desktop();
    await page.setViewportSize({ width: 1100, height: 480 });
    assert.ok(await page.locator(".login-shell").evaluate(e => getComputedStyle(e).overflowY === "auto"));
    await page.locator('button[lang="en"]').scrollIntoViewIfNeeded();
    assert.ok(await page.locator('button[lang="en"]').evaluate(e => e.getBoundingClientRect().bottom <= innerHeight));
    await visit("dashboard");
    assert.equal(await page.locator("html").getAttribute("data-ui"), theme);
    await fits(theme);
    await checkControls(theme);
    const box = selector => page.locator(selector).first().boundingBox();
    const summary = await box('.fleet-summary');
    const first = await box('.host-load');
    const second = await page.locator('.host-load').nth(1).boundingBox();
    const reading = await box('.fleet-reading [role="progressbar"]');
    assert.equal(first.x > summary.x + summary.width - 1, theme === "atelier");
    const title = await box(".host-name");
    const metrics = await box(".host-metrics");
    assert.equal(metrics.x >= title.x + title.width && second.y > first.y, theme === "operator");
    assert.equal(reading.height === reading.width, theme === "harbor");
    assert.equal((await box(".app-sidebar")).width === 1440, theme === "atlas");
    if (theme === "atelier") assert.match(await page.locator("h1").evaluate(e => getComputedStyle(e).fontFamily), /Source Serif/);
    if (theme === "brutal") assert.match(await page.locator(".fleet-tile").first().evaluate(e => getComputedStyle(e).boxShadow), /px/);
    assert.equal(await page.locator(".proxora-stat.text-warning").evaluate(e =>
      getComputedStyle(e).webkitTextFillColor === getComputedStyle(e).color), true);
    if (theme === "atlas") {
      const group = page.getByRole("button", { name: "System", exact: true });
      await group.press("Enter");
      await page.locator('nav a[href="/settings"]').waitFor();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Escape");
      assert.ok(await group.evaluate(e => e === document.activeElement));
      await group.click();
      await page.locator("h1").click();
      assert.equal(await group.getAttribute("aria-expanded"), "false");
    }
    await desktop();
    assert.ok(await page.locator(".app-sidebar").evaluate(e => e.getBoundingClientRect().bottom <= innerHeight));
    assert.ok((await box(".app-main")).height >= 820, theme + " desktop workspace clipped");
    for (const width of [1024, 390, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await fits(theme);
    }
    await page.locator(".app-main header button[aria-expanded]").click();
    await page.locator('nav a[href="/stack/files"]').waitFor();
    await page.locator('nav a[href="/settings"]').scrollIntoViewIfNeeded();
    assert.ok(await page.locator('nav a[href="/settings"]').evaluate(e => e.getBoundingClientRect().left >= 0));
    await page.keyboard.press("Escape");
    await page.locator("header button[aria-expanded=false]:focus").waitFor();
    console.log("OK", theme, "picker, persistence, dashboard, navigation");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

// Mount the real pages with local fixtures. Never contact a hypervisor.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { buildSync } from "esbuild";
import { chromium } from "playwright-core";

const bundle = buildSync({
  entryPoints: ["tests/browser.tsx"], bundle: true, write: false, jsx: "automatic",
  define: { "process.env": "{}", "process.env.NODE_ENV": '"production"' },
}).outputFiles[0].text;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium" });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  const network = { id: "192.168.178.0", prefix: 24, gateway: "192.168.178.1" };
  let complete = false;
  let catalogRequests = 0;
  let starts = 0;
  page.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
  await page.addInitScript(() => {
    window.inputs = [];
    window.WebSocket = class {
      static OPEN = 1;
      readyState = 1;
      constructor() { window.socket = this; }
      close() { this.readyState = 3; }
      send(raw) {
        const message = JSON.parse(raw);
        if (message.type === "input") window.inputs.push(message.data);
      }
    };
  });
  await page.route("**/*", route => {
    const { pathname, searchParams } = new URL(route.request().url());
    const reply = json => route.fulfill({ json });
    if (route.request().isNavigationRequest()) {
      return route.fulfill({ contentType: "text/html", body: '<!doctype html><html lang="de"><title>Proxora</title><main></main></html>' });
    }
    if (pathname === "/api/community-scripts") {
      const cached = ++catalogRequests === 1;
      return reply({
        total: 1, stale: cached, refreshing: cached, fetchedAt: Date.now() - (cached ? 25_200_000 : 0),
        categories: [{ id: "c", name: "Tools", sortOrder: 1 }],
        scripts: [{ slug: "demo", name: cached ? "Cached demo" : "Fresh demo", kind: "ct",
          description: "Test", categories: ["c"], categoryIds: ["c"], architectures: [] }],
      });
    }
    if (pathname === "/api/hosts") return reply({ hosts: [{ id: "one", name: "Demo", origin: "LOCAL" }] });
    if (pathname.endsWith("/options")) {
      if (searchParams.has("ips")) return reply({
        usedIps: starts ? ["192.168.178.253", "192.168.178.252"] : ["192.168.178.253"],
        usedVmids: [], nextid: complete ? (starts ? 251 : 252) : null,
        uncheckedNetworks: complete ? [] : [network.id],
      });
      return reply({ nodes: [{ node: "demo" }], storage: [{ storage: "local", content: "rootdir" }],
        bridges: [{ iface: "vmbr0" }], networks: [network], isos: [], nextid: 253,
        templates: [{ volid: "local:vztmpl/test.tar.zst" }] });
    }
    if (pathname.endsWith("/lxc")) {
      starts++;
      assert.equal(route.request().postDataJSON().vmid, 252);
      return route.fulfill({ status: 409, json: { error: "Simulated conflict" } });
    }
    if (pathname === "/api/system/operations") return reply({
      catalog: { state: "ok", source: "page", durationMs: 120, lastSuccess: Date.now() },
      backups: {
        backup: { state: "failed", lastSuccess: Date.now() - 86400000 },
        restore: { state: "ok", lastSuccess: Date.now() },
      },
    });
    if (pathname === "/api/audit") {
      const more = !searchParams.get("cursor");
      const action = searchParams.get("q") === "db" && searchParams.get("result") === "FAILURE"
        ? more ? "db.new" : "db.old" : "other";
      return reply({ logs: [{ id: action, action, result: "FAILURE", createdAt: new Date().toISOString() }],
        nextCursor: more ? action : null });
    }
    return route.abort();
  });
  async function visit(path) {
    await page.goto("http://proxora.test/" + path);
    await page.addScriptTag({ content: bundle });
  }
  await visit("catalog");
  await page.getByText("Cached demo", { exact: true }).first().waitFor();
  await page.getByRole("status").filter({ hasText: "Katalog" }).waitFor();
  await page.getByText("Fresh demo", { exact: true }).first().waitFor();
  assert.equal(catalogRequests, 2);
  console.log("OK catalog refresh");

  await visit("operations");
  await page.getByText("Fehlgeschlagen", { exact: true }).waitFor();
  const values = await page.locator("dd").allTextContents();
  assert.match(values[0], /Fehlgeschlagen/);
  assert.match(values[1], /Erfolgreich/);
  assert.match(values[2], /120 ms/);
  assert.equal(await page.locator("time").count(), 3);
  console.log("OK operations");

  await visit("create");
  await page.getByText(/IP-Prüfung ist unvollständig/).waitFor();
  const id = page.getByLabel("ID", { exact: true });
  assert.equal(await id.inputValue(), "");
  await page.getByLabel("Hostname", { exact: true }).fill("test");
  await page.locator('input[type="password"]').fill("secret123");
  await page.locator("select").filter({ hasText: "test.tar.zst" }).selectOption({ index: 1 });
  complete = true;
  await page.getByRole("button", { name: "Erneut versuchen" }).click();
  await page.waitForFunction(input => input.value === "252", await id.elementHandle());
  await page.locator('input').evaluateAll(fields => fields.map(f => f.value)).then(values => {
    assert.ok(values.includes("192.168.178.252/24"));
    assert.ok(values.includes("test"));
  });
  const create = page.locator("button").filter({ hasText: /Erstellen|erstellen/ }).last();
  await id.fill("254");
  assert.ok(await create.isDisabled());
  await id.fill("252");
  await create.click();
  await page.getByText("Simulated conflict").first().waitFor();
  await page.waitForFunction(input => input.value === "251", await id.elementHandle());
  assert.ok(await page.locator("input").evaluateAll(fields => fields.some(f => f.value === "192.168.178.251/24")));
  assert.equal(starts, 1);
  console.log("OK LXC incomplete inventory, retry and submit");

  await visit("audit");
  await page.getByRole("searchbox").fill("db");
  await page.getByRole("combobox").selectOption("FAILURE");
  await page.getByRole("button", { name: "Suchen" }).click();
  await page.getByText("db.new").waitFor();
  await page.getByRole("button", { name: "Ältere Einträge laden" }).click();
  await page.getByText("db.old").waitFor();
  assert.equal(await page.locator("tbody tr").count(), 2);
  console.log("OK audit filter and pagination");

  await visit("console");
  await page.waitForFunction(() => window.socket?.onmessage !== undefined);
  await page.addScriptTag({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    assert.deepEqual(await page.evaluate(async () => (await window.axe.run("main", {
      runOnly: ["button-name"],
    })).violations.map(v => v.id)), []);
    for (const name of ["Schrift verkleinern", "Schrift vergrößern", "Konsole neu verbinden", "Vollbild öffnen"]) {
      await page.getByRole("button", { name }).waitFor();
    }
  }
  const receive = data => page.evaluate(data => window.socket.onmessage({ data }), data);
  await receive(JSON.stringify({ type: "status", status: "connected" }));
  await receive("Password: ");
  await page.waitForTimeout(600);
  assert.deepEqual(await page.evaluate(() => window.inputs), []);
  await receive("\r\nroot@demo:~# ");
  await page.waitForFunction(() => window.inputs.length);
  await receive("\r\nroot@demo:~# ");
  await page.waitForTimeout(600);
  assert.deepEqual(await page.evaluate(() => window.inputs), ["echo test\r"]);
  console.log("OK console labels and single input at shell prompt");

  // Run the desktop's actual injected title bar with a recorded IPC channel.
  await page.goto("http://proxora.test/desktop");
  const titlebar = readFileSync("desktop/src-tauri/src/titlebar.rs", "utf8").split('r##"')[1].split('"##;')[0];
  await page.evaluate(() => {
    window.__TAURI__ = { core: { invoke: async command => { window.inputs.push(command); } } };
  });
  await page.addScriptTag({ content: titlebar });
  const offer = () => page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("proxora-update", { detail: { status: "available", version: "3.0.0" } }));
  });
  const installs = () => page.evaluate(() => window.inputs.filter(cmd => cmd === "install_update").length);
  await offer();
  await page.getByRole("button", { name: "Later" }).click();
  assert.equal(await installs(), 0);
  await offer();
  await page.getByRole("button", { name: "Install and restart…" }).click();
  assert.equal(await installs(), 1);
  assert.deepEqual(errors, []);
  console.log("OK desktop update deferred until confirmation request");
} catch (error) {
  console.log((await browser.contexts()[0]?.pages()[0]?.locator("main").innerText())?.slice(0, 590));
  throw error;
} finally {
  await browser.close();
}

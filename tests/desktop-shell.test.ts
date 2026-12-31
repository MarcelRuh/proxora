import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("keeps update installation behind native confirmation for both WebView entry points", () => {
  const rust = readFileSync("desktop/src-tauri/src/lib.rs", "utf8");
  const calls = rust.split("\n").filter(line => line.includes("spawn_update_install(") && !line.startsWith("fn "));
  expect(calls.map(line => line.trim())).toEqual(['"confirm_install" => spawn_update_install(app),']);
  expect(rust).toContain('window.popup_menu(&menu.0)');
  expect(rust).toContain('.text("confirm_install",');
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { messages, translate, type Locale, type MessageKey } from "@/lib/i18n/messages";
import { DEFAULT_UI_THEME, isUiTheme, parseUiTheme, UI_THEME_BOOTSTRAP, UI_THEME_STORAGE_KEY, UI_THEMES, type UiTheme } from "@/lib/ui-theme";

const state = vi.hoisted(() => ({ locale: "de", uiTheme: "standard" }));

vi.mock("@/components/i18n/locale-provider", () => ({
  useI18n: () => ({ locale: state.locale, t: (key: MessageKey) => translate(state.locale as Locale, key) }),
}));
vi.mock("@/components/theme/ui-theme-provider", () => ({
  useUiTheme: () => ({ uiTheme: state.uiTheme, setUiTheme: () => {} }),
}));

import { THEME_COPY, UiThemePicker } from "@/components/theme/ui-theme-picker";
import { UiThemeSelect } from "@/components/theme/ui-theme-select";

/** Runs the inline script against a stand-in page and returns the theme it puts on <html>. */
function bootstrap(readStorage: (key: string) => string | null) {
  let applied: string | null = null;
  const setAttribute = (name: string, value: string) => {
    if (name === "data-ui") applied = value;
  };
  const page = { documentElement: { setAttribute } };
  new Function("localStorage", "document", UI_THEME_BOOTSTRAP)({ getItem: readStorage }, page);
  return applied;
}

describe("ui themes", () => {
  it("keeps standard as the default and every saved id valid", () => {
    expect(DEFAULT_UI_THEME).toBe("standard");
    expect(UI_THEMES).toEqual(["standard", "operator", "atelier", "brutal", "harbor", "atlas"]);
    for (const theme of UI_THEMES) {
      expect(isUiTheme(theme)).toBe(true);
      expect(parseUiTheme(theme)).toBe(theme);
    }
    expect(isUiTheme("neon")).toBe(false);
    expect(parseUiTheme("nope")).toBe("standard");
    expect(parseUiTheme(null)).toBe("standard");
  });

  it("bootstraps saved themes and falls back to standard", () => {
    expect(UI_THEME_STORAGE_KEY).toBe("proxora-ui-theme");
    for (const theme of UI_THEMES) {
      expect(bootstrap((key) => (key === "proxora-ui-theme" ? theme : null))).toBe(theme);
    }
    expect(bootstrap(() => "neon")).toBe("standard");
    expect(bootstrap(() => null)).toBe("standard");
    expect(bootstrap(() => { throw new Error("storage blocked"); })).toBe("standard");
  });

  it("describes every theme in German and English", () => {
    for (const locale of ["de", "en"] as const) {
      const bodies = UI_THEMES.map((theme) => messages[locale][THEME_COPY[theme].body]);
      expect(bodies.every(Boolean)).toBe(true);
      expect(new Set(bodies).size).toBe(UI_THEMES.length);
      expect(UI_THEMES.map((theme) => messages[locale][THEME_COPY[theme].name])).toEqual([
        "Standard", "Operator", "Atelier", "Brutal", "Harbor", "Atlas",
      ]);
    }
  });
});

describe.each([
  ["settings picker", () => renderToStaticMarkup(createElement(UiThemePicker))],
  ["login select", () => renderToStaticMarkup(createElement(UiThemeSelect))],
] as const)("%s", (_name, render) => {
  const buttons = (html: string) => html.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
  const optionFor = (html: string, theme: UiTheme) =>
    buttons(html).find((button) => button.includes(`data-theme-choice="${theme}"`)) ?? "";

  beforeEach(() => {
    state.locale = "de";
    state.uiTheme = "standard";
  });

  it("offers each theme once, in order, as a plain button in a named group", () => {
    const html = render();
    expect(html).toMatch(/role="group"[^>]*aria-label="Darstellung"/);
    expect([...html.matchAll(/data-theme-choice="(\w+)"/g)].map((match) => match[1])).toEqual([...UI_THEMES]);
    expect(buttons(html)).toHaveLength(UI_THEMES.length);
    for (const button of buttons(html)) expect(button).toMatch(/^<button[^>]*type="button"/);
  });

  it.each(UI_THEMES)("marks only %s as selected, with more than colour", (theme) => {
    state.uiTheme = theme;
    const html = render();
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(optionFor(html, theme)).toContain('aria-pressed="true"');
    expect(html.match(/data-theme-check/g)).toHaveLength(1);
    expect(optionFor(html, theme)).toContain("data-theme-check");
  });

  it.each(["de", "en"] as const)("shows a visible name next to a decorative preview (%s)", (locale) => {
    state.locale = locale;
    const html = render();
    for (const theme of UI_THEMES) {
      const option = optionFor(html, theme);
      expect(option).toContain(`>${messages[locale][THEME_COPY[theme].name]}</span>`);
      const preview = option.match(/<span[^>]*data-ui="(\w+)"[^>]*>/);
      expect(preview?.[1]).toBe(theme);
      expect(preview?.[0]).toContain('aria-hidden="true"');
    }
  });

  it("draws a different layout per theme without loading anything", () => {
    const html = render();
    const drawings = UI_THEMES.map((theme) => optionFor(html, theme).match(/<svg[\s\S]*?<\/svg>/)?.[0] ?? "");
    expect(drawings.every(Boolean)).toBe(true);
    expect(new Set(drawings).size).toBe(UI_THEMES.length);
    expect(html).not.toMatch(/<img|<image|\ssrc=|href=|url\((?!#)/);
  });

  it("keeps markup valid and off the retired global classes", () => {
    const html = render();
    for (const button of buttons(html)) expect(button).not.toMatch(/<(div|p|h\d)\b/);
    expect(html).not.toMatch(/ui-preview|ui-theme-(card|chip)/);
  });
});

describe("settings picker names", () => {
  it("names each option by its title and describes it by its text", () => {
    const html = renderToStaticMarkup(createElement(UiThemePicker));
    for (const theme of UI_THEMES) {
      const tag = html.match(new RegExp(`<button[^>]*data-theme-choice="${theme}"[^>]*>`))?.[0] ?? "";
      const nameId = tag.match(/aria-labelledby="([^"]+)"/)?.[1];
      const bodyId = tag.match(/aria-describedby="([^"]+)"/)?.[1];
      expect(html).toContain(`id="${nameId}"`);
      expect(html.split(`id="${nameId}"`)[1]).toMatch(new RegExp(`^[^>]*>${messages.de[THEME_COPY[theme].name]}<`));
      expect(html).toContain(`id="${bodyId}"`);
      expect(html.split(`id="${bodyId}"`)[1]).toContain(messages.de[THEME_COPY[theme].body]);
    }
  });
});

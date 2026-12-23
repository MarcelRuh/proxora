"use client";

import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { DEFAULT_UI_THEME, parseUiTheme, UI_THEME_STORAGE_KEY, type UiTheme } from "@/lib/ui-theme";
import { createStoredPreference } from "@/components/use-stored-preference";

const { usePreference: useSavedTheme, set: setUiTheme } = createStoredPreference(UI_THEME_STORAGE_KEY, parseUiTheme);

type UiThemeValue = {
  uiTheme: UiTheme;
  setUiTheme: (theme: UiTheme) => void;
};

const UiThemeContext = createContext<UiThemeValue | null>(null);

function applyTheme(theme: UiTheme) {
  document.documentElement.setAttribute("data-ui", theme);
}

export function UiThemeProvider({ children }: { children: ReactNode }) {
  const saved = useSavedTheme();
  const uiTheme = saved ?? DEFAULT_UI_THEME;

  useEffect(() => {
    // Preserve the bootstrap theme until the client snapshot is available.
    if (saved !== null) applyTheme(saved);
  }, [saved]);

  const value = useMemo(() => ({ uiTheme, setUiTheme }), [uiTheme]);
  return <UiThemeContext.Provider value={value}>{children}</UiThemeContext.Provider>;
}

export function useUiTheme() {
  const ctx = useContext(UiThemeContext);
  if (!ctx) throw new Error("useUiTheme must be used within UiThemeProvider");
  return ctx;
}

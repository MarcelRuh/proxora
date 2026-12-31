export type ProxoraDesktopBridge = {
  version?: string;
  openExternal?: (url: string) => void;
};

declare global {
  interface Window {
    ProxoraDesktop?: ProxoraDesktopBridge;
  }
}

/**
 * Open an external https URL.
 * Prefers native bridges; otherwise uses main-frame navigation so Android/Tauri
 * can intercept and open the system browser (or a normal browser navigates there).
 */
export function openExternalUrl(url: string): boolean {
  if (typeof window === "undefined") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;

  try {
    const android = window.ProxoraAndroid;
    if (android && typeof android.openExternal === "function") {
      android.openExternal(trimmed);
      return true;
    }
    const desktop = window.ProxoraDesktop;
    if (desktop && typeof desktop.openExternal === "function") {
      desktop.openExternal(trimmed);
      return true;
    }
  } catch {
    /* fall through */
  }

  try {
    window.location.assign(trimmed);
    return true;
  } catch {
    return false;
  }
}

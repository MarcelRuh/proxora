import { parseProxoraAndroidVersion } from "@/lib/android-apk";

/** Old Android APKs expose ProxoraAndroid without openExternal. */
export function androidShellNeedsUpdate(): boolean {
  if (typeof window === "undefined") return false;
  const version = parseProxoraAndroidVersion(navigator.userAgent);
  if (!version) return false;
  if (!window.ProxoraAndroid) return true;
  return typeof window.ProxoraAndroid.openExternal !== "function";
}

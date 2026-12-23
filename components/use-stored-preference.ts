"use client";

import { useSyncExternalStore } from "react";

/** One store per preference. Other tabs send storage events, the writing tab notifies directly. */
export function createStoredPreference<T extends string>(key: string, parse: (raw: string | null) => T) {
  const listeners = new Set<() => void>();
  let inMemory: T | undefined;

  function read() {
    if (inMemory !== undefined) return inMemory;
    try {
      return parse(window.localStorage.getItem(key));
    } catch {
      return parse(null);
    }
  }

  function subscribe(notify: () => void) {
    function changed(event: StorageEvent) {
      if (event.key === key || event.key === null) notify();
    }
    listeners.add(notify);
    window.addEventListener("storage", changed);
    return () => {
      listeners.delete(notify);
      window.removeEventListener("storage", changed);
    };
  }

  function set(value: T) {
    try {
      window.localStorage.setItem(key, value);
      inMemory = undefined;
    } catch {
      inMemory = value;
    }
    for (const notify of listeners) notify();
  }

  function usePreference() {
    return useSyncExternalStore(subscribe, read, () => null);
  }

  return { usePreference, set };
}

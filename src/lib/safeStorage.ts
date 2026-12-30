function resolveLocalStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage && typeof window.localStorage.getItem === 'function') {
      return window.localStorage;
    }
    if (
      typeof globalThis.localStorage !== 'undefined' &&
      globalThis.localStorage &&
      typeof globalThis.localStorage.getItem === 'function'
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore restricted / private-mode storage environments
  }
  return null;
}

export function safeStorageGet(key: string): string | null {
  try {
    return resolveLocalStorage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function safeStorageSet(key: string, value: string): boolean {
  try {
    const storage = resolveLocalStorage();
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch {
    // Ignore storage quota or private-mode errors
    return false;
  }
}

export function safeStorageRemove(key: string): void {
  try {
    resolveLocalStorage()?.removeItem(key);
  } catch {
    // Ignore storage errors
  }
}

export function readSwrCache<T>(key: string, maxAgeMs: number): T | null {
  const raw = safeStorageGet(key);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { savedAt?: number; data?: T } | null;
    if (!parsed || typeof parsed.savedAt !== 'number' || !parsed.data) return null;
    if (Date.now() - parsed.savedAt > maxAgeMs) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export function writeSwrCache<T>(key: string, data: T): void {
  try {
    safeStorageSet(key, JSON.stringify({ savedAt: Date.now(), data }));
  } catch {
    // Ignore serialization errors
  }
}

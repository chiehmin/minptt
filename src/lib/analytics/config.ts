import { getNativePlatform } from '../../native/pttNative';
import { CAN_RUN_EXTENSION_BUILD, isExtensionApp } from '../../native/extensionEnv';
import { isDemoMode } from '../demoMode';
import { safeStorageGet, safeStorageRemove, safeStorageSet } from '../safeStorage';

export type AnalyticsPlatform = 'ios' | 'android' | 'web';

export const UMAMI_WEBSITE_ID = 'ce747077-7657-4d7a-bb01-34db0f8cce28';
export const UMAMI_PRIMARY_ENDPOINT = 'https://gateway.umami.is/api/send';
export const UMAMI_PROXY_ENDPOINT = 'https://mp-edge.chiehmin18.workers.dev/np/api/send';
export const UMAMI_HOSTNAME = 'minptt.cmwang.dev';

export const PRIMARY_TIMEOUT_MS = 3500;
export const PROXY_TIMEOUT_MS = 5000;
export const PROXY_STICKY_TTL_MS = 20 * 60 * 1000;

export const ANALYTICS_OPT_OUT_KEY = 'minptt_analytics_opt_out';
export const ANALYTICS_INSTALL_ID_KEY = 'minptt_analytics_install_id';
export const ANALYTICS_LAST_DAY_KEY = 'minptt_analytics_last_day';
export const ANALYTICS_PROXY_STICKY_KEY = 'minptt_analytics_proxy_until';

// Kept in sync with package.json by scripts/sync-version.mjs (not emitted in daily ping payload).
export const DEFAULT_FALLBACK_VERSION = '0.6.2';

let buildDisabledOverride: boolean | null = null;

/**
 * Test hook to toggle the build-time kill switch (`VITE_DISABLE_ANALYTICS=true`)
 * without mutating `import.meta.env`.
 */
export function setBuildDisabledOverrideForTests(value: boolean | null): void {
  buildDisabledOverride = value;
}

export function isAnalyticsDisabledByBuild(): boolean {
  if (isDemoMode() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp())) return true;
  if (import.meta.env.MODE === 'test' && buildDisabledOverride !== null) {
    return buildDisabledOverride;
  }
  // Read `import.meta.env.VITE_*` directly so Vite can constant-fold in prod builds.
  const raw: unknown = import.meta.env.VITE_DISABLE_ANALYTICS;
  return raw === true || raw === 'true' || raw === '1';
}

export function detectAnalyticsPlatform(): AnalyticsPlatform {
  try {
    return getNativePlatform();
  } catch {
    return 'web';
  }
}

export function getAnalyticsUrl(platform: AnalyticsPlatform): string {
  return `/minptt/app/${platform}`;
}

export function getAnalyticsTitle(platform: AnalyticsPlatform): string {
  return `MinPtt (${platform})`;
}

let memoryAnalyticsOptOut: boolean | null = null;

/** In-memory mirror so opting out still takes effect when `localStorage` writes fail (e.g. private mode / quota). */
export function setMemoryAnalyticsOptOut(optOut: boolean | null): void {
  memoryAnalyticsOptOut = optOut;
}

export function isAnalyticsOptedOut(): boolean {
  if (memoryAnalyticsOptOut !== null) return memoryAnalyticsOptOut;
  const raw = safeStorageGet(ANALYTICS_OPT_OUT_KEY);
  return raw === '1' || raw === 'true';
}

export function isAnalyticsEnabled(): boolean {
  return (
    !isDemoMode() &&
    !(CAN_RUN_EXTENSION_BUILD && isExtensionApp()) &&
    !isAnalyticsDisabledByBuild() &&
    !isAnalyticsOptedOut()
  );
}

function generateRandomUuid(): string {
  try {
    if (typeof globalThis.crypto?.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  } catch {
    // Fall back to Math.random UUID v4
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Returns a purely random per-install UUID persisted in localStorage.
 * Never derived from hardware IDs, IP, or PTT credentials.
 */
export function getOrCreateInstallId(): string {
  const existing = safeStorageGet(ANALYTICS_INSTALL_ID_KEY);
  if (existing && existing.length >= 16) return existing;
  const fresh = generateRandomUuid();
  safeStorageSet(ANALYTICS_INSTALL_ID_KEY, fresh);
  return fresh;
}

export function getCoarseScreenSize(): string {
  try {
    if (typeof window !== 'undefined' && window.screen?.width && window.screen?.height) {
      return `${Math.round(window.screen.width)}x${Math.round(window.screen.height)}`;
    }
  } catch {
    // ignore
  }
  return '0x0';
}

export function getBrowserLanguage(): string {
  try {
    if (typeof navigator !== 'undefined' && navigator.language) {
      return navigator.language;
    }
  } catch {
    // ignore
  }
  return 'zh-TW';
}

export { safeStorageGet, safeStorageRemove, safeStorageSet };

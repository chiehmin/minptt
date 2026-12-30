import { getNativePlatform } from '../../native/pttNative';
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
export const ANALYTICS_LAST_VERSION_KEY = 'minptt_analytics_last_version';
export const ANALYTICS_LAST_DAY_KEY = 'minptt_analytics_last_day';
export const ANALYTICS_LAST_MONTH_KEY = 'minptt_analytics_last_month';
export const ANALYTICS_PROXY_STICKY_KEY = 'minptt_analytics_proxy_until';

const DEFAULT_FALLBACK_VERSION = '0.4.11';

let buildDisabledOverride: boolean | null = null;

/**
 * Test hook to toggle the build-time kill switch (`VITE_DISABLE_ANALYTICS=true`)
 * without mutating `import.meta.env`.
 */
export function setBuildDisabledOverrideForTests(value: boolean | null): void {
  buildDisabledOverride = value;
}

export function isAnalyticsDisabledByBuild(): boolean {
  if (buildDisabledOverride !== null) return buildDisabledOverride;
  if (isDemoMode()) return true;
  // Read `import.meta.env.VITE_*` directly so Vite can constant-fold in prod builds.
  const raw: unknown = import.meta.env.VITE_DISABLE_ANALYTICS;
  return raw === true || raw === 'true' || raw === '1';
}

export function getRawAppVersion(): string {
  const raw: unknown = import.meta.env.VITE_APP_VERSION;
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  return DEFAULT_FALLBACK_VERSION;
}

/**
 * Normalizes build-stamped versions (e.g. `0.3.3-nightly+12.abc` -> `0.3.3-nightly`,
 * `v0.3.3+42` -> `0.3.3`) so Umami groups nightly and release builds cleanly.
 */
export function normalizeAppVersion(raw: string): string {
  const cleaned = raw.trim().replace(/^v/i, '');
  if (!cleaned) return 'unknown';
  const plusIdx = cleaned.indexOf('+');
  const withoutBuild = plusIdx >= 0 ? cleaned.slice(0, plusIdx).trim() : cleaned;
  return withoutBuild || 'unknown';
}

export function getVersionChannel(normalizedVersion: string): 'nightly' | 'stable' {
  return normalizedVersion.toLowerCase().includes('nightly') ? 'nightly' : 'stable';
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

export function safeLocalStorageGet(key: string): string | null {
  return safeStorageGet(key);
}

export function safeLocalStorageSet(key: string, value: string): void {
  safeStorageSet(key, value);
}

export function safeLocalStorageRemove(key: string): void {
  safeStorageRemove(key);
}

export function isAnalyticsOptedOut(): boolean {
  const raw = safeLocalStorageGet(ANALYTICS_OPT_OUT_KEY);
  return raw === '1' || raw === 'true';
}

export function isAnalyticsEnabled(): boolean {
  return !isDemoMode() && !isAnalyticsDisabledByBuild() && !isAnalyticsOptedOut();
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
  const existing = safeLocalStorageGet(ANALYTICS_INSTALL_ID_KEY);
  if (existing && existing.length >= 16) return existing;
  const fresh = generateRandomUuid();
  safeLocalStorageSet(ANALYTICS_INSTALL_ID_KEY, fresh);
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

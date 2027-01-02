import {
  ANALYTICS_LAST_DAY_KEY,
  ANALYTICS_OPT_OUT_KEY,
  type AnalyticsPlatform,
  detectAnalyticsPlatform,
  getAnalyticsTitle,
  getAnalyticsUrl,
  getBrowserLanguage,
  getCoarseScreenSize,
  getOrCreateInstallId,
  isAnalyticsDisabledByBuild,
  isAnalyticsEnabled,
  isAnalyticsOptedOut,
  safeStorageGet,
  safeStorageRemove,
  safeStorageSet,
  setMemoryAnalyticsOptOut,
  UMAMI_HOSTNAME,
  UMAMI_WEBSITE_ID,
} from './config';
import { isDemoMode } from '../demoMode';
import {
  abortInFlightAnalyticsRequests,
  clearSessionCacheToken,
  resetTransportStateForTests,
  sendUmamiPayload,
  type UmamiEventPayload,
} from './transport';

export interface HeartbeatOptions {
  /** Override detected platform (`ios` | `android` | `web`) */
  platform?: AnalyticsPlatform;
  /** Override current timestamp in ms (primarily for tests) */
  now?: number;
}

export interface HeartbeatResult {
  sent: boolean;
  usedProxy: boolean;
  skippedReason?: 'disabled_by_build' | 'demo_mode' | 'opted_out' | 'already_tracked';
}

// In-memory backup guard when localStorage writes are blocked (e.g. strict private browsing).
let lastSentUtcDay: string | null = null;
let inFlightHeartbeat: Promise<HeartbeatResult> | null = null;

function formatUtcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function buildDailyActivePayload(platform: AnalyticsPlatform): UmamiEventPayload {
  // Emit a standard pageview (no `name` / `data`) so Umami's Overview dashboard natively counts
  // Visitors (DAU/WAU/MAU), Views (1/user/day), Pages (`/minptt/app/{ios|android|web}`), and OS
  // in a single Umami event per UTC day instead of doubling quota or showing Visitors = 0.
  return {
    website: UMAMI_WEBSITE_ID,
    hostname: UMAMI_HOSTNAME,
    language: getBrowserLanguage(),
    referrer: '',
    screen: getCoarseScreenSize(),
    title: getAnalyticsTitle(platform),
    url: getAnalyticsUrl(platform),
    id: getOrCreateInstallId(),
  };
}

/**
 * Sets or clears the user opt-out flag (`minptt_analytics_opt_out`).
 * Immediately aborts in-flight telemetry requests and clears any in-memory
 * Umami session cache token when opting out.
 */
export function setAnalyticsOptOut(optOut: boolean): void {
  if (optOut) {
    setMemoryAnalyticsOptOut(true);
    const persisted = safeStorageSet(ANALYTICS_OPT_OUT_KEY, '1');
    if (persisted && safeStorageGet(ANALYTICS_OPT_OUT_KEY) === '1') {
      // Defer to localStorage when writable so opt-out changes stay synced across browser tabs.
      setMemoryAnalyticsOptOut(null);
    }
    abortInFlightAnalyticsRequests();
    clearSessionCacheToken();
    if (persisted) {
      lastSentUtcDay = null;
    }
    inFlightHeartbeat = null;
  } else {
    safeStorageRemove(ANALYTICS_OPT_OUT_KEY);
    const remaining = safeStorageGet(ANALYTICS_OPT_OUT_KEY);
    setMemoryAnalyticsOptOut(remaining === '1' || remaining === 'true' ? false : null);
  }
}

/**
 * Resets all in-memory analytics session & sticky proxy state (for unit tests).
 */
export function resetAnalyticsStateForTests(): void {
  setMemoryAnalyticsOptOut(null);
  lastSentUtcDay = null;
  inFlightHeartbeat = null;
  resetTransportStateForTests();
}

const CAN_RUN_ANALYTICS_BUILD: boolean =
  import.meta.env.MODE === 'test' ||
  (import.meta.env.VITE_DISABLE_ANALYTICS !== 'true' &&
    import.meta.env.VITE_DISABLE_ANALYTICS !== '1' &&
    import.meta.env.VITE_EXTENSION_BUILD !== '1' &&
    import.meta.env.VITE_DEMO_MODE !== 'true' &&
    import.meta.env.VITE_DEMO_MODE !== '1');

async function runHeartbeat(options?: HeartbeatOptions): Promise<HeartbeatResult> {
  if (isDemoMode()) {
    return { sent: false, usedProxy: false, skippedReason: 'demo_mode' };
  }
  if (!CAN_RUN_ANALYTICS_BUILD || isAnalyticsDisabledByBuild()) {
    return { sent: false, usedProxy: false, skippedReason: 'disabled_by_build' };
  }
  if (isAnalyticsOptedOut()) {
    return { sent: false, usedProxy: false, skippedReason: 'opted_out' };
  }

  const now = options?.now ?? Date.now();
  const today = formatUtcDay(now);
  if (lastSentUtcDay === today || safeStorageGet(ANALYTICS_LAST_DAY_KEY) === today) {
    lastSentUtcDay = today;
    return { sent: false, usedProxy: false, skippedReason: 'already_tracked' };
  }

  const platform = options?.platform ?? detectAnalyticsPlatform();
  const res = await sendUmamiPayload(buildDailyActivePayload(platform), now);
  if (!isAnalyticsEnabled()) {
    return {
      sent: false,
      usedProxy: false,
      skippedReason: isAnalyticsOptedOut()
        ? 'opted_out'
        : isDemoMode()
          ? 'demo_mode'
          : 'disabled_by_build',
    };
  }
  if (!res.ok) {
    return { sent: false, usedProxy: res.usedProxy };
  }

  lastSentUtcDay = today;
  safeStorageSet(ANALYTICS_LAST_DAY_KEY, today);
  return { sent: true, usedProxy: res.usedProxy };
}

/**
 * Emits at most ONE cookieless Umami daily-active ping per UTC day per install
 * (reporting only platform via `/minptt/app/{ios|android|web}` and a random local install UUID).
 *
 * Persisted in `localStorage` (`minptt_analytics_last_day`) so cold restarts and foreground
 * resumes within the same UTC day send zero additional requests. Safe to call repeatedly;
 * concurrent calls are deduplicated and failures never throw.
 */
export async function trackHeartbeat(options?: HeartbeatOptions): Promise<HeartbeatResult> {
  if (inFlightHeartbeat) {
    return inFlightHeartbeat;
  }
  const req = runHeartbeat(options).catch(
    (): HeartbeatResult => ({ sent: false, usedProxy: false }),
  );
  inFlightHeartbeat = req;
  try {
    return await req;
  } finally {
    if (inFlightHeartbeat === req) {
      inFlightHeartbeat = null;
    }
  }
}

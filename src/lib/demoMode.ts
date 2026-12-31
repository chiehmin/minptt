export type DemoChannel = 'stable' | 'nightly';

export const DEMO_SITE_URL = 'https://cmwang.dev/minptt/';
export const DEMO_APP_DOWNLOAD_URL = 'https://cmwang.dev/minptt/#download';
export const DEMO_READONLY_NOTICE =
  '網頁試用版僅供純瀏覽體驗；登入、推文、發文與站內信請下載 iOS / Android App';
export const DEMO_SNAPSHOT_MISSING_NOTICE =
  '此為每日自動更新的線上試用快照，未收錄此看板／文章；下載 MinPtt App 即可即時瀏覽全站 PTT';
/** Unread count of the offline sample inbox in `demoMailSamples.ts` (keeps `App.tsx` eager bundle free of fixture strings). */
export const DEMO_MAIL_INITIAL_UNREAD_COUNT = 2;

export interface DemoModeTestOverride {
  demoMode?: boolean | null;
  channel?: DemoChannel | string | null;
  baseUrl?: string | null;
}

let testOverride: DemoModeTestOverride | null = null;

/**
 * Test hook to simulate Demo build flags without mutating `import.meta.env`.
 */
export function setDemoModeOverrideForTests(override: DemoModeTestOverride | null): void {
  testOverride = override;
}

function parseBoolEnv(raw: unknown): boolean {
  if (raw === true) return true;
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    return normalized === 'true' || normalized === '1';
  }
  return false;
}

/** Compile-time constant so Rollup/Vite folds demo branches to `false` in non-demo builds. */
export const IS_DEMO_BUILD: boolean =
  import.meta.env.VITE_DEMO_MODE === 'true' || import.meta.env.VITE_DEMO_MODE === '1';

/** True only in demo builds or Vitest runs (allows `setDemoModeOverrideForTests` in tests while DCE-ing `demoSnapshot` in prod). */
export const CAN_USE_DEMO_SNAPSHOT: boolean =
  IS_DEMO_BUILD || import.meta.env.MODE === 'test';

export function isDemoMode(): boolean {
  if (
    import.meta.env.MODE === 'test' &&
    testOverride &&
    typeof testOverride.demoMode === 'boolean'
  ) {
    return testOverride.demoMode;
  }
  return IS_DEMO_BUILD;
}

/**
 * Returns `true` when board/article/hot-feed reads should be served strictly from the
 * bundled offline `demo-snapshot.json` instead of calling live `www.ptt.cc` HTTPS.
 *
 * Production native builds always keep `VITE_DEMO_MODE` unset; only `verify:ios` /
 * `verify:android` set both `VITE_DEMO_MODE=true` and `VITE_NATIVE_SMOKE=1` together
 * so native simulator runs stay 100% offline and deterministic.
 */
export function shouldUseDemoSnapshot(isNative: boolean): boolean {
  return isDemoMode() && (import.meta.env.VITE_NATIVE_SMOKE === '1' || !isNative);
}

export function getDemoChannel(): DemoChannel | null {
  if (!isDemoMode()) return null;
  const raw =
    testOverride && 'channel' in testOverride
      ? testOverride.channel
      : import.meta.env.VITE_DEMO_CHANNEL;
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'nightly') return 'nightly';
    if (normalized === 'stable') return 'stable';
  }
  if (parseBoolEnv(import.meta.env.VITE_NIGHTLY_BUILD)) {
    return 'nightly';
  }
  return 'stable';
}

/**
 * Resolves the static daily-refreshed `demo-snapshot.json` URL under Vite's `BASE_URL`
 * (e.g. `/minptt/demo/demo-snapshot.json` or `/minptt/demo/nightly/demo-snapshot.json`).
 */
export function getDemoSnapshotUrl(): string {
  const rawBase =
    testOverride && typeof testOverride.baseUrl === 'string'
      ? testOverride.baseUrl
      : import.meta.env.BASE_URL;
  const base = typeof rawBase === 'string' && rawBase.trim() ? rawBase.trim() : '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return `${normalizedBase}demo-snapshot.json`;
}

/**
 * Formats an ISO timestamp (from `demo-snapshot.json`'s `generatedAt`) as `MM/DD HH:mm`
 * in fixed UTC+8 (Asia/Taipei, no DST).
 */
export function formatSnapshotTimestamp(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  // PTT operates in Asia/Taipei (UTC+8, no DST)
  const tw = new Date(date.getTime() + 8 * 3600_000);
  const mm = String(tw.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(tw.getUTCDate()).padStart(2, '0');
  const hh = String(tw.getUTCHours()).padStart(2, '0');
  const min = String(tw.getUTCMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${min}`;
}

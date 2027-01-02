import { getNativePlatform, isNativeApp } from '../../native/pttNative';
import { CAN_RUN_EXTENSION_BUILD, isExtensionApp } from '../../native/extensionEnv';
import { isDemoMode } from '../demoMode';
import type { DistributionChannel, UpdateConfig, UpdatePlatform } from './types';

export const UPDATE_LAST_CHECKED_AT_KEY = 'minptt_update_last_checked_at';
export const UPDATE_DISMISSED_VERSION_KEY = 'minptt_update_dismissed_version';
export const UPDATE_CACHE_KEY = 'minptt_update_cache_v1';
export const UPDATE_BACKOFF_UNTIL_KEY = 'minptt_update_backoff_until';

export const DEFAULT_UPDATE_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours
export const SNOOZE_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEFAULT_STARTUP_CHECK_DELAY_MS = 2_500; // 2.5 seconds
export const DEFAULT_ERROR_BACKOFF_MS = 30 * 60 * 1000; // 30 minutes
export const DEFAULT_FETCH_TIMEOUT_MS = 8_000;

const DEFAULT_FALLBACK_VERSION = '0.6.2';

const VALID_CHANNELS = new Set<DistributionChannel>([
  'sideload',
  'web',
  'playstore',
  'appstore',
]);

/**
 * Sentinel returned when an explicit non-empty `VITE_DISTRIBUTION_CHANNEL` does not match
 * any known channel (e.g. a typo such as `"play-store"`). Because it is not in
 * `VALID_CHANNELS`, `isSelfUpdateEnabled` fails closed and disables self-update.
 */
const DISABLED_DISTRIBUTION_CHANNEL: DistributionChannel = 'disabled';

/**
 * Store-managed channels where self-updating MUST be disabled to stay 100% compliant
 * with Google Play and Apple App Store distribution policies.
 */
export const STORE_MANAGED_CHANNELS: ReadonlySet<DistributionChannel> = new Set([
  'playstore',
  'appstore',
]);

export interface UpdateConfigTestOverride {
  channel?: DistributionChannel | string | null;
  envFlag?: string | boolean | null;
  platform?: UpdatePlatform | null;
  currentVersion?: string | null;
  isNative?: boolean | null;
}

let testOverride: UpdateConfigTestOverride | null = null;

/**
 * Test hook to simulate build-time env flags (`VITE_DISTRIBUTION_CHANNEL`,
 * `VITE_ENABLE_SELF_UPDATE`, `VITE_APP_VERSION`) without mutating `import.meta.env`.
 */
export function setUpdateConfigOverrideForTests(override: UpdateConfigTestOverride | null): void {
  testOverride = override;
}

function normalizeChannel(raw: unknown): DistributionChannel | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  if (VALID_CHANNELS.has(cleaned as DistributionChannel)) {
    return cleaned as DistributionChannel;
  }
  return null;
}

function readEnvSelfUpdateFlag(): string | boolean | undefined {
  if (testOverride && 'envFlag' in testOverride) {
    return testOverride.envFlag ?? undefined;
  }
  // Read `import.meta.env.VITE_*` directly so Vite can constant-fold & dead-code eliminate store builds.
  const raw = import.meta.env.VITE_ENABLE_SELF_UPDATE;
  if (typeof raw === 'boolean' || typeof raw === 'string') {
    return raw;
  }
  return undefined;
}

export function isSelfUpdateForceDisabled(envFlag?: string | boolean): boolean {
  const rawFlag = envFlag !== undefined ? envFlag : readEnvSelfUpdateFlag();
  if (rawFlag === false) return true;
  if (typeof rawFlag === 'string') {
    const normalized = rawFlag.trim().toLowerCase();
    return normalized === 'false' || normalized === '0' || normalized === 'off' || normalized === 'no';
  }
  return false;
}

export function detectUpdatePlatform(): UpdatePlatform {
  if (testOverride?.platform) {
    return testOverride.platform;
  }
  try {
    return getNativePlatform();
  } catch {
    return 'web';
  }
}

export function detectIsNativeApp(): boolean {
  if (testOverride && typeof testOverride.isNative === 'boolean') {
    return testOverride.isNative;
  }
  try {
    return isNativeApp();
  } catch {
    return false;
  }
}

/**
 * Resolves the active distribution channel from `VITE_DISTRIBUTION_CHANNEL`
 * (or the explicit override), defaulting to `'sideload'` on Capacitor native builds
 * and `'web'` in browser / PWA / self-hosted environments.
 *
 * Fails closed to `'disabled'` when an explicit non-empty channel value is unrecognized
 * so a typo (e.g. `'play-store'`) cannot accidentally enable self-update.
 */
export function resolveDistributionChannel(
  envChannel?: string | null,
  nativeOverride?: boolean,
): DistributionChannel {
  const candidate =
    envChannel !== undefined
      ? envChannel
      : testOverride && 'channel' in testOverride
        ? testOverride.channel
        : import.meta.env.VITE_DISTRIBUTION_CHANNEL;

  const parsed = normalizeChannel(candidate);
  if (parsed) return parsed;

  if (typeof candidate === 'string' && candidate.trim().length > 0) {
    return DISABLED_DISTRIBUTION_CHANNEL;
  }

  const isNative = nativeOverride !== undefined ? nativeOverride : detectIsNativeApp();
  return isNative ? 'sideload' : 'web';
}

/**
 * Determines whether the built-in self-update checker & UI should be enabled.
 *
 * - Always returns `false` in Demo mode (`isDemoMode()`).
 * - Always returns `false` for `'playstore'`, `'appstore'`, and unrecognized/disabled channels.
 * - Always returns `false` when `VITE_ENABLE_SELF_UPDATE` is `'false'` or `'0'`.
 * - Returns `true` by default for `'sideload'` and `'web'` so both sideloaded
 *   mobile apps and self-hosted web instances receive update alerts, while hosted
 *   PWAs can opt out via `VITE_ENABLE_SELF_UPDATE=false`.
 */
export function isSelfUpdateEnabled(
  channel?: DistributionChannel,
  envFlag?: string | boolean,
): boolean {
  if (isDemoMode() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp())) {
    return false;
  }

  const effectiveChannel = channel ?? resolveDistributionChannel();
  if (STORE_MANAGED_CHANNELS.has(effectiveChannel) || !VALID_CHANNELS.has(effectiveChannel)) {
    return false;
  }

  const rawFlag = envFlag !== undefined ? envFlag : readEnvSelfUpdateFlag();
  if (typeof rawFlag === 'boolean') {
    return rawFlag;
  }
  if (typeof rawFlag === 'string') {
    const normalized = rawFlag.trim().toLowerCase();
    if (normalized === 'false' || normalized === '0' || normalized === 'off' || normalized === 'no') {
      return false;
    }
    if (normalized === 'true' || normalized === '1' || normalized === 'on' || normalized === 'yes') {
      return true;
    }
  }

  return effectiveChannel === 'sideload' || effectiveChannel === 'web';
}

export function getCurrentAppVersion(): string {
  if (testOverride?.currentVersion) {
    return testOverride.currentVersion.trim().replace(/^[vV]/, '');
  }
  const raw = import.meta.env.VITE_APP_VERSION;
  if (typeof raw === 'string' && raw.trim()) {
    return raw.trim().replace(/^[vV]/, '');
  }
  return DEFAULT_FALLBACK_VERSION;
}

export function getUpdateConfig(overrides?: Partial<UpdateConfig>): UpdateConfig {
  const channel = overrides?.channel ?? resolveDistributionChannel();
  const platform = overrides?.platform ?? detectUpdatePlatform();
  const enabled =
    overrides?.enabled !== undefined ? overrides.enabled : isSelfUpdateEnabled(channel);
  const currentVersion = overrides?.currentVersion ?? getCurrentAppVersion();

  return {
    channel,
    platform,
    enabled,
    currentVersion,
    cooldownMs: overrides?.cooldownMs ?? DEFAULT_UPDATE_COOLDOWN_MS,
    snoozeDurationMs: overrides?.snoozeDurationMs ?? SNOOZE_DURATION_MS,
    startupDelayMs: overrides?.startupDelayMs ?? DEFAULT_STARTUP_CHECK_DELAY_MS,
    errorBackoffMs: overrides?.errorBackoffMs ?? DEFAULT_ERROR_BACKOFF_MS,
    ...(overrides?.providerId ? { providerId: overrides.providerId } : {}),
  };
}

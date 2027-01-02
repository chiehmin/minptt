import type { UseAppUpdateResult } from './types';

/**
 * Compile-time gate so Rollup/Vite completely dead-code-eliminates self-update
 * providers (including GitHub release/APK URLs) and `UpdateBanner` from App Store,
 * Play Store, Demo, and `VITE_ENABLE_SELF_UPDATE=false` production bundles.
 */
export const CAN_USE_SELF_UPDATE: boolean =
  import.meta.env.MODE === 'test' ||
  (import.meta.env.VITE_ENABLE_SELF_UPDATE !== 'false' &&
    import.meta.env.VITE_ENABLE_SELF_UPDATE !== '0' &&
    import.meta.env.VITE_DISTRIBUTION_CHANNEL !== 'appstore' &&
    import.meta.env.VITE_DISTRIBUTION_CHANNEL !== 'playstore' &&
    import.meta.env.VITE_EXTENSION_BUILD !== '1' &&
    import.meta.env.VITE_DEMO_MODE !== 'true' &&
    import.meta.env.VITE_DEMO_MODE !== '1');

const noopCheckNow = async () => null;
const noopVoid = () => {};
const noopAsyncVoid = async () => {};

export const DISABLED_APP_UPDATE_RESULT: UseAppUpdateResult = {
  enabled: false,
  status: 'idle',
  update: null,
  hasUpdate: false,
  dismissed: false,
  snoozedUntil: null,
  currentVersion: '',
  channel: 'disabled',
  platform: 'web',
  error: null,
  lastCheckedAt: null,
  checkNow: noopCheckNow,
  dismissUpdate: noopVoid,
  openDownload: noopAsyncVoid,
};

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { openExternalUrl } from '../../native/pttNative';
import { getUpdateConfig, isSelfUpdateEnabled } from './config';
import { hasNewerUpdate } from './semver';
import {
  noopUpdateProvider,
  resolveUpdateProvider,
} from './providers';
import {
  clearDismissedVersion,
  getLastCheckedAt,
  getSnoozedUpdate,
  isInErrorBackoff,
  isVersionDismissed,
  isWithinCheckCooldown,
  readCachedUpdate,
  setDismissedVersion,
  setErrorBackoffUntil,
  setLastCheckedAt,
  writeCachedUpdate,
} from './storage';
import type {
  UpdateInfo,
  UpdateProvider,
  UpdateStatus,
  UseAppUpdateOptions,
  UseAppUpdateResult,
} from './types';

interface InFlightEntry {
  key: string;
  controller: AbortController | null;
  promise: Promise<{ ok: boolean; update: UpdateInfo | null }>;
}

let inFlightAutoCheck: InFlightEntry | null = null;

export function resetAppUpdateStateForTests(): void {
  inFlightAutoCheck = null;
}

/**
 * Opens an update download or release URL safely via Capacitor's native browser
 * (`SFSafariViewController` / Chrome Custom Tabs) or a new tab on Web.
 * Strictly requires `https://` to prevent unsafe protocol navigation.
 */
export async function openUpdateUrl(url: string): Promise<void> {
  if (typeof url !== 'string' || !/^https:\/\//i.test(url.trim())) return;
  await openExternalUrl(url.trim());
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

/**
 * Modular, store-safe app update hook.
 *
 * - Returns `{ enabled: false }` and performs ZERO network calls on `'playstore'`,
 *   `'appstore'`, or whenever `VITE_ENABLE_SELF_UPDATE=false`.
 * - Runs a non-blocking startup check ~2.5s after mount (throttled by a persisted 6h cooldown).
 * - Dismissing the banner snoozes it for 24 hours (`SNOOZE_DURATION_MS`); it re-appears
 *   automatically once the snooze expires or immediately if a strictly newer version ships.
 * - `hasUpdate` stays `true` while an update is available even during snooze so the Settings
 *   indicator dot remains visible.
 * - `checkNow()` bypasses cooldown & snooze flags for explicit user checks in Settings.
 */
export function useAppUpdate(options: UseAppUpdateOptions = {}): UseAppUpdateResult {
  const baseConfig = getUpdateConfig({
    channel: options.channel,
    platform: options.platform,
    currentVersion: options.currentVersion,
    cooldownMs: options.cooldownMs,
    snoozeDurationMs: options.snoozeDurationMs,
    startupDelayMs: options.startupDelayMs,
    errorBackoffMs: options.errorBackoffMs,
  });

  const provider: UpdateProvider = useMemo(() => {
    if (options.provider) {
      return options.provider;
    }
    return resolveUpdateProvider({ channel: baseConfig.channel });
  }, [options.provider, baseConfig.channel]);

  const enabled = useMemo(() => {
    if (provider.id === noopUpdateProvider.id) return false;
    if (options.provider) {
      // Explicit custom provider injected by caller/test still honors channel/env kill-switch
      // unless explicitly bound for non-noop usage
      return isSelfUpdateEnabled(baseConfig.channel);
    }
    return true;
  }, [provider.id, options.provider, baseConfig.channel]);

  const nowFn = options.now ?? Date.now;
  const fetchImpl = options.fetchImpl;
  const autoCheckAllowed = options.autoCheck !== false;

  const initialCache = useMemo(() => {
    if (!enabled) return null;
    return readCachedUpdate(baseConfig.currentVersion, baseConfig.platform, baseConfig.channel);
  }, [enabled, baseConfig.currentVersion, baseConfig.platform, baseConfig.channel]);

  const [status, setStatus] = useState<UpdateStatus>(() =>
    initialCache?.update ? 'available' : 'idle',
  );
  const [update, setUpdate] = useState<UpdateInfo | null>(() => initialCache?.update ?? null);
  const initialSnoozeState = useMemo(() => {
    if (!enabled || !initialCache?.update) {
      return { dismissed: false, snoozedUntil: null as number | null };
    }
    const nowMs = nowFn();
    const record = getSnoozedUpdate(nowMs, baseConfig.snoozeDurationMs);
    const active = isVersionDismissed(initialCache.update.latestVersion, nowMs);
    return {
      dismissed: active,
      snoozedUntil: active && record ? record.snoozedUntil : null,
    };
    // Initial state snapshot on mount/config key change only
  }, [enabled, initialCache?.update?.latestVersion]);
  const [dismissed, setDismissed] = useState<boolean>(() => initialSnoozeState.dismissed);
  const [snoozedUntil, setSnoozedUntil] = useState<number | null>(
    () => initialSnoozeState.snoozedUntil,
  );
  const [error, setError] = useState<string | null>(null);
  const [lastCheckedAt, setLastCheckedAtState] = useState<number | null>(() =>
    enabled ? getLastCheckedAt() : null,
  );

  const mountedRef = useRef(true);
  const manualAbortRef = useRef<AbortController | null>(null);
  const checkSeqRef = useRef(0);
  const nowFnRef = useRef(nowFn);
  nowFnRef.current = nowFn;
  const fetchImplRef = useRef(fetchImpl);
  fetchImplRef.current = fetchImpl;
  const updateRef = useRef<UpdateInfo | null>(update);
  updateRef.current = update;

  const evaluateSnoozeForVersion = useCallback(
    (latestVersion: string, nowMs: number): { dismissed: boolean; snoozedUntil: number | null } => {
      const record = getSnoozedUpdate(nowMs, baseConfig.snoozeDurationMs);
      if (!record) {
        return { dismissed: false, snoozedUntil: null };
      }
      if (isVersionDismissed(latestVersion, nowMs)) {
        return { dismissed: true, snoozedUntil: record.snoozedUntil };
      }
      // A strictly newer version superseded the snoozed version — clear the old snooze
      clearDismissedVersion();
      return { dismissed: false, snoozedUntil: null };
    },
    [baseConfig.snoozeDurationMs],
  );

  const syncSnoozeState = useCallback(() => {
    if (!enabled) return;
    const currentUpdate = updateRef.current;
    if (!currentUpdate) {
      setDismissed(false);
      setSnoozedUntil(null);
      return;
    }
    const next = evaluateSnoozeForVersion(currentUpdate.latestVersion, nowFnRef.current());
    setDismissed(next.dismissed);
    setSnoozedUntil(next.snoozedUntil);
  }, [enabled, evaluateSnoozeForVersion]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      manualAbortRef.current?.abort();
      manualAbortRef.current = null;
    };
  }, []);

  const executeCheck = useCallback(
    async (mode: 'auto' | 'manual'): Promise<UpdateInfo | null> => {
      if (!enabled) return null;
      const nowMs = nowFnRef.current();

      if (mode === 'auto') {
        syncSnoozeState();
        if (!provider.supportsAutoCheck || manualAbortRef.current !== null) return null;
        if (isWithinCheckCooldown(nowMs, baseConfig.cooldownMs)) {
          return null;
        }
        if (isInErrorBackoff(nowMs)) {
          return null;
        }
      }

      const checkSeq = ++checkSeqRef.current;
      const dedupeKey = `${provider.id}:${baseConfig.channel}:${baseConfig.platform}:${baseConfig.currentVersion}`;
      if (mode === 'auto' && inFlightAutoCheck && inFlightAutoCheck.key === dedupeKey) {
        const shared = await inFlightAutoCheck.promise;
        if (mountedRef.current && shared.ok && checkSeq === checkSeqRef.current) {
          const refreshedAt = getLastCheckedAt();
          if (refreshedAt !== null) {
            setLastCheckedAtState(refreshedAt);
          }
          if (shared.update) {
            setUpdate(shared.update);
            setStatus('available');
            const snooze = evaluateSnoozeForVersion(
              shared.update.latestVersion,
              nowFnRef.current(),
            );
            setDismissed(snooze.dismissed);
            setSnoozedUntil(snooze.snoozedUntil);
          } else {
            setUpdate(null);
            setDismissed(false);
            setSnoozedUntil(null);
            setStatus('up-to-date');
          }
        }
        return shared.update;
      }

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      if (mode === 'manual') {
        if (inFlightAutoCheck) {
          inFlightAutoCheck.controller?.abort();
          inFlightAutoCheck = null;
        }
        manualAbortRef.current?.abort();
        manualAbortRef.current = controller;
        setStatus('checking');
        setError(null);
      }

      const run = (async (): Promise<{ ok: boolean; update: UpdateInfo | null }> => {
        try {
          const result = await provider.checkForUpdate({
            currentVersion: baseConfig.currentVersion,
            platform: baseConfig.platform,
            channel: baseConfig.channel,
            signal: controller?.signal,
            fetchImpl: fetchImplRef.current,
            nowMs,
          });

          const checkedAt = nowFnRef.current();
          const validUpdate =
            result && hasNewerUpdate(result.latestVersion, baseConfig.currentVersion)
              ? result
              : null;

          if (controller?.signal.aborted || checkSeq !== checkSeqRef.current) {
            return { ok: true, update: validUpdate };
          }

          setLastCheckedAt(checkedAt);
          setErrorBackoffUntil(0);
          writeCachedUpdate({
            checkedAt,
            platform: baseConfig.platform,
            channel: baseConfig.channel,
            update: validUpdate,
          });

          if (!mountedRef.current) {
            return { ok: true, update: validUpdate };
          }

          setLastCheckedAtState(checkedAt);
          setError(null);

          if (validUpdate) {
            setUpdate(validUpdate);
            setStatus('available');
            if (mode === 'manual') {
              clearDismissedVersion();
              setDismissed(false);
              setSnoozedUntil(null);
            } else {
              const snooze = evaluateSnoozeForVersion(validUpdate.latestVersion, checkedAt);
              setDismissed(snooze.dismissed);
              setSnoozedUntil(snooze.snoozedUntil);
            }
          } else {
            setUpdate(null);
            setDismissed(false);
            setSnoozedUntil(null);
            setStatus('up-to-date');
          }

          return { ok: true, update: validUpdate };
        } catch (err) {
          if (controller?.signal.aborted || checkSeq !== checkSeqRef.current) {
            return { ok: false, update: null };
          }

          const failTime = nowFnRef.current();
          setErrorBackoffUntil(failTime + baseConfig.errorBackoffMs);

          if (mountedRef.current && mode === 'manual' && checkSeq === checkSeqRef.current) {
            setStatus('error');
            const message = isAbortOrTimeoutError(err)
              ? '檢查更新逾時，請稍後重試'
              : err instanceof Error && err.message
                ? err.message
                : '檢查更新失敗，請稍後重試';
            setError(message);
          }
          return { ok: false, update: null };
        } finally {
          if (mode === 'manual' && manualAbortRef.current === controller) {
            manualAbortRef.current = null;
          }
        }
      })();

      if (mode === 'auto') {
        const tracked: InFlightEntry = {
          key: dedupeKey,
          controller,
          promise: run.finally(() => {
            if (inFlightAutoCheck === tracked) {
              inFlightAutoCheck = null;
            }
          }),
        };
        inFlightAutoCheck = tracked;
        const outcome = await tracked.promise;
        return outcome.update;
      }

      const outcome = await run;
      return outcome.update;
    },
    [
      enabled,
      provider,
      baseConfig.channel,
      baseConfig.platform,
      baseConfig.currentVersion,
      baseConfig.cooldownMs,
      baseConfig.errorBackoffMs,
      evaluateSnoozeForVersion,
      syncSnoozeState,
    ],
  );

  // Re-evaluate snooze expiry on foreground resume / window focus (even during cooldown or autoCheck=false)
  useEffect(() => {
    if (!enabled) return;

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        syncSnoozeState();
        if (autoCheckAllowed && provider.supportsAutoCheck) {
          void executeCheck('auto');
        }
      }
    };

    const onFocus = () => {
      syncSnoozeState();
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', onFocus);
    }

    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', onFocus);
      }
    };
  }, [enabled, autoCheckAllowed, provider.supportsAutoCheck, executeCheck, syncSnoozeState]);

  // Non-blocking startup auto-check (StrictMode-safe)
  useEffect(() => {
    if (!enabled || !autoCheckAllowed || !provider.supportsAutoCheck) return;

    const timer = globalThis.setTimeout(() => {
      void executeCheck('auto');
    }, baseConfig.startupDelayMs);

    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [enabled, autoCheckAllowed, provider.supportsAutoCheck, baseConfig.startupDelayMs, executeCheck]);

  // Auto-unsnooze promptly when the 24h snooze window elapses while the app stays open
  useEffect(() => {
    if (!enabled || !update || !dismissed || snoozedUntil === null) return;
    const remainingMs = snoozedUntil - nowFnRef.current();
    if (remainingMs <= 0) {
      syncSnoozeState();
      return;
    }
    const clampedDelay = Math.min(remainingMs, 2_147_483_647);
    const timer = globalThis.setTimeout(() => {
      syncSnoozeState();
    }, clampedDelay);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [enabled, update, dismissed, snoozedUntil, syncSnoozeState]);

  const checkNow = useCallback(async (): Promise<UpdateInfo | null> => {
    return executeCheck('manual');
  }, [executeCheck]);

  const dismissUpdate = useCallback(() => {
    const nowMs = nowFnRef.current();
    if (update?.latestVersion) {
      const record = setDismissedVersion(
        update.latestVersion,
        nowMs,
        baseConfig.snoozeDurationMs,
      );
      setSnoozedUntil(record?.snoozedUntil ?? null);
    }
    setDismissed(true);
  }, [update, baseConfig.snoozeDurationMs]);

  const openDownload = useCallback(
    async (target: 'download' | 'release' = 'download'): Promise<void> => {
      if (!update) return;
      const targetUrl = target === 'release' ? update.releaseUrl : update.downloadUrl;
      await openUpdateUrl(targetUrl);
    },
    [update],
  );

  const effectiveUpdate = enabled ? update : null;
  const hasUpdate =
    effectiveUpdate !== null &&
    hasNewerUpdate(effectiveUpdate.latestVersion, baseConfig.currentVersion);
  const effectiveStatus = enabled ? status : 'idle';
  const effectiveDismissed = enabled ? dismissed : false;
  const effectiveSnoozedUntil = enabled && dismissed ? snoozedUntil : null;
  const effectiveError = enabled ? error : null;
  const effectiveLastCheckedAt = enabled ? lastCheckedAt : null;

  return useMemo(
    () => ({
      enabled,
      status: effectiveStatus,
      update: effectiveUpdate,
      hasUpdate,
      dismissed: effectiveDismissed,
      snoozedUntil: effectiveSnoozedUntil,
      currentVersion: baseConfig.currentVersion,
      channel: baseConfig.channel,
      platform: baseConfig.platform,
      error: effectiveError,
      lastCheckedAt: effectiveLastCheckedAt,
      checkNow,
      dismissUpdate,
      openDownload,
    }),
    [
      enabled,
      effectiveStatus,
      effectiveUpdate,
      hasUpdate,
      effectiveDismissed,
      effectiveSnoozedUntil,
      baseConfig.currentVersion,
      baseConfig.channel,
      baseConfig.platform,
      effectiveError,
      effectiveLastCheckedAt,
      checkNow,
      dismissUpdate,
      openDownload,
    ],
  );
}

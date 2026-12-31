import React, { useCallback, useEffect, useRef } from 'react';
import { useAppUpdate, type UseAppUpdateResult } from '../../lib/update';
import { DISABLED_APP_UPDATE_RESULT } from '../../lib/update/enabled';
import type { NavPlacement } from '../../lib/iosLayoutTraits';
import { ErrorBoundary } from '../Layout/ErrorBoundary';
import { UpdateBanner } from './UpdateBanner';

export interface AppUpdateHostProps {
  yieldOnMobile: boolean;
  navPlacement: NavPlacement;
  isNativeVerticalBar: boolean;
  isSlimSideRail: boolean;
  extraBottomOffset: boolean;
  onStateChange: (state: UseAppUpdateResult) => void;
}

/**
 * Lazy-loaded self-update host rendered strictly when `CAN_USE_SELF_UPDATE` is true,
 * keeping `src/lib/update/*` providers and `UpdateBanner` out of the eager entry chunk
 * and completely absent from App Store / Play Store / Demo bundles.
 *
 * Publishes snapshots upstream strictly when data fields change (with stable callback
 * proxies) so unstable hook returns (e.g. inline test mocks) can never cause a
 * parent/child re-render loop. Isolates `UpdateBanner` inside its own `ErrorBoundary`
 * so a banner render error never unmounts `useAppUpdate`, and resets parent state on unmount.
 */
const AppUpdateHost = React.memo(function AppUpdateHost({
  yieldOnMobile,
  navPlacement,
  isNativeVerticalBar,
  isSlimSideRail,
  extraBottomOffset,
  onStateChange,
}: AppUpdateHostProps) {
  const appUpdate = useAppUpdate();
  const latestRef = useRef(appUpdate);
  latestRef.current = appUpdate;
  const onStateChangeRef = useRef(onStateChange);
  onStateChangeRef.current = onStateChange;

  const checkNow = useCallback(() => latestRef.current.checkNow(), []);
  const dismissUpdate = useCallback(() => latestRef.current.dismissUpdate(), []);
  const openDownload = useCallback(
    (target?: 'download' | 'release') => latestRef.current.openDownload(target),
    [],
  );

  const {
    enabled,
    status,
    update,
    hasUpdate,
    dismissed,
    snoozedUntil,
    currentVersion,
    channel,
    platform,
    error,
    lastCheckedAt,
  } = appUpdate;

  useEffect(() => {
    onStateChange({
      enabled,
      status,
      update,
      hasUpdate,
      dismissed,
      snoozedUntil,
      currentVersion,
      channel,
      platform,
      error,
      lastCheckedAt,
      checkNow,
      dismissUpdate,
      openDownload,
    });
  }, [
    enabled,
    status,
    update,
    hasUpdate,
    dismissed,
    snoozedUntil,
    currentVersion,
    channel,
    platform,
    error,
    lastCheckedAt,
    checkNow,
    dismissUpdate,
    openDownload,
    onStateChange,
  ]);

  useEffect(() => {
    return () => {
      onStateChangeRef.current(DISABLED_APP_UPDATE_RESULT);
    };
  }, []);

  return (
    <ErrorBoundary fallback={null} resetKey={update?.latestVersion ?? 'none'}>
      <UpdateBanner
        enabled={enabled}
        update={update}
        dismissed={dismissed}
        yieldOnMobile={yieldOnMobile}
        navPlacement={navPlacement}
        isNativeVerticalBar={isNativeVerticalBar}
        isSlimSideRail={isSlimSideRail}
        extraBottomOffset={extraBottomOffset}
        onDismiss={dismissUpdate}
        onOpenDownload={openDownload}
      />
    </ErrorBoundary>
  );
});

export default AppUpdateHost;

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  Bell,
  Bug,
  Check,
  ChevronDown,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileText,
  HelpCircle,
  Info,
  PenSquare,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  readLastVisitedBoard,
  useAppModeration,
  useAppSettings,
  useAppStoreActions,
  type HotGroupSort,
  type LayoutMode,
  type ReaderWidth,
  type StartupPage,
} from '../../store/useAppStore';
import { useBbsSession } from '../../hooks/useBbsSession';
import { ToggleSwitch } from '../UI/ToggleSwitch';
import { resolveBbsAccountState } from '../../lib/bbsAccountState';
import { useBackHandler } from '../../lib/backButton';
import { readIosLayoutTraits } from '../../lib/iosLayoutTraits';
import { normalizeCustomWsUrl } from '../../lib/safeUrl';
import { collectBugReportDiagnostics, formatDiagnosticsText } from '../../lib/bugReport';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { App as CapApp } from '@capacitor/app';
import { pttBbsSession } from '../../backend';
import {
  copyTextNative,
  getAndroidAppLinkStatus,
  getNativePlatform,
  isNativeApp,
  openAndroidAppLinkSettings,
  openExternalUrl,
  type AppLinkStatus,
} from '../../native/pttNative';
import {
  CAN_RUN_EXTENSION_BUILD,
  hasExtensionLinkPreviewPermission,
  IS_EXTENSION_BUILD,
  isExtensionApp,
  requestExtensionLinkPreviewPermission,
} from '../../native/extensionEnv';
import { toastStore } from '../UI/ToastHost';
import {
  CAN_USE_DEMO_SNAPSHOT,
  DEMO_SITE_URL,
  formatSnapshotTimestamp,
  getDemoChannel,
  isDemoMode,
} from '../../lib/demoMode';
import { getLoadedDemoSnapshotMeta } from '../../lib/demoSnapshot';
import { isValidBoardName } from '../../../shared/aid';
import { clearAllSearchHistory } from '../../lib/searchHistory';
import {
  isAnalyticsDisabledByBuild,
  isAnalyticsOptedOut,
  setAnalyticsOptOut,
} from '../../lib/analytics';
import { safeStorageGet, safeStorageRemove, safeStorageSet } from '../../lib/safeStorage';
import {
  getCachedDeviceSignatureLine,
  resolveDeviceSignatureLine,
  SIGNATURE_SEPARATOR,
} from '../../lib/deviceSignature';
import { resolveDistributionChannel, STORE_MANAGED_CHANNELS } from '../../lib/update/config';
import {
  GITHUB_REPO_URL,
  PRIVACY_POLICY_URL,
  SUPPORT_URL,
  TERMS_OF_USE_URL,
} from '../../lib/legalLinks';

import { SettingsAccountSection } from './SettingsAccountSection';
import { SettingsAppearanceSection } from './SettingsAppearanceSection';
import { SettingsBugReportSheet } from './SettingsBugReportSheet';
import { SettingsTipJarSection } from './SettingsTipJarSection';

const APP_VERSION = import.meta.env.VITE_APP_VERSION || '0.6.2';

// Module-level coordination for the Chrome extension optional HTTPS host permission prompt so
// remounting `SettingsPanel` while a prompt is open stays disabled and stale settlements never
// emit denial toasts on unrelated tabs or clobber a newer toggle. Kept strictly behind
// `CAN_RUN_EXTENSION_BUILD` so Vite/Rollup eliminates it from non-extension bundles.
let linkPreviewPermPendingPromise: Promise<boolean> | null = null;
let linkPreviewPermEpoch = 0;
let linkPreviewPermListeners: Set<(pending: boolean) => void> | null = null;

function notifyLinkPreviewPermPending(pending: boolean): void {
  if (!linkPreviewPermListeners) return;
  for (const listener of [...linkPreviewPermListeners]) {
    listener(pending);
  }
}

export interface SettingsAppUpdateOption {
  enabled: boolean;
  status: 'idle' | 'checking' | 'available' | 'up-to-date' | 'error';
  update: {
    latestVersion: string;
    downloadLabel?: string;
    downloadHint?: string;
    assetSizeLabel?: string | null;
    releaseUrl?: string;
  } | null;
  currentVersion?: string;
  checkNow: () => Promise<unknown>;
  openDownload: (target?: 'download' | 'release') => void | Promise<void>;
}

interface SettingsPanelProps {
  onOpenLogin?: () => void;
  onAddAccount?: () => void;
  appUpdate?: SettingsAppUpdateOption;
  /** True when the current device/viewport can enter the 2-pane split layout. */
  canUseTwoPane?: boolean;
  /** True when the 2-pane split layout is currently active. */
  isTwoPane?: boolean;
}

export const SettingsPanel = React.memo(function SettingsPanel({
  onOpenLogin,
  onAddAccount,
  appUpdate,
  canUseTwoPane,
  isTwoPane,
}: SettingsPanelProps) {
  const bbs = useBbsSession();
  const settings = useAppSettings();
  const {
    blockedAuthors,
    blockedKeywords,
    blockedBoards,
    hiddenArticleKeys,
    hiddenPushKeys,
  } = useAppModeration();
  const {
    updateSettings,
    addBlockedAuthor,
    removeBlockedAuthor,
    addBlockedKeyword,
    removeBlockedKeyword,
    addBlockedBoard,
    removeBlockedBoard,
    clearHiddenContent,
    clearReadHistory,
  } = useAppStoreActions();

  const [authorInput, setAuthorInput] = useState('');
  const [kwInput, setKwInput] = useState('');
  const [boardInput, setBoardInput] = useState('');
  const [boardInputError, setBoardInputError] = useState(false);
  const [wsUrl, setWsUrl] = useState(() => safeStorageGet('minptt_ws_url') || '');
  const [savedWs, setSavedWs] = useState(false);
  const [wsUrlError, setWsUrlError] = useState<string | null>(null);
  const [clearedHistory, setClearedHistory] = useState(false);
  const [restoredHidden, setRestoredHidden] = useState(false);
  const savedWsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearedHistoryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoredHiddenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const analyticsDisabledByBuild = isAnalyticsDisabledByBuild();
  const [analyticsEnabled, setAnalyticsEnabled] = useState(
    () => !analyticsDisabledByBuild && !isAnalyticsOptedOut(),
  );
  const [analyticsDetailsOpen, setAnalyticsDetailsOpen] = useState(false);
  const [bugReportOpen, setBugReportOpen] = useState(false);
  const [copiedDiagnostics, setCopiedDiagnostics] = useState(false);
  const copiedDiagnosticsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [deviceSignatureLine, setDeviceSignatureLine] = useState(() =>
    getCachedDeviceSignatureLine(),
  );
  const [accountActionUser, setAccountActionUser] = useState<string | null>(null);
  const [removingAccountUser, setRemovingAccountUser] = useState<string | null>(null);
  const [confirmingRemoveAccount, setConfirmingRemoveAccount] = useState<string | null>(null);
  const [confirmingClearHistory, setConfirmingClearHistory] = useState(false);
  const [accountActionError, setAccountActionError] = useState<string | null>(null);
  const showAndroidAppLinksRow =
    isNativeApp() && getNativePlatform() === 'android' && !isDemoMode();
  const [appLinkStatus, setAppLinkStatus] = useState<AppLinkStatus | null>(null);
  const [appLinkError, setAppLinkError] = useState<string | null>(null);

  useEffect(() => {
    if (!showAndroidAppLinksRow) return;
    let active = true;
    let reqSeq = 0;
    const refresh = () => {
      const seq = ++reqSeq;
      void getAndroidAppLinkStatus().then((status) => {
        if (active && seq === reqSeq && status) {
          setAppLinkStatus(status);
          setAppLinkError(null);
        }
      });
    };
    refresh();
    let handle: { remove: () => Promise<void> } | null = null;
    if (typeof CapApp.addListener === 'function') {
      CapApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive && active) {
          setAppLinkError(null);
          refresh();
        }
      })
        .then((h) => {
          if (!active) {
            void h.remove().catch(() => {});
          } else {
            handle = h;
          }
        })
        .catch(() => {});
    }
    return () => {
      active = false;
      handle?.remove().catch(() => {});
    };
  }, [showAndroidAppLinksRow]);

  useEffect(() => {
    return () => {
      if (savedWsTimerRef.current) clearTimeout(savedWsTimerRef.current);
      if (clearedHistoryTimerRef.current) clearTimeout(clearedHistoryTimerRef.current);
      if (restoredHiddenTimerRef.current) clearTimeout(restoredHiddenTimerRef.current);
      if (copiedDiagnosticsTimerRef.current) clearTimeout(copiedDiagnosticsTimerRef.current);
    };
  }, []);

  const [linkPreviewPermPending, setLinkPreviewPermPending] = useState(
    () => CAN_RUN_EXTENSION_BUILD && linkPreviewPermPendingPromise !== null,
  );

  useEffect(() => {
    if (!CAN_RUN_EXTENSION_BUILD) return;
    const listener = (pending: boolean) => setLinkPreviewPermPending(pending);
    if (!linkPreviewPermListeners) linkPreviewPermListeners = new Set();
    linkPreviewPermListeners.add(listener);
    // Sync immediately in case a pending prompt settled between render and effect mount.
    setLinkPreviewPermPending(linkPreviewPermPendingPromise !== null);
    return () => {
      linkPreviewPermListeners?.delete(listener);
    };
  }, []);

  const handleToggleLinkPreviews = useCallback(
    async (next: boolean) => {
      if (CAN_RUN_EXTENSION_BUILD) {
        if (linkPreviewPermPendingPromise !== null) return;
        linkPreviewPermEpoch += 1;
      }
      if (CAN_RUN_EXTENSION_BUILD && next && isExtensionApp()) {
        const myEpoch = linkPreviewPermEpoch;
        const reqPromise = requestExtensionLinkPreviewPermission();
        linkPreviewPermPendingPromise = reqPromise;
        notifyLinkPreviewPermPending(true);
        let granted = false;
        let isLatest = false;
        try {
          granted = await reqPromise;
        } catch {
          granted = false;
        } finally {
          if (linkPreviewPermPendingPromise === reqPromise) {
            linkPreviewPermPendingPromise = null;
            notifyLinkPreviewPermPending(false);
          }
          if (myEpoch === linkPreviewPermEpoch) {
            linkPreviewPermEpoch += 1;
            isLatest = true;
          }
        }
        if (!isLatest) return;
        if (!granted) {
          if ((linkPreviewPermListeners?.size ?? 0) > 0) {
            toastStore.show({
              kind: 'info',
              text: '未授與網站存取權限，已維持關閉網址預覽卡片',
            });
          }
          return;
        }
      }
      updateSettings({ showLinkPreviews: next });
    },
    [updateSettings],
  );

  // Reconcile `showLinkPreviews` in Chrome extension mode if the user revoked optional
  // site access in `chrome://extensions` outside Settings.
  useEffect(() => {
    if (!CAN_RUN_EXTENSION_BUILD || !isExtensionApp() || !settings.showLinkPreviews) return;
    let active = true;
    let seq = 0;
    const syncPermission = async () => {
      if (linkPreviewPermPendingPromise !== null) return;
      const mySeq = ++seq;
      const myEpoch = linkPreviewPermEpoch;
      const granted = await hasExtensionLinkPreviewPermission();
      if (
        !active ||
        mySeq !== seq ||
        myEpoch !== linkPreviewPermEpoch ||
        linkPreviewPermPendingPromise !== null
      ) {
        return;
      }
      if (!granted) {
        updateSettings({ showLinkPreviews: false });
      }
    };
    void syncPermission();
    const onFocus = () => void syncPermission();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void syncPermission();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [settings.showLinkPreviews, updateSettings]);

  const closeBugReport = useCallback(() => {
    setBugReportOpen(false);
    setCopiedDiagnostics(false);
  }, []);

  const bugReportSwipe = useSheetSwipeDismiss({
    enabled: bugReportOpen,
    onClose: closeBugReport,
  });

  useBackHandler(bugReportOpen, closeBugReport);

  useEffect(() => {
    if (!bugReportOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      closeBugReport();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bugReportOpen, closeBugReport]);

  useEffect(() => {
    setAnalyticsEnabled(!analyticsDisabledByBuild && !isAnalyticsOptedOut());
  }, [analyticsDisabledByBuild]);

  const topLevelAccountState = resolveBbsAccountState(bbs);
  const savedAccountsKey = (bbs.savedAccounts ?? []).join('\0');

  useEffect(() => {
    setConfirmingRemoveAccount(null);
  }, [topLevelAccountState, bbs.username, savedAccountsKey]);

  useEffect(() => {
    if (bbs.isAuthenticated) {
      setAccountActionError(null);
    }
  }, [bbs.isAuthenticated, bbs.username]);

  useEffect(() => {
    if (!accountActionUser) return;
    if (bbs.status === 'needs_2fa' || bbs.status === 'needs_kick_confirm') {
      onOpenLogin?.();
    }
  }, [accountActionUser, bbs.status, onOpenLogin]);

  useEffect(() => {
    let active = true;
    setDeviceSignatureLine(getCachedDeviceSignatureLine());
    void resolveDeviceSignatureLine().then((line) => {
      if (active) setDeviceSignatureLine(line);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleToggleAnalytics = (nextEnabled: boolean) => {
    if (analyticsDisabledByBuild) return;
    setAnalyticsOptOut(!nextEnabled);
    setAnalyticsEnabled(nextEnabled);
  };

  const handleSaveWs = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = wsUrl.trim();
    if (trimmed) {
      const normalized = normalizeCustomWsUrl(trimmed);
      if (!normalized) {
        setSavedWs(false);
        setWsUrlError(
          '請輸入有效的 wss:// 網址（僅本機 localhost / 127.0.0.1 / [::1] 允許 ws://），或留空恢復預設',
        );
        return;
      }
      setWsUrlError(null);
      safeStorageSet('minptt_ws_url', normalized);
      setWsUrl(normalized);
    } else {
      setWsUrlError(null);
      safeStorageRemove('minptt_ws_url');
    }
    setSavedWs(true);
    if (savedWsTimerRef.current) clearTimeout(savedWsTimerRef.current);
    savedWsTimerRef.current = setTimeout(() => {
      setSavedWs(false);
      savedWsTimerRef.current = null;
    }, 1800);
  };

  const handleClearReadHistory = () => {
    setConfirmingClearHistory(false);
    clearReadHistory();
    clearAllSearchHistory();
    setClearedHistory(true);
    if (clearedHistoryTimerRef.current) clearTimeout(clearedHistoryTimerRef.current);
    clearedHistoryTimerRef.current = setTimeout(() => {
      setClearedHistory(false);
      clearedHistoryTimerRef.current = null;
    }, 2000);
  };

  const hiddenContentCount = hiddenArticleKeys.length + hiddenPushKeys.length;
  const handleRestoreHiddenContent = () => {
    clearHiddenContent();
    setRestoredHidden(true);
    if (restoredHiddenTimerRef.current) clearTimeout(restoredHiddenTimerRef.current);
    restoredHiddenTimerRef.current = setTimeout(() => {
      setRestoredHidden(false);
      restoredHiddenTimerRef.current = null;
    }, 2000);
  };

  const handleOpenAddAccount = () => {
    (onAddAccount ?? onOpenLogin)?.();
  };

  const handleLoginSavedAccount = async (acc: string) => {
    if (accountActionUser || removingAccountUser) return;
    setAccountActionError(null);
    setAccountActionUser(acc);
    try {
      await pttBbsSession.loginSavedAccount(acc);
      const snap = pttBbsSession.getSnapshot();
      if (snap.status === 'needs_2fa' || snap.status === 'needs_kick_confirm') {
        onOpenLogin?.();
      }
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : '登入失敗';
      setAccountActionError(`登入 ${acc} 失敗：${msg}`);
    } finally {
      setAccountActionUser(null);
    }
  };

  const handleSwitchAccount = async (acc: string) => {
    if (accountActionUser || removingAccountUser) return;
    setAccountActionError(null);
    setAccountActionUser(acc);
    try {
      await pttBbsSession.switchAccount(acc);
      const snap = pttBbsSession.getSnapshot();
      if (snap.status === 'needs_2fa' || snap.status === 'needs_kick_confirm') {
        onOpenLogin?.();
      }
    } catch (err) {
      const msg = err instanceof Error && err.message ? err.message : '切換帳號失敗';
      setAccountActionError(`切換至 ${acc} 失敗：${msg}`);
    } finally {
      setAccountActionUser(null);
    }
  };

  const handleRemoveSavedAccount = async (acc: string) => {
    if (accountActionUser || removingAccountUser) return;
    setConfirmingRemoveAccount(null);
    setAccountActionError(null);
    setRemovingAccountUser(acc);
    try {
      await pttBbsSession.removeSavedAccount(acc);
    } catch (err) {
      setAccountActionError(err instanceof Error ? err.message : '移除帳號失敗');
    } finally {
      setRemovingAccountUser(null);
    }
  };

  const bugReportDiagnostics = useMemo(() => {
    if (!bugReportOpen) return null;
    return collectBugReportDiagnostics({
      appVersion: appUpdate?.currentVersion || APP_VERSION,
      theme: settings.theme,
      isTwoPane,
      canUseTwoPane,
      layoutMode: settings.layoutMode,
      iosTraits: readIosLayoutTraits(),
      bbs: {
        isAuthenticated: bbs.isAuthenticated,
        status: bbs.status,
        accountState: bbs.accountState,
        hasSavedCredentials: bbs.hasSavedCredentials,
        isReconnecting: bbs.isReconnecting,
        savedAccountCount: (bbs.savedAccounts ?? []).length,
        autoLoginBlockedUntil: bbs.autoLoginBlockedUntil,
      },
    });
  }, [
    bugReportOpen,
    appUpdate?.currentVersion,
    settings.theme,
    settings.layoutMode,
    isTwoPane,
    canUseTwoPane,
    bbs.isAuthenticated,
    bbs.status,
    bbs.accountState,
    bbs.hasSavedCredentials,
    bbs.isReconnecting,
    bbs.savedAccounts,
    bbs.autoLoginBlockedUntil,
  ]);

  const handleCopyDiagnostics = async () => {
    if (!bugReportDiagnostics) return;
    const ok = await copyTextNative(formatDiagnosticsText(bugReportDiagnostics));
    if (!ok) return;
    setCopiedDiagnostics(true);
    if (copiedDiagnosticsTimerRef.current) clearTimeout(copiedDiagnosticsTimerRef.current);
    copiedDiagnosticsTimerRef.current = setTimeout(() => {
      setCopiedDiagnostics(false);
      copiedDiagnosticsTimerRef.current = null;
    }, 2000);
  };

  const content = (
    <div
      data-testid="settings-panel-root"
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-[var(--bg-surface)] text-[var(--text-primary)]"
    >
      <div className="pt-safe shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-3 backdrop-blur-md sm:px-5">
        <div className="mx-auto flex w-full max-w-2xl items-center justify-between py-2.5">
          <div>
            <h2 className="text-base font-bold">個人化設定</h2>
            <p className="text-[0.6875rem] text-[var(--text-muted)]">所有設定皆儲存於你的裝置本機</p>
          </div>
        </div>
      </div>

      <div
        data-testid="settings-panel-scroll"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3 sm:px-5"
      >
        <div className="mx-auto w-full max-w-2xl space-y-4">
        {/* PTT Account Card (integrated cleanly inside Settings) */}
        <SettingsAccountSection
          bbs={bbs}
          dailyAutoLogin={settings.dailyAutoLogin}
          onToggleDailyAutoLogin={(next) => updateSettings({ dailyAutoLogin: next })}
          accountActionUser={accountActionUser}
          removingAccountUser={removingAccountUser}
          confirmingRemoveAccount={confirmingRemoveAccount}
          accountActionError={accountActionError}
          setConfirmingRemoveAccount={setConfirmingRemoveAccount}
          setAccountActionError={setAccountActionError}
          onOpenLogin={onOpenLogin}
          handleLoginSavedAccount={handleLoginSavedAccount}
          handleSwitchAccount={handleSwitchAccount}
          handleRemoveSavedAccount={handleRemoveSavedAccount}
          handleOpenAddAccount={handleOpenAddAccount}
        />

        <SettingsAppearanceSection
          settings={settings}
          isTwoPane={isTwoPane}
          updateSettings={updateSettings}
        />

        {/* Toggles (Mobile-friendly pill switches) */}
        <section className="space-y-1.5">
          <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <Eye className="h-3.5 w-3.5" />
            閱讀與流量偏好
          </h3>

          <div
            className={`${
              canUseTwoPane === true ? 'block' : 'hidden md:block'
            } divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]`}
          >
            {canUseTwoPane !== false && (
              <div
                data-testid="settings-layout-mode-row"
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[0.8125rem] font-semibold leading-snug">大螢幕版面</div>
                  <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                    平板與寬螢幕預設雙欄顯示；不習慣分割畫面可改為與手機相同的單欄
                  </div>
                </div>
                <div
                  role="group"
                  aria-label="大螢幕版面"
                  className="inline-flex shrink-0 items-center rounded-lg bg-[var(--bg-segment-track)] p-0.5 text-xs font-medium ring-1 ring-[var(--border-subtle)]/70"
                >
                  {(
                    [
                      { id: 'auto', label: '雙欄（自動）' },
                      { id: 'single', label: '單欄' },
                    ] as readonly { id: LayoutMode; label: string }[]
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`settings-layout-mode-${opt.id}`}
                      aria-pressed={settings.layoutMode === opt.id}
                      onClick={() => updateSettings({ layoutMode: opt.id })}
                      className={`min-h-[1.875rem] whitespace-nowrap rounded-md px-2.5 py-1 transition ${
                        settings.layoutMode === opt.id
                          ? 'segment-active bg-[var(--bg-segment-active)] font-semibold text-[var(--accent-strong)] shadow-xs'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div
              data-testid="settings-reader-width-row"
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">閱讀寬度</div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  {isTwoPane === false
                    ? '平板與桌面單欄閱讀適用，避免文字行寬過長'
                    : '平板與桌面寬螢幕適用；閱讀時也可點左上角收合清單欄'}
                </div>
              </div>
              <div
                role="group"
                aria-label="閱讀寬度"
                className="inline-flex shrink-0 items-center rounded-lg bg-[var(--bg-segment-track)] p-0.5 text-xs font-medium ring-1 ring-[var(--border-subtle)]/70"
              >
                {(
                  [
                    { id: 'standard', label: '標準' },
                    { id: 'wide', label: '寬版' },
                    { id: 'full', label: '滿版' },
                  ] as readonly { id: ReaderWidth; label: string }[]
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`settings-reader-width-${opt.id}`}
                    aria-pressed={settings.readerWidth === opt.id}
                    onClick={() => updateSettings({ readerWidth: opt.id })}
                    className={`min-h-[1.875rem] whitespace-nowrap rounded-md px-2.5 py-1 transition ${
                      settings.readerWidth === opt.id
                        ? 'segment-active bg-[var(--bg-segment-active)] font-semibold text-[var(--accent-strong)] shadow-xs'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
            <div
              onClick={() =>
                updateSettings({ showBoardUnreadIndicator: !settings.showBoardUnreadIndicator })
              }
              className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-[background-color] active:bg-[var(--bg-hover)]"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">
                  最愛看板新文章未讀提示
                </div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  瀏覽最愛分頁時於背景溫和預載可視看板，顯示未讀標記並加速切板；關閉後不發送背景預載請求
                </div>
              </div>
              <ToggleSwitch
                checked={settings.showBoardUnreadIndicator}
                ariaLabel="最愛看板新文章未讀提示"
                testId="settings-board-unread-indicator"
                onChange={(next) => updateSettings({ showBoardUnreadIndicator: next })}
              />
            </div>

            <div
              onClick={() => updateSettings({ autoLoadImages: !settings.autoLoadImages })}
              className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-[background-color] active:bg-[var(--bg-hover)]"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">
                  自動展開文章與推文圖片
                </div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  關閉後改為點擊才載入（仍會顯示圖片網址），可節省行動網路流量
                </div>
              </div>
              <ToggleSwitch
                checked={settings.autoLoadImages}
                ariaLabel="自動展開文章與推文圖片"
                testId="settings-auto-load-images"
                onChange={(next) => updateSettings({ autoLoadImages: next })}
              />
            </div>

            <div
              onClick={() => updateSettings({ hideHotThumbnails: !settings.hideHotThumbnails })}
              className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-[background-color] active:bg-[var(--bg-hover)]"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">
                  隱藏熱門文章縮圖
                </div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  隱藏熱門文章列表右側縮圖，讓標題更寬且不預載縮圖（關閉「自動展開圖片」時亦會隱藏）
                </div>
              </div>
              <ToggleSwitch
                checked={settings.hideHotThumbnails}
                ariaLabel="隱藏熱門文章縮圖"
                testId="settings-hide-hot-thumbs"
                onChange={(next) => updateSettings({ hideHotThumbnails: next })}
              />
            </div>

            <div
              aria-busy={linkPreviewPermPending || undefined}
              onClick={() => void handleToggleLinkPreviews(!settings.showLinkPreviews)}
              className={`flex items-center justify-between gap-3 px-3 py-2.5 transition-[background-color] ${
                linkPreviewPermPending
                  ? 'cursor-not-allowed opacity-70'
                  : 'cursor-pointer active:bg-[var(--bg-hover)]'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">
                  顯示網址預覽卡片
                </div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  {CAN_RUN_EXTENSION_BUILD && isExtensionApp()
                    ? '開啟時會向瀏覽器請求選用 HTTPS 網站存取權限（不含 HTTP 或重導向連結）；關閉後不對外發送預覽請求'
                    : '自動載入文章與推文網址的標題與縮圖預覽；關閉後不對外發送預覽請求'}
                </div>
              </div>
              <ToggleSwitch
                checked={settings.showLinkPreviews}
                disabled={linkPreviewPermPending}
                ariaLabel="顯示網址預覽卡片"
                testId="settings-show-link-previews"
                onChange={(next) => void handleToggleLinkPreviews(next)}
              />
            </div>

            <div
              onClick={() =>
                updateSettings({ mergeConsecutivePushes: !settings.mergeConsecutivePushes })
              }
              className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-[background-color] active:bg-[var(--bg-hover)]"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">
                  合併同作者連續推文
                </div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  同作者緊鄰的連續推文僅在第一則顯示 ID，並隱藏分隔線與重複時間
                </div>
              </div>
              <ToggleSwitch
                checked={settings.mergeConsecutivePushes}
                ariaLabel="合併同作者連續推文"
                testId="settings-merge-consecutive-pushes"
                onChange={(next) => updateSettings({ mergeConsecutivePushes: next })}
              />
            </div>

            <div
              onClick={() =>
                updateSettings({ highlightSameIpPushes: !settings.highlightSameIpPushes })
              }
              className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-[background-color] active:bg-[var(--bg-hover)]"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">
                  標示同 IP 推文
                </div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  在有顯示 IP 的看板中，以編號標籤區分 2 個以上不同 ID 共用的 IP（共用網路亦可能相同）
                </div>
              </div>
              <ToggleSwitch
                checked={settings.highlightSameIpPushes}
                ariaLabel="標示同 IP 推文"
                testId="settings-highlight-same-ip-pushes"
                onChange={(next) => updateSettings({ highlightSameIpPushes: next })}
              />
            </div>
          </div>

          <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
            {[
              {
                title: '文章列表反轉（新文章在下方）',
                desc: '經典 PTT 方向：最新文章顯示於列表底部，置底公告排在最下方',
                testId: 'settings-reverse-article-list',
                checked: settings.reverseArticleList,
                onChange: (v: boolean) => updateSettings({ reverseArticleList: v }),
              },
              {
                title: '已年滿 18 歲（自動通過分級看板）',
                desc: '進入八卦板、西洽板等看板及熱門文章時自動納入',
                checked: settings.over18Confirmed,
                onChange: (v: boolean) => updateSettings({ over18Confirmed: v }),
              },
            ].map((item) => (
              <div
                key={item.title}
                onClick={() => item.onChange(!item.checked)}
                className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-[background-color] active:bg-[var(--bg-hover)]"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[0.8125rem] font-semibold leading-snug">{item.title}</div>
                  <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                    {item.desc}
                  </div>
                </div>
                <ToggleSwitch
                  checked={item.checked}
                  ariaLabel={item.title}
                  testId={item.testId}
                  onChange={item.onChange}
                />
              </div>
            ))}
          </div>

          <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
            <div className="px-3 py-2.5">
              <div className="min-w-0">
                <div className="text-[0.8125rem] font-semibold leading-snug">啟動首頁</div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  開啟 App 時預設顯示的頁面（深層連結仍以網址優先）
                  {settings.startupPage === 'last_board'
                    ? (() => {
                        const lastBoard = readLastVisitedBoard();
                        return lastBoard
                          ? `；目前紀錄：${lastBoard}`
                          : '；尚無紀錄時將開啟我的最愛';
                      })()
                    : ''}
                </div>
              </div>
              <div
                role="group"
                aria-label="啟動首頁"
                data-testid="settings-startup-page"
                className="mt-1.5 grid grid-cols-2 gap-0.5 rounded-xl bg-[var(--bg-segment-track)] p-1 text-xs font-medium sm:grid-cols-4"
              >
                {(
                  [
                    { id: 'hot', label: '熱門文章' },
                    { id: 'favorites', label: '我的最愛' },
                    { id: 'hot_boards', label: '熱門看板' },
                    { id: 'last_board', label: '上次看板' },
                  ] as Array<{ id: StartupPage; label: string }>
                ).map((opt) => {
                  const active = settings.startupPage === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`settings-startup-page-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => updateSettings({ startupPage: opt.id })}
                      className={`min-h-[1.875rem] whitespace-nowrap rounded-lg px-2 py-1 transition active:scale-[0.98] ${
                        active
                          ? 'segment-active bg-[var(--bg-segment-active)] font-semibold text-[var(--accent-strong)] shadow-xs'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="px-3 py-2.5">
              <div className="min-w-0">
                <div className="text-[0.8125rem] font-semibold leading-snug">熱門分區看板排序</div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  分區檢視下各看板區塊的排列順序
                </div>
              </div>
              <div
                role="group"
                aria-label="熱門分區看板排序"
                data-testid="settings-hot-group-sort"
                className="mt-1.5 grid grid-cols-3 gap-0.5 rounded-xl bg-[var(--bg-segment-track)] p-1 text-xs font-medium"
              >
                {(
                  [
                    { id: 'hot', label: '文章熱度' },
                    { id: 'favorites', label: '最愛順序' },
                    { id: 'popularity', label: '看板人氣' },
                  ] as Array<{ id: HotGroupSort; label: string }>
                ).map((opt) => {
                  const active = settings.hotGroupSort === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`settings-hot-group-sort-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => updateSettings({ hotGroupSort: opt.id })}
                      className={`min-h-[1.875rem] whitespace-nowrap rounded-lg px-2 py-1 transition active:scale-[0.98] ${
                        active
                          ? 'segment-active bg-[var(--bg-segment-active)] font-semibold text-[var(--accent-strong)] shadow-xs'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {showAndroidAppLinksRow && (
            <div
              data-testid="settings-android-app-links"
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[0.8125rem] font-semibold leading-snug">
                      預設開啟 PTT 網頁連結
                    </span>
                    {appLinkStatus?.supported && (
                      <span
                        data-testid="settings-android-app-links-status"
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-[0.625rem] font-semibold ${
                          appLinkStatus.enabled
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-strong)]'
                            : 'bg-[var(--bg-hover)] text-[var(--text-muted)]'
                        }`}
                      >
                        {appLinkStatus.enabled ? '已啟用' : '未啟用'}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                    {appLinkStatus?.supported
                      ? appLinkStatus.enabled
                        ? '從外部 App 點擊 www.ptt.cc 連結時會直接以 MinPtt 開啟。'
                        : '點「前往設定」後，開啟「開啟支援的連結」→「新增連結」，勾選 www.ptt.cc（與 ptt.cc）即可從外部直接跳進 MinPtt。'
                      : '在系統設定中開啟「預設開啟 → 支援的連結」，即可從外部直接以 MinPtt 開啟 PTT 網頁連結。'}
                  </div>
                  {appLinkError && (
                    <div
                      data-testid="settings-android-app-links-error"
                      className="mt-1 text-[0.6875rem] text-rose-400"
                    >
                      {appLinkError}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  data-testid="settings-android-app-links-btn"
                  onClick={async () => {
                    setAppLinkError(null);
                    const opened = await openAndroidAppLinkSettings();
                    if (!opened) {
                      setAppLinkError(
                        '無法開啟系統設定，請手動至「設定 → 應用程式 → MinPtt → 預設開啟」調整。',
                      );
                    }
                  }}
                  className="inline-flex min-h-[2.125rem] shrink-0 items-center gap-1 rounded-lg bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] transition hover:bg-[var(--bg-hover)] active:scale-95"
                >
                  <span>
                    {appLinkStatus?.supported && appLinkStatus.enabled ? '管理' : '前往設定'}
                  </span>
                  <ExternalLink className="h-3 w-3 opacity-75" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Thread Push Tracking Settings (Issue #61) */}
        <section className="space-y-1.5">
          <h3 className="mb-1 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <Bell className="h-3.5 w-3.5" />
            推文追蹤
          </h3>
          <p className="-mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
            追蹤清單僅存於裝置本機，於開啟追蹤頁或返回 App 時透過公開網頁檢查新推文，不經由伺服器也不會自動登入 BBS。
          </p>

          <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
            <div
              onClick={() => updateSettings({ autoTrackPosts: !settings.autoTrackPosts })}
              className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-[background-color] active:bg-[var(--bg-hover)]"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">
                  自動追蹤發表的文章
                </div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  在本機成功發文或回文後，自動加入「信箱 → 追蹤」清單
                </div>
              </div>
              <ToggleSwitch
                checked={settings.autoTrackPosts}
                ariaLabel="自動追蹤發表的文章"
                testId="settings-auto-track-posts"
                onChange={(next) => updateSettings({ autoTrackPosts: next })}
              />
            </div>

            <div
              onClick={() => updateSettings({ autoTrackPushes: !settings.autoTrackPushes })}
              className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-[background-color] active:bg-[var(--bg-hover)]"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">
                  自動追蹤推文的文章
                </div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  推文或留言後自動加入追蹤，並記錄自己的樓層以便偵測回覆與快速跳轉
                </div>
              </div>
              <ToggleSwitch
                checked={settings.autoTrackPushes}
                ariaLabel="自動追蹤推文的文章"
                testId="settings-auto-track-pushes"
                onChange={(next) => updateSettings({ autoTrackPushes: next })}
              />
            </div>

            <div
              onClick={() =>
                updateSettings({ notifyTrackedUpdates: !settings.notifyTrackedUpdates })
              }
              className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-[background-color] active:bg-[var(--bg-hover)]"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">
                  新推文提示紅點
                </div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  追蹤中的文章有新推文或回覆你時，在「信箱」頁籤顯示提示圓點（仍可針對單篇靜音；關閉時亦會暫停返回 App 時自動檢查新推文）
                </div>
              </div>
              <ToggleSwitch
                checked={settings.notifyTrackedUpdates}
                ariaLabel="新推文提示紅點"
                testId="settings-notify-tracked-updates"
                onChange={(next) => updateSettings({ notifyTrackedUpdates: next })}
              />
            </div>
          </div>
        </section>

        {/* Post Signature Setting */}
        <section className="space-y-1.5">
          <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <PenSquare className="h-3.5 w-3.5" />
            發文設定
          </h3>

          <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
            <div
              onClick={() => updateSettings({ appendPostSignature: !settings.appendPostSignature })}
              className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-[background-color] active:bg-[var(--bg-hover)]"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">
                  發文附上裝置簽名檔
                </div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  發表文章或回文時，於文末自動附上以下簽名
                </div>
              </div>
              <ToggleSwitch
                checked={settings.appendPostSignature}
                ariaLabel="發文附上裝置簽名檔"
                onChange={(next) => updateSettings({ appendPostSignature: next })}
              />
            </div>

            <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-app)]/55 px-3 py-2">
              <div
                data-testid="settings-signature-preview"
                className={`font-mono-num whitespace-pre-wrap break-words text-[0.75rem] leading-snug ${
                  settings.appendPostSignature
                    ? 'text-[var(--text-secondary)]'
                    : 'text-[var(--text-muted)] opacity-60'
                }`}
              >
                {`${SIGNATURE_SEPARATOR}\n${deviceSignatureLine}`}
              </div>
            </div>
          </div>
        </section>

        {/* Blacklist Management */}
        <section className="space-y-2">
          <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <Ban className="h-3.5 w-3.5" />
            黑名單與關鍵字過濾
          </h3>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              addBlockedAuthor(authorInput);
              setAuthorInput('');
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              aria-label="新增封鎖 PTT ID"
              value={authorInput}
              onChange={(e) => setAuthorInput(e.target.value)}
              placeholder="新增封鎖 PTT ID..."
              className="min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-1.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
            />
            <button
              type="submit"
              disabled={!authorInput.trim()}
              className="inline-flex min-h-[2.25rem] min-w-[6.25rem] shrink-0 items-center justify-start gap-1 whitespace-nowrap rounded-xl bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold ring-1 ring-[var(--border-subtle)] transition active:scale-95 hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              封鎖 ID
            </button>
          </form>

          {blockedAuthors.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {blockedAuthors.map((a) => (
                <span
                  key={a}
                  className="inline-flex items-center gap-0.5 rounded-full bg-rose-500/15 py-0.5 pr-0.5 pl-3 text-xs text-rose-300"
                >
                  <span>{a}</span>
                  <button
                    type="button"
                    aria-label={`解除封鎖 ${a}`}
                    onClick={() => removeBlockedAuthor(a)}
                    className="flex h-[1.875rem] w-[1.875rem] items-center justify-center rounded-full transition active:scale-95 hover:bg-rose-500/20 md:h-7 md:w-7"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              addBlockedKeyword(kwInput);
              setKwInput('');
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              aria-label="新增隱藏標題關鍵字"
              value={kwInput}
              onChange={(e) => setKwInput(e.target.value)}
              placeholder="新增隱藏標題關鍵字..."
              className="min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-1.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
            />
            <button
              type="submit"
              disabled={!kwInput.trim()}
              className="inline-flex min-h-[2.25rem] min-w-[6.25rem] shrink-0 items-center justify-start gap-1 whitespace-nowrap rounded-xl bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold ring-1 ring-[var(--border-subtle)] transition active:scale-95 hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              過濾詞
            </button>
          </form>

          {blockedKeywords.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {blockedKeywords.map((kw) => (
                <span
                  key={kw}
                  className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/15 py-0.5 pr-0.5 pl-3 text-xs text-amber-300"
                >
                  <span>{kw}</span>
                  <button
                    type="button"
                    aria-label={`移除過濾詞 ${kw}`}
                    onClick={() => removeBlockedKeyword(kw)}
                    className="flex h-[1.875rem] w-[1.875rem] items-center justify-center rounded-full transition active:scale-95 hover:bg-amber-500/20 md:h-7 md:w-7"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              const clean = boardInput.trim();
              if (!clean) return;
              if (!isValidBoardName(clean)) {
                setBoardInputError(true);
                return;
              }
              addBlockedBoard(clean);
              setBoardInput('');
              setBoardInputError(false);
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              data-testid="settings-blocked-board-input"
              aria-label="新增隱藏看板英文名"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={boardInputError || undefined}
              value={boardInput}
              onChange={(e) => {
                setBoardInput(e.target.value);
                if (boardInputError) setBoardInputError(false);
              }}
              placeholder="新增隱藏看板英文名..."
              className="min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-1.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
            />
            <button
              type="submit"
              data-testid="settings-blocked-board-submit"
              disabled={!boardInput.trim()}
              className="inline-flex min-h-[2.25rem] min-w-[6.25rem] shrink-0 items-center justify-start gap-1 whitespace-nowrap rounded-xl bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold ring-1 ring-[var(--border-subtle)] transition active:scale-95 hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              隱藏看板
            </button>
          </form>

          {boardInputError && (
            <p className="text-[0.6875rem] text-rose-400">請輸入有效的英文看板名稱（例如 Gossiping）</p>
          )}

          {blockedBoards.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {blockedBoards.map((b) => (
                <span
                  key={b}
                  data-testid="settings-blocked-board-chip"
                  className="inline-flex items-center gap-0.5 rounded-full bg-sky-500/15 py-0.5 pr-0.5 pl-3 text-xs text-sky-300"
                >
                  <span>{b}</span>
                  <button
                    type="button"
                    aria-label={`解除隱藏看板 ${b}`}
                    onClick={() => removeBlockedBoard(b)}
                    className="flex h-[1.875rem] w-[1.875rem] items-center justify-center rounded-full transition active:scale-95 hover:bg-sky-500/20 md:h-7 md:w-7"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <p className="text-[0.6875rem] text-[var(--text-muted)]">
            從熱門與看板清單排除；我的最愛與直接跳轉仍可開啟。
          </p>
        </section>

        {/* Data Management */}
        <section className="space-y-1.5">
          <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <Database className="h-3.5 w-3.5" />
            資料管理
          </h3>
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="text-[0.8125rem] font-semibold">清除已讀與瀏覽紀錄</div>
              <div className="mt-0.5 text-[0.6875rem] text-[var(--text-muted)]">
                重設文章已讀變暗狀態、上次樓層、瀏覽與搜尋紀錄
              </div>
            </div>
            {confirmingClearHistory ? (
              <div className="minptt-confirm-in flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  data-testid="cancel-clear-history"
                  onClick={() => setConfirmingClearHistory(false)}
                  className="inline-flex min-h-[2.25rem] items-center rounded-xl px-3 py-2 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)]"
                >
                  取消
                </button>
                <button
                  type="button"
                  data-testid="confirm-clear-history"
                  onClick={handleClearReadHistory}
                  className="inline-flex min-h-[2.25rem] items-center gap-1 whitespace-nowrap rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-bold text-white transition active:scale-95 hover:brightness-110"
                >
                  確定清除
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (!clearedHistory) setConfirmingClearHistory(true);
                }}
                className={`inline-flex min-h-[2.25rem] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-semibold transition active:scale-95 ${
                  clearedHistory
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'bg-rose-500/12 text-rose-400 hover:bg-rose-500/20'
                }`}
              >
                {clearedHistory ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    已清除
                  </>
                ) : (
                  <>
                    <Trash2 className="h-3.5 w-3.5" />
                    清除
                  </>
                )}
              </button>
            )}
          </div>

          {(hiddenContentCount > 0 || restoredHidden) && (
            <div
              data-testid="settings-restore-hidden-row"
              className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold">已檢舉隱藏的文章與推文</div>
                <div className="mt-0.5 text-[0.6875rem] text-[var(--text-muted)]">
                  {hiddenContentCount > 0
                    ? `目前已在本機隱藏 ${hiddenContentCount} 筆內容（不影響黑名單）`
                    : '已還原全部隱藏的文章與推文'}
                </div>
              </div>
              <button
                type="button"
                disabled={hiddenContentCount === 0}
                onClick={handleRestoreHiddenContent}
                className={`inline-flex min-h-[2.25rem] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-semibold transition active:scale-95 disabled:opacity-60 ${
                  restoredHidden
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'bg-[var(--bg-app)] text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {restoredHidden ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    已還原
                  </>
                ) : (
                  '還原全部'
                )}
              </button>
            </div>
          )}
        </section>

        {/* Privacy & Anonymous Usage Statistics */}
        <section className="space-y-1.5">
          <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <ShieldCheck className="h-3.5 w-3.5" />
            隱私與使用統計
          </h3>

          <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
            <div
              onClick={() => handleToggleAnalytics(!analyticsEnabled)}
              className={`flex items-center justify-between gap-3 px-3 py-2.5 transition-[background-color] ${
                analyticsDisabledByBuild
                  ? 'cursor-not-allowed opacity-70'
                  : 'cursor-pointer active:bg-[var(--bg-hover)]'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">匿名使用統計</div>
                <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                  {analyticsDisabledByBuild
                    ? '此建置版本已於編譯時停用統計傳送'
                    : '無 Cookie 匿名統計每日活躍人數與平台（每天最多 1 次），可隨時關閉'}
                </div>
              </div>
              <ToggleSwitch
                checked={analyticsEnabled}
                ariaLabel="匿名使用統計"
                disabled={analyticsDisabledByBuild}
                onChange={handleToggleAnalytics}
              />
            </div>

            <div className="border-t border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setAnalyticsDetailsOpen((v) => !v)}
                aria-expanded={analyticsDetailsOpen}
                className="flex w-full items-center justify-between px-3 py-2 text-left text-[0.6875rem] font-medium text-[var(--text-secondary)] transition-[background-color,color] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <span>查看收集項目與隱私說明</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform duration-200 ${
                    analyticsDetailsOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              <div
                data-open={analyticsDetailsOpen ? 'true' : 'false'}
                aria-hidden={!analyticsDetailsOpen || undefined}
                className="minptt-collapse-grid"
              >
                <div className="min-h-0 overflow-hidden">
                  <div className="space-y-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-app)]/50 px-3 py-2.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                    <p>
                      <span className="font-semibold text-[var(--text-secondary)]">僅收集：</span>
                      每天（UTC）最多傳送 1 次的匿名活躍計數、作業系統平台（iOS／Android／Web）、系統語系、粗略螢幕解析度與隨機本機安裝識別碼；不追蹤個別操作事件（登入、推文、發文、信箱等）。
                    </p>
                    <p>
                      <span className="font-semibold text-[var(--text-secondary)]">絕不收集：</span>
                      你的 PTT 帳號、密碼、瀏覽看板、文章編號、推文或信件內容；不含廣告、商業追蹤 SDK，也不使用任何 Cookie。
                    </p>
                    <p>
                      <span className="font-semibold text-[var(--text-secondary)]">透明可控：</span>
                      關閉上方開關後立即停止傳送任何統計事件，所有統計實作皆開源於 GitHub 供檢視。
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div
            data-testid="settings-legal-links"
            className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
          >
            <button
              type="button"
              data-testid="settings-bug-report-btn"
              onClick={() => setBugReportOpen(true)}
              className="flex min-h-[2.375rem] w-full items-center justify-between gap-3 px-3 py-2 text-left text-[0.8125rem] font-medium text-[var(--text-primary)] transition-[background-color] active:bg-[var(--bg-hover)] hover:bg-[var(--bg-hover)]"
            >
              <span className="flex items-center gap-2.5">
                <Bug className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                <span>回報問題與建議</span>
              </span>
              <span className="shrink-0 rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[0.65625rem] font-semibold text-[var(--accent-strong)]">
                免登入
              </span>
            </button>
            {[
              {
                label: '隱私權政策',
                url: PRIVACY_POLICY_URL,
                icon: ShieldCheck,
                testId: 'settings-privacy-policy-link',
              },
              {
                label: '使用條款與社群規範',
                url: TERMS_OF_USE_URL,
                icon: FileText,
                testId: 'settings-terms-link',
              },
              {
                label: '支援與問題回報',
                url: SUPPORT_URL,
                icon: HelpCircle,
                testId: 'settings-support-link',
              },
            ].map((item) => (
              <button
                key={item.testId}
                type="button"
                data-testid={item.testId}
                onClick={() => void openExternalUrl(item.url)}
                className="flex min-h-[2.375rem] w-full items-center justify-between gap-3 px-3 py-2 text-left text-[0.8125rem] font-medium text-[var(--text-primary)] transition-[background-color] active:bg-[var(--bg-hover)] hover:bg-[var(--bg-hover)]"
              >
                <span className="flex items-center gap-2.5">
                  <item.icon className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                  <span>{item.label}</span>
                </span>
                <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              </button>
            ))}
          </div>
        </section>

        {/* Self-Hosted Relay Configuration (Web/PWA only, hidden in native, extension, and static Demo mode) */}
        {!IS_EXTENSION_BUILD && !isNativeApp() && !isExtensionApp() && !isDemoMode() && (
          <section>
            <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              <Server className="h-3.5 w-3.5" />
              自訂 BBS WebSocket 中繼（選填）
            </h3>
            <form onSubmit={handleSaveWs} className="flex gap-2">
              <input
                type="text"
                aria-label="自訂 BBS WebSocket 中繼網址"
                value={wsUrl}
                onChange={(e) => {
                  setWsUrl(e.target.value);
                  if (wsUrlError) setWsUrlError(null);
                  if (savedWs) setSavedWs(false);
                }}
                placeholder="預設自動使用同源 /api/ws/bbs"
                className="font-mono-num min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-1.5 text-sm focus:border-[var(--accent)] focus:outline-none sm:text-xs"
              />
              <button
                type="submit"
                className="shrink-0 whitespace-nowrap rounded-xl bg-[var(--accent)] px-3.5 py-1.5 text-xs font-bold text-[var(--accent-fg)] transition active:scale-95"
              >
                {savedWs ? '已儲存' : '套用'}
              </button>
            </form>
            {wsUrlError && (
              <p className="mt-1.5 text-xs text-rose-400" role="alert">
                {wsUrlError}
              </p>
            )}
          </section>
        )}

        {/* Voluntary in-app consumable tip jar (App Store / Play Store builds only, hidden when no products exist) */}
        <SettingsTipJarSection />

        {/* About MinPtt — Always displays current version; self-update & GitHub Star CTA hidden on Play Store / App Store builds */}
        {(() => {
          const updateEnabled = Boolean(appUpdate?.enabled);
          const displayVersion = appUpdate?.currentVersion || APP_VERSION;
          const isChecking = updateEnabled && appUpdate?.status === 'checking';
          const hasUpdate = updateEnabled && appUpdate?.status === 'available' && Boolean(appUpdate?.update);
          const isUpToDate = updateEnabled && appUpdate?.status === 'up-to-date';
          const isError = updateEnabled && appUpdate?.status === 'error';

          return (
            <section className="space-y-1.5" aria-label="關於 MinPtt">
              <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                {updateEnabled ? (
                  <Download className="h-3.5 w-3.5" />
                ) : (
                  <Info className="h-3.5 w-3.5" />
                )}
                關於 MinPtt
              </h3>
              <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
                {/* Row 1: Current version (always shown, including Play Store / App Store builds) */}
                <div className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <span className="shrink-0 whitespace-nowrap text-[0.8125rem] font-semibold text-[var(--text-primary)]">
                    目前版本
                  </span>
                  <span
                    data-testid="settings-current-version"
                    title={`v${displayVersion}`}
                    className="font-mono-num min-w-0 truncate rounded-md bg-[var(--bg-app)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)]"
                  >
                    v{displayVersion}
                  </span>
                </div>

                {/* Row 2: Update status + action button (hidden on Play Store / App Store builds) */}
                {updateEnabled && appUpdate && (
                  <>
                    <div className="flex items-center justify-between gap-3 px-3 py-2.5">
                      <div
                        className={`flex min-w-0 flex-1 items-center gap-1.5 text-xs leading-snug ${
                          isError
                            ? 'font-medium text-rose-400'
                            : isUpToDate || hasUpdate
                              ? 'font-semibold text-emerald-400'
                              : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        {isUpToDate && <Check className="h-3.5 w-3.5 shrink-0" />}
                        <span className="min-w-0 break-words">
                          {isChecking
                            ? '正在檢查新版本…'
                            : isUpToDate
                              ? '已是最新版本'
                              : isError
                                ? '檢查失敗，請稍後重試'
                                : hasUpdate && appUpdate.update
                                  ? `發現新版本 v${appUpdate.update.latestVersion}`
                                  : '點擊檢查是否有新版本'}
                        </span>
                      </div>

                      {hasUpdate && appUpdate.update ? (
                        <button
                          type="button"
                          onClick={() => void appUpdate.openDownload('download')}
                          className="inline-flex min-h-[2.25rem] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110"
                        >
                          <Download className="h-3.5 w-3.5 shrink-0" />
                          前往下載
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isChecking}
                          onClick={() => void appUpdate.checkNow()}
                          className="inline-flex min-h-[2.25rem] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--bg-app)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] transition active:scale-95 hover:bg-[var(--bg-hover)] disabled:opacity-60"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 shrink-0 ${
                              isChecking ? 'animate-spin text-[var(--accent-strong)]' : ''
                            }`}
                          />
                          {isChecking ? '檢查中…' : '檢查更新'}
                        </button>
                      )}
                    </div>

                    {hasUpdate && appUpdate.update && (
                      <div className="flex flex-wrap items-center justify-between gap-2 bg-emerald-500/10 px-3 py-2 text-[0.6875rem] text-emerald-300">
                        <span className="min-w-0 flex-1 leading-snug">
                          {appUpdate.update.downloadHint || `發現新版本 v${appUpdate.update.latestVersion}`}
                          {appUpdate.update.assetSizeLabel ? ` (${appUpdate.update.assetSizeLabel})` : ''}
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {appUpdate.update.releaseUrl && (
                            <button
                              type="button"
                              onClick={() => void appUpdate.openDownload('release')}
                              className="inline-flex min-h-[2.25rem] items-center gap-1 rounded-lg px-2 font-semibold underline underline-offset-2 transition hover:opacity-80"
                            >
                              更新日誌
                              <ExternalLink className="h-3 w-3" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void appUpdate.checkNow()}
                            aria-label="重新檢查更新"
                            title="重新檢查更新"
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg transition active:scale-95 hover:bg-emerald-500/15"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Row 3: Sideload-only GitHub Star CTA (omitted on Play Store / App Store builds) */}
                    <button
                      type="button"
                      data-testid="settings-github-star-link"
                      onClick={() => void openExternalUrl(GITHUB_REPO_URL)}
                      className="flex min-h-[2.5rem] w-full items-center justify-between gap-3 px-3 py-2 text-left transition-[background-color] active:bg-[var(--bg-hover)] hover:bg-[var(--bg-hover)]"
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <Star className="h-4 w-4 shrink-0 fill-current text-amber-400" />
                        <span className="min-w-0">
                          <span className="block text-[0.8125rem] font-medium text-[var(--text-primary)]">
                            到 GitHub 按星星支持
                          </span>
                          <span className="block text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                            開源免費無廣告，歡迎收藏並追蹤更新
                          </span>
                        </span>
                      </span>
                      <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    </button>
                  </>
                )}
              </div>
            </section>
          );
        })()}

        {/* Minimal Footer (plain text on store-managed builds to avoid outbound sideload links) */}
        {(() => {
          const isStoreManaged = STORE_MANAGED_CHANNELS.has(resolveDistributionChannel());
          return (
            <footer className="border-t border-[var(--border-subtle)] pt-3 pb-4 text-center text-[0.6875rem] leading-snug text-[var(--text-muted)]">
              <div>
                © 2026–{Math.max(2027, new Date().getFullYear())} MinPtt ·{' '}
                {isStoreManaged ? (
                  <>
                    <span className="font-medium text-[var(--text-secondary)]">cmwang.dev</span>
                    {' · '}
                    <span className="font-medium text-[var(--text-secondary)]">GitHub</span>
                  </>
                ) : (
                  <>
                    <a
                      href="https://cmwang.dev"
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => {
                        e.preventDefault();
                        void openExternalUrl('https://cmwang.dev');
                      }}
                      className="font-medium text-[var(--text-secondary)] underline-offset-2 transition hover:text-[var(--accent-strong)] hover:underline"
                    >
                      cmwang.dev
                    </a>
                    {' · '}
                    <a
                      href={GITHUB_REPO_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => {
                        e.preventDefault();
                        void openExternalUrl(GITHUB_REPO_URL);
                      }}
                      className="font-medium text-[var(--text-secondary)] underline-offset-2 transition hover:text-[var(--accent-strong)] hover:underline"
                    >
                      GitHub
                    </a>
                  </>
                )}
              </div>
              {CAN_USE_DEMO_SNAPSHOT && isDemoMode() && (() => {
                const snapshotTime = formatSnapshotTimestamp(getLoadedDemoSnapshotMeta()?.generatedAt);
                const label =
                  getDemoChannel() === 'nightly' ? 'Nightly 試用快照' : '試用快照';
                return (
                  <div className="mt-1 text-[0.65625rem] opacity-80">
                    <a
                      href={DEMO_SITE_URL}
                      className="font-medium text-[var(--accent-strong)] underline-offset-2 hover:underline"
                    >
                      {snapshotTime ? `${label} (${snapshotTime}) · 返回官網` : `${label} · 返回官網`}
                    </a>
                  </div>
                );
              })()}
            </footer>
          );
        })()}
        </div>
      </div>

      {bugReportOpen && bugReportDiagnostics && (
        <SettingsBugReportSheet
          bugReportDiagnostics={bugReportDiagnostics}
          bugReportSwipe={bugReportSwipe}
          copiedDiagnostics={copiedDiagnostics}
          hideExternalRepoLink={STORE_MANAGED_CHANNELS.has(resolveDistributionChannel())}
          closeBugReport={closeBugReport}
          handleCopyDiagnostics={handleCopyDiagnostics}
        />
      )}
    </div>
  );

  return content;
});

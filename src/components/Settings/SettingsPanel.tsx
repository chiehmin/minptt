import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  Ban,
  Bell,
  Bug,
  Check,
  ChevronDown,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileText,
  HelpCircle,
  Info,
  Loader2,
  LogIn,
  LogOut,
  MessageSquare,
  Moon,
  MoreHorizontal,
  PenSquare,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  Star,
  Sun,
  Trash2,
  Type,
  User,
  X,
} from 'lucide-react';
import {
  DEFAULT_FONT_SCALE,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_STEP,
  readLastVisitedBoard,
  useAppModeration,
  useAppSettings,
  useAppStoreActions,
  type AppTheme,
  type HotGroupSort,
  type ListDensity,
  type PushColorStyle,
  type LayoutMode,
  type ReaderDockSide,
  type ReaderWidth,
  type ReadTitleStyle,
  type StartupPage,
} from '../../store/useAppStore';
import { useBbsSession } from '../../hooks/useBbsSession';
import { ToggleSwitch } from '../UI/ToggleSwitch';
import { BottomSheet } from '../UI/BottomSheet';
import { SavedAccountsRows } from '../UI/SavedAccountsRows';
import { BoardUnreadIndicator } from '../Boards/BoardUnreadIndicator';
import { resolveBbsAccountState } from '../../lib/bbsAccountState';
import { useBackHandler } from '../../lib/backButton';
import { readIosLayoutTraits } from '../../lib/iosLayoutTraits';
import { normalizeCustomWsUrl } from '../../lib/safeUrl';
import {
  buildFeedbackFormUrl,
  buildGitHubBugReportUrl,
  collectBugReportDiagnostics,
  formatDiagnosticsText,
} from '../../lib/bugReport';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { pttBbsSession } from '../../backend';
import { copyTextNative, isNativeApp, openExternalUrl } from '../../native/pttNative';
import {
  ARTICLE_BODY_FONT_CLASS,
  ARTICLE_TITLE_FONT_CLASS,
  getPushContentColorClass,
  getPushTagColorClass,
  getPushUserIdColorClass,
  getReaderMobileDockClusterClass,
  LIST_META_FONT_CLASS,
  LIST_TITLE_FONT_CLASS,
  PUSH_OP_BADGE_CLASS,
  PUSH_TEXT_FONT_CLASS,
} from '../../lib/pushColorClasses';
import {
  CAN_USE_DEMO_SNAPSHOT,
  DEMO_APP_DOWNLOAD_URL,
  DEMO_READONLY_NOTICE,
  DEMO_SITE_URL,
  formatSnapshotTimestamp,
  getDemoChannel,
  isDemoMode,
} from '../../lib/demoMode';
import { getLoadedDemoSnapshotMeta } from '../../lib/demoSnapshot';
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
import {
  GITHUB_REPO_URL,
  PRIVACY_POLICY_URL,
  SUPPORT_URL,
  TERMS_OF_USE_URL,
} from '../../lib/legalLinks';

const APP_VERSION = import.meta.env.VITE_APP_VERSION || '0.5.0';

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
    hiddenArticleKeys,
    hiddenPushKeys,
  } = useAppModeration();
  const {
    updateSettings,
    addBlockedAuthor,
    removeBlockedAuthor,
    addBlockedKeyword,
    removeBlockedKeyword,
    clearHiddenContent,
    clearReadHistory,
  } = useAppStoreActions();

  const [authorInput, setAuthorInput] = useState('');
  const [kwInput, setKwInput] = useState('');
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

  useEffect(() => {
    return () => {
      if (savedWsTimerRef.current) clearTimeout(savedWsTimerRef.current);
      if (clearedHistoryTimerRef.current) clearTimeout(clearedHistoryTimerRef.current);
      if (restoredHiddenTimerRef.current) clearTimeout(restoredHiddenTimerRef.current);
      if (copiedDiagnosticsTimerRef.current) clearTimeout(copiedDiagnosticsTimerRef.current);
    };
  }, []);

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
      if (e.key === 'Escape') {
        e.preventDefault();
        closeBugReport();
      }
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
      className="flex min-h-0 flex-1 h-full flex-col bg-[var(--bg-surface)] text-[var(--text-primary)]"
    >
      <div className="pt-safe shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-4 backdrop-blur-md sm:px-5">
        <div className="mx-auto flex w-full max-w-2xl items-center justify-between py-3">
          <div>
            <h2 className="text-base font-bold">個人化設定</h2>
            <p className="text-[0.6875rem] text-[var(--text-muted)]">所有設定皆儲存於你的裝置本機</p>
          </div>
        </div>
      </div>

      <div
        data-testid="settings-panel-scroll"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-5"
      >
        <div className="mx-auto w-full max-w-2xl space-y-6">
        {/* PTT Account Card (integrated cleanly inside Settings) */}
        <section>
          <h3 className="mb-2.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <User className="h-3.5 w-3.5" />
            PTT 帳號
          </h3>
          {(() => {
            const demoMode = isDemoMode();
            const accountState = resolveBbsAccountState(bbs);
            const displayUser = bbs.effectiveUsername || bbs.username || 'PTT 帳號';
            const isConnected = !demoMode && accountState === 'connected';
            const isReconnecting = !demoMode && accountState === 'reconnecting';
            const isOfflineReady = !demoMode && accountState === 'offline_ready';
            const isSignedIn = isConnected || isReconnecting || isOfflineReady;
            const savedAccounts = bbs.savedAccounts ?? [];
            const activeLower = (bbs.effectiveUsername || bbs.username || '').trim().toLowerCase();
            const otherSavedAccounts = savedAccounts.filter(
              (u) => u.trim().toLowerCase() !== activeLower,
            );
            const accountOpBusy = accountActionUser !== null || removingAccountUser !== null;

            return (
              <div className="space-y-2.5">
                <div
                  data-testid="settings-ptt-account-card"
                  data-account-state={demoMode ? 'demo' : accountState}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-3"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                        isConnected
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : isReconnecting
                            ? 'animate-pulse bg-[var(--accent-soft)] text-[var(--accent-strong)]'
                            : isOfflineReady
                              ? 'bg-amber-500/15 text-amber-400'
                              : 'bg-[var(--bg-app)] text-[var(--text-muted)]'
                      }`}
                    >
                      <User className="h-4.5 w-4.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[0.84375rem] font-bold text-[var(--text-primary)]">
                          {demoMode
                            ? getDemoChannel() === 'nightly'
                              ? 'Nightly 試用版（純瀏覽）'
                              : '網頁試用版（純瀏覽）'
                            : isSignedIn
                              ? displayUser
                              : '尚未登入 PTT'}
                        </span>
                        {isConnected && (
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 shrink-0 rounded-full bg-emerald-400"
                          />
                        )}
                        {isOfflineReady && (
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 shrink-0 rounded-full bg-amber-400"
                          />
                        )}
                      </div>
                      <div
                        title={isOfflineReady && bbs.lastError ? bbs.lastError : undefined}
                        className={`mt-0.5 flex gap-1.5 text-[0.6875rem] leading-snug ${
                          isOfflineReady ? 'items-start' : 'items-center'
                        } ${
                          isReconnecting
                            ? 'font-medium text-[var(--accent-strong)]'
                            : isOfflineReady && bbs.lastError
                              ? 'text-amber-300'
                              : 'text-[var(--text-muted)]'
                        }`}
                      >
                        {demoMode ? (
                          <span className="truncate">{DEMO_READONLY_NOTICE}</span>
                        ) : isConnected ? (
                          <span className="truncate">
                            {bbs.hasSavedCredentials
                              ? '已連線 · 按需連線保護中'
                              : '已連線 · 可推文、收發信箱與同步最愛'}
                          </span>
                        ) : isReconnecting ? (
                          <>
                            <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                            <span className="truncate">正在自動重連 PTT…</span>
                          </>
                        ) : isOfflineReady ? (
                          <span className="line-clamp-3 break-words">
                            {bbs.lastError
                              ? `已離線 · ${bbs.lastError}`
                              : '待命中 · 操作時自動連線'}
                          </span>
                        ) : savedAccounts.length > 0 ? (
                          <span className="truncate">點擊下方已儲存帳號即可一鍵登入</span>
                        ) : (
                          <span className="truncate">登入後可使用推文、信箱與同步最愛</span>
                        )}
                      </div>
                    </div>
                  </div>

                  {demoMode ? (
                    <a
                      href={DEMO_APP_DOWNLOAD_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[2.25rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110"
                    >
                      <Download className="h-3.5 w-3.5" />
                      下載 App
                    </a>
                  ) : isConnected ? (
                    <button
                      type="button"
                      disabled={accountOpBusy}
                      onClick={() => {
                        setConfirmingRemoveAccount(null);
                        pttBbsSession.disconnect(false);
                      }}
                      className="inline-flex min-h-[2.25rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-rose-500/12 px-3.5 py-2 text-xs font-semibold text-rose-400 transition active:scale-95 hover:bg-rose-500/20 disabled:opacity-50"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      登出
                    </button>
                  ) : isReconnecting ? (
                    <button
                      type="button"
                      disabled={accountOpBusy}
                      onClick={() => {
                        setConfirmingRemoveAccount(null);
                        pttBbsSession.disconnect(false);
                      }}
                      className="inline-flex min-h-[2.25rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-[var(--bg-app)] px-3 py-2 text-xs font-medium text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)] transition active:scale-95 hover:bg-rose-500/12 hover:text-rose-400 disabled:opacity-50"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      登出
                    </button>
                  ) : isOfflineReady ? (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={accountOpBusy}
                        onClick={async () => {
                          setConfirmingRemoveAccount(null);
                          setAccountActionError(null);
                          const ok = await pttBbsSession.reconnectNow();
                          if (!ok) {
                            const snap = pttBbsSession.getSnapshot();
                            if (snap.status === 'needs_2fa' || snap.status === 'needs_kick_confirm') {
                              onOpenLogin?.();
                            }
                          }
                        }}
                        className="inline-flex min-h-[2.25rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-[var(--accent)] px-2.5 py-2 text-xs font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110 disabled:opacity-50"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        立即重連
                      </button>
                      <button
                        type="button"
                        disabled={accountOpBusy}
                        onClick={() => {
                          setConfirmingRemoveAccount(null);
                          setAccountActionError(null);
                          pttBbsSession.disconnect(false);
                        }}
                        className="inline-flex min-h-[2.25rem] shrink-0 items-center whitespace-nowrap rounded-xl bg-[var(--bg-app)] px-2.5 py-2 text-xs font-medium text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)] transition active:scale-95 hover:bg-rose-500/12 hover:text-rose-400 disabled:opacity-50"
                      >
                        登出
                      </button>
                    </div>
                  ) : savedAccounts.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenLogin?.();
                      }}
                      className="inline-flex min-h-[2.25rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110"
                    >
                      <LogIn className="h-3.5 w-3.5" />
                      登入
                    </button>
                  ) : null}
                </div>

                {!demoMode && accountActionError && (
                  <div
                    role="alert"
                    data-testid="settings-account-action-error"
                    className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs leading-relaxed break-words text-rose-300"
                  >
                    {accountActionError}
                  </div>
                )}

                {!demoMode && !isSignedIn && savedAccounts.length > 0 && (
                  <div
                    data-testid="settings-saved-accounts"
                    className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
                  >
                    <div className="border-b border-[var(--border-subtle)] px-3.5 py-2 text-[0.6875rem] font-semibold text-[var(--text-muted)]">
                      已儲存的帳號
                    </div>
                    <SavedAccountsRows
                      accounts={savedAccounts}
                      mode="login"
                      busy={accountOpBusy}
                      activeActionUser={accountActionUser}
                      removingUser={removingAccountUser}
                      confirmingRemoveUser={confirmingRemoveAccount}
                      onSelect={(acc) => void handleLoginSavedAccount(acc)}
                      onRequestRemove={setConfirmingRemoveAccount}
                      onCancelRemove={() => setConfirmingRemoveAccount(null)}
                      onConfirmRemove={(acc) => void handleRemoveSavedAccount(acc)}
                      touchRemoveTarget
                    />
                    <div className="border-t border-[var(--border-subtle)] p-2">
                      <button
                        type="button"
                        disabled={accountOpBusy}
                        onClick={handleOpenAddAccount}
                        className="flex min-h-[2.25rem] w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] transition active:scale-[0.98] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        使用其他帳號登入
                      </button>
                    </div>
                  </div>
                )}

                {!demoMode && isSignedIn && (
                  <div
                    data-testid="settings-switch-accounts"
                    className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
                  >
                    {otherSavedAccounts.length > 0 && (
                      <>
                        <div className="border-b border-[var(--border-subtle)] px-3.5 py-2 text-[0.6875rem] font-semibold text-[var(--text-muted)]">
                          切換帳號
                        </div>
                        <SavedAccountsRows
                          accounts={otherSavedAccounts}
                          mode="switch"
                          busy={accountOpBusy}
                          activeActionUser={accountActionUser}
                          removingUser={removingAccountUser}
                          confirmingRemoveUser={confirmingRemoveAccount}
                          onSelect={(acc) => void handleSwitchAccount(acc)}
                          onRequestRemove={setConfirmingRemoveAccount}
                          onCancelRemove={() => setConfirmingRemoveAccount(null)}
                          onConfirmRemove={(acc) => void handleRemoveSavedAccount(acc)}
                          touchRemoveTarget
                        />
                      </>
                    )}
                    <div
                      className={
                        otherSavedAccounts.length > 0
                          ? 'border-t border-[var(--border-subtle)] p-2'
                          : 'p-1.5'
                      }
                    >
                      <button
                        type="button"
                        disabled={accountOpBusy}
                        onClick={handleOpenAddAccount}
                        className="flex min-h-[2.25rem] w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] transition active:scale-[0.98] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                      >
                        ＋ 新增其他帳號
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </section>

        {/* Theme Selector */}
        <section>
          <h3 className="mb-2.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <Moon className="h-3.5 w-3.5" />
            外觀主題
          </h3>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: 'dark', label: '深邃暗黑', desc: '護眼首選', icon: Moon },
                { id: 'oled', label: '純黑 OLED', desc: '極致省電', icon: Sparkles },
                { id: 'light', label: '清爽淺色', desc: '日間閱讀', icon: Sun },
              ] as Array<{ id: AppTheme; label: string; desc: string; icon: typeof Moon }>
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => updateSettings({ theme: t.id })}
                className={`flex flex-col items-start rounded-xl border p-3 text-left transition active:scale-[0.98] ${
                  settings.theme === t.id
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)]'
                }`}
              >
                <t.icon
                  className={`h-4 w-4 ${
                    settings.theme === t.id
                      ? 'text-[var(--accent-strong)]'
                      : 'text-[var(--text-secondary)]'
                  }`}
                />
                <span className="mt-1.5 text-xs font-bold">{t.label}</span>
                <span className="text-[0.625rem] text-[var(--text-muted)]">{t.desc}</span>
              </button>
            ))}
          </div>
          {/* Push Color Style & Mobile Reader Bottom Dock Handedness */}
          <div className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3">
            <div className="min-w-0">
              <div className="text-[0.8125rem] font-semibold leading-snug">推文配色</div>
              <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                選擇現代樣式或經典 PTT BBS 原色（同步套用於推文配色與最愛看板未讀標記）
              </div>
            </div>
            <div
              role="group"
              aria-label="推文配色"
              data-testid="settings-push-color-style"
              className="mt-2.5 grid grid-cols-2 gap-0.5 rounded-xl bg-[var(--bg-segment-track)] p-1 text-xs font-medium"
            >
              {(
                [
                  { id: 'modern', label: '現代' },
                  { id: 'classic', label: 'PTT 原色' },
                ] as Array<{ id: PushColorStyle; label: string }>
              ).map((opt) => {
                const active = settings.pushColorStyle === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`settings-push-color-style-${opt.id}`}
                    aria-pressed={active}
                    onClick={() => updateSettings({ pushColorStyle: opt.id })}
                    className={`min-h-[2rem] whitespace-nowrap rounded-lg px-2 py-1.5 transition active:scale-[0.98] ${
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

            <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
              <div className="min-w-0">
                <div className="text-[0.8125rem] font-semibold leading-snug">底部操作按鈕位置</div>
                <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                  調整手機、單欄與窄閱讀欄文章頁底部重整、跳轉與更多按鈕的慣用側
                  {isTwoPane === true ? '（寬雙欄會自動顯示桌面快捷列）' : ''}
                </div>
              </div>
              <div
                role="group"
                aria-label="底部操作按鈕位置"
                data-testid="settings-reader-dock-side"
                className="mt-2.5 grid grid-cols-2 gap-0.5 rounded-xl bg-[var(--bg-segment-track)] p-1 text-xs font-medium"
              >
                {(
                  [
                    { id: 'left', label: '靠左（左手）' },
                    { id: 'right', label: '靠右（右手）' },
                  ] as Array<{ id: ReaderDockSide; label: string }>
                ).map((opt) => {
                  const active = settings.readerDockSide === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`settings-reader-dock-side-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => updateSettings({ readerDockSide: opt.id })}
                      className={`min-h-[2rem] whitespace-nowrap rounded-lg px-2 py-1.5 transition active:scale-[0.98] ${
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

            {/* Strictly non-interactive combined preview (board unread when enabled + push colors + mobile reader bottom dock) */}
            <div
              aria-hidden="true"
              data-testid="settings-reader-appearance-preview"
              className="pointer-events-none mt-3 select-none overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
            >
              {settings.showBoardUnreadIndicator && (
                <div
                  data-testid="settings-board-unread-preview-row"
                  data-push-color-style={settings.pushColorStyle}
                  className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5 text-xs"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-semibold text-[var(--text-primary)]">Gossiping</span>
                    <BoardUnreadIndicator
                      style={settings.pushColorStyle}
                      testId="settings-board-unread-preview"
                    />
                    <span className="truncate text-[0.6875rem] text-[var(--text-muted)]">
                      最愛看板未讀標記
                    </span>
                  </span>
                  <span className="font-mono-num shrink-0 rounded bg-fuchsia-500/15 px-1.5 py-0.5 text-[0.6875rem] font-semibold text-fuchsia-400">
                    爆
                  </span>
                </div>
              )}
              <div
                data-testid="settings-push-color-preview"
                data-push-color-style={settings.pushColorStyle}
                className="space-y-1.5 px-3 py-2 text-xs leading-snug"
              >
                {(
                  [
                    { tag: '推', user: 'minptt', isOp: false, text: '好文推一個，版面很清爽！' },
                    { tag: '噓', user: 'critic', isOp: false, text: '先觀望一下再說' },
                    { tag: '→', user: 'author', isOp: true, text: '感謝大家回饋' },
                  ] as const
                ).map((row) => (
                  <div key={`${row.tag}-${row.user}`} className="flex items-center gap-1.5">
                    <span
                      className={`inline-flex h-[1.125rem] min-w-[1.125rem] shrink-0 items-center justify-center rounded px-0.5 text-[0.6875rem] font-bold leading-none ${getPushTagColorClass(row.tag, settings.pushColorStyle)}`}
                    >
                      {row.tag}
                    </span>
                    <span
                      className={`shrink-0 font-semibold ${getPushUserIdColorClass(settings.pushColorStyle, { isOp: row.isOp })}`}
                    >
                      {row.user}
                    </span>
                    {row.isOp && <span className={PUSH_OP_BADGE_CLASS}>原PO</span>}
                    <span className={`min-w-0 truncate ${getPushContentColorClass(settings.pushColorStyle)}`}>
                      {row.text}
                    </span>
                  </div>
                ))}
              </div>
              <div
                data-testid="settings-reader-dock-preview"
                data-dock-side={settings.readerDockSide}
                className="flex items-center gap-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-2.5 py-2"
              >
                <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 text-xs text-[var(--text-muted)]">
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]" />
                  <span className="truncate">輸入推文…</span>
                </div>
                <div
                  data-testid="settings-reader-dock-actions-preview"
                  className={`flex shrink-0 items-center gap-0.5 text-[var(--text-secondary)] ${getReaderMobileDockClusterClass(settings.readerDockSide)}`}
                >
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg">
                    <RefreshCw className="h-3.5 w-3.5" />
                  </span>
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg">
                    <ArrowDownToLine className="h-3.5 w-3.5" />
                  </span>
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg">
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </span>
                </div>
              </div>
            </div>
          </div>
          {/* Read Article Title Contrast */}
          <div className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3">
            <div className="min-w-0">
              <div className="text-[0.8125rem] font-semibold leading-snug">已讀文章標題區分</div>
              <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                看過的文章會自動變淡變細，可依主題調整對比明顯度（皆維持可讀對比）
              </div>
            </div>
            <div
              role="group"
              aria-label="已讀文章標題區分"
              data-testid="settings-read-title-style"
              className="mt-2.5 grid grid-cols-2 gap-0.5 rounded-xl bg-[var(--bg-segment-track)] p-1 text-xs font-medium"
            >
              {(
                [
                  { id: 'distinct', label: '明顯' },
                  { id: 'subtle', label: '柔和' },
                ] as Array<{ id: ReadTitleStyle; label: string }>
              ).map((opt) => {
                const active = settings.readTitleStyle === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`settings-read-title-style-${opt.id}`}
                    aria-pressed={active}
                    onClick={() => updateSettings({ readTitleStyle: opt.id })}
                    className={`min-h-[2rem] whitespace-nowrap rounded-lg px-2 py-1.5 transition active:scale-[0.98] ${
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
            <div className="mt-2.5 space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs">
              <div className="truncate font-medium text-[var(--text-primary)]">
                未讀 · [閒聊] 這篇文章尚未點開閱讀
              </div>
              <div className="truncate font-normal text-[var(--text-read)]">
                已讀 · [閒聊] 這篇文章已經看過了
              </div>
            </div>
          </div>
        </section>

        {/* Font Size (Continuous Scale + Optional Article Override + Live Preview) */}
        <section className="space-y-2.5">
          <div>
            <h3 className="mb-1 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              <Type className="h-3.5 w-3.5" />
              介面與閱讀字體大小
            </h3>
            <p className="text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
              同步調整看板列表、文章列表與內文字體大小，並保留系統字體縮放設定
            </p>
          </div>

          <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
            <div className="px-3.5 py-3">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="settings-font-scale-input"
                  className="text-[0.8125rem] font-semibold leading-snug"
                >
                  整體字體縮放
                </label>
                <div className="flex items-center gap-2">
                  {settings.fontScale !== DEFAULT_FONT_SCALE && (
                    <button
                      type="button"
                      data-testid="settings-font-scale-reset"
                      onClick={() => updateSettings({ fontScale: DEFAULT_FONT_SCALE })}
                      className="rounded-md px-1.5 py-0.5 text-[0.6875rem] font-medium text-[var(--accent-strong)] transition hover:bg-[var(--accent-soft)] active:scale-95"
                    >
                      重設
                    </button>
                  )}
                  <span
                    data-testid="settings-font-scale-value"
                    className="font-mono-num min-w-[3rem] text-right text-xs font-bold text-[var(--accent-strong)]"
                  >
                    {settings.fontScale}%
                  </span>
                </div>
              </div>
              <input
                id="settings-font-scale-input"
                type="range"
                min={FONT_SCALE_MIN}
                max={FONT_SCALE_MAX}
                step={FONT_SCALE_STEP}
                value={settings.fontScale}
                aria-label="整體字體縮放"
                aria-valuetext={`${settings.fontScale}%`}
                data-testid="settings-font-scale-slider"
                onChange={(e) => updateSettings({ fontScale: Number(e.target.value) })}
                className="mt-2.5 h-2 w-full cursor-pointer rounded-lg accent-[var(--accent)]"
              />
              <div className="font-mono-num mt-1.5 flex items-center justify-between text-[0.625rem] text-[var(--text-muted)]">
                <span>75%</span>
                <span>100%</span>
                <span>125%</span>
                <span>150%</span>
              </div>
            </div>

            <div
              onClick={() =>
                updateSettings({
                  articleFontScale:
                    settings.articleFontScale === null ? settings.fontScale : null,
                })
              }
              className="flex cursor-pointer items-center justify-between gap-3 border-t border-[var(--border-subtle)] px-3.5 py-3 transition active:bg-[var(--bg-hover)]"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">
                  文章內文字體獨立調整
                </div>
                <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                  開啟後可單獨調整文章內文與推文字體大小
                </div>
              </div>
              <ToggleSwitch
                checked={settings.articleFontScale !== null}
                ariaLabel="文章內文字體獨立調整"
                testId="settings-article-font-scale-toggle"
                onChange={(next) =>
                  updateSettings({ articleFontScale: next ? settings.fontScale : null })
                }
              />
            </div>

            {settings.articleFontScale !== null && (
              <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-app)]/40 px-3.5 py-3">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="settings-article-font-scale-input"
                    className="text-[0.8125rem] font-semibold leading-snug"
                  >
                    文章內文與推文字體
                  </label>
                  <div className="flex items-center gap-2">
                    {settings.articleFontScale !== DEFAULT_FONT_SCALE && (
                      <button
                        type="button"
                        data-testid="settings-article-font-scale-reset"
                        onClick={() => updateSettings({ articleFontScale: DEFAULT_FONT_SCALE })}
                        className="rounded-md px-1.5 py-0.5 text-[0.6875rem] font-medium text-[var(--accent-strong)] transition hover:bg-[var(--accent-soft)] active:scale-95"
                      >
                        重設
                      </button>
                    )}
                    <span
                      data-testid="settings-article-font-scale-value"
                      className="font-mono-num min-w-[3rem] text-right text-xs font-bold text-[var(--accent-strong)]"
                    >
                      {settings.articleFontScale}%
                    </span>
                  </div>
                </div>
                <input
                  id="settings-article-font-scale-input"
                  type="range"
                  min={FONT_SCALE_MIN}
                  max={FONT_SCALE_MAX}
                  step={FONT_SCALE_STEP}
                  value={settings.articleFontScale}
                  aria-label="文章內文與推文字體"
                  aria-valuetext={`${settings.articleFontScale}%`}
                  data-testid="settings-article-font-scale-slider"
                  onChange={(e) => updateSettings({ articleFontScale: Number(e.target.value) })}
                  className="mt-2.5 h-2 w-full cursor-pointer rounded-lg accent-[var(--accent)]"
                />
                <div className="font-mono-num mt-1.5 flex items-center justify-between text-[0.625rem] text-[var(--text-muted)]">
                  <span>75%</span>
                  <span>100%</span>
                  <span>125%</span>
                  <span>150%</span>
                </div>
              </div>
            )}
          </div>

          {/* Live Typography & Push Color Preview */}
          <div
            data-testid="settings-font-preview"
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3"
          >
            <div className="mb-2 text-[0.6875rem] font-semibold text-[var(--text-muted)]">
              即時預覽
            </div>
            <div className="pb-2">
              <div
                data-testid="settings-preview-list-title"
                className={`truncate ${LIST_TITLE_FONT_CLASS} font-medium leading-snug text-[var(--text-primary)]`}
              >
                [情報] 即時字體大小預覽
              </div>
              <div
                data-testid="settings-preview-list-meta"
                className={`mt-0.5 flex items-center gap-1.5 ${LIST_META_FONT_CLASS} text-[var(--text-muted)]`}
              >
                <span className="truncate font-medium text-[var(--text-secondary)]">MinPtt</span>
                <span className="font-mono-num ml-auto shrink-0 text-right">12/28</span>
              </div>
            </div>
            <div className="border-t border-[var(--border-subtle)] pt-2">
              <div
                data-testid="settings-preview-article-title"
                className={`mb-1 truncate ${ARTICLE_TITLE_FONT_CLASS}`}
              >
                文章標題會同步縮放
              </div>
              <p
                data-testid="settings-preview-article-body"
                className={`${ARTICLE_BODY_FONT_CLASS} text-[var(--text-primary)]`}
              >
                文章內文會隨滑桿即時縮放，保留系統無障礙設定。
              </p>
              <div
                data-testid="settings-preview-push-line"
                data-push-color-style={settings.pushColorStyle}
                className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs leading-snug"
              >
                <span
                  className={`inline-flex h-[1.125rem] min-w-[1.125rem] shrink-0 items-center justify-center rounded px-0.5 text-[0.6875rem] font-bold leading-none ${getPushTagColorClass('推', settings.pushColorStyle)}`}
                >
                  推
                </span>
                <span className={`font-semibold ${getPushUserIdColorClass(settings.pushColorStyle)}`}>
                  minptt
                </span>
                <span className={`${getPushContentColorClass(settings.pushColorStyle)} ${PUSH_TEXT_FONT_CLASS}`}>
                  推文配色也會同步預覽
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Toggles (Mobile-friendly pill switches) */}
        <section className="space-y-2.5">
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <Eye className="h-3.5 w-3.5" />
            閱讀與流量偏好
          </h3>

          {canUseTwoPane !== false && (
            <div
              data-testid="settings-layout-mode-row"
              className={`${
                canUseTwoPane === true ? 'flex' : 'hidden md:flex'
              } flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3`}
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">大螢幕版面</div>
                <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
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
            className={`${
              canUseTwoPane === true ? 'flex' : 'hidden md:flex'
            } flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3`}
          >
            <div className="min-w-0 flex-1">
              <div className="text-[0.8125rem] font-semibold leading-snug">閱讀寬度</div>
              <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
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

          <div
            onClick={() =>
              updateSettings({ showBoardUnreadIndicator: !settings.showBoardUnreadIndicator })
            }
            className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 transition active:bg-[var(--bg-hover)]"
          >
            <div className="min-w-0 flex-1">
              <div className="text-[0.8125rem] font-semibold leading-snug">
                最愛看板新文章未讀提示
              </div>
              <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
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
            className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 transition active:bg-[var(--bg-hover)]"
          >
            <div className="min-w-0 flex-1">
              <div className="text-[0.8125rem] font-semibold leading-snug">
                自動展開文章與推文圖片
              </div>
              <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                關閉後改為點擊才載入，可節省行動網路流量
              </div>
            </div>
            <ToggleSwitch
              checked={settings.autoLoadImages}
              ariaLabel="自動展開文章與推文圖片"
              onChange={(next) => updateSettings({ autoLoadImages: next })}
            />
          </div>

          <div
            onClick={() =>
              updateSettings({ mergeConsecutivePushes: !settings.mergeConsecutivePushes })
            }
            className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 transition active:bg-[var(--bg-hover)]"
          >
            <div className="min-w-0 flex-1">
              <div className="text-[0.8125rem] font-semibold leading-snug">
                合併同作者連續推文
              </div>
              <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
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
            className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 transition active:bg-[var(--bg-hover)]"
          >
            <div className="min-w-0 flex-1">
              <div className="text-[0.8125rem] font-semibold leading-snug">
                標示同 IP 推文
              </div>
              <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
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

          <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
            <div className="px-3.5 py-3">
              <div className="min-w-0">
                <div className="text-[0.8125rem] font-semibold leading-snug">列表密度</div>
                <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                  調整列表列距，極致緊湊可在單一畫面瀏覽更多標題
                </div>
              </div>
              <div
                role="group"
                aria-label="列表密度"
                data-testid="settings-list-density"
                className="mt-2.5 grid grid-cols-3 gap-0.5 rounded-xl bg-[var(--bg-segment-track)] p-1 text-xs font-medium"
              >
                {(
                  [
                    { id: 'comfortable', label: '舒適' },
                    { id: 'compact', label: '精簡' },
                    { id: 'ultra', label: '極致緊湊' },
                  ] as Array<{ id: ListDensity; label: string }>
                ).map((opt) => {
                  const active = settings.listDensity === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`settings-list-density-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => updateSettings({ listDensity: opt.id })}
                      className={`min-h-[2rem] whitespace-nowrap rounded-lg px-2 py-1.5 transition active:scale-[0.98] ${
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
            {settings.listDensity === 'ultra' && (
              <div
                onClick={() =>
                  updateSettings({
                    hideHotThumbnailsInUltra: !settings.hideHotThumbnailsInUltra,
                  })
                }
                className="flex cursor-pointer items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-app)]/40 px-3.5 py-2.5 transition active:bg-[var(--bg-hover)]"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-[0.8125rem] font-semibold leading-snug">
                    極致緊湊模式隱藏熱門縮圖
                  </div>
                  <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                    隱藏熱門文章右側縮圖，維持單行緊湊高度
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.hideHotThumbnailsInUltra}
                  ariaLabel="極致緊湊模式隱藏熱門縮圖"
                  testId="settings-hide-hot-thumbs-ultra"
                  onChange={(next) => updateSettings({ hideHotThumbnailsInUltra: next })}
                />
              </div>
            )}
          </div>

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
              className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 transition active:bg-[var(--bg-hover)]"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">{item.title}</div>
                <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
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

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3">
            <div className="min-w-0">
              <div className="text-[0.8125rem] font-semibold leading-snug">啟動首頁</div>
              <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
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
              className="mt-2.5 grid grid-cols-2 gap-0.5 rounded-xl bg-[var(--bg-segment-track)] p-1 text-xs font-medium sm:grid-cols-4"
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
                    className={`min-h-[2rem] whitespace-nowrap rounded-lg px-2 py-1.5 transition active:scale-[0.98] ${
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

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3">
            <div className="min-w-0">
              <div className="text-[0.8125rem] font-semibold leading-snug">熱門分區看板排序</div>
              <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                分區檢視下各看板區塊的排列順序
              </div>
            </div>
            <div
              role="group"
              aria-label="熱門分區看板排序"
              data-testid="settings-hot-group-sort"
              className="mt-2.5 grid grid-cols-3 gap-0.5 rounded-xl bg-[var(--bg-segment-track)] p-1 text-xs font-medium"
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
                    className={`min-h-[2rem] whitespace-nowrap rounded-lg px-2 py-1.5 transition active:scale-[0.98] ${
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
        </section>

        {/* Thread Push Tracking Settings (Issue #61) */}
        <section className="space-y-2.5">
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <Bell className="h-3.5 w-3.5" />
            推文追蹤
          </h3>
          <p className="-mt-1 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
            追蹤清單僅存於裝置本機，於開啟追蹤頁或返回 App 時透過公開網頁檢查新推文，不經由伺服器也不會自動登入 BBS。
          </p>

          <div
            onClick={() => updateSettings({ autoTrackPosts: !settings.autoTrackPosts })}
            className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 transition active:bg-[var(--bg-hover)]"
          >
            <div className="min-w-0 flex-1">
              <div className="text-[0.8125rem] font-semibold leading-snug">
                自動追蹤發表的文章
              </div>
              <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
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
            className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 transition active:bg-[var(--bg-hover)]"
          >
            <div className="min-w-0 flex-1">
              <div className="text-[0.8125rem] font-semibold leading-snug">
                自動追蹤推文的文章
              </div>
              <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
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
            className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 transition active:bg-[var(--bg-hover)]"
          >
            <div className="min-w-0 flex-1">
              <div className="text-[0.8125rem] font-semibold leading-snug">
                新推文提示紅點
              </div>
              <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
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
        </section>

        {/* Post Signature Setting */}
        <section className="space-y-2.5">
          <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <PenSquare className="h-3.5 w-3.5" />
            發文設定
          </h3>

          <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
            <div
              onClick={() => updateSettings({ appendPostSignature: !settings.appendPostSignature })}
              className="flex cursor-pointer items-center justify-between gap-3 px-3.5 py-3 transition active:bg-[var(--bg-hover)]"
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">
                  發文附上裝置簽名檔
                </div>
                <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                  發表文章或回文時，於文末自動附上以下簽名
                </div>
              </div>
              <ToggleSwitch
                checked={settings.appendPostSignature}
                ariaLabel="發文附上裝置簽名檔"
                onChange={(next) => updateSettings({ appendPostSignature: next })}
              />
            </div>

            <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-app)]/55 px-3.5 py-2.5">
              <div
                data-testid="settings-signature-preview"
                className={`font-mono-num whitespace-pre-wrap break-words text-[0.75rem] leading-relaxed ${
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
        <section className="space-y-3">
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
              value={authorInput}
              onChange={(e) => setAuthorInput(e.target.value)}
              placeholder="新增封鎖 PTT ID..."
              className="min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
            />
            <button
              type="submit"
              disabled={!authorInput.trim()}
              className="inline-flex min-h-[2.5rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold ring-1 ring-[var(--border-subtle)] transition active:scale-95 hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5" />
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
                    className="flex h-10 w-10 items-center justify-center rounded-full transition active:scale-95 hover:bg-rose-500/20 md:h-8 md:w-8"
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
              value={kwInput}
              onChange={(e) => setKwInput(e.target.value)}
              placeholder="新增隱藏標題關鍵字..."
              className="min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
            />
            <button
              type="submit"
              disabled={!kwInput.trim()}
              className="inline-flex min-h-[2.5rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold ring-1 ring-[var(--border-subtle)] transition active:scale-95 hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              <Plus className="h-3.5 w-3.5" />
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
                    className="flex h-10 w-10 items-center justify-center rounded-full transition active:scale-95 hover:bg-amber-500/20 md:h-8 md:w-8"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </section>

        {/* Data Management */}
        <section className="space-y-2.5">
          <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <Database className="h-3.5 w-3.5" />
            資料管理
          </h3>
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3">
            <div className="min-w-0 flex-1">
              <div className="text-[0.8125rem] font-semibold">清除已讀與瀏覽紀錄</div>
              <div className="mt-0.5 text-[0.6875rem] text-[var(--text-muted)]">
                重設文章已讀變暗狀態、上次樓層與瀏覽紀錄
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
              className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3"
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
        <section className="space-y-2.5">
          <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <ShieldCheck className="h-3.5 w-3.5" />
            隱私與使用統計
          </h3>

          <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
            <div
              onClick={() => handleToggleAnalytics(!analyticsEnabled)}
              className={`flex items-center justify-between gap-3 px-3.5 py-3 transition ${
                analyticsDisabledByBuild
                  ? 'cursor-not-allowed opacity-70'
                  : 'cursor-pointer active:bg-[var(--bg-hover)]'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="text-[0.8125rem] font-semibold leading-snug">匿名使用統計</div>
                <div className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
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
                className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-[0.6875rem] font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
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
                  <div className="space-y-2 border-t border-[var(--border-subtle)] bg-[var(--bg-app)]/50 px-3.5 py-3 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                    <p>
                      <span className="font-semibold text-[var(--text-secondary)]">僅收集：</span>
                      每天（UTC）最多傳送 1 次的匿名活躍計數、作業系統平台（iOS／Android／Web）與隨機本機安裝識別碼；不追蹤個別操作事件（登入、推文、發文、信箱等）。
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
              className="flex min-h-[2.75rem] w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left text-[0.8125rem] font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-hover)] hover:bg-[var(--bg-hover)]"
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
                className="flex min-h-[2.75rem] w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left text-[0.8125rem] font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-hover)] hover:bg-[var(--bg-hover)]"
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

        {/* Self-Hosted Relay Configuration (Web/PWA only, hidden in static Demo mode) */}
        {!isNativeApp() && !isDemoMode() && (
          <section>
            <h3 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              <Server className="h-3.5 w-3.5" />
              自訂 BBS WebSocket 中繼（選填）
            </h3>
            <form onSubmit={handleSaveWs} className="flex gap-2">
              <input
                type="text"
                value={wsUrl}
                onChange={(e) => {
                  setWsUrl(e.target.value);
                  if (wsUrlError) setWsUrlError(null);
                  if (savedWs) setSavedWs(false);
                }}
                placeholder="預設自動使用同源 /api/ws/bbs"
                className="font-mono-num min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-sm focus:border-[var(--accent)] focus:outline-none sm:text-xs"
              />
              <button
                type="submit"
                className="shrink-0 whitespace-nowrap rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-bold text-[var(--accent-fg)] transition active:scale-95"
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

        {/* About MinPtt — Always displays current version; self-update & GitHub Star CTA hidden on Play Store / App Store builds */}
        {(() => {
          const updateEnabled = Boolean(appUpdate?.enabled);
          const displayVersion = appUpdate?.currentVersion || APP_VERSION;
          const isChecking = updateEnabled && appUpdate?.status === 'checking';
          const hasUpdate = updateEnabled && appUpdate?.status === 'available' && Boolean(appUpdate?.update);
          const isUpToDate = updateEnabled && appUpdate?.status === 'up-to-date';
          const isError = updateEnabled && appUpdate?.status === 'error';

          return (
            <section className="space-y-2.5" aria-label="關於 MinPtt">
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
                <div className="flex items-center justify-between gap-3 px-3.5 py-3">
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
                    <div className="flex items-center justify-between gap-3 px-3.5 py-3">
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
                      <div className="flex flex-wrap items-center justify-between gap-2 bg-emerald-500/10 px-3.5 py-2.5 text-[0.6875rem] text-emerald-300">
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
                      className="flex min-h-[2.75rem] w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition active:bg-[var(--bg-hover)] hover:bg-[var(--bg-hover)]"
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

        {/* Minimal Footer (miband-pulse style) */}
        <footer className="border-t border-[var(--border-subtle)] pt-4 pb-6 text-center text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
          <div>
            © 2026{' '}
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
          </div>
          <div className="font-mono-num mt-1 text-[0.65625rem] opacity-80">
            MinPtt · v{APP_VERSION}
            {CAN_USE_DEMO_SNAPSHOT && isDemoMode() && (() => {
              const snapshotTime = formatSnapshotTimestamp(getLoadedDemoSnapshotMeta()?.generatedAt);
              const label =
                getDemoChannel() === 'nightly' ? 'Nightly 試用快照' : '試用快照';
              return (
                <>
                  {' · '}
                  <a
                    href={DEMO_SITE_URL}
                    className="font-sans font-medium text-[var(--accent-strong)] underline-offset-2 hover:underline"
                  >
                    {snapshotTime ? `${label} (${snapshotTime}) · 返回官網` : `${label} · 返回官網`}
                  </a>
                </>
              );
            })()}
          </div>
        </footer>
        </div>
      </div>

      {bugReportOpen && bugReportDiagnostics && (
        <BottomSheet
          ariaLabel="回報問題與建議"
          testId="bug-report-sheet"
          onClose={closeBugReport}
          swipe={bugReportSwipe}
        >
          <div
            {...bugReportSwipe.handleProps}
            className="flex shrink-0 cursor-grab items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 active:cursor-grabbing"
          >
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-bold text-[var(--text-primary)]">回報問題與建議</h2>
              <p className="mt-0.5 text-[0.75rem] text-[var(--text-muted)]">
                預設以系統瀏覽器開啟免登入表單，並自動預填精簡環境資訊
              </p>
            </div>
            <button
              type="button"
              onClick={closeBugReport}
              aria-label="關閉回報問題選單"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div
            ref={bugReportSwipe.scrollRef}
            className="mt-3 flex-1 space-y-3 overflow-y-auto overscroll-contain pb-3 sm:pb-0"
          >
            <button
              type="button"
              data-testid="bug-report-form-btn"
              onClick={() => void openExternalUrl(buildFeedbackFormUrl(bugReportDiagnostics))}
              className="flex min-h-[2.75rem] w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110"
            >
              <ExternalLink className="h-4 w-4 shrink-0" />
              填寫問題回報表單（免登入）
            </button>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                data-testid="bug-report-github-btn"
                onClick={() => void openExternalUrl(buildGitHubBugReportUrl(bugReportDiagnostics))}
                className="flex min-h-[2.5rem] items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] transition active:scale-[0.98] hover:bg-[var(--bg-hover)]"
              >
                <ExternalLink className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                GitHub Issues
              </button>
              <button
                type="button"
                data-testid="bug-report-copy-btn"
                onClick={() => void handleCopyDiagnostics()}
                className="flex min-h-[2.5rem] items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] transition active:scale-[0.98] hover:bg-[var(--bg-hover)]"
              >
                {copiedDiagnostics ? (
                  <>
                    <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    已複製診斷資訊
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                    複製診斷資訊
                  </>
                )}
              </button>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 p-3">
              <div className="mb-1.5 text-[0.6875rem] font-semibold text-[var(--text-secondary)]">
                將預填的環境摘要
              </div>
              <pre
                data-testid="bug-report-diagnostics-preview"
                className="select-text whitespace-pre-wrap break-words font-mono text-[0.6875rem] leading-relaxed text-[var(--text-muted)]"
              >
                {formatDiagnosticsText(bugReportDiagnostics)}
              </pre>
            </div>

            <p className="text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
              僅帶入以上非個人化環境資訊，絕不附帶 PTT 帳號、密碼、驗證碼、瀏覽看板、文章或信件內容；開啟表單後可先檢視與修改再決定是否送出。
            </p>
          </div>
        </BottomSheet>
      )}
    </div>
  );

  return content;
});

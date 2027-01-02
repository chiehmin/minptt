import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import { pttBbsSession } from '../../backend';
import { useBbsSession } from '../../hooks/useBbsSession';
import { ToggleSwitch } from '../UI/ToggleSwitch';
import { SavedAccountsRows } from '../UI/SavedAccountsRows';
import {
  BottomSheet,
  SHEET_CLOSE_BTN_CLASS,
  SHEET_FLUSH_BODY_CLASS,
  SHEET_FLUSH_HEADER_CLASS,
} from '../UI/BottomSheet';
import { resolveBbsAccountState } from '../../lib/bbsAccountState';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { BACK_LAYER, useBackHandler } from '../../lib/backButton';
import { getNativePlatform, isNativeApp, openExternalUrl } from '../../native/pttNative';
import { CAN_RUN_EXTENSION_BUILD, isExtensionApp } from '../../native/extensionEnv';
import { PRIVACY_POLICY_URL, TERMS_OF_USE_URL } from '../../lib/legalLinks';
import { safeStorageGet, safeStorageSet } from '../../lib/safeStorage';
import {
  DEMO_APP_DOWNLOAD_URL,
  DEMO_READONLY_NOTICE,
  getDemoChannel,
  isDemoMode,
} from '../../lib/demoMode';

import { formatCooldownRemaining, useCooldownNow } from '../../lib/bbsCooldown';

export { formatCooldownRemaining };

const PTT_SIGNUP_URL = 'https://term.ptt.cc/';
const EULA_ACCEPTED_STORAGE_KEY = 'minptt_eula_accepted_v1';

interface LoginModalProps {
  open: boolean;
  onClose: () => void;
  initialMode?: 'default' | 'add_account';
}

export function LoginModal({ open, onClose, initialMode = 'default' }: LoginModalProps) {
  const bbs = useBbsSession();
  const [addAccountMode, setAddAccountMode] = useState(initialMode === 'add_account');
  const [username, setUsername] = useState(() =>
    initialMode === 'add_account' ? '' : pttBbsSession.getLastUsername(),
  );
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [acceptedTerms, setAcceptedTerms] = useState(
    () => safeStorageGet(EULA_ACCEPTED_STORAGE_KEY) === '1',
  );
  const [twoFaCode, setTwoFaCode] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [loginSubmitting, setLoginSubmitting] = useState(false);
  const [submittingKick, setSubmittingKick] = useState<'kick' | 'keep' | null>(null);
  const [submitting2fa, setSubmitting2fa] = useState(false);
  const [reconnectingManual, setReconnectingManual] = useState(false);
  const [quickLoginUser, setQuickLoginUser] = useState<string | null>(null);
  const [removingUser, setRemovingUser] = useState<string | null>(null);
  const [confirmingRemoveUser, setConfirmingRemoveUser] = useState<string | null>(null);
  const [showSignupGuide, setShowSignupGuide] = useState(false);
  const [attemptedInAddMode, setAttemptedInAddMode] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const openedAsUserRef = useRef<string | null>(null);
  const loginSubmittingRef = useRef(false);
  const loginAttemptSeqRef = useRef(0);
  const submittedAuthRef = useRef(false);
  const submittedUserRef = useRef('');
  const sawUnauthedAfterSubmitRef = useRef(false);
  const didAutoCloseRef = useRef(false);

  const accountState = resolveBbsAccountState(bbs);

  const savedAccountsKey = (bbs.savedAccounts ?? []).join('\0');

  useEffect(() => {
    setConfirmingRemoveUser(null);
  }, [accountState, bbs.username, savedAccountsKey, addAccountMode, bbs.status]);

  // Track which authenticated user (if any) was active when modal opened, plus initialMode
  useEffect(() => {
    setShowSignupGuide(false);
    setConfirmingRemoveUser(null);
    if (open) {
      const authedUser =
        bbs.isAuthenticated && (bbs.username || bbs.effectiveUsername)
          ? (bbs.username || bbs.effectiveUsername || '').trim().toLowerCase()
          : null;
      openedAsUserRef.current = authedUser;
      const isAdd = initialMode === 'add_account';
      setAddAccountMode(isAdd);
      setAttemptedInAddMode(false);
      setLocalError(null);
      loginAttemptSeqRef.current += 1;
      loginSubmittingRef.current = false;
      submittedAuthRef.current = false;
      submittedUserRef.current = '';
      sawUnauthedAfterSubmitRef.current = false;
      didAutoCloseRef.current = false;
      setLoginSubmitting(false);
      setSubmittingKick(null);
      setSubmitting2fa(false);
      setReconnectingManual(false);
      setQuickLoginUser(null);
      setRemovingUser(null);
      if (isAdd) {
        setUsername('');
        setPassword('');
      } else if (!username) {
        const last = pttBbsSession.getLastUsername();
        if (last) setUsername(last);
      }
    } else {
      setPassword('');
      setShowPassword(false);
    }
  }, [open, initialMode]);

  // Auto-close immediately once login succeeds, switches to a DIFFERENT user, or re-authenticates the same user
  useEffect(() => {
    if (!open) return;
    if (!bbs.isAuthenticated) {
      if (submittedAuthRef.current) {
        sawUnauthedAfterSubmitRef.current = true;
      }
      return;
    }
    if (didAutoCloseRef.current) return;
    const currentUser = (bbs.username || bbs.effectiveUsername || '').trim().toLowerCase();
    const reauthedSameUser =
      submittedAuthRef.current &&
      sawUnauthedAfterSubmitRef.current &&
      (!submittedUserRef.current || currentUser === submittedUserRef.current);
    if (
      !openedAsUserRef.current ||
      reauthedSameUser ||
      (currentUser && currentUser !== openedAsUserRef.current)
    ) {
      didAutoCloseRef.current = true;
      submittedAuthRef.current = false;
      sawUnauthedAfterSubmitRef.current = false;
      onClose();
    }
  }, [open, bbs.isAuthenticated, bbs.username, bbs.effectiveUsername, onClose]);

  const ddosBlockedUntil = bbs.ddosBlockedUntil ?? null;
  const rawBlockedUntil = Math.max(bbs.autoLoginBlockedUntil ?? 0, ddosBlockedUntil ?? 0);
  const blockedUntil = rawBlockedUntil > 0 ? rawBlockedUntil : null;
  const isDdosBlocked = ddosBlockedUntil !== null && ddosBlockedUntil > nowMs;
  const savedNowCheck = Date.now();
  let earliestSavedExpiry: number | null = null;
  if (open) {
    for (const acc of bbs.savedAccounts ?? []) {
      const until = pttBbsSession.getDdosBlockedUntil(acc);
      if (
        until !== null &&
        until > savedNowCheck &&
        (earliestSavedExpiry === null || until < earliestSavedExpiry)
      ) {
        earliestSavedExpiry = until;
      }
    }
  }
  const savedCooldownNowMs = useCooldownNow(earliestSavedExpiry);
  const isSavedAccountBlocked = (acc: string) => {
    const until = pttBbsSession.getDdosBlockedUntil(acc);
    return until !== null && until > Math.max(nowMs, savedCooldownNowMs);
  };
  useEffect(() => {
    if (!open || blockedUntil === null) return;
    const current = Date.now();
    setNowMs(current);
    if (blockedUntil <= current) return;
    const timer = window.setInterval(() => {
      const tick = Date.now();
      setNowMs(tick);
      if (tick >= blockedUntil) {
        window.clearInterval(timer);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open, blockedUntil]);

  const isBusy =
    !isDemoMode() &&
    (bbs.status === 'connecting' ||
      bbs.status === 'logging_in' ||
      loginSubmitting ||
      submittingKick !== null ||
      submitting2fa ||
      reconnectingManual ||
      quickLoginUser !== null ||
      removingUser !== null);

  const sheetSwipe = useSheetSwipeDismiss({
    enabled: open && !isBusy,
    onClose,
  });

  useBackHandler(
    open,
    () => {
      if (!isBusy) onClose();
      return true;
    },
    BACK_LAYER.MODAL,
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!isBusy) onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, isBusy, onClose]);

  if (!open) return null;

  if (isDemoMode()) {
    const isNightly = getDemoChannel() === 'nightly';
    return (
      <BottomSheet
        ariaLabel={isNightly ? 'Nightly 網頁試用版' : '網頁試用版'}
        onClose={onClose}
        swipe={sheetSwipe}
        flush
        maxHeightClass="max-h-[min(90dvh,100%)]"
        backdropClassName="bg-black/70 backdrop-blur-sm"
      >

          <div
            {...sheetSwipe.handleProps}
            className={SHEET_FLUSH_HEADER_CLASS}
          >
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-strong)]">
                <Sparkles className="h-4.5 w-4.5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-[var(--text-primary)]">
                  {isNightly ? 'Nightly 網頁試用版' : '網頁試用版'}
                </h2>
                <p className="text-[0.6875rem] text-[var(--text-muted)]">純瀏覽體驗模式</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="關閉"
              className={SHEET_CLOSE_BTN_CLASS}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div ref={sheetSwipe.scrollRef} className={`${SHEET_FLUSH_BODY_CLASS} space-y-3`}>
            <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
              {DEMO_READONLY_NOTICE}。
            </p>
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-3 text-xs leading-relaxed text-[var(--text-muted)]">
              本試用版使用每日自動更新的真實 PTT 靜態快照，可直接體驗熱門文章、左右滑動切換、80 欄 NBA 計分板看板模式、站內搜尋與三種佈景主題。
            </div>
            <div className="flex flex-col gap-2">
              <a
                href={DEMO_APP_DOWNLOAD_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-[2.75rem] w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110"
              >
                <Download className="h-4 w-4" />
                下載 iOS / Android App
              </a>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[2.75rem] w-full rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                繼續瀏覽試用版
              </button>
            </div>
          </div>
      </BottomSheet>
    );
  }

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loginSubmittingRef.current || isBusy) return;
    if (!acceptedTerms) {
      setLocalError('請先勾選同意使用條款與社群規範及隱私權政策');
      return;
    }
    safeStorageSet(EULA_ACCEPTED_STORAGE_KEY, '1');
    const attemptSeq = ++loginAttemptSeqRef.current;
    const submittedUser = username.trim().replace(/,$/, '').toLowerCase();
    loginSubmittingRef.current = true;
    submittedAuthRef.current = true;
    submittedUserRef.current = submittedUser;
    sawUnauthedAfterSubmitRef.current = !bbs.isAuthenticated;
    setAttemptedInAddMode(true);
    setLoginSubmitting(true);
    setLocalError(null);
    try {
      await pttBbsSession.login(username, password, { remember });
      if (loginAttemptSeqRef.current === attemptSeq) {
        setPassword('');
        const latest = pttBbsSession.getSnapshot();
        const latestUser = (latest.username || latest.effectiveUsername || '').trim().toLowerCase();
        if (
          latest.isAuthenticated &&
          submittedUser &&
          latestUser === submittedUser &&
          !didAutoCloseRef.current
        ) {
          didAutoCloseRef.current = true;
          submittedAuthRef.current = false;
          sawUnauthedAfterSubmitRef.current = false;
          onClose();
        }
      }
    } catch (err) {
      if (loginAttemptSeqRef.current === attemptSeq) {
        submittedAuthRef.current = false;
        sawUnauthedAfterSubmitRef.current = false;
        setLocalError(err instanceof Error ? err.message : '登入失敗');
      }
    } finally {
      if (loginAttemptSeqRef.current === attemptSeq) {
        loginSubmittingRef.current = false;
        setLoginSubmitting(false);
      }
    }
  };

  const resetPendingAuthState = (opts?: { preserveOpenedAs?: boolean }) => {
    loginAttemptSeqRef.current += 1;
    loginSubmittingRef.current = false;
    submittedAuthRef.current = false;
    submittedUserRef.current = '';
    sawUnauthedAfterSubmitRef.current = false;
    if (!opts?.preserveOpenedAs) {
      openedAsUserRef.current = null;
    }
    setLoginSubmitting(false);
    setSubmittingKick(null);
    setSubmitting2fa(false);
    setReconnectingManual(false);
    setQuickLoginUser(null);
    setRemovingUser(null);
    setConfirmingRemoveUser(null);
    setTwoFaCode('');
    setLocalError(null);
  };

  const handleCancelPendingAuth = () => {
    resetPendingAuthState();
    setAttemptedInAddMode(false);
    pttBbsSession.disconnect(false);
    onClose();
  };

  const handleCancelInPlaceAuth = () => {
    resetPendingAuthState({ preserveOpenedAs: true });
    pttBbsSession.cancelPendingAuth?.();
  };

  const handleKickDuplicate = async (kick: boolean) => {
    if (submittingKick !== null || isBusy) return;
    const attemptSeq = ++loginAttemptSeqRef.current;
    setLocalError(null);
    setSubmittingKick(kick ? 'kick' : 'keep');
    try {
      await pttBbsSession.respondKickDuplicate(kick);
    } catch (err) {
      if (loginAttemptSeqRef.current === attemptSeq) {
        setLocalError(err instanceof Error ? err.message : '處理重複登入失敗');
      }
    } finally {
      if (loginAttemptSeqRef.current === attemptSeq) {
        setSubmittingKick(null);
      }
    }
  };

  const handleSubmit2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!twoFaCode.trim() || submitting2fa || isBusy) return;
    const attemptSeq = ++loginAttemptSeqRef.current;
    setLocalError(null);
    setSubmitting2fa(true);
    try {
      await pttBbsSession.submit2faCode(twoFaCode);
      if (loginAttemptSeqRef.current === attemptSeq) {
        setTwoFaCode('');
      }
    } catch (err) {
      if (loginAttemptSeqRef.current === attemptSeq) {
        setLocalError(err instanceof Error ? err.message : '驗證碼失敗');
      }
    } finally {
      if (loginAttemptSeqRef.current === attemptSeq) {
        setSubmitting2fa(false);
      }
    }
  };

  const handleReconnectNow = async () => {
    if (reconnectingManual || isBusy) return;
    const attemptSeq = ++loginAttemptSeqRef.current;
    setConfirmingRemoveUser(null);
    setLocalError(null);
    submittedAuthRef.current = true;
    submittedUserRef.current = (bbs.effectiveUsername || bbs.username || '').trim().toLowerCase();
    sawUnauthedAfterSubmitRef.current = !bbs.isAuthenticated;
    didAutoCloseRef.current = false;
    setReconnectingManual(true);
    try {
      const ok = await pttBbsSession.reconnectNow();
      if (loginAttemptSeqRef.current !== attemptSeq) return;
      if (!ok) {
        const latest = pttBbsSession.getSnapshot();
        if (latest.lastError) setLocalError(latest.lastError);
      }
    } catch (err) {
      if (loginAttemptSeqRef.current === attemptSeq) {
        setLocalError(err instanceof Error ? err.message : '重新連線失敗');
      }
    } finally {
      if (loginAttemptSeqRef.current === attemptSeq) {
        setReconnectingManual(false);
      }
    }
  };

  const handleEnterAddAccountMode = () => {
    setConfirmingRemoveUser(null);
    setLocalError(null);
    setAttemptedInAddMode(false);
    submittedAuthRef.current = false;
    submittedUserRef.current = '';
    sawUnauthedAfterSubmitRef.current = false;
    didAutoCloseRef.current = false;
    setUsername('');
    setPassword('');
    setShowSignupGuide(false);
    setAddAccountMode(true);
  };

  const handleQuickLogin = async (acc: string, mode: 'login' | 'switch') => {
    if (quickLoginUser !== null || removingUser !== null || isBusy) return;
    const attemptSeq = ++loginAttemptSeqRef.current;
    setConfirmingRemoveUser(null);
    setLocalError(null);
    submittedAuthRef.current = true;
    submittedUserRef.current = acc.trim().toLowerCase();
    sawUnauthedAfterSubmitRef.current = !bbs.isAuthenticated;
    didAutoCloseRef.current = false;
    setQuickLoginUser(acc);
    try {
      if (mode === 'switch') {
        await pttBbsSession.switchAccount(acc);
      } else {
        await pttBbsSession.loginSavedAccount(acc);
      }
    } catch (err) {
      if (loginAttemptSeqRef.current === attemptSeq) {
        const msg =
          err instanceof Error && err.message
            ? err.message
            : mode === 'switch'
              ? '切換帳號失敗'
              : '登入失敗';
        setLocalError(mode === 'switch' ? `切換至 ${acc} 失敗：${msg}` : `登入 ${acc} 失敗：${msg}`);
      }
    } finally {
      if (loginAttemptSeqRef.current === attemptSeq) {
        setQuickLoginUser(null);
      }
    }
  };

  const handleRemoveSavedAccount = async (acc: string) => {
    if (quickLoginUser !== null || removingUser !== null || isBusy) return;
    const attemptSeq = ++loginAttemptSeqRef.current;
    setConfirmingRemoveUser(null);
    setLocalError(null);
    setRemovingUser(acc);
    try {
      await pttBbsSession.removeSavedAccount(acc);
    } catch (err) {
      if (loginAttemptSeqRef.current === attemptSeq) {
        setLocalError(err instanceof Error ? err.message : '移除帳號失敗');
      }
    } finally {
      if (loginAttemptSeqRef.current === attemptSeq) {
        setRemovingUser(null);
      }
    }
  };

  const displayUser = bbs.effectiveUsername || bbs.username || 'PTT 帳號';
  const savedAccounts = bbs.savedAccounts ?? [];
  const activeLower = (bbs.effectiveUsername || bbs.username || '').trim().toLowerCase();
  const otherSavedAccounts = savedAccounts.filter((u) => u.trim().toLowerCase() !== activeLower);
  const canReturnFromAddMode =
    savedAccounts.length > 0 || accountState === 'connected' || accountState === 'offline_ready';
  const logoutLabel = isNativeApp() ? '登出（保留登入資訊）' : '登出';
  const visibleBbsError =
    addAccountMode && (!attemptedInAddMode || loginSubmitting) ? null : bbs.lastError;
  const displayError = localError || visibleBbsError;
  const showCooldownBanner =
    !addAccountMode &&
    accountState !== 'connected' &&
    bbs.status !== 'needs_2fa' &&
    bbs.status !== 'needs_kick_confirm' &&
    blockedUntil !== null &&
    blockedUntil > nowMs;

  return (
    <BottomSheet
      ariaLabel="PTT 帳號"
      onClose={() => {
        if (!isBusy) onClose();
      }}
      swipe={sheetSwipe}
      flush
      maxHeightClass="max-h-[min(90dvh,100%)]"
      backdropClassName="bg-black/70 backdrop-blur-sm"
    >

        {/* Header */}
        <div
          {...sheetSwipe.handleProps}
          className={SHEET_FLUSH_HEADER_CLASS}
        >
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-strong)]">
              <User className="h-4.5 w-4.5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[var(--text-primary)]">PTT 帳號</h2>
              <p className="text-[0.6875rem] text-[var(--text-muted)]">
                {addAccountMode
                  ? '新增其他 PTT 帳號'
                  : accountState === 'connected'
                    ? '目前連線中'
                    : accountState === 'reconnecting'
                      ? '正在自動重連 PTT…'
                      : accountState === 'offline_ready'
                        ? isDdosBlocked
                          ? '已離線 · 冷卻保護中'
                          : '已離線 · 操作時自動重連'
                        : '登入後即可推文與收發站內信'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => {
              if (!isBusy) onClose();
            }}
            aria-label="關閉"
            className={SHEET_CLOSE_BTN_CLASS}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div ref={sheetSwipe.scrollRef} className={SHEET_FLUSH_BODY_CLASS}>
          {showCooldownBanner && (
            <div
              role="status"
              data-testid="login-cooldown-banner"
              className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-300"
            >
              {isDdosBlocked ? 'PTT 防護系統冷卻保護中' : '自動登入冷卻保護中'}，剩餘{' '}
              <span className="font-mono-num font-semibold">
                {formatCooldownRemaining((blockedUntil - nowMs) / 1000)}
              </span>
              （請勿頻繁重試以免延長限制）
            </div>
          )}
          {bbs.status === 'needs_kick_confirm' ? (
            <div className="space-y-4">
              <p className="text-sm font-medium text-[var(--text-primary)]">
                偵測到其他重複登入的連線，要刪除其他連線嗎？
              </p>
              {displayError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {displayError}
                </div>
              )}
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleKickDuplicate(true)}
                  className="flex items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] py-2.5 text-xs font-bold text-[var(--accent-fg)] transition active:scale-[0.98] disabled:opacity-50"
                >
                  {submittingKick === 'kick' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  刪除其他連線 (Y)
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleKickDuplicate(false)}
                  className="flex items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] transition active:scale-[0.98] disabled:opacity-50"
                >
                  {submittingKick === 'keep' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  保留並共存 (N)
                </button>
              </div>
              <button
                type="button"
                data-testid="login-cancel-kick"
                onClick={handleCancelPendingAuth}
                className="flex w-full items-center justify-center rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)] transition active:scale-[0.98] hover:bg-rose-500/12 hover:text-rose-400"
              >
                取消登入
              </button>
            </div>
          ) : bbs.status === 'needs_2fa' ? (
            <form onSubmit={handleSubmit2fa} className="space-y-3">
              <label
                htmlFor="ptt-login-2fa"
                className="block text-xs font-medium text-[var(--text-secondary)]"
              >
                請輸入 PTT 兩步驟驗證碼 (6 位數字)
              </label>
              <input
                id="ptt-login-2fa"
                type="text"
                inputMode="numeric"
                value={twoFaCode}
                onChange={(e) => setTwoFaCode(e.target.value)}
                placeholder="123456"
                disabled={isBusy}
                autoFocus
                className="font-mono-num w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3.5 py-2.5 text-center text-lg tracking-[0.3em] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-50"
              />
              {displayError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {displayError}
                </div>
              )}
              <button
                type="submit"
                disabled={isBusy || !twoFaCode.trim()}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] disabled:opacity-45"
              >
                {submitting2fa && <Loader2 className="h-4 w-4 animate-spin" />}
                {submitting2fa ? '驗證中...' : '提交驗證碼'}
              </button>
              <button
                type="button"
                data-testid="login-cancel-2fa"
                onClick={handleCancelPendingAuth}
                className="flex w-full items-center justify-center rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)] transition active:scale-[0.98] hover:bg-rose-500/12 hover:text-rose-400"
              >
                取消登入
              </button>
            </form>
          ) : accountState === 'reconnecting' && !addAccountMode ? (
            <div
              data-testid="login-reconnecting-state"
              className="flex flex-col items-center justify-center space-y-4 py-6 text-center"
            >
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-strong)]">
                <Loader2 className="h-6 w-6 animate-spin" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  正在自動重連 {displayUser}…
                </p>
                <p className="text-xs text-[var(--text-muted)]">
                  {bbs.statusMessage || '請稍候，正在等待 PTT 伺服器回應'}
                </p>
              </div>
              {displayError && (
                <div className="w-full rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {displayError}
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  resetPendingAuthState();
                  pttBbsSession.disconnect(false);
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)] transition active:scale-[0.98] hover:bg-rose-500/12 hover:text-rose-400"
              >
                <LogOut className="h-3.5 w-3.5" />
                登出並切換帳號
              </button>
            </div>
          ) : bbs.status === 'logging_in' ? (
            <div
              data-testid="login-loading-state"
              className="flex flex-col items-center justify-center space-y-3 py-8 text-center"
            >
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-strong)]">
                <Loader2 className="h-6 w-6 animate-spin" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-semibold text-[var(--text-primary)]">
                  {bbs.statusMessage || '正在登入 PTT...'}
                </p>
                <p className="text-xs text-[var(--text-muted)]">
                  請稍候，正在等待 PTT 伺服器回應
                </p>
              </div>
              {displayError && (
                <div className="w-full rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {displayError}
                </div>
              )}
              <button
                type="button"
                data-testid="login-cancel-loading"
                onClick={handleCancelPendingAuth}
                className="mt-1 flex w-full items-center justify-center rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)] transition active:scale-[0.98] hover:bg-rose-500/12 hover:text-rose-400"
              >
                取消登入
              </button>
            </div>
          ) : accountState === 'connected' && !addAccountMode ? (
            <div className="space-y-3">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 text-center">
                <div className="text-xs text-[var(--text-muted)]">已登入 PTT 帳號</div>
                <div className="mt-1 text-lg font-bold text-[var(--accent-strong)]">
                  {displayUser}
                </div>
                {bbs.hasSavedCredentials && (
                  <div className="mt-1 text-[0.6875rem] text-[var(--text-muted)]">
                    已連線 · 操作時自動連線
                  </div>
                )}
              </div>

              {displayError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs leading-relaxed break-words text-rose-300">
                  {displayError}
                </div>
              )}

              {otherSavedAccounts.length > 0 && (
                <div
                  data-testid="login-switch-accounts"
                  className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
                >
                  <div className="border-b border-[var(--border-subtle)] px-3 py-[6px] text-[0.6875rem] font-semibold text-[var(--text-muted)]">
                    切換其他已儲存帳號
                  </div>
                  <SavedAccountsRows
                    accounts={otherSavedAccounts}
                    mode="switch"
                    compact
                    busy={isBusy}
                    activeActionUser={quickLoginUser}
                    removingUser={removingUser}
                    confirmingRemoveUser={confirmingRemoveUser}
                    onSelect={(acc) => void handleQuickLogin(acc, 'switch')}
                    onRequestRemove={setConfirmingRemoveUser}
                    onCancelRemove={() => setConfirmingRemoveUser(null)}
                    onConfirmRemove={(acc) => void handleRemoveSavedAccount(acc)}
                    isAccountBlocked={isSavedAccountBlocked}
                  />
                </div>
              )}

              <div className="space-y-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleEnterAddAccountMode}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] transition active:scale-[0.98] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  ＋ 新增其他帳號
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    openedAsUserRef.current = null;
                    pttBbsSession.disconnect(false);
                    onClose();
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-rose-500/15 py-2.5 text-sm font-semibold text-rose-400 transition active:scale-[0.98] hover:bg-rose-500/25 disabled:opacity-50"
                >
                  <LogOut className="h-4 w-4" />
                  {logoutLabel}
                </button>
                {isBusy && !removingUser && (
                  <button
                    type="button"
                    data-testid="login-cancel-in-place"
                    onClick={handleCancelInPlaceAuth}
                    className="flex w-full items-center justify-center rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)] transition active:scale-[0.98] hover:bg-rose-500/12 hover:text-rose-400"
                  >
                    取消
                  </button>
                )}
              </div>
            </div>
          ) : accountState === 'offline_ready' && !addAccountMode ? (
            <div data-testid="login-offline-ready-state" className="space-y-3">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 text-center">
                <div className="inline-flex items-center gap-1.5 text-xs text-amber-300">
                  <span aria-hidden="true" className="h-2 w-2 rounded-full bg-amber-400" />
                  <span>{isDdosBlocked ? '已離線 · 冷卻保護中' : '已離線 · 操作時自動重連'}</span>
                </div>
                <div className="mt-1.5 text-lg font-bold text-[var(--text-primary)]">
                  {displayUser}
                </div>
                <div className="mt-1 text-[0.6875rem] text-[var(--text-muted)]">
                  {isDdosBlocked
                    ? 'PTT 防護系統暫停連線中，請等冷卻結束後再重連'
                    : '已保留本機加密登入狀態，點擊下方即可立即重連'}
                </div>
              </div>
              {displayError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs leading-relaxed break-words text-rose-300">
                  {displayError}
                </div>
              )}
              {otherSavedAccounts.length > 0 && (
                <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]">
                  <div className="border-b border-[var(--border-subtle)] px-3 py-[6px] text-[0.6875rem] font-semibold text-[var(--text-muted)]">
                    切換其他已儲存帳號
                  </div>
                  <SavedAccountsRows
                    accounts={otherSavedAccounts}
                    mode="switch"
                    compact
                    busy={isBusy}
                    activeActionUser={quickLoginUser}
                    removingUser={removingUser}
                    confirmingRemoveUser={confirmingRemoveUser}
                    onSelect={(acc) => void handleQuickLogin(acc, 'switch')}
                    onRequestRemove={setConfirmingRemoveUser}
                    onCancelRemove={() => setConfirmingRemoveUser(null)}
                    onConfirmRemove={(acc) => void handleRemoveSavedAccount(acc)}
                    isAccountBlocked={isSavedAccountBlocked}
                  />
                </div>
              )}
              <div className="space-y-2">
                <button
                  type="button"
                  disabled={isBusy || isDdosBlocked}
                  title={isDdosBlocked ? 'PTT 防護系統冷卻保護中，請勿重複重連以免延長限制' : undefined}
                  onClick={() => void handleReconnectNow()}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110 disabled:opacity-50"
                >
                  <RefreshCw className={`h-4 w-4 ${reconnectingManual ? 'animate-spin' : ''}`} />
                  {reconnectingManual ? '正在重連…' : isDdosBlocked ? '冷卻保護中' : '立即重連'}
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleEnterAddAccountMode}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] transition active:scale-[0.98] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                >
                  ＋ 新增其他帳號
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    setConfirmingRemoveUser(null);
                    pttBbsSession.disconnect(false);
                  }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-rose-500/12 py-2.5 text-xs font-semibold text-rose-400 transition active:scale-[0.98] hover:bg-rose-500/20 disabled:opacity-50"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  {logoutLabel}
                </button>
                {isBusy && !removingUser && (
                  <button
                    type="button"
                    data-testid="login-cancel-in-place"
                    onClick={handleCancelInPlaceAuth}
                    className="flex w-full items-center justify-center rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)] transition active:scale-[0.98] hover:bg-rose-500/12 hover:text-rose-400"
                  >
                    取消
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {addAccountMode && canReturnFromAddMode && (
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      setLocalError(null);
                      setAttemptedInAddMode(false);
                      submittedAuthRef.current = false;
                      submittedUserRef.current = '';
                      sawUnauthedAfterSubmitRef.current = false;
                      didAutoCloseRef.current = false;
                      setShowSignupGuide(false);
                      setAddAccountMode(false);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    {accountState === 'connected' || accountState === 'offline_ready'
                      ? '返回目前帳號'
                      : '返回已儲存帳號'}
                  </button>
                </div>
              )}

              {!addAccountMode && savedAccounts.length > 0 && (
                <div className="space-y-3">
                  <div
                    data-testid="login-saved-accounts"
                    className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
                  >
                    <div className="border-b border-[var(--border-subtle)] px-3 py-[6px] text-[0.6875rem] font-semibold text-[var(--text-muted)]">
                      已儲存的帳號（一鍵登入）
                    </div>
                    <SavedAccountsRows
                      accounts={savedAccounts}
                      mode="login-row"
                      compact
                      busy={isBusy}
                      activeActionUser={quickLoginUser}
                      removingUser={removingUser}
                      confirmingRemoveUser={confirmingRemoveUser}
                      onSelect={(acc) => void handleQuickLogin(acc, 'login')}
                      onRequestRemove={setConfirmingRemoveUser}
                      onCancelRemove={() => setConfirmingRemoveUser(null)}
                      onConfirmRemove={(acc) => void handleRemoveSavedAccount(acc)}
                      isAccountBlocked={isSavedAccountBlocked}
                    />
                  </div>

                  <div className="flex items-center gap-3">
                    <div className="flex-1 border-t border-[var(--border-subtle)]" />
                    <span className="text-[0.6875rem] text-[var(--text-muted)]">
                      或使用其他帳號登入
                    </span>
                    <div className="flex-1 border-t border-[var(--border-subtle)]" />
                  </div>
                </div>
              )}

              <form onSubmit={handleLogin} className="space-y-3.5">
                <div className="flex items-start gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/8 px-3 py-2.5 text-[0.6875rem] leading-relaxed text-emerald-300">
                  <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    {isNativeApp()
                      ? getNativePlatform() === 'ios'
                        ? '直連 PTT 官方伺服器，密碼僅以系統 Apple Keychain 加密存於本機。'
                        : '直連 PTT 官方伺服器，密碼僅以系統 Android Keystore 加密存於本機。'
                      : CAN_RUN_EXTENSION_BUILD && isExtensionApp()
                        ? '直連 PTT 官方伺服器，密碼不會儲存在伺服器或擴充功能明文中（僅限本次分頁連線，可手動從密碼管理員貼上）。'
                        : '密碼僅用於即時登入 PTT，不會儲存在伺服器或瀏覽器明文中。'}
                  </span>
                </div>

                <div>
                  <label
                    htmlFor="ptt-login-username"
                    className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    PTT 帳號 (ID)
                  </label>
                  <input
                    id="ptt-login-username"
                    type="text"
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="輸入你的 PTT 帳號"
                    disabled={isBusy}
                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="ptt-login-password"
                    className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                  >
                    密碼
                  </label>
                  <div className="relative">
                    <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                      id="ptt-login-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="輸入密碼"
                      disabled={isBusy}
                      className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] py-2.5 pr-11 pl-9 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? '隱藏密碼' : '顯示密碼'}
                      className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {isNativeApp() && (
                  <div
                    onClick={() => {
                      if (!isBusy) setRemember((v) => !v);
                    }}
                    className={`flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5 ${
                      isBusy ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                    }`}
                  >
                    <div>
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        記住帳號密碼
                      </div>
                      <div className="text-[0.65625rem] text-[var(--text-muted)]">
                        加密存於裝置，推文或看信時自動連線
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={remember}
                      ariaLabel="記住帳號密碼"
                      disabled={isBusy}
                      onChange={setRemember}
                    />
                  </div>
                )}

                {displayError && (
                  <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs leading-relaxed break-words text-rose-300">
                    {displayError}
                  </div>
                )}

                {isBusy && (
                  <div className="flex items-center gap-2 text-xs text-[var(--accent-strong)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>
                      {loginSubmitting && bbs.status !== 'connecting'
                        ? '正在連線登入...'
                        : bbs.statusMessage}
                    </span>
                  </div>
                )}

                <label
                  data-testid="login-terms-notice"
                  className="flex cursor-pointer items-start gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)]/60 px-3 py-2 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]"
                >
                  <input
                    type="checkbox"
                    data-testid="login-accept-terms-checkbox"
                    checked={acceptedTerms}
                    disabled={isBusy}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAcceptedTerms(next);
                      if (next) {
                        safeStorageSet(EULA_ACCEPTED_STORAGE_KEY, '1');
                        setLocalError((prev) =>
                          prev === '請先勾選同意使用條款與社群規範及隱私權政策' ? null : prev,
                        );
                      }
                    }}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded accent-[var(--accent)]"
                  />
                  <span className="min-w-0 flex-1">
                    我已閱讀並同意{' '}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        void openExternalUrl(TERMS_OF_USE_URL);
                      }}
                      className="font-medium text-[var(--text-secondary)] underline underline-offset-2 transition hover:text-[var(--accent-strong)]"
                    >
                      使用條款與社群規範
                    </button>{' '}
                    與{' '}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        void openExternalUrl(PRIVACY_POLICY_URL);
                      }}
                      className="font-medium text-[var(--text-secondary)] underline underline-offset-2 transition hover:text-[var(--accent-strong)]"
                    >
                      隱私權政策
                    </button>
                    ，並同意對不當內容與惡意行為採零容忍原則。
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={isBusy || !username.trim() || !password || !acceptedTerms}
                  className="w-full rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110 disabled:opacity-45"
                >
                  {isBusy ? '連線登入中...' : '登入 PTT'}
                </button>

                {isBusy && !removingUser && (
                  <button
                    type="button"
                    data-testid="login-cancel-connecting"
                    onClick={handleCancelPendingAuth}
                    className="flex w-full items-center justify-center rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)] transition active:scale-[0.98] hover:bg-rose-500/12 hover:text-rose-400"
                  >
                    取消登入
                  </button>
                )}
              </form>

              <div
                data-testid="ptt-signup-guide"
                className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]"
              >
                <button
                  type="button"
                  aria-expanded={showSignupGuide}
                  aria-controls="ptt-signup-guide-panel"
                  onClick={() => setShowSignupGuide((v) => !v)}
                  className="flex min-h-[2.5rem] w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <span>還沒有 PTT 帳號？查看註冊流程</span>
                  <ChevronDown
                    aria-hidden="true"
                    className={`h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform ${
                      showSignupGuide ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {showSignupGuide && (
                  <div
                    id="ptt-signup-guide-panel"
                    className="space-y-3 border-t border-[var(--border-subtle)] px-3.5 py-3"
                  >
                    <ol className="space-y-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                      <li className="flex items-start gap-2">
                        <span className="mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[0.6875rem] font-bold text-[var(--accent-strong)]">
                          1
                        </span>
                        <span>
                          開啟 PTT 官方網頁版（
                          <code className="rounded bg-[var(--bg-app)] px-1 py-0.5 font-mono text-[0.6875rem] text-[var(--text-primary)]">
                            term.ptt.cc
                          </code>
                          ，建議使用瀏覽器操作）
                        </span>
                      </li>
                      <li className="flex items-start gap-2">
                        <span className="mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[0.6875rem] font-bold text-[var(--accent-strong)]">
                          2
                        </span>
                        <span>
                          在帳號欄輸入{' '}
                          <code className="rounded bg-[var(--bg-app)] px-1 py-0.5 font-mono text-[0.6875rem] font-bold text-[var(--accent-strong)]">
                            new
                          </code>{' '}
                          並按 Enter，依畫面完成條款、信箱驗證與基本資料（密碼僅前 8 碼有效）
                        </span>
                      </li>
                      <li className="flex items-start gap-2">
                        <span className="mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[0.6875rem] font-bold text-[var(--accent-strong)]">
                          3
                        </span>
                        <span>
                          若需發文或推文，註冊登入後於主選單進入{' '}
                          <strong className="font-semibold text-[var(--text-primary)]">
                            (U)ser → (R)egister
                          </strong>{' '}
                          完成手機簡訊認證，完成後回到 MinPtt 登入即可
                        </span>
                      </li>
                    </ol>

                    <button
                      type="button"
                      onClick={() => void openExternalUrl(PTT_SIGNUP_URL)}
                      className="flex min-h-[2.375rem] w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-xs font-semibold text-[var(--accent-strong)] transition active:scale-[0.98] hover:bg-[var(--bg-hover)]"
                    >
                      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>前往 term.ptt.cc 註冊帳號</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
    </BottomSheet>
  );
}

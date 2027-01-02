import { useEffect, useState } from 'react';
import { Download, Loader2, LogIn, LogOut, Plus, RefreshCw, User } from 'lucide-react';
import { formatRelativeAge } from '../../../shared/hotRank';
import type { BbsSnapshot } from '../../bbs/session';
import { pttBbsSession } from '../../backend';
import { resolveBbsAccountState } from '../../lib/bbsAccountState';
import { formatCooldownRemaining, useCooldownNow } from '../../lib/bbsCooldown';
import {
  DEMO_APP_DOWNLOAD_URL,
  DEMO_READONLY_NOTICE,
  getDemoChannel,
  isDemoMode,
} from '../../lib/demoMode';
import { CAN_RUN_EXTENSION_BUILD, isExtensionApp } from '../../native/extensionEnv';
import { isNativeApp } from '../../native/pttNative';
import { SavedAccountsRows } from '../UI/SavedAccountsRows';
import { ToggleSwitch } from '../UI/ToggleSwitch';

export interface SettingsAccountSectionProps {
  bbs: BbsSnapshot;
  dailyAutoLogin?: boolean;
  onToggleDailyAutoLogin?: (next: boolean) => void;
  accountActionUser: string | null;
  removingAccountUser: string | null;
  confirmingRemoveAccount: string | null;
  accountActionError: string | null;
  setConfirmingRemoveAccount: (user: string | null) => void;
  setAccountActionError: (err: string | null) => void;
  onOpenLogin?: () => void;
  handleLoginSavedAccount: (username: string) => void | Promise<void>;
  handleSwitchAccount: (username: string) => void | Promise<void>;
  handleRemoveSavedAccount: (username: string) => void | Promise<void>;
  handleOpenAddAccount: () => void;
}

export function SettingsAccountSection({
  bbs,
  dailyAutoLogin = false,
  onToggleDailyAutoLogin,
  accountActionUser,
  removingAccountUser,
  confirmingRemoveAccount,
  accountActionError,
  setConfirmingRemoveAccount,
  setAccountActionError,
  onOpenLogin,
  handleLoginSavedAccount,
  handleSwitchAccount,
  handleRemoveSavedAccount,
  handleOpenAddAccount,
}: SettingsAccountSectionProps) {
  const ddosBlockedUntil = bbs.ddosBlockedUntil ?? null;
  const checkNow = Date.now();
  let earliestExpiry: number | null =
    ddosBlockedUntil !== null && ddosBlockedUntil > checkNow ? ddosBlockedUntil : null;
  for (const acc of bbs.savedAccounts ?? []) {
    const until = pttBbsSession.getDdosBlockedUntil(acc);
    if (until !== null && until > checkNow && (earliestExpiry === null || until < earliestExpiry)) {
      earliestExpiry = until;
    }
  }
  const nowMs = useCooldownNow(earliestExpiry);
  const demoMode = isDemoMode();
  const accountState = resolveBbsAccountState(bbs);
  const isSignedIn =
    !demoMode &&
    (accountState === 'connected' || accountState === 'reconnecting' || accountState === 'offline_ready');
  const lastConnectedAt =
    typeof bbs.lastConnectedAt === 'number' &&
    Number.isFinite(bbs.lastConnectedAt) &&
    bbs.lastConnectedAt > 0
      ? bbs.lastConnectedAt
      : null;
  const [lastConnectedNowSec, setLastConnectedNowSec] = useState(() =>
    Math.floor(Date.now() / 1000),
  );
  useEffect(() => {
    if (!isSignedIn || lastConnectedAt === null) return;
    const tick = () => setLastConnectedNowSec(Math.floor(Date.now() / 1000));
    tick();
    const timer = window.setInterval(tick, 60_000);
    const onVisible = () => {
      if (document.visibilityState !== 'hidden') tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', tick);
    };
  }, [isSignedIn, lastConnectedAt]);
  useEffect(() => {
    if (!confirmingRemoveAccount) return;
    const targetLower = confirmingRemoveAccount.trim().toLowerCase();
    const stillPresent = (bbs.savedAccounts ?? []).some(
      (acc) => acc.trim().toLowerCase() === targetLower,
    );
    if (!stillPresent) {
      setConfirmingRemoveAccount(null);
    }
  }, [confirmingRemoveAccount, bbs.savedAccounts, setConfirmingRemoveAccount]);
  const isSavedAccountBlocked = (acc: string) => {
    const until = pttBbsSession.getDdosBlockedUntil(acc);
    return until !== null && until > nowMs;
  };

  return (
        <section>
          <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            <User className="h-3.5 w-3.5" />
            PTT 帳號
          </h3>
          {(() => {
            const displayUser = bbs.effectiveUsername || bbs.username || 'PTT 帳號';
            const isConnected = !demoMode && accountState === 'connected';
            const isReconnecting = !demoMode && accountState === 'reconnecting';
            const isOfflineReady = !demoMode && accountState === 'offline_ready';
            const savedAccounts = bbs.savedAccounts ?? [];
            const activeLower = (bbs.effectiveUsername || bbs.username || '').trim().toLowerCase();
            const activeSavedAccount = savedAccounts.find(
              (u) => u.trim().toLowerCase() === activeLower,
            );
            const otherSavedAccounts = savedAccounts.filter(
              (u) => u.trim().toLowerCase() !== activeLower,
            );
            const accountOpBusy = accountActionUser !== null || removingAccountUser !== null;
            const isDdosBlocked =
              !demoMode && ddosBlockedUntil !== null && ddosBlockedUntil > nowMs;
            const showDailyAutoLogin =
              isNativeApp() &&
              !demoMode &&
              isSignedIn &&
              bbs.hasSavedCredentials &&
              Boolean(onToggleDailyAutoLogin);

            return (
              <div className="space-y-2">
                <div
                  data-testid="settings-ptt-account-card"
                  data-account-state={demoMode ? 'demo' : accountState}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                        isConnected
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : isReconnecting
                            ? 'animate-pulse bg-[var(--accent-soft)] text-[var(--accent-strong)] motion-reduce:animate-none'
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
                            : isOfflineReady && (bbs.lastError || isDdosBlocked)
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
                              : isDdosBlocked && ddosBlockedUntil !== null
                                ? `已離線 · PTT 防護系統冷卻保護中（約剩 ${formatCooldownRemaining((ddosBlockedUntil - nowMs) / 1000)}）`
                                : '待命中 · 操作時自動連線'}
                          </span>
                        ) : savedAccounts.length > 0 ? (
                          <span className="truncate">點擊下方已儲存帳號即可一鍵登入</span>
                        ) : (
                          <span className="truncate">登入後可使用推文、信箱與同步最愛</span>
                        )}
                      </div>
                      {!demoMode && isSignedIn && lastConnectedAt !== null && (
                        <div
                          data-testid="settings-ptt-last-connected"
                          className="mt-0.5 text-[0.65625rem] leading-snug text-[var(--text-muted)]"
                        >
                          上次連線：{formatRelativeAge(Math.floor(lastConnectedAt / 1000), lastConnectedNowSec)}
                        </div>
                      )}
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
                        disabled={accountOpBusy || isDdosBlocked}
                        title={
                          isDdosBlocked
                            ? 'PTT 防護系統冷卻保護中，請勿重複重連以免延長限制'
                            : undefined
                        }
                        onClick={async () => {
                          if (isDdosBlocked) return;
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
                        {isDdosBlocked ? '冷卻保護中' : '立即重連'}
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
                    <div className="border-b border-[var(--border-subtle)] px-3 py-[6px] text-[0.6875rem] font-semibold text-[var(--text-muted)]">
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
                      compact
                      isAccountBlocked={isSavedAccountBlocked}
                    />
                    <div className="border-t border-[var(--border-subtle)] p-1">
                      <button
                        type="button"
                        disabled={accountOpBusy}
                        onClick={handleOpenAddAccount}
                        className="flex min-h-[2rem] w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1 text-xs font-semibold text-[var(--text-secondary)] transition active:scale-[0.98] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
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
                        <div className="border-b border-[var(--border-subtle)] px-3 py-[6px] text-[0.6875rem] font-semibold text-[var(--text-muted)]">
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
                          compact
                          isAccountBlocked={isSavedAccountBlocked}
                        />
                      </>
                    )}
                    <div
                      className={
                        otherSavedAccounts.length > 0
                          ? 'border-t border-[var(--border-subtle)] p-1'
                          : 'p-1'
                      }
                    >
                      {activeSavedAccount && confirmingRemoveAccount === activeSavedAccount ? (
                        <div className="minptt-confirm-in flex min-h-[2.375rem] items-center justify-between gap-2 px-2 text-xs">
                          <span
                            title={`清除 ${activeSavedAccount} 本機憑證？`}
                            className="min-w-0 flex-1 truncate text-rose-300"
                          >
                            清除 {activeSavedAccount} 本機憑證？
                          </span>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              disabled={accountOpBusy}
                              onClick={() => setConfirmingRemoveAccount(null)}
                              className="min-h-[2.25rem] whitespace-nowrap rounded-lg bg-[var(--bg-app)] px-2.5 text-xs font-medium text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)] transition-[background-color,opacity] hover:bg-[var(--bg-hover)] disabled:opacity-50 motion-reduce:transition-none"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={accountOpBusy}
                              data-testid="settings-confirm-remove-active-account"
                              aria-label={`確定清除 ${activeSavedAccount} 本機憑證`}
                              onClick={() => void handleRemoveSavedAccount(activeSavedAccount)}
                              className="min-h-[2.25rem] whitespace-nowrap rounded-lg bg-rose-600 px-2.5 text-xs font-bold text-white transition-[background-color,opacity] hover:bg-rose-500 disabled:opacity-50 motion-reduce:transition-none"
                            >
                              確定清除
                            </button>
                          </div>
                        </div>
                      ) : activeSavedAccount ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={accountOpBusy}
                            onClick={() => {
                              setConfirmingRemoveAccount(null);
                              handleOpenAddAccount();
                            }}
                            className="flex min-h-[2.375rem] min-w-0 flex-1 items-center justify-center rounded-lg px-2 py-1 text-xs font-semibold text-[var(--text-secondary)] transition-[background-color,color,transform] active:scale-[0.98] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100"
                          >
                            <span className="truncate">＋ 新增帳號</span>
                          </button>
                          <span
                            aria-hidden="true"
                            className="my-2 w-px shrink-0 self-stretch bg-[var(--border-subtle)]"
                          />
                          <button
                            type="button"
                            disabled={accountOpBusy}
                            data-testid="settings-remove-active-account"
                            aria-label="清除憑證（移除本機已存帳號憑證）"
                            title="清除憑證（移除本機已存帳號憑證）"
                            onClick={() => setConfirmingRemoveAccount(activeSavedAccount)}
                            className="flex min-h-[2.375rem] min-w-0 flex-1 items-center justify-center rounded-lg px-2 py-1 text-xs font-medium text-rose-400 transition-[background-color,transform] active:scale-[0.98] hover:bg-rose-500/10 disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100"
                          >
                            <span className="truncate">清除憑證</span>
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={accountOpBusy}
                          onClick={() => {
                            setConfirmingRemoveAccount(null);
                            handleOpenAddAccount();
                          }}
                          className="flex min-h-[2.375rem] w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1 text-xs font-semibold text-[var(--text-secondary)] transition-[background-color,color,transform] active:scale-[0.98] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100"
                        >
                          ＋ 新增帳號
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {showDailyAutoLogin && onToggleDailyAutoLogin && (
                  <div
                    data-testid="settings-daily-auto-login-row"
                    onClick={() => onToggleDailyAutoLogin(!dailyAutoLogin)}
                    className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2.5 transition-[background-color] active:bg-[var(--bg-hover)]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[0.8125rem] font-semibold leading-snug text-[var(--text-primary)]">
                        每日首次開啟自動登入
                      </div>
                      <div className="mt-0.5 text-[0.6875rem] leading-snug text-[var(--text-muted)]">
                        當天未連線時自動登入一次；2FA 需手動驗證
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={dailyAutoLogin}
                      ariaLabel="每日首次開啟自動登入"
                      testId="settings-daily-auto-login-toggle"
                      onChange={onToggleDailyAutoLogin}
                    />
                  </div>
                )}

                {!demoMode && (
                  <p className="px-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                    {CAN_RUN_EXTENSION_BUILD && isExtensionApp()
                      ? 'MinPtt 為第三方開源客戶端，不建立或代管 PTT 帳號；Chrome 擴充功能版本不會永久儲存密碼，憑證僅於本次工作階段直連 PTT 官方站台，登出或關閉視窗／分頁即清除，不會刪除您的 PTT 站方帳號。'
                      : 'MinPtt 為第三方開源客戶端，不建立或代管 PTT 帳號；「移除」或「清除憑證」僅清除儲存於本機系統金鑰庫的登入憑證，不會刪除您的 PTT 站方帳號。'}
                  </p>
                )}
              </div>
            );
          })()}
        </section>
  );
}

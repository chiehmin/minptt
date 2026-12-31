import { Loader2, LogIn, Trash2, User } from 'lucide-react';

export interface SavedAccountsRowsProps {
  accounts: readonly string[];
  mode: 'switch' | 'login' | 'login-row';
  busy: boolean;
  activeActionUser: string | null;
  removingUser: string | null;
  confirmingRemoveUser: string | null;
  onSelect: (account: string) => void;
  onRequestRemove: (account: string) => void;
  onCancelRemove: () => void;
  onConfirmRemove: (account: string) => void;
  showAvatar?: boolean;
  /** Enlarges the trash button on mobile touchscreens (Settings). */
  touchRemoveTarget?: boolean;
  /** Reduces row vertical padding and uses negative margins on the trash button without shrinking its tap area. */
  compact?: boolean;
  /** Returns true when the saved account is currently in a server-side PTT DDoS/BOT cooldown. */
  isAccountBlocked?: (account: string) => boolean;
}

/**
 * Shared saved-account rows with inline 2-step removal confirmation,
 * reused across LoginModal and SettingsPanel so labels, testids, and
 * busy/confirmation guards never drift out of sync.
 */
export function SavedAccountsRows({
  accounts,
  mode,
  busy,
  activeActionUser,
  removingUser,
  confirmingRemoveUser,
  onSelect,
  onRequestRemove,
  onCancelRemove,
  onConfirmRemove,
  showAvatar = true,
  touchRemoveTarget = false,
  compact = false,
  isAccountBlocked,
}: SavedAccountsRowsProps) {
  const removeBtnSize = compact
    ? touchRemoveTarget
      ? 'h-9 w-9 -my-0.5 -mr-1.5 md:my-0 md:-mr-1 md:h-8 md:w-8'
      : 'h-8 w-8 -mr-1'
    : touchRemoveTarget
      ? 'h-10 w-10 md:h-8 md:w-8'
      : 'h-8 w-8';

  return (
    <div className="divide-y divide-[var(--border-subtle)]">
      {accounts.map((acc) => {
        const isActing = activeActionUser === acc;
        const isRemoving = removingUser === acc;
        const isConfirming = confirmingRemoveUser === acc;
        const isBlocked = Boolean(isAccountBlocked?.(acc));

        const removeControl = isConfirming ? (
          <div className="minptt-confirm-in flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={busy}
              data-testid={`cancel-remove-account-${acc}`}
              onClick={onCancelRemove}
              className="inline-flex min-h-[2rem] items-center rounded-lg px-2 py-1 text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              取消
            </button>
            <button
              type="button"
              disabled={busy}
              data-testid={`confirm-remove-account-${acc}`}
              aria-label={`確認移除帳號 ${acc}`}
              onClick={() => onConfirmRemove(acc)}
              className="inline-flex min-h-[2rem] items-center rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-bold text-white transition active:scale-95 hover:brightness-110 disabled:opacity-45"
            >
              確定移除
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={busy}
            aria-label={`移除帳號 ${acc}`}
            onClick={() => onRequestRemove(acc)}
            className={`flex ${removeBtnSize} shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition active:scale-95 hover:bg-rose-500/12 hover:text-rose-400 disabled:opacity-45`}
          >
            {isRemoving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
          </button>
        );

        if (mode === 'login-row') {
          return (
            <div
              key={acc}
              className={`flex items-center justify-between gap-2 ${
                compact ? 'px-3 py-1.5' : 'px-3 py-2'
              }`}
            >
              <button
                type="button"
                disabled={busy || isConfirming || isBlocked}
                title={
                  isBlocked ? 'PTT 防護系統冷卻保護中，請勿重複登入以免延長限制' : undefined
                }
                onClick={() => {
                  if (isBlocked) return;
                  onCancelRemove();
                  onSelect(acc);
                }}
                className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-left transition active:scale-[0.99] hover:bg-[var(--bg-hover)] disabled:cursor-default disabled:hover:bg-transparent ${
                  busy || isBlocked ? 'opacity-50' : ''
                }`}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  {showAvatar && (
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-app)] text-[var(--text-secondary)]">
                      <User className="h-3.5 w-3.5" />
                    </span>
                  )}
                  <span className="truncate text-[0.8125rem] font-semibold text-[var(--text-primary)]">
                    {acc}
                  </span>
                </div>
                {!isConfirming && (
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent-fg)]">
                    {isActing ? (
                      <>
                        <Loader2 className="h-3 w-3 animate-spin" />
                        登入中…
                      </>
                    ) : isBlocked ? (
                      '冷卻保護中'
                    ) : (
                      <>
                        <LogIn className="h-3 w-3" />
                        登入
                      </>
                    )}
                  </span>
                )}
              </button>
              {removeControl}
            </div>
          );
        }

        const isLoginBtn = mode === 'login';
        return (
          <div
            key={acc}
            className={`flex items-center justify-between gap-2 ${
              compact ? 'px-3 py-[6px]' : 'px-3.5 py-2.5'
            }`}
          >
            {showAvatar ? (
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-app)] text-[var(--text-secondary)]">
                  <User className="h-3.5 w-3.5" />
                </span>
                <span className="truncate text-[0.8125rem] font-semibold text-[var(--text-primary)]">
                  {acc}
                </span>
              </div>
            ) : (
              <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-semibold text-[var(--text-primary)]">
                {acc}
              </span>
            )}
            <div className="flex shrink-0 items-center gap-1.5">
              {!isConfirming && (
                <button
                  type="button"
                  disabled={busy || isBlocked}
                  title={
                    isBlocked ? 'PTT 防護系統冷卻保護中，請勿重複登入以免延長限制' : undefined
                  }
                  onClick={() => {
                    if (isBlocked) return;
                    onCancelRemove();
                    onSelect(acc);
                  }}
                  className={
                    isLoginBtn
                      ? `inline-flex min-h-[2rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-[var(--accent)] text-xs font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110 disabled:opacity-50 ${
                          compact ? 'px-2.5 py-1' : 'px-3 py-1.5'
                        }`
                      : `inline-flex min-h-[2rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-[var(--accent-soft)] text-xs font-semibold text-[var(--accent-strong)] transition active:scale-95 hover:brightness-110 disabled:opacity-50 ${
                          compact ? 'px-2.5 py-1' : 'px-3 py-1.5'
                        }`
                  }
                >
                  {isBlocked ? (
                    '冷卻保護中'
                  ) : isLoginBtn ? (
                    isActing ? (
                      <>
                        <Loader2 className="h-3 w-3 animate-spin" />
                        登入中…
                      </>
                    ) : (
                      <>
                        <LogIn className="h-3 w-3" />
                        登入
                      </>
                    )
                  ) : isActing ? (
                    <>
                      <Loader2 className="h-3 w-3 animate-spin" />
                      切換中…
                    </>
                  ) : (
                    '切換'
                  )}
                </button>
              )}
              {removeControl}
            </div>
          </div>
        );
      })}
    </div>
  );
}

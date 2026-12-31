import { Loader2, Trash2 } from 'lucide-react';

export interface MultiSelectBusyState {
  text: string;
  testId?: string;
  actionLabel?: string;
  actionTestId?: string;
  onAction?: () => void;
}

export interface MultiSelectActionBarProps {
  selectedCount: number;
  countLabel: string;
  allSelected: boolean;
  selectAllDisabled?: boolean;
  deleteLabel: string;
  confirming: boolean;
  confirmMessage: string;
  confirmSubmitLabel: string;
  confirmAriaLabel?: string;
  busy?: MultiSelectBusyState | null;
  testId?: string;
  selectAllTestId?: string;
  countTestId?: string;
  deleteTestId?: string;
  confirmBarTestId?: string;
  confirmCancelTestId?: string;
  confirmSubmitTestId?: string;
  innerClassName?: string;
  /** When false (e.g. < md side-rail shells without bottom nav), adds bottom safe-area clearance. */
  hasBottomNav?: boolean;
  onToggleSelectAll: () => void;
  onRequestDelete: () => void;
  onCancelConfirm: () => void;
  onConfirmDelete: () => void;
}

/**
 * Shared docked bottom batch-action bar for multi-select list views (`BoardsPanel` saved articles,
 * `MailPanel` inbox, etc.). Overlaid via `position: absolute` inside a `relative overflow-hidden`
 * panel container so entering, confirming, or exiting never squeezes the scroll container above;
 * pair with extra `pb-24` on the scroll content while active so the final row remains reachable.
 */
export function MultiSelectActionBar({
  selectedCount,
  countLabel,
  allSelected,
  selectAllDisabled = false,
  deleteLabel,
  confirming,
  confirmMessage,
  confirmSubmitLabel,
  confirmAriaLabel,
  busy = null,
  testId,
  selectAllTestId,
  countTestId,
  deleteTestId,
  confirmBarTestId,
  confirmCancelTestId,
  confirmSubmitTestId,
  innerClassName = '',
  hasBottomNav = true,
  onToggleSelectAll,
  onRequestDelete,
  onCancelConfirm,
  onConfirmDelete,
}: MultiSelectActionBarProps) {
  return (
    <div
      data-testid={testId}
      className={`minptt-dock-up absolute inset-x-0 bottom-0 z-10 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-3 pt-2.5 shadow-[0_-4px_16px_rgba(0,0,0,0.14)] backdrop-blur-md sm:px-4 ${
        hasBottomNav
          ? 'pb-2.5 md:pb-[max(0.625rem,var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))]'
          : 'pb-[max(0.625rem,var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))]'
      }`}
    >
      <div className={innerClassName || undefined}>
        {busy ? (
          <div
            key="busy"
            role="status"
            data-testid={busy.testId}
            className="minptt-confirm-in flex min-h-[2.25rem] items-center justify-between gap-2 text-xs text-[var(--text-primary)]"
          >
            <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-rose-400" />
              <span className="truncate">{busy.text}</span>
            </span>
            {busy.actionLabel && busy.onAction && (
              <button
                type="button"
                data-testid={busy.actionTestId}
                onClick={busy.onAction}
                className="min-h-[2.125rem] shrink-0 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-1 text-xs font-semibold text-rose-400 transition active:scale-95 hover:bg-rose-500/20"
              >
                {busy.actionLabel}
              </button>
            )}
          </div>
        ) : confirming && selectedCount > 0 ? (
          <div
            key="confirm"
            role="alertdialog"
            aria-label={confirmAriaLabel}
            data-testid={confirmBarTestId}
            className="minptt-confirm-in flex flex-wrap items-center justify-between gap-2"
          >
            <span className="min-w-0 flex-1 text-xs leading-snug font-medium text-[var(--text-primary)]">
              {confirmMessage}
            </span>
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                data-testid={confirmCancelTestId}
                onClick={onCancelConfirm}
                className="min-h-[2.25rem] rounded-xl bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                取消
              </button>
              <button
                type="button"
                data-testid={confirmSubmitTestId}
                onClick={onConfirmDelete}
                className="min-h-[2.25rem] rounded-xl bg-rose-600 px-3.5 py-1.5 text-xs font-bold text-white transition active:scale-95 hover:bg-rose-500"
              >
                {confirmSubmitLabel}
              </button>
            </div>
          </div>
        ) : (
          <div key="actions" className="flex items-center justify-between gap-2">
            <button
              type="button"
              data-testid={selectAllTestId}
              disabled={selectAllDisabled}
              onClick={onToggleSelectAll}
              className="min-h-[2.25rem] shrink-0 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-[var(--accent-strong)] transition active:scale-95 hover:bg-[var(--accent-soft)]/50 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {allSelected ? '取消全選' : '全選'}
            </button>
            <span
              data-testid={countTestId}
              className="font-mono-num truncate text-xs text-[var(--text-secondary)]"
            >
              {countLabel}
            </span>
            <button
              type="button"
              data-testid={deleteTestId}
              disabled={selectedCount === 0}
              onClick={onRequestDelete}
              className="inline-flex min-h-[2.25rem] shrink-0 items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white transition active:scale-95 hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Trash2 className="h-3.5 w-3.5 shrink-0" />
              <span>{deleteLabel}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

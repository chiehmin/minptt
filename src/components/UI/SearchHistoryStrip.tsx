import { Clock, X } from 'lucide-react';

export interface SearchHistoryChipItem {
  key: string;
  query: string;
  badge?: string;
}

export interface SearchHistoryStripProps {
  testId: string;
  label: string;
  items: readonly SearchHistoryChipItem[];
  onSelect: (item: SearchHistoryChipItem) => void;
  onRemove: (item: SearchHistoryChipItem) => void;
  onClear: () => void;
  className?: string;
}

/**
 * Compact, single-row horizontally scrollable recent search chip strip.
 * Keeps `onMouseDown` `preventDefault()` so tapping chips or remove buttons
 * never flickers/blurs the active mobile keyboard.
 */
export function SearchHistoryStrip({
  testId,
  label,
  items,
  onSelect,
  onRemove,
  onClear,
  className = '',
}: SearchHistoryStripProps) {
  if (items.length === 0) return null;

  return (
    <div data-testid={testId} data-no-swipe="true" className={className}>
      <div className="mb-1 flex items-center justify-between gap-2 text-[0.6875rem] font-semibold text-[var(--text-muted)]">
        <span className="inline-flex min-w-0 items-center gap-1 truncate">
          <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="truncate">{label}</span>
        </span>
        <button
          type="button"
          data-testid={`${testId}-clear`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onClear}
          className="shrink-0 rounded-md px-1.5 py-0.5 text-[0.6875rem] font-medium text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
        >
          清除
        </button>
      </div>
      <div
        data-no-swipe="true"
        className="no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5"
      >
        {items.map((item) => (
          <span
            key={item.key}
            className="inline-flex shrink-0 items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
          >
            <button
              type="button"
              data-testid={`${testId}-chip`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSelect(item)}
              className="inline-flex min-h-[2rem] max-w-[11.5rem] items-center gap-1 rounded-l-full py-1 pr-1 pl-2.5 text-left text-[0.75rem] font-medium transition hover:text-[var(--text-primary)] active:scale-[0.98]"
            >
              {item.badge && (
                <span className="shrink-0 rounded bg-[var(--accent-soft)] px-1 py-0.5 text-[0.625rem] font-semibold leading-none text-[var(--accent-strong)]">
                  {item.badge}
                </span>
              )}
              <span className="truncate">{item.query}</span>
            </button>
            <button
              type="button"
              data-testid={`${testId}-remove`}
              aria-label={`移除搜尋紀錄 ${item.query}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onRemove(item)}
              className="flex h-8 w-6 shrink-0 items-center justify-center rounded-r-full pr-0.5 text-[var(--text-muted)] transition hover:text-[var(--text-primary)] active:scale-90"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}

import React, { useMemo } from 'react';
import { ArrowDown, ArrowUp, Search, X } from 'lucide-react';
import type { ReaderSearchHistoryEntry, ReaderSearchMode } from '../../lib/searchHistory';
import { SearchHistoryStrip, type SearchHistoryChipItem } from '../UI/SearchHistoryStrip';

export interface ArticleSearchBarProps {
  mode: ReaderSearchMode;
  draft: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  hasQuery: boolean;
  matchCount: number;
  matchTruncated?: boolean;
  activeIndex: number;
  boardMode: boolean;
  userDisplayMode: 'highlight' | 'filter';
  hasActiveUser: boolean;
  userSuggestions: readonly string[];
  historyItems: readonly ReaderSearchHistoryEntry[];
  onChangeMode: (next: ReaderSearchMode) => void;
  onChangeDraft: (next: string) => void;
  onClearDraft: () => void;
  onSubmit: (reverse?: boolean) => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onChangeUserDisplayMode: (next: 'highlight' | 'filter') => void;
  onSelectUserSuggestion: (userId: string) => void;
  onSelectHistory: (entry: { query: string; mode: ReaderSearchMode }) => void;
  onRemoveHistory: (entry: { query: string; mode: ReaderSearchMode }) => void;
  onClearHistory: () => void;
  onSwitchToReadingMode: () => void;
}

export function ArticleSearchBar({
  mode,
  draft,
  inputRef,
  hasQuery,
  matchCount,
  matchTruncated = false,
  activeIndex,
  boardMode,
  userDisplayMode,
  hasActiveUser,
  userSuggestions,
  historyItems,
  onChangeMode,
  onChangeDraft,
  onClearDraft,
  onSubmit,
  onPrev,
  onNext,
  onClose,
  onChangeUserDisplayMode,
  onSelectUserSuggestion,
  onSelectHistory,
  onRemoveHistory,
  onClearHistory,
  onSwitchToReadingMode,
}: ArticleSearchBarProps) {
  const hasDraft = draft.length > 0;
  const hasTrimmedDraft = draft.trim().length > 0;
  const countLabel = !hasQuery
    ? null
    : matchCount > 0
      ? mode === 'user' && userDisplayMode === 'filter'
        ? `${matchCount} 則`
        : `${activeIndex + 1} / ${matchTruncated ? `${matchCount}+` : matchCount}`
      : '0 / 0';

  const historyChips = useMemo<SearchHistoryChipItem[]>(
    () =>
      historyItems.map((entry) => ({
        key: `${entry.mode}\0${entry.query.toLowerCase()}`,
        query: entry.query,
        badge: entry.mode === 'user' ? 'ID' : undefined,
      })),
    [historyItems],
  );

  const historyModeByKey = useMemo(() => {
    const map = new Map<string, ReaderSearchMode>();
    for (const entry of historyItems) {
      map.set(`${entry.mode}\0${entry.query.toLowerCase()}`, entry.mode);
    }
    return map;
  }, [historyItems]);

  const canStep =
    matchCount > 0 && !(mode === 'user' && (userDisplayMode === 'filter' || matchCount <= 1));

  return (
    <div
      data-testid="reader-search-bar"
      role="search"
      aria-label="搜尋文章內容"
      className="@container/rsearch minptt-preview-in relative z-20 shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-2.5 py-2 backdrop-blur-md sm:px-3"
    >
      <div className="flex flex-col gap-1.5 @[38rem]/rsearch:flex-row @[38rem]/rsearch:items-center @[38rem]/rsearch:gap-2">
        {/* Row 1: Input + Prev/Next + Close */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(false);
          }}
          className="flex min-w-0 flex-1 items-center gap-1"
        >
          <div className="relative flex min-w-0 flex-1 items-center">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
            />
            <input
              ref={inputRef}
              type="text"
              data-testid="reader-search-input"
              aria-label={mode === 'user' ? '搜尋推文 ID' : '搜尋文章正文與推文'}
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={draft}
              onChange={(e) => onChangeDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter' && e.shiftKey) {
                  e.preventDefault();
                  onSubmit(true);
                } else if (
                  e.key === 'Escape' &&
                  !e.defaultPrevented &&
                  !document.querySelector('[role="dialog"], [data-testid="floor-ref-preview"]')
                ) {
                  e.preventDefault();
                  e.stopPropagation();
                  onClose();
                }
              }}
              placeholder={mode === 'user' ? '輸入推文 ID' : '搜尋正文與推文'}
              className={`h-9 w-full min-w-0 rounded-xl border border-[var(--accent)]/80 bg-[var(--bg-app)] pl-8 text-sm text-ellipsis text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-xs ${
                hasDraft && countLabel
                  ? countLabel.length > 10
                    ? 'pr-[8.5rem]'
                    : countLabel.length > 7
                      ? 'pr-[7.75rem]'
                      : 'pr-[6.25rem]'
                  : hasDraft
                    ? 'pr-8'
                    : countLabel
                      ? countLabel.length > 10
                        ? 'pr-[6.5rem]'
                        : countLabel.length > 7
                          ? 'pr-[5.75rem]'
                          : 'pr-16'
                      : 'pr-3'
              }`}
            />
            <div className="absolute right-1 flex items-center gap-0.5">
              {countLabel && (
                <span
                  data-testid="reader-search-count"
                  aria-live="polite"
                  className={`font-mono-num shrink-0 rounded-md px-1.5 py-0.5 text-[0.6875rem] font-semibold ${
                    matchCount > 0
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-strong)]'
                      : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                  }`}
                >
                  {countLabel}
                </span>
              )}
              {hasDraft && (
                <button
                  type="button"
                  data-testid="reader-search-clear"
                  aria-label="清空搜尋"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={onClearDraft}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <button
            type="button"
            data-testid="reader-search-prev"
            disabled={!canStep}
            aria-label="上一筆結果"
            title="上一筆 (Shift+Enter)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onPrev}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-35"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="reader-search-next"
            disabled={!canStep}
            aria-label="下一筆結果"
            title="下一筆 (Enter)"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onNext}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-35"
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="reader-search-close"
            aria-label="關閉文章內搜尋"
            title="關閉 (Esc)"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
          >
            <X className="h-4 w-4" />
          </button>
        </form>

        {/* Row 2: Mode toggle + User display mode (highlight vs filter) */}
        <div className="flex flex-wrap items-center gap-1.5 @[38rem]/rsearch:order-first @[38rem]/rsearch:shrink-0">
          <div
            role="group"
            aria-label="搜尋模式"
            className="inline-flex shrink-0 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-0.5 text-[0.6875rem] font-semibold"
          >
            <button
              type="button"
              data-testid="reader-search-mode-content"
              aria-pressed={mode === 'content'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onChangeMode('content')}
              className={`rounded-md px-2 py-1 leading-none transition ${
                mode === 'content'
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              內容
            </button>
            <button
              type="button"
              data-testid="reader-search-mode-user"
              aria-pressed={mode === 'user'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onChangeMode('user')}
              className={`rounded-md px-2 py-1 leading-none transition ${
                mode === 'user'
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              推文 ID
            </button>
          </div>

          {mode === 'user' && hasActiveUser && (
            <div
              role="group"
              aria-label="推文 ID 顯示方式"
              className="inline-flex shrink-0 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-0.5 text-[0.6875rem] font-semibold"
            >
              <button
                type="button"
                data-testid="reader-search-user-highlight"
                aria-pressed={userDisplayMode === 'highlight'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onChangeUserDisplayMode('highlight')}
                className={`rounded-md px-2 py-1 leading-none transition ${
                  userDisplayMode === 'highlight'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-strong)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                凸顯
              </button>
              <button
                type="button"
                data-testid="reader-search-user-filter"
                aria-pressed={userDisplayMode === 'filter'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onChangeUserDisplayMode('filter')}
                className={`rounded-md px-2 py-1 leading-none transition ${
                  userDisplayMode === 'filter'
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-strong)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                只看
              </button>
            </div>
          )}
        </div>
      </div>

      {boardMode && mode === 'content' && (
        <div
          data-testid="reader-search-boardmode-hint"
          className="mt-1.5 flex min-w-0 items-center justify-between gap-2 text-[0.6875rem] text-amber-400"
        >
          <span className="truncate">80 欄看板模式不標示正文高亮</span>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onSwitchToReadingMode}
            className="shrink-0 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-semibold text-[var(--accent-strong)] transition hover:brightness-110 active:scale-95"
          >
            切回閱讀
          </button>
        </div>
      )}

      {/* Matching push author ID suggestions while typing in user mode */}
      {mode === 'user' && hasTrimmedDraft && userSuggestions.length > 0 && (
        <div
          data-testid="reader-search-user-suggestions"
          data-no-swipe="true"
          className="no-scrollbar mt-1.5 flex flex-nowrap items-center gap-1.5 overflow-x-auto"
        >
          {userSuggestions.map((uid) => (
            <button
              key={uid}
              type="button"
              data-testid="reader-search-user-suggestion"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSelectUserSuggestion(uid)}
              className="shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[0.75rem] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)] active:scale-95"
            >
              {uid}
            </button>
          ))}
        </div>
      )}

      {/* Recent in-article search history when input is empty */}
      {!hasTrimmedDraft && historyChips.length > 0 && (
        <SearchHistoryStrip
          testId="reader-search-history"
          label="近期搜尋"
          items={historyChips}
          onSelect={(item) =>
            onSelectHistory({ query: item.query, mode: historyModeByKey.get(item.key) ?? 'content' })
          }
          onRemove={(item) =>
            onRemoveHistory({ query: item.query, mode: historyModeByKey.get(item.key) ?? 'content' })
          }
          onClear={onClearHistory}
          className="mt-1.5"
        />
      )}
    </div>
  );
}

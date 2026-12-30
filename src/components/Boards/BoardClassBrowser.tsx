import React, { useMemo } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ChevronRight,
  Folder,
  FolderTree,
  RefreshCw,
  Star,
} from 'lucide-react';
import type { BoardClassEntry } from '../../../shared/types';
import { formatBoardClassTitle } from '../../../shared/pttParserCore';
import { triggerIconPop } from '../../lib/motion';

export interface BoardClassBreadcrumb {
  classId: number;
  label: string;
}

export interface BoardClassFontScale {
  boardName: string;
  subtitle: string;
  badge: string;
  rowPadding: string;
}

export interface BoardClassBrowserProps {
  path: BoardClassBreadcrumb[];
  entries: BoardClassEntry[];
  loading: boolean;
  error: string | null;
  isUltraDensity: boolean;
  boardRowPadding: string;
  fontScale: BoardClassFontScale;
  isBoardRowActive: (boardName: string) => boolean;
  isFavorite: (boardName: string) => boolean;
  getHotnessColor: (nuser: number, raw: string) => string;
  onEnterClass: (classId: number, label: string) => void;
  onNavigateBreadcrumb: (index: number) => void;
  onRetry: () => void;
  onSelectBoard: (board: string) => void;
  onToggleFavorite: (board: string) => void;
}

export const BoardClassBrowser = React.memo(function BoardClassBrowser({
  path,
  entries,
  loading,
  error,
  isUltraDensity,
  boardRowPadding,
  fontScale,
  isBoardRowActive,
  isFavorite,
  getHotnessColor,
  onEnterClass,
  onNavigateBreadcrumb,
  onRetry,
  onSelectBoard,
  onToggleFavorite,
}: BoardClassBrowserProps) {
  const counts = useMemo(() => {
    let classes = 0;
    let boards = 0;
    for (const item of entries) {
      if (item.kind === 'class') classes++;
      else boards++;
    }
    return { classes, boards };
  }, [entries]);

  const countLabel = useMemo(() => {
    if (loading && entries.length === 0) return '';
    if (counts.classes > 0 && counts.boards > 0) {
      return `${counts.classes} 分類 · ${counts.boards} 板`;
    }
    if (counts.classes > 0) return `${counts.classes} 分類`;
    if (counts.boards > 0) return `${counts.boards} 板`;
    return '';
  }, [loading, entries.length, counts]);

  const isNested = path.length > 1;

  return (
    <div data-testid="board-class-browser" className="space-y-1">
      {/* Breadcrumb & Level Navigation Bar */}
      <div
        data-testid="board-class-breadcrumbs"
        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-elevated)]/70 px-2 py-1.5"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
          {isNested && (
            <button
              type="button"
              data-testid="board-class-back"
              onClick={() => onNavigateBreadcrumb(path.length - 2)}
              aria-label="返回上一層分類"
              title="返回上一層分類"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
            </button>
          )}
          <nav
            aria-label="全站看板分類路徑"
            className="flex min-w-0 items-center gap-0.5 text-xs"
          >
            {path.map((crumb, idx) => {
              const isLast = idx === path.length - 1;
              return (
                <React.Fragment key={`${crumb.classId}-${idx}`}>
                  {idx > 0 && (
                    <ChevronRight
                      aria-hidden="true"
                      className="h-3 w-3 shrink-0 text-[var(--text-muted)]"
                    />
                  )}
                  {isLast ? (
                    <span
                      data-testid={`board-class-crumb-${idx}`}
                      className="inline-flex max-w-[11rem] shrink-0 items-center gap-1 truncate rounded-md px-1.5 py-0.5 font-semibold text-[var(--text-primary)]"
                    >
                      {idx === 0 && (
                        <FolderTree className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]" />
                      )}
                      <span className="truncate">{crumb.label}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-testid={`board-class-crumb-${idx}`}
                      onClick={() => onNavigateBreadcrumb(idx)}
                      className="inline-flex max-w-[8rem] shrink-0 items-center gap-1 truncate rounded-md px-1.5 py-0.5 font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                    >
                      <span className="truncate">{crumb.label}</span>
                    </button>
                  )}
                </React.Fragment>
              );
            })}
          </nav>
        </div>
        {countLabel && (
          <span
            className={`font-mono-num shrink-0 whitespace-nowrap text-[var(--text-muted)] ${fontScale.badge}`}
          >
            {countLabel}
          </span>
        )}
      </div>

      {/* Error State */}
      {error && (
        <div
          role="alert"
          data-testid="board-class-error"
          className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-300"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span className="min-w-0 break-words">{error}</span>
          </span>
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-rose-500/20 px-2.5 py-1 text-xs font-semibold text-rose-200 transition active:scale-95 hover:bg-rose-500/30"
          >
            <RefreshCw className="h-3 w-3" />
            重試
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {loading && entries.length === 0 ? (
        <div data-testid="board-class-loading" className="space-y-2 p-1">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-12 animate-pulse rounded-xl bg-[var(--bg-elevated)]" />
          ))}
        </div>
      ) : entries.length === 0 && !error ? (
        <div className="px-4 py-10 text-center">
          <FolderTree className="mx-auto mb-2 h-8 w-8 text-[var(--text-muted)] opacity-40" />
          <p className="text-xs font-medium text-[var(--text-secondary)]">
            此分類目前沒有子分類或看板
          </p>
          {isNested && (
            <button
              type="button"
              onClick={() => onNavigateBreadcrumb(path.length - 2)}
              className="mt-3 inline-flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回上一層
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-0.5">
          {entries.map((entry) => {
            if (entry.kind === 'class') {
              const { heading, description } = formatBoardClassTitle(entry.title);
              const primaryLabel = heading || entry.name;
              const showClassPill = Boolean(entry.className && entry.className !== '一一');
              const subtitleText = description || (heading ? entry.name : '');
              return (
                <button
                  key={`cls-${entry.classId}`}
                  type="button"
                  data-cls-id={entry.classId}
                  data-testid={`board-class-item-${entry.classId}`}
                  onClick={() => onEnterClass(entry.classId, primaryLabel)}
                  className={`group no-touch-callout flex w-full select-none items-center justify-between gap-2 rounded-xl px-2.5 text-left transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] ${boardRowPadding}`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent-strong)]">
                      <Folder className="h-4 w-4 shrink-0" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`min-w-0 truncate font-semibold text-[var(--text-primary)] ${fontScale.boardName}`}
                        >
                          {primaryLabel}
                        </span>
                      </div>
                      {(showClassPill || subtitleText) && (
                        <p
                          className={`${isUltraDensity ? 'mt-0' : 'mt-0.5'} flex min-w-0 items-center gap-1.5 truncate text-[var(--text-secondary)] ${fontScale.subtitle}`}
                        >
                          {showClassPill && (
                            <span
                              className={`shrink-0 whitespace-nowrap rounded bg-[var(--bg-elevated)] px-1.5 py-[0.0625rem] text-[var(--text-muted)] ${fontScale.badge}`}
                            >
                              {entry.className}
                            </span>
                          )}
                          {subtitleText && <span className="min-w-0 truncate">{subtitleText}</span>}
                        </p>
                      )}
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5" />
                </button>
              );
            }

            const active = isBoardRowActive(entry.name);
            const fav = isFavorite(entry.name);
            return (
              <div
                key={`cls-board-${entry.name}`}
                data-cls-board={entry.name}
                className={`group no-touch-callout flex select-none items-center justify-between gap-2 rounded-xl px-2.5 transition ${boardRowPadding} ${
                  active
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectBoard(entry.name)}
                  className="no-touch-callout min-w-0 flex-1 select-none text-left"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={`min-w-0 flex-1 truncate font-semibold ${fontScale.boardName} ${
                        active ? 'text-[var(--accent-strong)]' : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {entry.name}
                    </span>
                  </div>
                  <p
                    className={`${isUltraDensity ? 'mt-0' : 'mt-0.5'} flex min-w-0 items-center gap-1.5 truncate text-[var(--text-secondary)] ${fontScale.subtitle}`}
                  >
                    {entry.className && (
                      <span
                        className={`shrink-0 whitespace-nowrap rounded bg-[var(--bg-elevated)] px-1.5 py-[0.0625rem] text-[var(--text-muted)] ${fontScale.badge}`}
                      >
                        {entry.className}
                      </span>
                    )}
                    <span className="min-w-0 truncate">{entry.title}</span>
                  </p>
                </button>

                <div className="ml-1.5 flex shrink-0 items-center gap-1.5">
                  {entry.nuserRaw && (
                    <span
                      className={`font-mono-num shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 font-semibold ${fontScale.badge} ${getHotnessColor(
                        entry.nuser,
                        entry.nuserRaw,
                      )}`}
                    >
                      {entry.nuserRaw}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      if (!fav) triggerIconPop(e.currentTarget);
                      onToggleFavorite(entry.name);
                    }}
                    title={fav ? '取消最愛' : '加入最愛'}
                    aria-label={fav ? `取消最愛 ${entry.name}` : `加入最愛 ${entry.name}`}
                    className={`flex h-10 w-10 items-center justify-center rounded-lg transition active:scale-95 md:h-8 md:w-8 ${
                      fav
                        ? 'text-amber-400 hover:bg-amber-500/10'
                        : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Star className={`h-4 w-4 ${fav ? 'fill-current' : ''}`} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

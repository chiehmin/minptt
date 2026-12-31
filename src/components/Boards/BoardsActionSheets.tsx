import {
  ArrowUpRight,
  ArrowUpToLine,
  CheckCheck,
  CheckSquare,
  GripVertical,
  SeparatorHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { BoardInfo, FavoriteTreeNode } from '../../../shared/types';
import { getDirectoryBoard } from '../../data/pttBoardDirectory';
import type { BoardLatestArticleRef } from '../../store/useAppStore';
import type { BoardLatestMetaEntry } from '../../lib/boardPageCache';
import type { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { BottomSheet } from '../UI/BottomSheet';
import type { BoardFontScaleConfig } from './boardsPanelUtils';

export interface BoardActionSheetProps {
  actionSheetBoard: string;
  favorites: readonly string[];
  reorderableFavorites: readonly string[];
  favoriteTree: readonly FavoriteTreeNode[] | null;
  hotMap: ReadonlyMap<string, BoardInfo>;
  boardLatestMeta: Record<string, BoardLatestMetaEntry | undefined>;
  showBoardUnread: boolean;
  hasFavoriteSeparators: boolean;
  canManageSeparators: boolean;
  separatorBusy: boolean;
  fontScale: BoardFontScaleConfig;
  boardActionSwipe: ReturnType<typeof useSheetSwipeDismiss>;
  hasBoardUnread: (board: string, latest: BoardLatestArticleRef) => boolean;
  markBoardReadUpTo: (board: string, articleId: string) => void;
  moveFavoriteToTop: (board: string) => void;
  setBatchReorderMode: (enabled: boolean) => void;
  addFavoriteSeparator: (anchorBoard: string | null, position: 'before' | 'after') => void | Promise<unknown>;
  toggleFavorite: (board: string) => void;
  closeActionSheet: () => void;
}

export function BoardActionSheet({
  actionSheetBoard,
  favorites,
  reorderableFavorites,
  favoriteTree,
  hotMap,
  boardLatestMeta,
  showBoardUnread,
  hasFavoriteSeparators,
  canManageSeparators,
  separatorBusy,
  fontScale,
  boardActionSwipe,
  hasBoardUnread,
  markBoardReadUpTo,
  moveFavoriteToTop,
  setBatchReorderMode,
  addFavoriteSeparator,
  toggleFavorite,
  closeActionSheet,
}: BoardActionSheetProps) {
        const targetLower = actionSheetBoard.toLowerCase();
        const reorderableIdx = reorderableFavorites.findIndex(
          (b) => b.toLowerCase() === targetLower,
        );
        const boardIdx = favorites.findIndex((b) => b.toLowerCase() === targetLower);
        if (favoriteTree ? reorderableIdx < 0 : boardIdx < 0) return null;
        const boardName =
          favoriteTree && reorderableIdx >= 0
            ? reorderableFavorites[reorderableIdx]
            : favorites[boardIdx];
        const info = hotMap.get(boardName.toLowerCase()) ?? getDirectoryBoard(boardName);
        const displayName = info?.name || boardName;
        const subtitle = info?.title || '自訂最愛看板';
        const showMoveToTop = favoriteTree ? reorderableIdx > 0 : boardIdx > 0;
        const showBatchReorder = reorderableFavorites.length > 1 || hasFavoriteSeparators;
        const actionBoardMeta = boardLatestMeta[boardName.toLowerCase()];
        const actionBoardLatest = actionBoardMeta?.latest ?? null;
        const showMarkAllRead = Boolean(
          showBoardUnread && actionBoardLatest && hasBoardUnread(boardName, actionBoardLatest),
        );

        return (
          <BottomSheet
            ariaLabel="看板快捷選單"
            testId="board-action-sheet"
            onClose={closeActionSheet}
            swipe={boardActionSwipe}
          >
              {/* Header */}
              <div
                {...boardActionSwipe.handleProps}
                className="no-touch-callout flex shrink-0 cursor-grab select-none items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 active:cursor-grabbing"
              >
                <div className="no-touch-callout min-w-0 flex-1 select-none">
                  <div className="flex min-w-0 items-center gap-2">
                    <h2
                      className={`no-touch-callout min-w-0 truncate select-none font-bold text-[var(--text-primary)] ${fontScale.boardName}`}
                    >
                      {displayName}
                    </h2>
                    {info?.className && (
                      <span
                        className={`shrink-0 whitespace-nowrap rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[var(--text-muted)] ${fontScale.badge}`}
                      >
                        {info.className}
                      </span>
                    )}
                  </div>
                  <p
                    className={`no-touch-callout mt-0.5 truncate select-none text-[var(--text-secondary)] ${fontScale.subtitle}`}
                  >
                    {subtitle}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={closeActionSheet}
                  aria-label="關閉看板選單"
                  className="no-touch-callout flex h-9 w-9 shrink-0 select-none items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Actions */}
              <div
                ref={boardActionSwipe.scrollRef}
                className="no-touch-callout mt-1.5 flex-1 select-none space-y-0.5 overflow-y-auto overscroll-contain pb-2 sm:pb-0"
              >
                {showMarkAllRead && actionBoardLatest && (
                  <button
                    type="button"
                    data-testid="fav-action-mark-all-read"
                    onClick={() => {
                      markBoardReadUpTo(boardName, actionBoardLatest.id);
                      closeActionSheet();
                    }}
                    className="no-touch-callout flex min-h-[2.375rem] w-full select-none items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
                  >
                    <CheckCheck className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                    標記此板全部已讀
                  </button>
                )}

                {showMoveToTop && (
                  <button
                    type="button"
                    onClick={() => {
                      moveFavoriteToTop(boardName);
                      closeActionSheet();
                    }}
                    className="no-touch-callout flex min-h-[2.375rem] w-full select-none items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
                  >
                    <ArrowUpToLine className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                    移至最愛頂端
                  </button>
                )}

                {showBatchReorder && (
                  <button
                    type="button"
                    onClick={() => {
                      closeActionSheet();
                      setBatchReorderMode(true);
                    }}
                    className="no-touch-callout flex min-h-[2.375rem] w-full select-none items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
                  >
                    <GripVertical className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                    批次拖曳排序
                  </button>
                )}

                {canManageSeparators && (
                  <div className="no-touch-callout flex min-h-[2.375rem] select-none items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-sm font-medium text-[var(--text-primary)]">
                    <span className="flex min-w-0 items-center gap-3">
                      <SeparatorHorizontal className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                      <span className="truncate">新增分隔線</span>
                    </span>
                    <div className="inline-flex shrink-0 items-center rounded-lg bg-[var(--bg-segment-track)] p-0.5 ring-1 ring-[var(--border-subtle)]/80">
                      <button
                        type="button"
                        disabled={separatorBusy}
                        data-testid="fav-action-add-sep-before"
                        onClick={() => {
                          closeActionSheet();
                          void addFavoriteSeparator(boardName, 'before');
                        }}
                        className="inline-flex min-h-[1.875rem] items-center rounded-md px-2.5 py-1 text-xs font-semibold text-[var(--text-primary)] transition hover:bg-[var(--bg-segment-active)] active:scale-95 active:bg-[var(--bg-segment-active)] disabled:opacity-50"
                      >
                        在上方
                      </button>
                      <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-[var(--border-subtle)]" />
                      <button
                        type="button"
                        disabled={separatorBusy}
                        data-testid="fav-action-add-sep-after"
                        onClick={() => {
                          closeActionSheet();
                          void addFavoriteSeparator(boardName, 'after');
                        }}
                        className="inline-flex min-h-[1.875rem] items-center rounded-md px-2.5 py-1 text-xs font-semibold text-[var(--text-primary)] transition hover:bg-[var(--bg-segment-active)] active:scale-95 active:bg-[var(--bg-segment-active)] disabled:opacity-50"
                      >
                        在下方
                      </button>
                    </div>
                  </div>
                )}

                <div
                  className={
                    showMarkAllRead || showMoveToTop || showBatchReorder || canManageSeparators
                      ? 'mt-1.5 border-t border-[var(--border-subtle)] pt-1.5'
                      : ''
                  }
                >
                  <button
                    type="button"
                    onClick={() => {
                      toggleFavorite(boardName);
                      closeActionSheet();
                    }}
                    className="no-touch-callout flex min-h-[2.375rem] w-full select-none items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-semibold text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10"
                  >
                    <Trash2 className="h-4 w-4 shrink-0" />
                    移出我的最愛
                  </button>
                </div>
              </div>
          </BottomSheet>
        );
}

export interface FavoriteSeparatorActionSheetProps {
  actionSheetSeparator: number;
  separatorBusy: boolean;
  fontScale: BoardFontScaleConfig;
  separatorActionSwipe: ReturnType<typeof useSheetSwipeDismiss>;
  removeFavoriteSeparator: (ordinal: number) => void | Promise<unknown>;
  closeSeparatorSheet: () => void;
}

export function FavoriteSeparatorActionSheet({
  actionSheetSeparator,
  separatorBusy,
  fontScale,
  separatorActionSwipe,
  removeFavoriteSeparator,
  closeSeparatorSheet,
}: FavoriteSeparatorActionSheetProps) {
  return (
        <BottomSheet
          ariaLabel="分隔線選單"
          testId="favorite-separator-action-sheet"
          onClose={closeSeparatorSheet}
          swipe={separatorActionSwipe}
        >
            <div
              {...separatorActionSwipe.handleProps}
              className="no-touch-callout flex shrink-0 cursor-grab items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 active:cursor-grabbing"
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <SeparatorHorizontal className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <h2 className={`truncate font-bold text-[var(--text-primary)] ${fontScale.boardName}`}>
                    分隔線
                  </h2>
                  <p className={`truncate text-[var(--text-muted)] ${fontScale.subtitle}`}>
                    會同步至 PTT 我的最愛
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeSeparatorSheet}
                aria-label="關閉分隔線選單"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div ref={separatorActionSwipe.scrollRef} className="mt-2.5 pb-3 sm:pb-0">
              <button
                type="button"
                disabled={separatorBusy}
                data-testid="fav-separator-sheet-remove"
                onClick={() => {
                  const ordinal = actionSheetSeparator;
                  closeSeparatorSheet();
                  void removeFavoriteSeparator(ordinal);
                }}
                className="no-touch-callout flex min-h-[2.375rem] w-full select-none items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-semibold text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10 disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4 shrink-0" />
                移除分隔線
              </button>
            </div>
        </BottomSheet>
  );
}

export interface SavedArticleActionSheetProps {
  kind: 'bookmarks' | 'history';
  board: string;
  title: string;
  author: string;
  metaRight: string;
  fontScale: Pick<BoardFontScaleConfig, 'boardName' | 'subtitle'>;
  swipe: ReturnType<typeof useSheetSwipeDismiss>;
  onOpenBoard: () => void;
  onEnterMultiSelect: () => void;
  onRemove: () => void;
  onClose: () => void;
}

export function SavedArticleActionSheet({
  kind,
  board,
  title,
  author,
  metaRight,
  fontScale,
  swipe,
  onOpenBoard,
  onEnterMultiSelect,
  onRemove,
  onClose,
}: SavedArticleActionSheetProps) {
  const isBookmark = kind === 'bookmarks';

  return (
    <BottomSheet
      ariaLabel={isBookmark ? '收藏文章選單' : '瀏覽紀錄選單'}
      testId="saved-article-action-sheet"
      onClose={onClose}
      swipe={swipe}
    >
      <div
        {...swipe.handleProps}
        className="no-touch-callout flex shrink-0 cursor-grab select-none items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 active:cursor-grabbing"
      >
        <div className="no-touch-callout min-w-0 flex-1 select-none">
          <h2
            className={`no-touch-callout line-clamp-2 select-none font-bold leading-snug text-[var(--text-primary)] ${fontScale.boardName}`}
          >
            {title}
          </h2>
          <p
            className={`no-touch-callout mt-1 truncate select-none text-[var(--text-muted)] ${fontScale.subtitle}`}
          >
            <span className="font-semibold text-[var(--accent-strong)]">{board}</span>
            {' · '}
            {author || '-'}
            {metaRight ? ` · ${metaRight}` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="關閉文章選單"
          className="no-touch-callout flex h-9 w-9 shrink-0 select-none items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div
        ref={swipe.scrollRef}
        className="no-touch-callout mt-1.5 flex-1 select-none space-y-0.5 overflow-y-auto overscroll-contain pb-2 sm:pb-0"
      >
        <button
          type="button"
          data-testid="saved-article-action-open-board"
          onClick={() => {
            onClose();
            onOpenBoard();
          }}
          className="no-touch-callout flex min-h-[2.375rem] w-full select-none items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
        >
          <ArrowUpRight className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
          前往 {board} 看板
        </button>

        <button
          type="button"
          data-testid="saved-article-action-multi-select"
          onClick={() => {
            onClose();
            onEnterMultiSelect();
          }}
          className="no-touch-callout flex min-h-[2.375rem] w-full select-none items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
        >
          <CheckSquare className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
          多選刪除
        </button>

        <div className="mt-1.5 border-t border-[var(--border-subtle)] pt-1.5">
          <button
            type="button"
            data-testid="saved-article-action-remove"
            onClick={() => {
              onRemove();
              onClose();
            }}
            className="no-touch-callout flex min-h-[2.375rem] w-full select-none items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-semibold text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10"
          >
            <Trash2 className="h-4 w-4 shrink-0" />
            {isBookmark ? '移除收藏' : '移除此筆紀錄'}
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}

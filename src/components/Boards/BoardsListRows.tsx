import React, { useCallback } from 'react';
import { Star } from 'lucide-react';
import type { BoardInfo } from '../../../shared/types';
import { formatRelativeAge } from '../../../shared/hotRank';
import { useLongPress } from '../../hooks/useLongPress';
import { formatPttArticleDateOnly } from '../../lib/formatArticleMeta';
import { triggerIconPop } from '../../lib/motion';
import { makeArticleKey } from '../../store/appStorePersistence';
import type { BookmarkedArticle, ReadingHistoryEntry } from '../../store/useAppStore';
import { SelectionCheckbox } from '../UI/SelectionCheckbox';
import { getHotnessColor, type BoardFontScaleConfig } from './boardsPanelUtils';

export interface BoardDirectoryRowProps {
  boardName: string;
  className?: string;
  title: string;
  nuser: number;
  nuserRaw: string;
  showNuserBadge?: boolean;
  dataAttr: 'hot' | 'cls' | 'search';
  active: boolean;
  fav: boolean;
  boardRowPadding: string;
  fontScale: Pick<BoardFontScaleConfig, 'boardName' | 'subtitle' | 'badge'>;
  getHotnessColorFn?: (nuser: number, raw: string) => string;
  onSelectBoard: (board: string) => void;
  onToggleFavorite: (board: string) => void;
  onOpenActions?: (board: string, source: SavedArticleActionSource) => void;
  onLongPressTouchEnd?: () => void;
  isGhostClickSuppressed?: () => boolean;
}

/**
 * Shared compact two-line board row used by Hot Boards, Category Directory, and Search Results.
 * Places the category tag, online count pill, and favorite star on the header line so the board
 * subtitle spans the full row width without being squeezed by right-hand controls or a rank column.
 */
export const BoardDirectoryRow = React.memo(function BoardDirectoryRow({
  boardName,
  className,
  title,
  nuser,
  nuserRaw,
  showNuserBadge = Boolean(nuserRaw),
  dataAttr,
  active,
  fav,
  boardRowPadding,
  fontScale,
  getHotnessColorFn = getHotnessColor,
  onSelectBoard,
  onToggleFavorite,
  onOpenActions,
  onLongPressTouchEnd,
  isGhostClickSuppressed,
}: BoardDirectoryRowProps) {
  const dataProps =
    dataAttr === 'hot'
      ? { 'data-hot-board': boardName }
      : dataAttr === 'cls'
        ? { 'data-cls-board': boardName }
        : { 'data-search-board': boardName };
  const displayNuser = nuserRaw || '-';
  const handleOpenActions = useCallback(
    (source: SavedArticleActionSource) => {
      onOpenActions?.(boardName, source);
    },
    [onOpenActions, boardName],
  );
  const { consumeSuppressedClick, ...longPressDomProps } = useLongPress({
    disabled: !onOpenActions,
    resetSuppressOnTouchStart: true,
    handleTouchContextMenu: false,
    isExternalGhostClickSuppressed: isGhostClickSuppressed,
    touchSkipSelector: '[data-no-long-press]',
    contextMenuSkipSelector: '[data-no-long-press]',
    onOpen: handleOpenActions,
    onLongPressTouchEnd,
  });
  const handleActivate = useCallback(
    (e?: React.MouseEvent) => {
      if (consumeSuppressedClick() || isGhostClickSuppressed?.()) {
        e?.preventDefault();
        return;
      }
      onSelectBoard(boardName);
    },
    [consumeSuppressedClick, isGhostClickSuppressed, onSelectBoard, boardName],
  );

  return (
    <div
      {...dataProps}
      {...longPressDomProps}
      onClick={handleActivate}
      className={`group no-touch-callout flex cursor-pointer select-none flex-col justify-center rounded-xl px-2 transition ${boardRowPadding} ${
        active
          ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
          : 'active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]'
      }`}
    >
      <div className="flex min-w-0 items-center gap-0 md:gap-0.5">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleActivate(e);
          }}
          className="no-touch-callout flex min-w-0 flex-1 select-none items-center gap-1.5 text-left"
        >
          <span
            className={`min-w-0 truncate font-semibold ${fontScale.boardName} ${
              active ? 'text-[var(--accent-strong)]' : 'text-[var(--text-primary)]'
            }`}
          >
            {boardName}
          </span>
          {className && (
            <span
              className={`shrink-0 whitespace-nowrap rounded bg-[var(--bg-elevated)] px-1.5 py-[0.0625rem] text-[var(--text-muted)] ${fontScale.badge}`}
            >
              {className}
            </span>
          )}
          {showNuserBadge && (
            <span
              className={`font-mono-num ml-auto shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 font-semibold ${fontScale.badge} ${getHotnessColorFn(
                nuser,
                nuserRaw,
              )}`}
            >
              {displayNuser}
            </span>
          )}
        </button>

        <button
          type="button"
          data-no-long-press="true"
          onClick={(e) => {
            e.stopPropagation();
            if (consumeSuppressedClick() || isGhostClickSuppressed?.()) {
              e.preventDefault();
              return;
            }
            if (!fav) triggerIconPop(e.currentTarget);
            onToggleFavorite(boardName);
          }}
          title={fav ? '取消最愛' : '加入最愛'}
          aria-label={fav ? `取消最愛 ${boardName}` : `加入最愛 ${boardName}`}
          className={`-my-1 -mr-2 flex h-8 w-9 shrink-0 items-center justify-center rounded-lg transition active:scale-95 md:-mr-1.5 md:h-7 md:w-8 ${
            fav
              ? 'text-amber-400 hover:bg-amber-500/10'
              : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Star className={`h-4 w-4 ${fav ? 'fill-current' : ''}`} />
        </button>
      </div>
      <p
        className={`mt-0.5 min-w-0 truncate text-[var(--text-secondary)] ${fontScale.subtitle}`}
      >
        {title}
      </p>
    </div>
  );
});

export interface HotBoardRowProps {
  board: BoardInfo;
  active: boolean;
  fav: boolean;
  boardRowPadding: string;
  fontScale: BoardFontScaleConfig;
  onSelectBoard: (board: string) => void;
  onToggleFavorite: (board: string) => void;
  onOpenActions?: (board: string, source: SavedArticleActionSource) => void;
  onLongPressTouchEnd?: () => void;
  isGhostClickSuppressed?: () => boolean;
}

export const HotBoardRow = React.memo(function HotBoardRow({
  board,
  active,
  fav,
  boardRowPadding,
  fontScale,
  onSelectBoard,
  onToggleFavorite,
  onOpenActions,
  onLongPressTouchEnd,
  isGhostClickSuppressed,
}: HotBoardRowProps) {
  return (
    <BoardDirectoryRow
      boardName={board.name}
      className={board.className}
      title={board.title}
      nuser={board.nuser}
      nuserRaw={board.nuserRaw}
      showNuserBadge
      dataAttr="hot"
      active={active}
      fav={fav}
      boardRowPadding={boardRowPadding}
      fontScale={fontScale}
      onSelectBoard={onSelectBoard}
      onToggleFavorite={onToggleFavorite}
      onOpenActions={onOpenActions}
      onLongPressTouchEnd={onLongPressTouchEnd}
      isGhostClickSuppressed={isGhostClickSuppressed}
    />
  );
});

export type SavedArticleActionSource = 'touch' | 'contextmenu';

interface SavedArticleRowInteractionProps {
  boardItemPadding: string;
  fontScale: BoardFontScaleConfig;
  selectionMode: boolean;
  selected: boolean;
  onSelectBookmark: (board: string, id: string) => void;
  onToggleSelect: (key: string) => void;
  onOpenActions: (key: string, source: SavedArticleActionSource) => void;
  onLongPressTouchEnd: () => void;
  isGhostClickSuppressed: () => boolean;
}

interface SavedArticleItemRowProps extends SavedArticleRowInteractionProps {
  itemKey: string;
  dataAttr: 'bookmark' | 'history';
  board: string;
  id: string;
  title: string;
  author: string;
  metaRight: string;
}

/**
 * Shared full-width row for Bookmarks and Reading History matching `BoardDirectoryRow` padding
 * (`px-2`) and `MailListRow` multi-select styling, with long-press / right-click actions and a
 * smoothly animated selection checkbox instead of inline per-row delete buttons.
 */
const SavedArticleItemRow = React.memo(function SavedArticleItemRow({
  itemKey,
  dataAttr,
  board,
  id,
  title,
  author,
  metaRight,
  boardItemPadding,
  fontScale,
  selectionMode,
  selected,
  onSelectBookmark,
  onToggleSelect,
  onOpenActions,
  onLongPressTouchEnd,
  isGhostClickSuppressed,
}: SavedArticleItemRowProps) {
  const longPress = useLongPress({
    touchDisabled: selectionMode,
    resetSuppressOnTouchStart: true,
    handleTouchContextMenu: false,
    isExternalGhostClickSuppressed: isGhostClickSuppressed,
    onOpen: (source) => {
      if (selectionMode) {
        onToggleSelect(itemKey);
      } else {
        onOpenActions(itemKey, source);
      }
    },
    onLongPressTouchEnd,
  });

  const handleActivate = useCallback(
    (e?: React.MouseEvent) => {
      if (longPress.consumeSuppressedClick() || isGhostClickSuppressed()) {
        e?.preventDefault();
        return;
      }
      if (selectionMode) {
        onToggleSelect(itemKey);
      } else {
        onSelectBookmark(board, id);
      }
    },
    [
      longPress.consumeSuppressedClick,
      isGhostClickSuppressed,
      selectionMode,
      onToggleSelect,
      itemKey,
      onSelectBookmark,
      board,
      id,
    ],
  );

  const dataProps =
    dataAttr === 'bookmark'
      ? { 'data-bookmark-item': `${board}:${id}` }
      : { 'data-history-item': `${board}:${id}` };

  return (
    <div
      {...dataProps}
      data-selected={selectionMode && selected ? 'true' : undefined}
      onTouchStart={longPress.onTouchStart}
      onTouchMove={longPress.onTouchMove}
      onTouchEnd={longPress.onTouchEnd}
      onTouchCancel={longPress.onTouchCancel}
      onClickCapture={longPress.onClickCapture}
      onContextMenu={longPress.onContextMenu}
      onClick={handleActivate}
      className={`no-touch-callout flex cursor-pointer select-none items-center rounded-xl px-2 transition-[background-color,opacity] active:bg-[var(--bg-active)] ${boardItemPadding} ${
        selectionMode && selected
          ? 'bg-[var(--accent-soft)]/55 hover:bg-[var(--accent-soft)]/70'
          : 'hover:bg-[var(--bg-hover)]'
      }`}
    >
      <SelectionCheckbox visible={selectionMode} checked={selected} />
      <button
        type="button"
        aria-pressed={selectionMode ? selected : undefined}
        onClick={(e) => {
          e.stopPropagation();
          handleActivate(e);
        }}
        className="no-touch-callout min-w-0 flex-1 select-none text-left"
      >
        <div
          className={`flex min-w-0 items-center gap-1.5 text-[var(--accent-strong)] ${fontScale.subtitle}`}
        >
          <span className="shrink-0 font-semibold">{board}</span>
          <span className="min-w-0 truncate text-[var(--text-muted)]">· {author || '-'}</span>
          {metaRight && (
            <span className="font-mono-num ml-auto shrink-0 whitespace-nowrap text-[var(--text-muted)]">
              {metaRight}
            </span>
          )}
        </div>
        <p
          className={`mt-0.5 line-clamp-2 font-medium text-[var(--text-primary)] ${fontScale.boardName}`}
        >
          {title}
        </p>
      </button>
    </div>
  );
});

export interface BookmarkItemRowProps extends SavedArticleRowInteractionProps {
  bookmark: BookmarkedArticle;
}

export const BookmarkItemRow = React.memo(function BookmarkItemRow({
  bookmark: bm,
  ...rest
}: BookmarkItemRowProps) {
  return (
    <SavedArticleItemRow
      {...rest}
      itemKey={makeArticleKey(bm.board, bm.id)}
      dataAttr="bookmark"
      board={bm.board}
      id={bm.id}
      title={bm.title}
      author={bm.author}
      metaRight={formatPttArticleDateOnly(bm.date)}
    />
  );
});

export interface HistoryItemRowProps extends SavedArticleRowInteractionProps {
  item: ReadingHistoryEntry;
}

export const HistoryItemRow = React.memo(function HistoryItemRow({
  item,
  ...rest
}: HistoryItemRowProps) {
  return (
    <SavedArticleItemRow
      {...rest}
      itemKey={makeArticleKey(item.board, item.id)}
      dataAttr="history"
      board={item.board}
      id={item.id}
      title={item.title}
      author={item.author}
      metaRight={formatRelativeAge(Math.floor(item.visitedAt / 1000))}
    />
  );
});

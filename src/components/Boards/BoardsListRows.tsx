import React from 'react';
import { Star, Trash2 } from 'lucide-react';
import type { BoardInfo } from '../../../shared/types';
import { formatRelativeAge } from '../../../shared/hotRank';
import { triggerIconPop } from '../../lib/motion';
import type { BookmarkedArticle, ReadingHistoryEntry } from '../../store/useAppStore';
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
  isUltraDensity: boolean;
  boardRowPadding: string;
  fontScale: Pick<BoardFontScaleConfig, 'boardName' | 'subtitle' | 'badge'>;
  getHotnessColorFn?: (nuser: number, raw: string) => string;
  onSelectBoard: (board: string) => void;
  onToggleFavorite: (board: string) => void;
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
  isUltraDensity,
  boardRowPadding,
  fontScale,
  getHotnessColorFn = getHotnessColor,
  onSelectBoard,
  onToggleFavorite,
}: BoardDirectoryRowProps) {
  const dataProps =
    dataAttr === 'hot'
      ? { 'data-hot-board': boardName }
      : dataAttr === 'cls'
        ? { 'data-cls-board': boardName }
        : { 'data-search-board': boardName };
  const displayNuser = nuserRaw || '-';

  return (
    <div
      {...dataProps}
      onClick={() => onSelectBoard(boardName)}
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
            onSelectBoard(boardName);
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
          onClick={(e) => {
            e.stopPropagation();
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
        className={`${isUltraDensity ? 'mt-0' : 'mt-0.5'} min-w-0 truncate text-[var(--text-secondary)] ${fontScale.subtitle}`}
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
  isUltraDensity: boolean;
  boardRowPadding: string;
  fontScale: BoardFontScaleConfig;
  onSelectBoard: (board: string) => void;
  onToggleFavorite: (board: string) => void;
}

export const HotBoardRow = React.memo(function HotBoardRow({
  board,
  active,
  fav,
  isUltraDensity,
  boardRowPadding,
  fontScale,
  onSelectBoard,
  onToggleFavorite,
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
      isUltraDensity={isUltraDensity}
      boardRowPadding={boardRowPadding}
      fontScale={fontScale}
      onSelectBoard={onSelectBoard}
      onToggleFavorite={onToggleFavorite}
    />
  );
});

export interface BookmarkItemRowProps {
  bookmark: BookmarkedArticle;
  isUltraDensity: boolean;
  boardItemPadding: string;
  fontScale: BoardFontScaleConfig;
  onSelectBookmark: (board: string, id: string) => void;
  onToggleBookmark: (item: BookmarkedArticle) => void;
}

export const BookmarkItemRow = React.memo(function BookmarkItemRow({
  bookmark: bm,
  isUltraDensity,
  boardItemPadding,
  fontScale,
  onSelectBookmark,
  onToggleBookmark,
}: BookmarkItemRowProps) {
  return (
    <div
      data-bookmark-item={`${bm.board}:${bm.id}`}
      className={`no-touch-callout flex select-none items-start justify-between gap-2 rounded-xl px-3 transition hover:bg-[var(--bg-hover)] ${boardItemPadding}`}
    >
      <button
        type="button"
        onClick={() => onSelectBookmark(bm.board, bm.id)}
        className="no-touch-callout min-w-0 flex-1 select-none text-left"
      >
        <div
          className={`flex min-w-0 items-center gap-1.5 text-[var(--accent-strong)] ${fontScale.subtitle}`}
        >
          <span className="shrink-0 font-semibold">{bm.board}</span>
          <span className="truncate text-[var(--text-muted)]">· {bm.author}</span>
          <span className="shrink-0 text-[var(--text-muted)]">· {bm.date}</span>
        </div>
        <p
          className={`${isUltraDensity ? 'mt-0 truncate' : 'mt-0.5 line-clamp-2'} font-medium text-[var(--text-primary)] ${fontScale.boardName}`}
        >
          {bm.title}
        </p>
      </button>
      <button
        type="button"
        onClick={() => onToggleBookmark(bm)}
        title="移除收藏"
        aria-label="移除收藏"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition active:scale-95 hover:bg-rose-500/10 hover:text-rose-400 md:h-8 md:w-8"
      >
        <Trash2 className="h-4 w-4" />
      </button>
    </div>
  );
});

export interface HistoryItemRowProps {
  item: ReadingHistoryEntry;
  isUltraDensity: boolean;
  boardItemPadding: string;
  fontScale: BoardFontScaleConfig;
  onSelectBookmark: (board: string, id: string) => void;
  onRemoveHistoryItem: (board: string, id: string) => void;
}

export const HistoryItemRow = React.memo(function HistoryItemRow({
  item,
  isUltraDensity,
  boardItemPadding,
  fontScale,
  onSelectBookmark,
  onRemoveHistoryItem,
}: HistoryItemRowProps) {
  return (
    <div
      data-history-item={`${item.board}:${item.id}`}
      className={`no-touch-callout flex select-none items-start justify-between gap-2 rounded-xl px-3 transition hover:bg-[var(--bg-hover)] ${boardItemPadding}`}
    >
      <button
        type="button"
        onClick={() => onSelectBookmark(item.board, item.id)}
        className="no-touch-callout min-w-0 flex-1 select-none text-left"
      >
        <div
          className={`flex min-w-0 items-center gap-1.5 text-[var(--accent-strong)] ${fontScale.subtitle}`}
        >
          <span className="shrink-0 font-semibold">{item.board}</span>
          <span className="truncate text-[var(--text-muted)]">· {item.author}</span>
          <span className="font-mono-num shrink-0 text-[var(--text-muted)]">
            · {formatRelativeAge(Math.floor(item.visitedAt / 1000))}
          </span>
        </div>
        <p
          className={`${isUltraDensity ? 'mt-0 truncate' : 'mt-0.5 line-clamp-2'} font-medium text-[var(--text-primary)] ${fontScale.boardName}`}
        >
          {item.title}
        </p>
      </button>
      <button
        type="button"
        onClick={() => onRemoveHistoryItem(item.board, item.id)}
        title="移除此筆紀錄"
        aria-label="移除此筆紀錄"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition active:scale-95 hover:bg-rose-500/10 hover:text-rose-400 md:h-8 md:w-8"
      >
        <Trash2 className="h-4 w-4" />
      </button>
    </div>
  );
});

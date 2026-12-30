import React from 'react';
import { Star, Trash2 } from 'lucide-react';
import type { BoardInfo } from '../../../shared/types';
import { formatRelativeAge } from '../../../shared/hotRank';
import { triggerIconPop } from '../../lib/motion';
import type { BookmarkedArticle, ReadingHistoryEntry } from '../../store/useAppStore';
import { getHotnessColor, type BoardFontScaleConfig } from './boardsPanelUtils';

export interface HotBoardRowProps {
  board: BoardInfo;
  rank: number;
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
  rank,
  active,
  fav,
  isUltraDensity,
  boardRowPadding,
  fontScale,
  onSelectBoard,
  onToggleFavorite,
}: HotBoardRowProps) {
  return (
    <div
      data-hot-board={board.name}
      className={`group no-touch-callout flex select-none items-center justify-between gap-2 rounded-xl px-2.5 transition ${boardRowPadding} ${
        active
          ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
          : 'active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]'
      }`}
    >
      <button
        type="button"
        onClick={() => onSelectBoard(board.name)}
        className="no-touch-callout min-w-0 flex-1 select-none text-left"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={`font-mono-num shrink-0 text-right text-[var(--text-muted)] ${fontScale.rank}`}
          >
            {rank}
          </span>
          <span
            className={`min-w-0 flex-1 truncate font-semibold ${fontScale.boardName} ${
              active ? 'text-[var(--accent-strong)]' : 'text-[var(--text-primary)]'
            }`}
          >
            {board.name}
          </span>
        </div>
        <p
          className={`${isUltraDensity ? 'mt-0' : 'mt-0.5'} flex min-w-0 items-center gap-1.5 truncate text-[var(--text-secondary)] ${fontScale.hotSubtitleIndent} ${fontScale.subtitle}`}
        >
          {board.className && (
            <span
              className={`shrink-0 whitespace-nowrap rounded bg-[var(--bg-elevated)] px-1.5 py-[0.0625rem] text-[var(--text-muted)] ${fontScale.badge}`}
            >
              {board.className}
            </span>
          )}
          <span className="min-w-0 truncate">{board.title}</span>
        </p>
      </button>

      <div className="ml-1.5 flex shrink-0 items-center gap-1.5">
        <span
          className={`font-mono-num shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 font-semibold ${fontScale.badge} ${getHotnessColor(
            board.nuser,
            board.nuserRaw,
          )}`}
        >
          {board.nuserRaw || '-'}
        </span>
        <button
          type="button"
          onClick={(e) => {
            if (!fav) triggerIconPop(e.currentTarget);
            onToggleFavorite(board.name);
          }}
          title={fav ? '取消最愛' : '加入最愛'}
          aria-label={fav ? `取消最愛 ${board.name}` : `加入最愛 ${board.name}`}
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

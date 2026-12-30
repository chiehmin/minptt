import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AlertCircle,
  ArrowUpToLine,
  Bookmark,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  CornerDownRight,
  Flame,
  Folder,
  FolderOpen,
  FolderTree,
  GripVertical,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  SeparatorHorizontal,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BoardClassEntry,
  BoardInfo,
  BoardPageResponse,
  FavoriteBoardItem,
  FavoriteFolderItem,
  FavoriteTreeNode,
} from '../../../shared/types';
import { isValidBoardName, parseArticleJumpTarget } from '../../../shared/aid';
import { formatRelativeAge } from '../../../shared/hotRank';
import { PTT_ROOT_CLASS_ID } from '../../../shared/pttParserCore';
import { isAbortError } from '../../api/http';
import { fetchBoardClass, fetchBoardPage } from '../../api/pttApi';
import { getDirectoryBoard, searchAllBoards } from '../../data/pttBoardDirectory';
import { isDemoMode } from '../../lib/demoMode';
import { useBackHandler } from '../../lib/backButton';
import { triggerIconPop, tryVibrate } from '../../lib/motion';
import {
  useAppFavorites,
  useAppReadingState,
  useAppSettings,
  useAppStoreActions,
  useFavoriteSyncState,
  type BookmarkedArticle,
  type FontSizeScale,
  type ReadingHistoryEntry,
} from '../../store/useAppStore';
import { useBbsSessionSelector } from '../../hooks/useBbsSession';
import { resolveBbsAccountState } from '../../lib/bbsAccountState';
import { clearWindowSelection, useGhostClickGuard } from '../../hooks/useGhostClickGuard';
import { usePullToRefresh } from '../../hooks/useMobileGestures';
import { useHorizontalSwipe, useTabSlideAnimation } from '../../hooks/useHorizontalSwipe';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { PullToRefreshIndicator } from '../Layout/PullToRefreshIndicator';
import { BottomSheet } from '../UI/BottomSheet';
import { BoardClassBrowser, type BoardClassBreadcrumb } from './BoardClassBrowser';
import { BoardUnreadIndicator } from './BoardUnreadIndicator';
import {
  getBoardLatestMetaSnapshot,
  subscribeBoardLatestMeta,
} from '../../lib/boardPageCache';
import {
  BOARD_PREFETCH_INITIAL_VISIBLE_FALLBACK,
  BOARD_PREFETCH_START_DELAY_MS,
  prefetchBoardsUnread,
} from '../../lib/boardUnreadPrefetch';

export type BoardTab = 'favorites' | 'hot' | 'bookmarks' | 'history';

export interface BoardFontScaleConfig {
  /** Board name (Favorites / Hot / Search) and primary article title (Bookmarks / History) */
  boardName: string;
  /** Board description / subtitle and secondary metadata (Bookmarks / History) */
  subtitle: string;
  /** Online count badge (`nuserRaw`) and board category pill (`className`) */
  badge: string;
  /** Hot-board rank number column (`1`, `2`, ...) */
  rank: string;
  /** Board row vertical padding & min-height scaled to avoid clipping at larger sizes */
  rowPadding: string;
  /** Bookmark / history row vertical padding & min-height */
  itemPadding: string;
  /** Left indent aligning Hot tab subtitle under the board name */
  hotSubtitleIndent: string;
}

const SCALED_BOARD_FONT_CLASSES: BoardFontScaleConfig = {
  boardName: 'text-[length:calc(0.9375rem*var(--list-font-scale,1))] leading-snug',
  subtitle: 'text-[length:calc(0.8125rem*var(--list-font-scale,1))] leading-snug',
  badge: 'text-[length:calc(0.75rem*var(--list-font-scale,1))] leading-tight',
  rank: 'w-5 text-[length:calc(0.75rem*var(--list-font-scale,1))] leading-tight',
  rowPadding: 'py-2 min-h-[3.5rem]',
  itemPadding: 'py-2.5 min-h-[3.75rem]',
  hotSubtitleIndent: 'pl-6',
};

export const BOARD_FONT_SCALE_CLASSES: Record<FontSizeScale, BoardFontScaleConfig> = {
  sm: SCALED_BOARD_FONT_CLASSES,
  md: SCALED_BOARD_FONT_CLASSES,
  lg: SCALED_BOARD_FONT_CLASSES,
  xl: SCALED_BOARD_FONT_CLASSES,
};

export function getBoardFontScaleClasses(fontSize: FontSizeScale): BoardFontScaleConfig {
  return BOARD_FONT_SCALE_CLASSES[fontSize] ?? BOARD_FONT_SCALE_CLASSES.md;
}

export const FAV_LONG_PRESS_DELAY_MS = 320;
export const FAV_HOLD_CANCEL_MOVE_PX = 8;
export const FAV_DRAG_COMMIT_THRESHOLD_PX = 10;
export const FAV_AUTOSCROLL_EDGE_PX = 56;
const DEFAULT_FAV_ROW_STRIDE_PX = 56;
const DEFAULT_FAV_ROW_HEIGHT_PX = 54;

interface MeasuredRowSlot {
  top: number;
  localTop: number;
  height: number;
  midY: number;
}

interface ActiveDragVisualState {
  board: string;
  fromIndex: number;
  toIndex: number;
  translateY: number;
  draggedHeight: number;
  draggedStride: number;
  targetSlotTop: number;
  hasMovedForDrag: boolean;
}

interface ActiveDragSession {
  board: string;
  fromIndex: number;
  toIndex: number;
  fromBatchHandle: boolean;
  channel: 'touch' | 'pointer' | 'mouse';
  pointerId: number | null;
  touchId: number | null;
  startClientX: number;
  startClientY: number;
  lastClientY: number;
  startScrollTop: number;
  rows: MeasuredRowSlot[];
  draggedHeight: number;
  draggedStride: number;
  fromMidY: number;
  minDy: number;
  maxDy: number;
  maxAbsDragDy: number;
}

interface PendingHoldSession {
  board: string;
  index: number;
  channel: 'touch' | 'pointer' | 'mouse';
  pointerId: number | null;
  touchId: number | null;
  startClientX: number;
  startClientY: number;
  timer: ReturnType<typeof setTimeout>;
}

function getTouchPoint(
  e: TouchEvent,
  expectedId: number | null,
): { x: number; y: number } | null {
  const lists = [e.touches, e.changedTouches];
  for (const list of lists) {
    if (!list || list.length === 0) continue;
    if (expectedId !== null) {
      for (let i = 0; i < list.length; i++) {
        if (list[i].identifier === expectedId) {
          return { x: list[i].clientX, y: list[i].clientY };
        }
      }
    }
    return { x: list[0].clientX, y: list[0].clientY };
  }
  return null;
}

function measureFavoriteRows(
  favs: readonly string[],
  rowMap: Map<string, HTMLDivElement>,
  scrollEl: HTMLDivElement | null,
  listEl: HTMLDivElement | null,
): { rows: MeasuredRowSlot[]; stride: number } {
  const scrollTop = scrollEl?.scrollTop ?? 0;
  const scrollRectTop = scrollEl?.getBoundingClientRect().top ?? 0;
  const listRectTop = listEl?.getBoundingClientRect().top ?? scrollRectTop;

  const rawRects = favs.map((name) => {
    const el = rowMap.get(name.toLowerCase());
    return el ? el.getBoundingClientRect() : null;
  });

  const hasMeasuredLayout = rawRects.some((r) => r !== null && r.height > 0);
  if (!hasMeasuredLayout) {
    const rows: MeasuredRowSlot[] = favs.map((_, i) => {
      const localTop = i * DEFAULT_FAV_ROW_STRIDE_PX;
      return {
        top: localTop,
        localTop,
        height: DEFAULT_FAV_ROW_HEIGHT_PX,
        midY: localTop + DEFAULT_FAV_ROW_HEIGHT_PX / 2,
      };
    });
    return { rows, stride: DEFAULT_FAV_ROW_STRIDE_PX };
  }

  let measuredStride = 0;
  for (let i = 1; i < rawRects.length; i++) {
    const prev = rawRects[i - 1];
    const cur = rawRects[i];
    if (prev && cur && prev.height > 0 && cur.height > 0) {
      const diff = cur.top - prev.top;
      // Only treat as adjacent-row stride when no folder sits between prev and cur
      if (diff >= prev.height && diff <= prev.height + 12) {
        measuredStride = diff;
        break;
      }
    }
  }

  const firstMeasuredHeight = rawRects.find((r) => r !== null && r.height > 0)?.height ?? 0;
  const fallbackStride =
    measuredStride > 0
      ? measuredStride
      : firstMeasuredHeight > 0
        ? firstMeasuredHeight + 2
        : DEFAULT_FAV_ROW_STRIDE_PX;

  const rows: MeasuredRowSlot[] = rawRects.map((rect, i) => {
    if (rect && rect.height > 0) {
      const top = rect.top - scrollRectTop + scrollTop;
      const localTop = rect.top - listRectTop;
      return {
        top,
        localTop,
        height: rect.height,
        midY: top + rect.height / 2,
      };
    }
    const localTop = i * fallbackStride;
    return {
      top: localTop,
      localTop,
      height: DEFAULT_FAV_ROW_HEIGHT_PX,
      midY: localTop + DEFAULT_FAV_ROW_HEIGHT_PX / 2,
    };
  });

  const stride = fallbackStride;

  return { rows, stride };
}

function computeTargetIndex(
  rows: readonly MeasuredRowSlot[],
  fromIndex: number,
  fromMidY: number,
  contentDy: number,
): number {
  const currentMidY = fromMidY + contentDy;
  let target = fromIndex;
  if (contentDy > 0) {
    for (let i = fromIndex + 1; i < rows.length; i++) {
      if (currentMidY >= rows[i].midY) {
        target = i;
      } else {
        break;
      }
    }
  } else if (contentDy < 0) {
    for (let i = fromIndex - 1; i >= 0; i--) {
      if (currentMidY <= rows[i].midY) {
        target = i;
      } else {
        break;
      }
    }
  }
  return target;
}

function computeTargetSlotTop(
  rows: readonly MeasuredRowSlot[],
  fromIndex: number,
  toIndex: number,
  draggedHeight: number,
): number {
  const target = rows[toIndex];
  if (!target) return 0;
  if (toIndex > fromIndex) {
    return target.localTop + target.height - draggedHeight;
  }
  return target.localTop;
}

const BOARD_TABS: readonly BoardTab[] = ['favorites', 'hot', 'bookmarks', 'history'];

type LiveBoardProbe =
  | { status: 'checking'; query: string }
  | { status: 'found'; query: string; board: string; subtitle: string; className?: string }
  | { status: 'not_found'; query: string }
  | { status: 'error'; query: string };

const LIVE_PROBE_DEBOUNCE_MS = 350;

function extractCanonicalBoardName(res: BoardPageResponse, fallback: string): string {
  const items = [...res.articles, ...res.pinnedArticles];
  for (const item of items) {
    if (!item.url) continue;
    const match = /\/bbs\/([A-Za-z0-9_.-]{1,32})\//i.exec(item.url);
    if (match?.[1]) return match[1];
  }
  return res.board || fallback;
}

function extractLiveBoardSubtitle(res: BoardPageResponse, canonicalBoard: string): {
  subtitle: string;
  className?: string;
} {
  const dirInfo = getDirectoryBoard(canonicalBoard);
  if (dirInfo?.title) {
    return { subtitle: dirInfo.title, className: dirInfo.className || undefined };
  }
  if (res.requiresOver18) {
    return { subtitle: 'PTT 全站驗證看板（18+ 分級看板）' };
  }
  const latest =
    res.articles.find((a) => !a.isDeleted && a.title) ??
    res.pinnedArticles.find((a) => !a.isDeleted && a.title);
  if (latest) {
    return { subtitle: `最新：${latest.cleanTitle || latest.title}` };
  }
  return { subtitle: 'PTT 全站驗證看板' };
}

interface BoardsPanelProps {
  hotBoards: BoardInfo[];
  loadingHot: boolean;
  hotError: string | null;
  syncingFavorites?: boolean;
  selectedBoard: string;
  isVisible?: boolean;
  /** True while revealed underneath a sliding board pane during interactive swipe-back. */
  isPeeking?: boolean;
  /** True when rendered in side-by-side 2-pane mode (incl. iPhone Duo Regular-width upright 669×951). */
  isTwoPane?: boolean;
  activeTab?: BoardTab;
  onTabChange?: (tab: BoardTab) => void;
  /** Optional parent-owned ref storing each tab's last scrollTop across unmounts (e.g. 2-pane drill or tab switches). */
  scrollTopByTabRef?: React.MutableRefObject<Partial<Record<BoardTab, number>>>;
  onSelectBoard: (board: string) => void;
  onSelectBookmark: (board: string, articleId: string) => void;
  onRefreshHot: () => void | Promise<void>;
  onRefreshFavorites?: (opts?: { force?: boolean }) => void | Promise<void>;
}

function countFavoriteFolderBoards(folder: FavoriteFolderItem): number {
  let count = 0;
  for (const item of folder.items) {
    if (item.kind === 'board') {
      count += 1;
    } else if (item.kind === 'folder') {
      count += countFavoriteFolderBoards(item);
    }
  }
  return count;
}

function collectActiveFavoriteBoards(
  tree: readonly FavoriteTreeNode[] | null,
  flatFavorites: readonly string[],
  expandedFolders: Readonly<Record<string, boolean>>,
): string[] {
  if (!tree) return [...flatFavorites];
  const out: string[] = [];
  const walk = (nodes: readonly FavoriteTreeNode[], parentKey: string | null) => {
    const titleOrdinals = new Map<string, number>();
    for (const node of nodes) {
      if (node.kind === 'board') {
        out.push(node.board);
      } else if (node.kind === 'folder') {
        const ord = titleOrdinals.get(node.title) ?? 0;
        titleOrdinals.set(node.title, ord + 1);
        const key = parentKey ? `${parentKey}/${node.title}#${ord}` : `${node.title}#${ord}`;
        if (expandedFolders[key]) {
          walk(node.items, key);
        }
      }
    }
  };
  walk(tree, null);
  return out;
}

function folderHasUnreadBoard(
  folder: FavoriteFolderItem,
  checkUnread: (board: string) => boolean,
): boolean {
  for (const item of folder.items) {
    if (item.kind === 'board') {
      if (checkUnread(item.board)) return true;
    } else if (item.kind === 'folder') {
      if (folderHasUnreadBoard(item, checkUnread)) return true;
    }
  }
  return false;
}

function getHotnessColor(nuser: number, raw: string): string {
  if (raw === '爆' || nuser >= 5000) return 'text-fuchsia-400 bg-fuchsia-500/15';
  if (nuser >= 1000) return 'text-rose-400 bg-rose-500/15';
  if (nuser >= 300 || raw === 'HOT') return 'text-amber-400 bg-amber-500/15';
  return 'text-[var(--text-secondary)] bg-[var(--bg-elevated)]';
}

interface HotBoardRowProps {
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

const HotBoardRow = React.memo(function HotBoardRow({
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

interface BookmarkItemRowProps {
  bookmark: BookmarkedArticle;
  isUltraDensity: boolean;
  boardItemPadding: string;
  fontScale: BoardFontScaleConfig;
  onSelectBookmark: (board: string, id: string) => void;
  onToggleBookmark: (item: BookmarkedArticle) => void;
}

const BookmarkItemRow = React.memo(function BookmarkItemRow({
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

interface HistoryItemRowProps {
  item: ReadingHistoryEntry;
  isUltraDensity: boolean;
  boardItemPadding: string;
  fontScale: BoardFontScaleConfig;
  onSelectBookmark: (board: string, id: string) => void;
  onRemoveHistoryItem: (board: string, id: string) => void;
}

const HistoryItemRow = React.memo(function HistoryItemRow({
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

export const BoardsPanel = React.memo(function BoardsPanel({
  hotBoards,
  loadingHot,
  hotError,
  syncingFavorites = false,
  selectedBoard,
  isVisible = true,
  isPeeking = false,
  isTwoPane,
  activeTab: controlledTab,
  onTabChange,
  scrollTopByTabRef,
  onSelectBoard,
  onSelectBookmark,
  onRefreshHot,
  onRefreshFavorites,
}: BoardsPanelProps) {
  const [internalTab, setInternalTab] = useState<BoardTab>('favorites');
  const tab = controlledTab ?? internalTab;
  const setTab = useCallback(
    (next: BoardTab) => {
      setInternalTab(next);
      onTabChange?.(next);
    },
    [onTabChange],
  );
  const tabIndex = Math.max(0, BOARD_TABS.indexOf(tab));

  const [filter, setFilter] = useState('');
  const [hotSubMode, setHotSubMode] = useState<'ranking' | 'cls'>('ranking');
  const [clsPath, setClsPath] = useState<BoardClassBreadcrumb[]>([
    { classId: PTT_ROOT_CLASS_ID, label: '全站分類' },
  ]);
  const [clsEntriesById, setClsEntriesById] = useState<Record<number, BoardClassEntry[]>>({});
  const [clsLoading, setClsLoading] = useState(false);
  const [clsError, setClsError] = useState<string | null>(null);
  const clsAbortRef = useRef<AbortController | null>(null);
  const clsFetchSeqRef = useRef(0);
  const clsScrollByIdRef = useRef<Record<number, number>>({});
  const [batchReorderMode, setBatchReorderMode] = useState(false);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [actionSheetBoard, setActionSheetBoard] = useState<string | null>(null);
  const [actionSheetSeparator, setActionSheetSeparator] = useState<number | null>(null);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [dragState, setDragState] = useState<ActiveDragVisualState | null>(null);
  const [ptrRefreshing, setPtrRefreshing] = useState(false);
  const [listScrollEl, setListScrollEl] = useState<HTMLDivElement | null>(null);
  const listScrollElRef = useRef<HTMLDivElement | null>(null);
  listScrollElRef.current = listScrollEl;
  const favListRef = useRef<HTMLDivElement | null>(null);
  const favRowElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const pendingHoldRef = useRef<PendingHoldSession | null>(null);
  const separatorHoldTimerRef = useRef<{
    timer: ReturnType<typeof setTimeout>;
    x: number;
    y: number;
  } | null>(null);
  const activeDragRef = useRef<ActiveDragSession | null>(null);
  const windowListenersCleanupRef = useRef<(() => void) | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);
  const lastTouchTimeRef = useRef(0);
  const lastPointerDownAtRef = useRef(0);
  const [liveProbe, setLiveProbe] = useState<LiveBoardProbe | null>(null);
  const liveProbeCacheRef = useRef<Map<string, LiveBoardProbe>>(new Map());
  const probeSeqRef = useRef(0);

  const trimmed = filter.trim();
  const lower = trimmed.toLowerCase();
  const activeLiveProbe =
    liveProbe && liveProbe.query.toLowerCase() === lower ? liveProbe : null;

  const settings = useAppSettings();
  const {
    favorites,
    favoriteTree,
    pttFavoritesOwner,
    isPttFavorites,
    isFavorite,
  } = useAppFavorites();
  const { bookmarks, history, hasBoardUnread } = useAppReadingState();
  const {
    toggleFavorite,
    reorderFavorite,
    moveFavoriteToTop,
    addFavoriteSeparator,
    removeFavoriteSeparator,
    toggleBookmark,
    removeHistoryItem,
    clearHistory,
    markBoardReadUpTo,
  } = useAppStoreActions();
  const boardLatestMeta = useSyncExternalStore(
    subscribeBoardLatestMeta,
    getBoardLatestMetaSnapshot,
  );
  const showBoardUnread = settings.showBoardUnreadIndicator;
  const isBoardUnread = useCallback(
    (boardName: string): boolean => {
      if (!showBoardUnread) return false;
      const meta = boardLatestMeta[boardName.trim().toLowerCase()];
      if (!meta?.latest) return false;
      return hasBoardUnread(boardName, meta.latest);
    },
    [showBoardUnread, boardLatestMeta, hasBoardUnread],
  );
  const visibleFavBoardsRef = useRef<Set<string>>(new Set());
  const [visibleFavRevision, setVisibleFavRevision] = useState(0);
  const [docVisible, setDocVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden',
  );
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisChange = () => {
      setDocVisible(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => document.removeEventListener('visibilitychange', onVisChange);
  }, []);
  const hasFavoriteFolders = Boolean(favoriteTree?.some((node) => node.kind === 'folder'));
  const favoriteSeparatorCount = useMemo(
    () => (favoriteTree ? favoriteTree.filter((node) => node.kind === 'separator').length : 0),
    [favoriteTree],
  );
  const hasFavoriteSeparators = favoriteSeparatorCount > 0;
  const hasFavoriteStructure = hasFavoriteFolders || hasFavoriteSeparators;
  const reorderableFavorites = useMemo(() => {
    if (!favoriteTree) return favorites;
    return favoriteTree
      .filter((node): node is FavoriteBoardItem => node.kind === 'board')
      .map((node) => node.board);
  }, [favoriteTree, favorites]);
  const toggleFolderExpanded = useCallback((folderKey: string) => {
    setExpandedFolders((prev) => ({ ...prev, [folderKey]: !prev[folderKey] }));
  }, []);
  const prevFavOwnerRef = useRef(pttFavoritesOwner);
  useEffect(() => {
    if (prevFavOwnerRef.current !== pttFavoritesOwner) {
      prevFavOwnerRef.current = pttFavoritesOwner;
      setExpandedFolders({});
    }
  }, [pttFavoritesOwner]);
  const favoriteSyncState = useFavoriteSyncState();
  const fontScale = getBoardFontScaleClasses(settings.fontSize);
  const isUltraDensity = settings.listDensity === 'ultra';
  const boardRowPadding = isUltraDensity ? 'py-1.5' : fontScale.rowPadding;
  const boardItemPadding = isUltraDensity ? 'py-1.5' : fontScale.itemPadding;
  const accountState = useBbsSessionSelector((s) => resolveBbsAccountState(s));
  const isSignedIn = accountState !== 'logged_out';
  const canManageSeparators = isSignedIn && isPttFavorites && !isDemoMode();
  const separatorBusy =
    favoriteSyncState.phase === 'saving' || favoriteSyncState.phase === 'waiting_reconnect';
  const reorderableFavoritesRef = useRef(reorderableFavorites);
  reorderableFavoritesRef.current = reorderableFavorites;
  const reorderFavoriteRef = useRef(reorderFavorite);
  reorderFavoriteRef.current = reorderFavorite;

  const isDragging = dragState !== null;

  const {
    arm: armGhostClickGuard,
    disarm: disarmGhostClickGuard,
    isSuppressed: isRowClickSuppressed,
  } = useGhostClickGuard({
    lastTouchTimeRef,
    disarmOnPointerAndMouse: true,
  });

  const stopAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current !== null) {
      cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  }, []);

  const detachWindowListeners = useCallback(() => {
    if (windowListenersCleanupRef.current) {
      windowListenersCleanupRef.current();
      windowListenersCleanupRef.current = null;
    }
  }, []);

  const cancelPendingHold = useCallback(() => {
    const hold = pendingHoldRef.current;
    if (hold) {
      clearTimeout(hold.timer);
      pendingHoldRef.current = null;
    }
  }, []);

  const cancelAllDrag = useCallback(() => {
    cancelPendingHold();
    stopAutoScroll();
    detachWindowListeners();
    if (activeDragRef.current !== null) {
      activeDragRef.current = null;
      setDragState(null);
    }
  }, [cancelPendingHold, stopAutoScroll, detachWindowListeners]);

  const updateActiveDragPosition = useCallback((clientY: number) => {
    const session = activeDragRef.current;
    if (!session) return;
    session.lastClientY = clientY;
    const scrollEl = listScrollElRef.current;
    const scrollDelta = (scrollEl?.scrollTop ?? session.startScrollTop) - session.startScrollTop;
    const contentDy = clientY - session.startClientY + scrollDelta;
    const absDy = Math.abs(contentDy);
    if (absDy > session.maxAbsDragDy) {
      session.maxAbsDragDy = absDy;
    }

    const clampedDy = Math.max(session.minDy, Math.min(session.maxDy, contentDy));
    const nextToIndex = computeTargetIndex(
      session.rows,
      session.fromIndex,
      session.fromMidY,
      contentDy,
    );
    if (nextToIndex !== session.toIndex) {
      session.toIndex = nextToIndex;
      tryVibrate(6);
    }

    const targetSlotTop = computeTargetSlotTop(
      session.rows,
      session.fromIndex,
      session.toIndex,
      session.draggedHeight,
    );

    setDragState({
      board: session.board,
      fromIndex: session.fromIndex,
      toIndex: session.toIndex,
      translateY: clampedDy,
      draggedHeight: session.draggedHeight,
      draggedStride: session.draggedStride,
      targetSlotTop,
      hasMovedForDrag: session.maxAbsDragDy >= FAV_DRAG_COMMIT_THRESHOLD_PX,
    });
  }, []);

  const startAutoScrollLoop = useCallback(() => {
    stopAutoScroll();
    const tick = () => {
      const session = activeDragRef.current;
      const scrollEl = listScrollElRef.current;
      if (!session || !scrollEl) {
        autoScrollRafRef.current = null;
        return;
      }
      const rect = scrollEl.getBoundingClientRect();
      if (rect.height > 0 && scrollEl.scrollHeight > scrollEl.clientHeight + 1) {
        const distTop = session.lastClientY - rect.top;
        const distBottom = rect.bottom - session.lastClientY;
        let step = 0;
        if (distTop < FAV_AUTOSCROLL_EDGE_PX && scrollEl.scrollTop > 0) {
          const intensity = Math.max(
            0.15,
            Math.min(1, (FAV_AUTOSCROLL_EDGE_PX - distTop) / FAV_AUTOSCROLL_EDGE_PX),
          );
          step = -Math.ceil(intensity * 10);
        } else if (
          distBottom < FAV_AUTOSCROLL_EDGE_PX &&
          scrollEl.scrollTop + scrollEl.clientHeight < scrollEl.scrollHeight
        ) {
          const intensity = Math.max(
            0.15,
            Math.min(1, (FAV_AUTOSCROLL_EDGE_PX - distBottom) / FAV_AUTOSCROLL_EDGE_PX),
          );
          step = Math.ceil(intensity * 10);
        }
        if (step !== 0) {
          const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
          const nextScrollTop = Math.max(0, Math.min(maxScroll, scrollEl.scrollTop + step));
          if (nextScrollTop !== scrollEl.scrollTop) {
            scrollEl.scrollTop = nextScrollTop;
            updateActiveDragPosition(session.lastClientY);
          }
        }
      }
      autoScrollRafRef.current = requestAnimationFrame(tick);
    };
    autoScrollRafRef.current = requestAnimationFrame(tick);
  }, [stopAutoScroll, updateActiveDragPosition]);

  const finishActiveDrag = useCallback(
    (commit: boolean) => {
      const session = activeDragRef.current;
      cancelPendingHold();
      stopAutoScroll();
      detachWindowListeners();
      if (!session) return;
      activeDragRef.current = null;
      setDragState(null);

      if (!commit) return;

      clearWindowSelection();
      armGhostClickGuard(500);

      if (session.maxAbsDragDy >= FAV_DRAG_COMMIT_THRESHOLD_PX) {
        if (session.fromIndex !== session.toIndex) {
          reorderFavoriteRef.current(session.fromIndex, session.toIndex);
        }
      } else if (!session.fromBatchHandle) {
        setActionSheetBoard(session.board);
      }
    },
    [armGhostClickGuard, cancelPendingHold, detachWindowListeners, stopAutoScroll],
  );

  const attachChannelListeners = useCallback(
    (channel: 'touch' | 'pointer' | 'mouse') => {
      detachWindowListeners();

      if (channel === 'touch') {
        const onTouchMove = (ev: TouchEvent) => {
          const active = activeDragRef.current;
          if (active) {
            if (ev.touches.length > 1) {
              finishActiveDrag(false);
              return;
            }
            if (ev.cancelable) ev.preventDefault();
            ev.stopPropagation();
            const pt = getTouchPoint(ev, active.touchId);
            if (pt) {
              updateActiveDragPosition(pt.y);
            }
            return;
          }

          const hold = pendingHoldRef.current;
          if (!hold) return;
          if (ev.touches.length !== 1) {
            cancelPendingHold();
            detachWindowListeners();
            return;
          }
          const pt = getTouchPoint(ev, hold.touchId);
          if (!pt) return;
          const dx = pt.x - hold.startClientX;
          const dy = pt.y - hold.startClientY;
          if (dx * dx + dy * dy > FAV_HOLD_CANCEL_MOVE_PX * FAV_HOLD_CANCEL_MOVE_PX) {
            cancelPendingHold();
            detachWindowListeners();
          }
        };

        const onTouchEnd = (ev: TouchEvent) => {
          lastTouchTimeRef.current = Date.now();
          if (activeDragRef.current) {
            if (ev.cancelable) ev.preventDefault();
            ev.stopPropagation();
            const pt = getTouchPoint(ev, activeDragRef.current.touchId);
            if (pt) {
              updateActiveDragPosition(pt.y);
            }
            finishActiveDrag(true);
            return;
          }
          cancelPendingHold();
          detachWindowListeners();
        };

        const onTouchCancel = () => {
          lastTouchTimeRef.current = Date.now();
          if (activeDragRef.current) {
            finishActiveDrag(false);
            return;
          }
          cancelPendingHold();
          detachWindowListeners();
        };

        window.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
        window.addEventListener('touchend', onTouchEnd, { passive: false, capture: true });
        window.addEventListener('touchcancel', onTouchCancel, { passive: true, capture: true });
        windowListenersCleanupRef.current = () => {
          window.removeEventListener('touchmove', onTouchMove, true);
          window.removeEventListener('touchend', onTouchEnd, true);
          window.removeEventListener('touchcancel', onTouchCancel, true);
        };
        return;
      }

      if (channel === 'pointer') {
        const onPointerMove = (ev: PointerEvent) => {
          const active = activeDragRef.current;
          if (active) {
            if (active.pointerId !== null && ev.pointerId !== active.pointerId) return;
            if (ev.cancelable) ev.preventDefault();
            updateActiveDragPosition(ev.clientY);
            return;
          }
          const hold = pendingHoldRef.current;
          if (!hold) return;
          if (hold.pointerId !== null && ev.pointerId !== hold.pointerId) return;
          const dx = ev.clientX - hold.startClientX;
          const dy = ev.clientY - hold.startClientY;
          if (dx * dx + dy * dy > FAV_HOLD_CANCEL_MOVE_PX * FAV_HOLD_CANCEL_MOVE_PX) {
            cancelPendingHold();
            detachWindowListeners();
          }
        };

        const onPointerUp = (ev: PointerEvent) => {
          const active = activeDragRef.current;
          if (active) {
            if (active.pointerId !== null && ev.pointerId !== active.pointerId) return;
            updateActiveDragPosition(ev.clientY);
            finishActiveDrag(true);
            return;
          }
          const hold = pendingHoldRef.current;
          if (hold && hold.pointerId !== null && ev.pointerId !== hold.pointerId) return;
          cancelPendingHold();
          detachWindowListeners();
        };

        const onPointerCancel = (ev: PointerEvent) => {
          const active = activeDragRef.current;
          if (active) {
            if (active.pointerId !== null && ev.pointerId !== active.pointerId) return;
            finishActiveDrag(false);
            return;
          }
          cancelPendingHold();
          detachWindowListeners();
        };

        window.addEventListener('pointermove', onPointerMove, { passive: false, capture: true });
        window.addEventListener('pointerup', onPointerUp, { capture: true });
        window.addEventListener('pointercancel', onPointerCancel, { capture: true });
        windowListenersCleanupRef.current = () => {
          window.removeEventListener('pointermove', onPointerMove, true);
          window.removeEventListener('pointerup', onPointerUp, true);
          window.removeEventListener('pointercancel', onPointerCancel, true);
        };
        return;
      }

      const onMouseMove = (ev: MouseEvent) => {
        const active = activeDragRef.current;
        if (active) {
          if (ev.cancelable) ev.preventDefault();
          updateActiveDragPosition(ev.clientY);
          return;
        }
        const hold = pendingHoldRef.current;
        if (!hold) return;
        const dx = ev.clientX - hold.startClientX;
        const dy = ev.clientY - hold.startClientY;
        if (dx * dx + dy * dy > FAV_HOLD_CANCEL_MOVE_PX * FAV_HOLD_CANCEL_MOVE_PX) {
          cancelPendingHold();
          detachWindowListeners();
        }
      };

      const onMouseUp = (ev: MouseEvent) => {
        if (activeDragRef.current) {
          updateActiveDragPosition(ev.clientY);
          finishActiveDrag(true);
          return;
        }
        cancelPendingHold();
        detachWindowListeners();
      };

      window.addEventListener('mousemove', onMouseMove, { passive: false, capture: true });
      window.addEventListener('mouseup', onMouseUp, { capture: true });
      windowListenersCleanupRef.current = () => {
        window.removeEventListener('mousemove', onMouseMove, true);
        window.removeEventListener('mouseup', onMouseUp, true);
      };
    },
    [cancelPendingHold, detachWindowListeners, finishActiveDrag, updateActiveDragPosition],
  );

  const beginLiveDrag = useCallback(
    (params: {
      board: string;
      fromIndex: number;
      channel: 'touch' | 'pointer' | 'mouse';
      pointerId: number | null;
      touchId: number | null;
      clientX: number;
      clientY: number;
      fromBatchHandle: boolean;
    }) => {
      const currentFavs = reorderableFavoritesRef.current;
      if (
        params.fromIndex < 0 ||
        params.fromIndex >= currentFavs.length ||
        currentFavs[params.fromIndex]?.toLowerCase() !== params.board.toLowerCase()
      ) {
        detachWindowListeners();
        return;
      }

      const scrollEl = listScrollElRef.current;
      const { rows, stride } = measureFavoriteRows(
        currentFavs,
        favRowElsRef.current,
        scrollEl,
        favListRef.current,
      );
      const originSlot = rows[params.fromIndex];
      if (!originSlot) {
        detachWindowListeners();
        return;
      }

      const firstSlot = rows[0];
      const lastSlot = rows[rows.length - 1];
      const session: ActiveDragSession = {
        board: params.board,
        fromIndex: params.fromIndex,
        toIndex: params.fromIndex,
        fromBatchHandle: params.fromBatchHandle,
        channel: params.channel,
        pointerId: params.pointerId,
        touchId: params.touchId,
        startClientX: params.clientX,
        startClientY: params.clientY,
        lastClientY: params.clientY,
        startScrollTop: scrollEl?.scrollTop ?? 0,
        rows,
        draggedHeight: originSlot.height,
        draggedStride: stride,
        fromMidY: originSlot.midY,
        minDy: firstSlot.top - originSlot.top - 12,
        maxDy: lastSlot.top - originSlot.top + 12,
        maxAbsDragDy: 0,
      };

      activeDragRef.current = session;
      clearWindowSelection();
      tryVibrate(12);
      setDragState({
        board: session.board,
        fromIndex: session.fromIndex,
        toIndex: session.toIndex,
        translateY: 0,
        draggedHeight: session.draggedHeight,
        draggedStride: session.draggedStride,
        targetSlotTop: originSlot.localTop,
        hasMovedForDrag: false,
      });
      startAutoScrollLoop();
    },
    [detachWindowListeners, startAutoScrollLoop],
  );

  const startFavoritePress = useCallback(
    (params: {
      board: string;
      index: number;
      channel: 'touch' | 'pointer' | 'mouse';
      pointerId: number | null;
      touchId: number | null;
      clientX: number;
      clientY: number;
      immediate: boolean;
    }) => {
      cancelAllDrag();
      attachChannelListeners(params.channel);

      if (params.immediate) {
        beginLiveDrag({
          board: params.board,
          fromIndex: params.index,
          channel: params.channel,
          pointerId: params.pointerId,
          touchId: params.touchId,
          clientX: params.clientX,
          clientY: params.clientY,
          fromBatchHandle: true,
        });
        return;
      }

      const timer = setTimeout(() => {
        const hold = pendingHoldRef.current;
        if (!hold) return;
        pendingHoldRef.current = null;
        beginLiveDrag({
          board: hold.board,
          fromIndex: hold.index,
          channel: hold.channel,
          pointerId: hold.pointerId,
          touchId: hold.touchId,
          clientX: hold.startClientX,
          clientY: hold.startClientY,
          fromBatchHandle: false,
        });
      }, FAV_LONG_PRESS_DELAY_MS);

      pendingHoldRef.current = {
        board: params.board,
        index: params.index,
        channel: params.channel,
        pointerId: params.pointerId,
        touchId: params.touchId,
        startClientX: params.clientX,
        startClientY: params.clientY,
        timer,
      };
    },
    [attachChannelListeners, beginLiveDrag, cancelAllDrag],
  );

  useEffect(() => {
    const onBlur = () => {
      if (activeDragRef.current || pendingHoldRef.current) {
        cancelAllDrag();
      }
    };
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('blur', onBlur);
      cancelAllDrag();
      disarmGhostClickGuard();
    };
  }, [cancelAllDrag, disarmGhostClickGuard]);

  // Cancel active drag safely if favorites list mutates mid-drag (e.g., background PTT sync)
  useEffect(() => {
    const session = activeDragRef.current;
    if (!session) return;
    if (
      reorderableFavorites.length !== session.rows.length ||
      session.fromIndex >= reorderableFavorites.length ||
      reorderableFavorites[session.fromIndex]?.toLowerCase() !== session.board.toLowerCase()
    ) {
      cancelAllDrag();
    }
  }, [reorderableFavorites, cancelAllDrag]);

  useEffect(() => {
    if (!isVisible) {
      cancelAllDrag();
    }
  }, [isVisible, cancelAllDrag]);

  // Defense-in-depth: clear accidental WKWebView/browser text selection during drag or action sheet open
  useEffect(() => {
    if (actionSheetBoard !== null || isDragging) {
      clearWindowSelection();
    }
  }, [actionSheetBoard, isDragging]);

  const clearSeparatorHold = useCallback(() => {
    if (separatorHoldTimerRef.current) {
      clearTimeout(separatorHoldTimerRef.current.timer);
      separatorHoldTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearSeparatorHold, [clearSeparatorHold]);

  useEffect(() => {
    const onBlur = () => clearSeparatorHold();
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [clearSeparatorHold]);

  useEffect(() => {
    if (!isVisible) {
      clearSeparatorHold();
    }
  }, [isVisible, clearSeparatorHold]);

  const closeActionSheet = useCallback(() => {
    setActionSheetBoard(null);
  }, []);

  const closeSeparatorSheet = useCallback(() => {
    setActionSheetSeparator(null);
  }, []);

  const boardActionSwipe = useSheetSwipeDismiss({
    enabled: isVisible && actionSheetBoard !== null,
    onClose: closeActionSheet,
  });

  const separatorActionSwipe = useSheetSwipeDismiss({
    enabled: isVisible && actionSheetSeparator !== null,
    onClose: closeSeparatorSheet,
  });

  // Android hardware / gesture Back button LIFO handlers:
  // Action Sheet dismisses before Batch-Reorder Mode; Batch-Reorder Mode exits before leaving panel.
  useBackHandler(isVisible && batchReorderMode, () => {
    cancelAllDrag();
    setBatchReorderMode(false);
  });
  useBackHandler(isVisible && actionSheetBoard !== null, () => {
    setActionSheetBoard(null);
  });
  useBackHandler(isVisible && actionSheetSeparator !== null, () => {
    setActionSheetSeparator(null);
  });

  // Escape dismisses active drag, Action Sheet, or Batch-Reorder Mode
  useEffect(() => {
    if (
      !isVisible ||
      (!isDragging && actionSheetBoard === null && actionSheetSeparator === null && !batchReorderMode)
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (activeDragRef.current) {
        e.preventDefault();
        cancelAllDrag();
      } else if (actionSheetSeparator !== null) {
        e.preventDefault();
        setActionSheetSeparator(null);
      } else if (actionSheetBoard !== null) {
        e.preventDefault();
        setActionSheetBoard(null);
      } else if (batchReorderMode) {
        e.preventDefault();
        setBatchReorderMode(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isVisible, isDragging, actionSheetBoard, actionSheetSeparator, batchReorderMode, cancelAllDrag]);

  const activeFavoriteBoards = useMemo(
    () => collectActiveFavoriteBoards(favoriteTree, favorites, expandedFolders),
    [favoriteTree, favorites, expandedFolders],
  );
  const activeFavoriteBoardsKey = useMemo(
    () => activeFavoriteBoards.map((b) => b.toLowerCase()).join(','),
    [activeFavoriteBoards],
  );

  const getPrioritizedPrefetchBoards = useCallback((): string[] => {
    if (activeFavoriteBoards.length === 0) return [];
    const visible = visibleFavBoardsRef.current;
    if (visible.size === 0) {
      return activeFavoriteBoards.slice(0, BOARD_PREFETCH_INITIAL_VISIBLE_FALLBACK);
    }
    const prioritized: string[] = [];
    for (const board of activeFavoriteBoards) {
      if (visible.has(board.toLowerCase())) {
        prioritized.push(board);
      }
    }
    return prioritized.length > 0
      ? prioritized
      : activeFavoriteBoards.slice(0, BOARD_PREFETCH_INITIAL_VISIBLE_FALLBACK);
  }, [activeFavoriteBoards]);

  const currentClsId = clsPath[clsPath.length - 1]?.classId ?? PTT_ROOT_CLASS_ID;
  const currentClsEntries = clsEntriesById[currentClsId] ?? [];
  const hasCurrentClsCached = Object.prototype.hasOwnProperty.call(clsEntriesById, currentClsId);

  const loadBoardClass = useCallback(async (classId: number, refresh = false) => {
    clsAbortRef.current?.abort();
    const controller = new AbortController();
    clsAbortRef.current = controller;
    const seq = ++clsFetchSeqRef.current;
    setClsLoading(true);
    setClsError(null);
    try {
      const res = await fetchBoardClass(classId, refresh, controller.signal);
      if (controller.signal.aborted || seq !== clsFetchSeqRef.current) return;
      setClsEntriesById((prev) => ({ ...prev, [classId]: res.entries }));
    } catch (err) {
      if (controller.signal.aborted || seq !== clsFetchSeqRef.current || isAbortError(err)) {
        return;
      }
      setClsError(err instanceof Error ? err.message : '無法取得分類看板');
    } finally {
      if (seq === clsFetchSeqRef.current) {
        setClsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      clsAbortRef.current?.abort();
    };
  }, []);

  const handleEnterClass = useCallback(
    (classId: number, label: string) => {
      if (classId === currentClsId) return;
      clsAbortRef.current?.abort();
      clsFetchSeqRef.current++;
      clsScrollByIdRef.current[currentClsId] = listScrollElRef.current?.scrollTop ?? 0;
      setClsLoading(false);
      setClsError(null);
      setClsPath((prev) => {
        const existingIdx = prev.findIndex((c) => c.classId === classId);
        if (existingIdx >= 0) return prev.slice(0, existingIdx + 1);
        return [...prev, { classId, label }];
      });
      if (listScrollElRef.current) {
        listScrollElRef.current.scrollTop = 0;
      }
    },
    [currentClsId],
  );

  const handleNavigateBreadcrumb = useCallback(
    (index: number) => {
      const target = clsPath[index];
      if (!target || index >= clsPath.length - 1) return;
      clsAbortRef.current?.abort();
      clsFetchSeqRef.current++;
      setClsLoading(false);
      setClsError(null);
      setClsPath((prev) => prev.slice(0, index + 1));
      const savedTop = clsScrollByIdRef.current[target.classId] ?? 0;
      requestAnimationFrame(() => {
        if (listScrollElRef.current) {
          listScrollElRef.current.scrollTop = savedTop;
        }
      });
    },
    [clsPath],
  );

  const handleCombinedRefresh = useCallback(async () => {
    if (tab === 'favorites') {
      const tasks: Array<Promise<unknown>> = [Promise.resolve(onRefreshHot())];
      if (isSignedIn && onRefreshFavorites) {
        tasks.push(Promise.resolve(onRefreshFavorites({ force: true })));
      }
      if (showBoardUnread && !isDemoMode()) {
        const targets = getPrioritizedPrefetchBoards();
        if (targets.length > 0) {
          tasks.push(
            prefetchBoardsUnread({
              boards: targets,
              over18: Boolean(settings.over18Confirmed),
              force: true,
            }),
          );
        }
      }
      await Promise.allSettled(tasks);
    } else if (tab === 'hot' && hotSubMode === 'cls') {
      await loadBoardClass(currentClsId, true);
    } else {
      await Promise.resolve(onRefreshHot());
    }
  }, [
    tab,
    hotSubMode,
    currentClsId,
    loadBoardClass,
    onRefreshHot,
    onRefreshFavorites,
    isSignedIn,
    showBoardUnread,
    getPrioritizedPrefetchBoards,
    settings.over18Confirmed,
  ]);

  const handlePullRefresh = useCallback(async () => {
    setPtrRefreshing(true);
    try {
      await handleCombinedRefresh();
    } finally {
      setPtrRefreshing(false);
    }
  }, [handleCombinedRefresh]);

  const ptr = usePullToRefresh({
    target: listScrollEl,
    onRefresh: handlePullRefresh,
    refreshing:
      tab === 'favorites'
        ? ptrRefreshing
        : tab === 'hot' && hotSubMode === 'cls'
          ? ptrRefreshing || clsLoading
          : ptrRefreshing || loadingHot,
    enabled:
      isVisible &&
      (tab === 'favorites' || tab === 'hot') &&
      !trimmed &&
      !batchReorderMode &&
      !isDragging &&
      actionSheetBoard === null &&
      actionSheetSeparator === null,
  });

  const hotMap = useMemo(() => {
    const m = new Map<string, BoardInfo>();
    for (const b of hotBoards) {
      m.set(b.name.toLowerCase(), b);
    }
    return m;
  }, [hotBoards]);

  const parsedJump = useMemo(
    () => parseArticleJumpTarget(trimmed, selectedBoard),
    [trimmed, selectedBoard],
  );

  const isBoardSearchMode =
    (tab === 'favorites' || tab === 'hot') && trimmed.length > 0 && !parsedJump;

  const isClsBrowserActive = isVisible && tab === 'hot' && hotSubMode === 'cls' && !isBoardSearchMode;

  useEffect(() => {
    if (!isClsBrowserActive) {
      clsAbortRef.current?.abort();
      clsFetchSeqRef.current++;
      setClsLoading(false);
      return;
    }
    if (hasCurrentClsCached) return;
    void loadBoardClass(currentClsId, false);
  }, [isClsBrowserActive, hasCurrentClsCached, currentClsId, loadBoardClass]);

  useBackHandler(isClsBrowserActive && clsPath.length > 1, () => {
    handleNavigateBreadcrumb(clsPath.length - 2);
  });

  const handleRetryBoardClass = useCallback(() => {
    void loadBoardClass(currentClsId, true);
  }, [currentClsId, loadBoardClass]);

  const handleToggleClsShortcut = useCallback(() => {
    if (tab === 'hot' && hotSubMode === 'cls' && !trimmed) {
      setHotSubMode('ranking');
      return;
    }
    if (trimmed) setFilter('');
    if (tab !== 'hot') setTab('hot');
    setHotSubMode('cls');
  }, [tab, hotSubMode, trimmed, setTab]);

  const canRunFavoriteUnreadPrefetch =
    showBoardUnread &&
    isVisible &&
    !isPeeking &&
    docVisible &&
    tab === 'favorites' &&
    !isBoardSearchMode &&
    !batchReorderMode &&
    !isDragging &&
    !isDemoMode();

  // Observe visible favorite board rows so background prefetch stays viewport-first
  useEffect(() => {
    visibleFavBoardsRef.current.clear();
    if (!canRunFavoriteUnreadPrefetch) return;
    const listEl = favListRef.current;
    if (!listEl || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        let added = false;
        for (const entry of entries) {
          const boardAttr = (entry.target as HTMLElement).getAttribute('data-favorite-board');
          if (!boardAttr) continue;
          const key = boardAttr.toLowerCase();
          if (entry.isIntersecting) {
            if (!visibleFavBoardsRef.current.has(key)) {
              visibleFavBoardsRef.current.add(key);
              added = true;
            }
          } else {
            visibleFavBoardsRef.current.delete(key);
          }
        }
        if (added) {
          setVisibleFavRevision((n) => n + 1);
        }
      },
      {
        root: listScrollEl,
        rootMargin: '120px 0px',
        threshold: 0,
      },
    );

    const nodes = listEl.querySelectorAll<HTMLElement>('[data-favorite-board]');
    nodes.forEach((node) => observer.observe(node));

    return () => {
      observer.disconnect();
    };
  }, [canRunFavoriteUnreadPrefetch, listScrollEl, activeFavoriteBoardsKey]);

  // Politely check visible favorite boards after a brief settle delay (zero work on quick pass-through)
  useEffect(() => {
    if (!canRunFavoriteUnreadPrefetch || activeFavoriteBoards.length === 0) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      if (controller.signal.aborted) return;
      const targets = getPrioritizedPrefetchBoards();
      if (targets.length === 0) return;
      void prefetchBoardsUnread({
        boards: targets,
        over18: Boolean(settings.over18Confirmed),
        signal: controller.signal,
      });
    }, BOARD_PREFETCH_START_DELAY_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    canRunFavoriteUnreadPrefetch,
    activeFavoriteBoardsKey,
    visibleFavRevision,
    settings.over18Confirmed,
    getPrioritizedPrefetchBoards,
  ]);

  const handleSwipeLeft = useCallback(() => {
    if (tabIndex < BOARD_TABS.length - 1) {
      setTab(BOARD_TABS[tabIndex + 1]);
    }
  }, [tabIndex, setTab]);

  const handleSwipeRight = useCallback(() => {
    if (tabIndex > 0) {
      setTab(BOARD_TABS[tabIndex - 1]);
    }
  }, [tabIndex, setTab]);

  const swipe = useHorizontalSwipe({
    target: listScrollEl,
    onSwipeLeft: handleSwipeLeft,
    onSwipeRight: handleSwipeRight,
    canSwipeLeft: tabIndex < BOARD_TABS.length - 1,
    canSwipeRight: tabIndex > 0,
    enabled:
      isVisible &&
      !isBoardSearchMode &&
      !batchReorderMode &&
      !isDragging &&
      actionSheetBoard === null &&
      actionSheetSeparator === null,
  });
  const tabSlide = useTabSlideAnimation(tabIndex, !isBoardSearchMode);
  const tabSlideElRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = tabSlideElRef.current;
    if (!el || tabSlide.slideKey === 0 || !tabSlide.className) return;
    // Replay CSS animation without remounting the list subtree via React key
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';
  }, [tabSlide.slideKey, tabSlide.className]);

  const prevTabRef = useRef(tab);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const hasFilterRef = useRef(trimmed.length > 0);
  hasFilterRef.current = trimmed.length > 0;
  const savedScrollTopRef = useRef(scrollTopByTabRef?.current[tab] ?? 0);
  const pendingRestoreTopRef = useRef<number | null>(null);
  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;
  // Reset scrollTop synchronously before paint on tab switch (avoiding a 1-frame flash from a
  // previously visited tab's cached offset), and restore scrollTop after returning from
  // `display: none` or remount (WebKit resets scrollTop to 0 when hidden and can emit a stale 0).
  useLayoutEffect(() => {
    if (prevTabRef.current !== tab) {
      prevTabRef.current = tab;
      savedScrollTopRef.current = 0;
      pendingRestoreTopRef.current = null;
      if (scrollTopByTabRef) {
        scrollTopByTabRef.current[tab] = 0;
      }
      if (listScrollEl) {
        listScrollEl.scrollTop = 0;
      }
      return;
    }
    if ((!isVisible && !isPeeking) || !listScrollEl) {
      pendingRestoreTopRef.current = null;
      return;
    }
    const prevSaved = savedScrollTopRef.current;
    const target =
      scrollTopByTabRef && !hasFilterRef.current
        ? (scrollTopByTabRef.current[tab] ?? 0)
        : prevSaved;
    savedScrollTopRef.current = target;
    if (target <= 0) {
      pendingRestoreTopRef.current = null;
      if (prevSaved > 0 && listScrollEl.scrollTop > 0) {
        listScrollEl.scrollTop = 0;
      }
      return;
    }
    pendingRestoreTopRef.current = target;
    listScrollEl.scrollTop = target;
    const cancelRestore = () => {
      pendingRestoreTopRef.current = null;
    };
    listScrollEl.addEventListener('touchstart', cancelRestore, { passive: true, once: true });
    listScrollEl.addEventListener('wheel', cancelRestore, { passive: true, once: true });
    listScrollEl.addEventListener('pointerdown', cancelRestore, { passive: true, once: true });
    const rafId = requestAnimationFrame(() => {
      if (pendingRestoreTopRef.current === target && Math.abs(listScrollEl.scrollTop - target) > 2) {
        listScrollEl.scrollTop = target;
      }
      pendingRestoreTopRef.current = null;
    });
    return () => {
      cancelAnimationFrame(rafId);
      listScrollEl.removeEventListener('touchstart', cancelRestore);
      listScrollEl.removeEventListener('wheel', cancelRestore);
      listScrollEl.removeEventListener('pointerdown', cancelRestore);
    };
  }, [isVisible, isPeeking, listScrollEl, tab, scrollTopByTabRef]);

  const siteSearch = useMemo(
    () => (isBoardSearchMode ? searchAllBoards(trimmed, hotBoards, favorites) : null),
    [isBoardSearchMode, trimmed, hotBoards, favorites],
  );

  const filteredBookmarks = useMemo(() => {
    if (!lower) return bookmarks;
    return bookmarks.filter(
      (bm) =>
        bm.title.toLowerCase().includes(lower) ||
        bm.board.toLowerCase().includes(lower) ||
        bm.author.toLowerCase().includes(lower),
    );
  }, [bookmarks, lower]);

  const filteredHistory = useMemo(() => {
    if (!lower) return history;
    return history.filter(
      (h) =>
        h.title.toLowerCase().includes(lower) ||
        h.board.toLowerCase().includes(lower) ||
        h.author.toLowerCase().includes(lower),
    );
  }, [history, lower]);

  useEffect(() => {
    if (tab !== 'history' || history.length === 0) {
      setConfirmClearHistory(false);
    }
  }, [tab, history.length]);

  const canDirectJump =
    isBoardSearchMode &&
    trimmed.length >= 2 &&
    isValidBoardName(trimmed) &&
    !siteSearch?.hasExactMatch;

  // Lightweight 350ms-debounced live PTT verification for valid unlisted board names
  useEffect(() => {
    if (!isVisible || !canDirectJump) {
      setLiveProbe(null);
      return;
    }

    const over18 = Boolean(settings.over18Confirmed);
    const cacheKey = `${lower}:over18=${over18 ? 1 : 0}`;
    const cached = liveProbeCacheRef.current.get(cacheKey);
    if (cached) {
      setLiveProbe({ ...cached, query: trimmed });
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const seq = ++probeSeqRef.current;
    setLiveProbe({ status: 'checking', query: trimmed });

    const timer = window.setTimeout(async () => {
      if (cancelled || controller.signal.aborted || seq !== probeSeqRef.current) return;
      try {
        const res = await fetchBoardPage({
          board: trimmed,
          over18,
          signal: controller.signal,
        });
        if (cancelled || controller.signal.aborted || seq !== probeSeqRef.current) return;
        const canonicalBoard = extractCanonicalBoardName(res, trimmed);
        const { subtitle, className } = extractLiveBoardSubtitle(res, canonicalBoard);
        const found: LiveBoardProbe = {
          status: 'found',
          query: trimmed,
          board: canonicalBoard,
          subtitle,
          className,
        };
        if (liveProbeCacheRef.current.size >= 40) {
          const oldest = liveProbeCacheRef.current.keys().next().value;
          if (oldest) liveProbeCacheRef.current.delete(oldest);
        }
        liveProbeCacheRef.current.set(cacheKey, found);
        setLiveProbe(found);
      } catch (err) {
        if (
          cancelled ||
          controller.signal.aborted ||
          seq !== probeSeqRef.current ||
          isAbortError(err)
        ) {
          return;
        }
        const msg = err instanceof Error ? err.message : '';
        if (/找不到看板|404/i.test(msg)) {
          const notFound: LiveBoardProbe = { status: 'not_found', query: trimmed };
          if (liveProbeCacheRef.current.size >= 40) {
            const oldest = liveProbeCacheRef.current.keys().next().value;
            if (oldest) liveProbeCacheRef.current.delete(oldest);
          }
          liveProbeCacheRef.current.set(cacheKey, notFound);
          setLiveProbe(notFound);
        } else {
          setLiveProbe({ status: 'error', query: trimmed });
        }
      }
    }, LIVE_PROBE_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [isVisible, canDirectJump, lower, trimmed, settings.over18Confirmed]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmed) return;
    if (parsedJump && parsedJump.board) {
      onSelectBookmark(parsedJump.board, parsedJump.articleId);
      setFilter('');
      return;
    }
    if (tab === 'bookmarks' || tab === 'history') {
      return;
    }
    if (siteSearch) {
      const exactMatch =
        siteSearch.matchedFavorites.find((b) => b.name.toLowerCase() === lower) ??
        siteSearch.matchedSiteBoards.find((b) => b.name.toLowerCase() === lower);
      if (exactMatch) {
        onSelectBoard(exactMatch.name);
        return;
      }
      if (activeLiveProbe?.status === 'found') {
        onSelectBoard(activeLiveProbe.board);
        return;
      }
      if (activeLiveProbe?.status === 'not_found') {
        return;
      }
      if (isValidBoardName(trimmed)) {
        onSelectBoard(trimmed);
        return;
      }
      const firstMatch = siteSearch.matchedFavorites[0] ?? siteSearch.matchedSiteBoards[0];
      if (firstMatch) {
        onSelectBoard(firstMatch.name);
      }
      return;
    }
    const exactHot = hotBoards.find((b) => b.name.toLowerCase() === lower);
    if (exactHot) {
      onSelectBoard(exactHot.name);
      return;
    }
    if (isValidBoardName(trimmed)) {
      onSelectBoard(trimmed);
    }
  };

  useEffect(() => {
    if (
      tab !== 'favorites' ||
      isBoardSearchMode ||
      (reorderableFavorites.length === 0 && !hasFavoriteSeparators)
    ) {
      cancelAllDrag();
      clearSeparatorHold();
      setBatchReorderMode(false);
      setActionSheetBoard(null);
      setActionSheetSeparator(null);
    }
  }, [
    tab,
    isBoardSearchMode,
    reorderableFavorites.length,
    hasFavoriteSeparators,
    cancelAllDrag,
    clearSeparatorHold,
  ]);

  useEffect(() => {
    if (
      actionSheetSeparator !== null &&
      (!canManageSeparators || actionSheetSeparator >= favoriteSeparatorCount)
    ) {
      setActionSheetSeparator(null);
    }
  }, [actionSheetSeparator, canManageSeparators, favoriteSeparatorCount]);

  useEffect(() => {
    if (actionSheetBoard === null) return;
    const targetLower = actionSheetBoard.toLowerCase();
    const stillExists = favoriteTree
      ? reorderableFavorites.some((b) => b.toLowerCase() === targetLower)
      : favorites.some((b) => b.toLowerCase() === targetLower);
    if (!stillExists) {
      setActionSheetBoard(null);
    }
  }, [actionSheetBoard, favoriteTree, reorderableFavorites, favorites]);

  const isFavoriteSyncActive =
    syncingFavorites ||
    favoriteSyncState.phase === 'waiting_reconnect' ||
    favoriteSyncState.phase === 'saving';
  const headerRefreshSpinning =
    (tab === 'hot' && hotSubMode === 'cls' ? clsLoading : loadingHot) ||
    (tab === 'favorites' && isFavoriteSyncActive);

  const desktopHeaderVisibilityClass =
    isTwoPane === true ? 'flex' : isTwoPane === false ? 'hidden' : 'hidden md:flex';
  const mobileTopSpacerVisibilityClass =
    isTwoPane === true ? 'hidden' : isTwoPane === false ? 'block' : 'md:hidden';
  // Keep `selectedBoard` intact for #AID quick-jump & board cache, but only render the
  // persistent active-row highlight in 2-pane mode so single-pane back navigation stays clean.
  const activeBoardLower = isTwoPane !== false ? selectedBoard.toLowerCase() : '';
  const isBoardRowActive = useCallback(
    (boardName: string) =>
      activeBoardLower !== '' && activeBoardLower === boardName.toLowerCase(),
    [activeBoardLower],
  );

  return (
    <div className="@container flex h-full min-h-0 flex-1 flex-col bg-[var(--bg-surface)]">
      {/* Desktop / Tablet / Foldable 2-Pane Focused Boards Header (Nav Rail already owns brand logo & Hot Feed) */}
      <div
        className={`${desktopHeaderVisibilityClass} shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5 pt-[calc(max(var(--app-safe-top,env(safe-area-inset-top,0px)),var(--ios-duo-top-clearance,0px))+0.625rem)] pb-2.5`}
      >
        <span className="text-sm font-bold tracking-tight text-[var(--text-primary)]">
          看板
        </span>

        <button
          type="button"
          onClick={() => void handleCombinedRefresh()}
          title={
            tab === 'favorites' && isSignedIn
              ? '重新整理最愛與熱門看板'
              : tab === 'hot' && hotSubMode === 'cls'
                ? '重新整理分類目錄'
                : '重新整理熱門看板'
          }
          aria-label={
            tab === 'favorites' && isSignedIn
              ? '重新整理最愛與熱門看板'
              : tab === 'hot' && hotSubMode === 'cls'
                ? '重新整理分類目錄'
                : '重新整理熱門看板'
          }
          className="flex h-8 w-8 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
        >
          <RefreshCw className={`h-4 w-4 ${headerRefreshSpinning ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Top Navigation Chrome + Zero-Shift Background Sync Bar */}
      <div className="relative">
        {/* Mobile safe-area spacer above segmented tabs */}
        <div className={`pt-safe ${mobileTopSpacerVisibilityClass}`} />

        {/* Segmented Tabs */}
        <div className="px-3 pt-2.5">
          <div className="relative grid grid-cols-4 rounded-xl bg-[var(--bg-segment-track)] p-1 text-xs font-medium @max-[20rem]:text-[0.6875rem]">
            <span
              aria-hidden="true"
              className="segment-active minptt-segment-indicator pointer-events-none absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/4)] rounded-lg bg-[var(--bg-segment-active)] shadow-xs"
              style={{
                transform: `translate3d(${
                  Math.max(0, (['favorites', 'hot', 'bookmarks', 'history'] as const).indexOf(tab)) *
                  100
                }%, 0, 0)`,
              }}
            />
            <button
              type="button"
              onClick={() => setTab('favorites')}
              className={`relative z-10 flex min-h-[2.25rem] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1 py-2 transition-colors @max-[20rem]:gap-0.5 ${
                tab === 'favorites'
                  ? 'font-semibold text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Star className="h-3.5 w-3.5 shrink-0 @max-[19rem]:hidden" />
              最愛
            </button>
            <button
              type="button"
              onClick={() => setTab('hot')}
              className={`relative z-10 flex min-h-[2.25rem] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1 py-2 transition-colors @max-[20rem]:gap-0.5 ${
                tab === 'hot'
                  ? 'font-semibold text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Flame className="h-3.5 w-3.5 shrink-0 @max-[19rem]:hidden" />
              熱門
            </button>
            <button
              type="button"
              onClick={() => setTab('bookmarks')}
              className={`relative z-10 flex min-h-[2.25rem] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1 py-2 transition-colors @max-[20rem]:gap-0.5 ${
                tab === 'bookmarks'
                  ? 'font-semibold text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Bookmark className="h-3.5 w-3.5 shrink-0 @max-[19rem]:hidden" />
              收藏
            </button>
            <button
              type="button"
              onClick={() => setTab('history')}
              className={`relative z-10 flex min-h-[2.25rem] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-1 py-2 transition-colors @max-[20rem]:gap-0.5 ${
                tab === 'history'
                  ? 'font-semibold text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Clock className="h-3.5 w-3.5 shrink-0 @max-[19rem]:hidden" />
              紀錄
            </button>
          </div>
        </div>

        {/* Search / Direct Board & #AID Jump Input (shown across all 4 tabs to prevent tab-switch layout jump) */}
        <form onSubmit={handleSearchSubmit} className="px-3 pt-2.5 pb-2">
          <div className="flex items-stretch gap-1.5">
            <div className="relative flex min-w-0 flex-1 items-center">
              <Search className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[var(--text-muted)]" />
              <input
                type="text"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={
                  tab === 'bookmarks'
                    ? '篩選收藏文章或貼上 #AID 網址...'
                    : tab === 'history'
                      ? '篩選瀏覽紀錄或貼上 #AID 網址...'
                      : '搜尋全站看板、#AID 代碼或網址...'
                }
                className={`w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] py-2 pl-8 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-xs ${
                  filter ? 'pr-9' : 'pr-3'
                }`}
              />
              {filter && (
                <button
                  type="button"
                  onClick={() => setFilter('')}
                  aria-label="清除搜尋"
                  title="清除搜尋"
                  className="absolute right-0.5 flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {(tab === 'favorites' || tab === 'hot') && !batchReorderMode && (
              <button
                type="button"
                data-testid="boards-cls-shortcut"
                onClick={handleToggleClsShortcut}
                title="瀏覽 PTT 全站看板分類目錄"
                aria-label="全站看板分類目錄"
                aria-pressed={tab === 'hot' && hotSubMode === 'cls' && !isBoardSearchMode}
                className={`inline-flex shrink-0 items-center justify-center gap-1 rounded-xl border px-2.5 text-xs font-medium transition active:scale-95 @max-[21rem]:px-2 ${
                  tab === 'hot' && hotSubMode === 'cls' && !isBoardSearchMode
                    ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)] font-semibold text-[var(--accent-strong)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-app)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <FolderTree className="h-3.5 w-3.5 shrink-0" />
                <span className="whitespace-nowrap @max-[21rem]:hidden">分類</span>
              </button>
            )}

            {tab === 'favorites' &&
              !isBoardSearchMode &&
              batchReorderMode &&
              (reorderableFavorites.length > 0 || hasFavoriteSeparators) && (
                <button
                  type="button"
                  onClick={() => {
                    cancelAllDrag();
                    setBatchReorderMode(false);
                  }}
                  title="完成排序"
                  aria-label="完成排序"
                  className="inline-flex shrink-0 items-center justify-center gap-1 rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 text-xs font-semibold text-[var(--accent-strong)] transition active:scale-95 hover:brightness-110"
                >
                  <Check className="h-3.5 w-3.5 shrink-0" />
                  <span>完成</span>
                </button>
              )}
          </div>
          {parsedJump && parsedJump.board && (
            <button
              type="submit"
              className="mt-2 flex w-full items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-[var(--accent-soft)] px-3 py-2 text-left text-xs font-semibold text-[var(--accent-strong)] transition active:scale-[0.99] hover:brightness-110"
            >
              <span className="flex min-w-0 items-center gap-1.5 truncate">
                <CornerDownRight className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  直達文章：{parsedJump.board} · {parsedJump.aid}
                </span>
              </span>
              <span className="font-mono-num shrink-0 text-[0.6875rem]">開啟 ↵</span>
            </button>
          )}
          {parsedJump && !parsedJump.board && (
            <div className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[0.6875rem] text-amber-200">
              已辨識文章代碼 <span className="font-mono-num font-bold">{parsedJump.aid}</span>
              ，請加上看板名稱（例：<span className="font-mono-num">{parsedJump.aid} Baseball</span>）
            </div>
          )}
        </form>

        {/* Compact Favorite Sync / Saving Status Banner (directly under search input) */}
        {tab === 'favorites' &&
          (favoriteSyncState.phase !== 'idle' ||
            (syncingFavorites && accountState === 'reconnecting')) && (() => {
            const phase =
              favoriteSyncState.phase !== 'idle'
                ? favoriteSyncState.phase
                : ('waiting_reconnect' as const);
            const label =
              phase === 'waiting_reconnect'
                ? favoriteSyncState.phase === 'waiting_reconnect'
                  ? '等待自動重連，連線後自動儲存至 PTT…'
                  : '等待自動重連，連線後同步最愛看板…'
                : phase === 'saving'
                  ? favoriteSyncState.action === 'move'
                    ? '正在儲存最愛排序至 PTT…'
                    : '正在同步最愛變更至 PTT…'
                  : phase === 'saved'
                    ? '已同步至 PTT'
                    : favoriteSyncState.message || '最愛同步失敗，已還原變更';
            const toneCls =
              phase === 'waiting_reconnect'
                ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                : phase === 'error'
                  ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                  : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400';

            return (
              <div className="px-3 pb-2">
                <div
                  role="status"
                  data-testid="favorite-sync-status"
                  data-sync-phase={phase}
                  className={`minptt-fade-in flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[0.71875rem] font-medium transition-colors ${toneCls}`}
                >
                  {phase === 'waiting_reconnect' || phase === 'saving' ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  ) : phase === 'saved' ? (
                    <Check className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="min-w-0 truncate">{label}</span>
                </div>
              </div>
            );
          })()}

        {/* Zero-shift hairline indeterminate progress bar while syncing PTT favorites in background */}
        {tab === 'favorites' && isFavoriteSyncActive && (
          <div
            aria-label="正在同步 PTT 我的最愛"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-[var(--accent-soft)]"
          >
            <div className="minptt-indeterminate h-full w-2/5 rounded-full bg-[var(--accent)]" />
          </div>
        )}
      </div>

      {/* List Content */}
      <div
        ref={setListScrollEl}
        data-testid="boards-list-scroll"
        onScroll={(e) => {
          if (!isVisibleRef.current) return;
          const nextTop = e.currentTarget.scrollTop;
          // Ignore stale scrollTop=0 events emitted by WebKit right as display:none is lifted
          if (pendingRestoreTopRef.current !== null && nextTop === 0) return;
          savedScrollTopRef.current = nextTop;
          if (scrollTopByTabRef && !hasFilterRef.current) {
            scrollTopByTabRef.current[tabRef.current] = nextTop;
          }
        }}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain px-2 pb-4"
      >
        <PullToRefreshIndicator
          pullDistance={ptr.pullDistance}
          state={ptr.state}
          isDragging={ptr.isDragging}
        />
        <div style={swipe.swipeStyle}>
          <div ref={tabSlideElRef} className={tabSlide.className || undefined}>
        {/* Unified Full-Site Board Search Results (active on both Favorites & Hot tabs) */}
        {isBoardSearchMode && siteSearch && (
          <div className="space-y-3 pt-0.5">
            {/* Direct Jump & Live PTT Verification for Unlisted Board Names */}
            {canDirectJump && (
              <div className="px-0.5">
                {activeLiveProbe?.status === 'found' ? (
                  <div
                    data-search-probe="found"
                    className={`no-touch-callout flex select-none items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-[var(--accent-soft)] px-2.5 transition ${fontScale.rowPadding}`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectBoard(activeLiveProbe.board)}
                      className="no-touch-callout min-w-0 flex-1 select-none text-left"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`min-w-0 truncate font-semibold text-[var(--accent-strong)] ${fontScale.boardName}`}
                        >
                          {activeLiveProbe.board}
                        </span>
                        {activeLiveProbe.className && (
                          <span
                            className={`shrink-0 whitespace-nowrap rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[var(--text-muted)] ${fontScale.badge}`}
                          >
                            {activeLiveProbe.className}
                          </span>
                        )}
                        <span
                          className={`inline-flex shrink-0 whitespace-nowrap items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-400 ${fontScale.badge}`}
                        >
                          <CheckCircle2 className="h-2.5 w-2.5 shrink-0" />
                          全站看板
                        </span>
                      </div>
                      <p
                        className={`mt-0.5 truncate text-[var(--text-secondary)] ${fontScale.subtitle}`}
                      >
                        {activeLiveProbe.subtitle}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        if (!isFavorite(activeLiveProbe.board)) triggerIconPop(e.currentTarget);
                        toggleFavorite(activeLiveProbe.board);
                      }}
                      title={isFavorite(activeLiveProbe.board) ? '取消最愛' : '加入最愛'}
                      aria-label={isFavorite(activeLiveProbe.board) ? '取消最愛' : '加入最愛'}
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg transition active:scale-95 md:h-8 md:w-8 ${
                        isFavorite(activeLiveProbe.board)
                          ? 'text-amber-400 hover:bg-amber-500/10'
                          : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Star
                        className={`h-4 w-4 ${isFavorite(activeLiveProbe.board) ? 'fill-current' : ''}`}
                      />
                    </button>
                  </div>
                ) : activeLiveProbe?.status === 'not_found' ? (
                  <div
                    className={`rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-[var(--text-secondary)] ${fontScale.rowPadding} ${fontScale.subtitle}`}
                  >
                    找不到看板「<span className="font-semibold text-[var(--text-primary)]">{trimmed}</span>」，請確認英文看板名稱是否正確
                  </div>
                ) : (
                  <button
                    type="button"
                    data-search-quick-go="true"
                    onClick={() => onSelectBoard(trimmed)}
                    className={`no-touch-callout flex w-full select-none items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-[var(--accent-soft)] px-3 text-left font-medium text-[var(--accent-strong)] transition active:scale-[0.99] hover:brightness-110 ${fontScale.rowPadding}`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <CornerDownRight className="h-3.5 w-3.5 shrink-0" />
                      <span className={`min-w-0 truncate ${fontScale.boardName}`}>
                        直接前往看板「{trimmed}」
                      </span>
                    </span>
                    <span
                      className={`font-mono-num inline-flex shrink-0 whitespace-nowrap items-center gap-1 opacity-85 ${fontScale.badge}`}
                    >
                      {activeLiveProbe?.status === 'checking' ? (
                        <>
                          <Loader2 className="h-3 w-3 animate-spin" />
                          查詢全站...
                        </>
                      ) : (
                        'Enter ↵'
                      )}
                    </span>
                  </button>
                )}
              </div>
            )}

            {/* Matched Favorites Group */}
            {siteSearch.matchedFavorites.length > 0 && (
              <div>
                <div
                  className={`flex items-center justify-between px-2.5 pb-1 font-semibold text-[var(--text-muted)] ${fontScale.badge}`}
                >
                  <span>最愛看板</span>
                  <span className="font-mono-num">{siteSearch.matchedFavorites.length}</span>
                </div>
                <div className="space-y-0.5">
                  {siteSearch.matchedFavorites.map((board) => {
                    const active = isBoardRowActive(board.name);
                    const fav = isFavorite(board.name);
                    return (
                      <div
                        key={`fav-${board.name}`}
                        data-search-board={board.name}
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
                              className={`min-w-0 flex-1 truncate font-semibold ${fontScale.boardName} ${
                                active ? 'text-[var(--accent-strong)]' : 'text-[var(--text-primary)]'
                              }`}
                            >
                              {board.name}
                            </span>
                          </div>
                          <p
                            className={`mt-0.5 flex min-w-0 items-center gap-1.5 truncate text-[var(--text-secondary)] ${fontScale.subtitle}`}
                          >
                            {board.className && (
                              <span
                                className={`shrink-0 whitespace-nowrap rounded bg-[var(--bg-elevated)] px-1.5 py-[0.0625rem] text-[var(--text-muted)] ${fontScale.badge}`}
                              >
                                {board.className}
                              </span>
                            )}
                            <span className="min-w-0 truncate">{board.title || '自訂最愛看板'}</span>
                          </p>
                        </button>

                        <div className="ml-1.5 flex shrink-0 items-center gap-1.5">
                          {board.nuserRaw && (
                            <span
                              className={`font-mono-num shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 font-semibold ${fontScale.badge} ${getHotnessColor(
                                board.nuser,
                                board.nuserRaw,
                              )}`}
                            >
                              {board.nuserRaw}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              if (!fav) triggerIconPop(e.currentTarget);
                              toggleFavorite(board.name);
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
                  })}
                </div>
              </div>
            )}

            {/* Matched Site Boards Group (Live HotBoards + Curated Directory) */}
            {siteSearch.matchedSiteBoards.length > 0 && (
              <div>
                <div
                  className={`flex items-center justify-between px-2.5 pb-1 font-semibold text-[var(--text-muted)] ${fontScale.badge}`}
                >
                  <span>全站看板</span>
                  <span className="font-mono-num">{siteSearch.matchedSiteBoards.length}</span>
                </div>
                <div className="space-y-0.5">
                  {siteSearch.matchedSiteBoards.map((board) => {
                    const active = isBoardRowActive(board.name);
                    const fav = isFavorite(board.name);
                    return (
                      <div
                        key={`site-${board.name}`}
                        data-search-board={board.name}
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
                              className={`min-w-0 flex-1 truncate font-semibold ${fontScale.boardName} ${
                                active ? 'text-[var(--accent-strong)]' : 'text-[var(--text-primary)]'
                              }`}
                            >
                              {board.name}
                            </span>
                          </div>
                          <p
                            className={`mt-0.5 flex min-w-0 items-center gap-1.5 truncate text-[var(--text-secondary)] ${fontScale.subtitle}`}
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
                          {board.nuserRaw && (
                            <span
                              className={`font-mono-num shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 font-semibold ${fontScale.badge} ${getHotnessColor(
                                board.nuser,
                                board.nuserRaw,
                              )}`}
                            >
                              {board.nuserRaw}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              if (!fav) triggerIconPop(e.currentTarget);
                              toggleFavorite(board.name);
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
                  })}
                </div>
              </div>
            )}

            {/* Empty State when no local matches and query isn't a valid direct-jump board name */}
            {siteSearch.matchedFavorites.length === 0 &&
              siteSearch.matchedSiteBoards.length === 0 &&
              !canDirectJump && (
                <div className="px-4 py-10 text-center">
                  <p className="text-xs font-medium text-[var(--text-secondary)]">
                    找不到符合「{trimmed}」的看板
                  </p>
                  <p className="mt-1 text-[0.6875rem] text-[var(--text-muted)]">
                    可輸入完整英文板名（如 NTUcourse）即時查詢 PTT 全站看板
                  </p>
                </div>
              )}
          </div>
        )}

        {tab === 'favorites' && !isBoardSearchMode && (() => {
          const renderTopLevelFavoriteBoardRow = (name: string, idx: number, rowKey = name) => {
            const info = hotMap.get(name.toLowerCase()) ?? getDirectoryBoard(name);
            const displayName = info?.name || name;
            const active = isBoardRowActive(name);
            const unread = !batchReorderMode && isBoardUnread(name);
            const isDraggedRow = dragState !== null && dragState.fromIndex === idx;

            let siblingShiftY = 0;
            if (dragState !== null && !isDraggedRow) {
              if (
                dragState.fromIndex < dragState.toIndex &&
                idx > dragState.fromIndex &&
                idx <= dragState.toIndex
              ) {
                siblingShiftY = -dragState.draggedStride;
              } else if (
                dragState.fromIndex > dragState.toIndex &&
                idx >= dragState.toIndex &&
                idx < dragState.fromIndex
              ) {
                siblingShiftY = dragState.draggedStride;
              }
            }

            const rowTransformStyle: React.CSSProperties = isDraggedRow
              ? {
                  transform: `translate3d(0, ${dragState.translateY}px, 0) scale(1.015)`,
                  transition: 'none',
                  zIndex: 30,
                  position: 'relative',
                  willChange: 'transform',
                  WebkitTouchCallout: 'none',
                  WebkitUserSelect: 'none',
                  userSelect: 'none',
                }
              : dragState !== null
                ? {
                    transform: `translate3d(0, ${siblingShiftY}px, 0)`,
                    transition: 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
                    zIndex: 1,
                    position: 'relative',
                    WebkitTouchCallout: 'none',
                    WebkitUserSelect: 'none',
                    userSelect: 'none',
                  }
                : {
                    WebkitTouchCallout: 'none',
                    WebkitUserSelect: 'none',
                    userSelect: 'none',
                  };

            const rowPressHandlers = batchReorderMode
              ? {}
              : {
                  onTouchStart: (e: React.TouchEvent) => {
                    if (e.touches.length !== 1) {
                      cancelPendingHold();
                      return;
                    }
                    lastTouchTimeRef.current = Date.now();
                    const touch = e.touches[0];
                    startFavoritePress({
                      board: name,
                      index: idx,
                      channel: 'touch',
                      pointerId: null,
                      touchId: typeof touch.identifier === 'number' ? touch.identifier : null,
                      clientX: touch.clientX,
                      clientY: touch.clientY,
                      immediate: false,
                    });
                  },
                  onPointerDown: (e: React.PointerEvent) => {
                    if (e.pointerType === 'touch' || e.button !== 0) return;
                    lastPointerDownAtRef.current = Date.now();
                    startFavoritePress({
                      board: name,
                      index: idx,
                      channel: 'pointer',
                      pointerId: e.pointerId,
                      touchId: null,
                      clientX: e.clientX,
                      clientY: e.clientY,
                      immediate: false,
                    });
                  },
                  onMouseDown: (e: React.MouseEvent) => {
                    if (
                      e.button !== 0 ||
                      activeDragRef.current !== null ||
                      pendingHoldRef.current !== null ||
                      Date.now() - lastTouchTimeRef.current < 600 ||
                      Date.now() - lastPointerDownAtRef.current < 50
                    ) {
                      return;
                    }
                    startFavoritePress({
                      board: name,
                      index: idx,
                      channel: 'mouse',
                      pointerId: null,
                      touchId: null,
                      clientX: e.clientX,
                      clientY: e.clientY,
                      immediate: false,
                    });
                  },
                  onContextMenu: (e: React.MouseEvent) => {
                    e.preventDefault();
                    // Suppress touch-synthesized Android/iOS contextmenu during or right after touch hold/drag
                    if (
                      activeDragRef.current !== null ||
                      pendingHoldRef.current !== null ||
                      Date.now() - lastTouchTimeRef.current < 800
                    ) {
                      return;
                    }
                    clearWindowSelection();
                    setActionSheetBoard(name);
                  },
                };

            const handleDragStartProps = {
              onTouchStart: (e: React.TouchEvent) => {
                if (e.touches.length !== 1) return;
                e.stopPropagation();
                lastTouchTimeRef.current = Date.now();
                const touch = e.touches[0];
                startFavoritePress({
                  board: name,
                  index: idx,
                  channel: 'touch',
                  pointerId: null,
                  touchId: typeof touch.identifier === 'number' ? touch.identifier : null,
                  clientX: touch.clientX,
                  clientY: touch.clientY,
                  immediate: true,
                });
              },
              onPointerDown: (e: React.PointerEvent) => {
                if (e.pointerType === 'touch' || e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                lastPointerDownAtRef.current = Date.now();
                startFavoritePress({
                  board: name,
                  index: idx,
                  channel: 'pointer',
                  pointerId: e.pointerId,
                  touchId: null,
                  clientX: e.clientX,
                  clientY: e.clientY,
                  immediate: true,
                });
              },
              onMouseDown: (e: React.MouseEvent) => {
                if (
                  e.button !== 0 ||
                  activeDragRef.current !== null ||
                  Date.now() - lastTouchTimeRef.current < 600 ||
                  Date.now() - lastPointerDownAtRef.current < 50
                ) {
                  return;
                }
                e.preventDefault();
                e.stopPropagation();
                startFavoritePress({
                  board: name,
                  index: idx,
                  channel: 'mouse',
                  pointerId: null,
                  touchId: null,
                  clientX: e.clientX,
                  clientY: e.clientY,
                  immediate: true,
                });
              },
            };

            return (
              <div
                key={rowKey}
                ref={(el) => {
                  const k = name.toLowerCase();
                  if (el) {
                    favRowElsRef.current.set(k, el);
                  } else {
                    favRowElsRef.current.delete(k);
                  }
                }}
                data-favorite-board={name}
                data-board-unread={unread ? 'true' : undefined}
                data-dragging={isDraggedRow ? 'true' : undefined}
                style={rowTransformStyle}
                {...rowPressHandlers}
                className={`group no-touch-callout flex select-none items-center justify-between gap-2 rounded-xl px-2.5 motion-reduce:transition-none ${boardRowPadding} ${
                  isDraggedRow
                    ? 'border border-[var(--accent)] bg-[var(--bg-segment-active)] shadow-lg shadow-black/25 ring-2 ring-[var(--accent)]/25'
                    : active && !batchReorderMode
                      ? 'bg-[var(--bg-active)] text-[var(--text-primary)] transition-colors'
                      : 'transition-colors active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {batchReorderMode && (
                  <button
                    type="button"
                    data-drag-handle={name}
                    data-no-gesture="true"
                    data-no-swipe="true"
                    style={{ touchAction: 'none' }}
                    title="拖曳調整順序"
                    aria-label={`拖曳排序 ${displayName}`}
                    {...handleDragStartProps}
                    className="no-touch-callout -ml-1 flex h-9 w-8 shrink-0 cursor-grab select-none items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)] active:cursor-grabbing active:text-[var(--accent-strong)]"
                  >
                    <GripVertical className="h-4 w-4" />
                  </button>
                )}

                {batchReorderMode ? (
                  <div className="no-touch-callout min-w-0 flex-1 select-none text-left">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`min-w-0 flex-1 truncate font-semibold text-[var(--text-primary)] ${fontScale.boardName}`}
                      >
                        {displayName}
                      </span>
                    </div>
                    <p
                      className={`${isUltraDensity ? 'mt-0' : 'mt-0.5'} flex min-w-0 items-center gap-1.5 truncate text-[var(--text-secondary)] ${fontScale.subtitle}`}
                    >
                      {info?.className && (
                        <span
                          className={`shrink-0 whitespace-nowrap rounded bg-[var(--bg-elevated)] px-1.5 py-[0.0625rem] text-[var(--text-muted)] ${fontScale.badge}`}
                        >
                          {info.className}
                        </span>
                      )}
                      <span className="min-w-0 truncate">{info?.title || '自訂最愛看板'}</span>
                    </p>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={(e) => {
                      if (
                        isRowClickSuppressed() ||
                        activeDragRef.current !== null
                      ) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                      }
                      onSelectBoard(displayName);
                    }}
                    className="no-touch-callout min-w-0 flex-1 select-none text-left"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`min-w-0 truncate font-semibold ${fontScale.boardName} ${
                          active ? 'text-[var(--accent-strong)]' : 'text-[var(--text-primary)]'
                        }`}
                      >
                        {displayName}
                      </span>
                      {unread && (
                        <BoardUnreadIndicator
                          style={settings.pushColorStyle}
                          testId={`board-unread-${name}`}
                        />
                      )}
                    </div>
                    <p
                      className={`${isUltraDensity ? 'mt-0' : 'mt-0.5'} flex min-w-0 items-center gap-1.5 truncate text-[var(--text-secondary)] ${fontScale.subtitle}`}
                    >
                      {info?.className && (
                        <span
                          className={`shrink-0 whitespace-nowrap rounded bg-[var(--bg-elevated)] px-1.5 py-[0.0625rem] text-[var(--text-muted)] ${fontScale.badge}`}
                        >
                          {info.className}
                        </span>
                      )}
                      <span className="min-w-0 truncate">{info?.title || '自訂最愛看板'}</span>
                    </p>
                  </button>
                )}

                <div className="ml-1 flex shrink-0 items-center">
                  {batchReorderMode ? (
                    <button
                      type="button"
                      onClick={() => toggleFavorite(name)}
                      title="移出我的最愛"
                      aria-label={`移出我的最愛 ${displayName}`}
                      className="flex h-10 w-10 items-center justify-center rounded-lg text-[var(--text-muted)] transition active:scale-95 hover:bg-rose-500/15 hover:text-rose-400 md:h-8 md:w-8"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  ) : (
                    info?.nuserRaw && (
                      <span
                        className={`font-mono-num shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 font-semibold ${fontScale.badge} ${getHotnessColor(
                          info.nuser,
                          info.nuserRaw,
                        )}`}
                      >
                        {info.nuserRaw}
                      </span>
                    )
                  )}
                </div>
              </div>
            );
          };

          const renderFavoriteSeparatorNode = (
            pathKey: string,
            options?: { ordinal: number; precedingTopBoards: number },
          ): React.ReactNode => {
            const isTopLevel = options !== undefined;
            if (!isTopLevel) {
              return (
                <div
                  key={`nested-sep-${pathKey}`}
                  role="separator"
                  data-favorite-separator="true"
                  data-favorite-nested="true"
                  className="no-touch-callout flex select-none items-center gap-2 px-2 py-2"
                >
                  <span
                    aria-hidden="true"
                    className="h-px flex-1 bg-gradient-to-r from-transparent via-[var(--border-strong)]/45 to-[var(--border-strong)]/70"
                  />
                  <span
                    aria-hidden="true"
                    className="h-1 w-1 shrink-0 rounded-full bg-[var(--border-strong)]/80"
                  />
                  <span
                    aria-hidden="true"
                    className="h-px flex-1 bg-gradient-to-l from-transparent via-[var(--border-strong)]/45 to-[var(--border-strong)]/70"
                  />
                </div>
              );
            }

            const { ordinal, precedingTopBoards } = options;
            let sepShiftY = 0;
            if (dragState !== null) {
              if (
                dragState.fromIndex < dragState.toIndex &&
                precedingTopBoards > dragState.fromIndex &&
                precedingTopBoards <= dragState.toIndex
              ) {
                sepShiftY = -dragState.draggedStride;
              } else if (
                dragState.fromIndex > dragState.toIndex &&
                precedingTopBoards > dragState.toIndex &&
                precedingTopBoards <= dragState.fromIndex
              ) {
                sepShiftY = dragState.draggedStride;
              }
            }
            const sepTransformStyle: React.CSSProperties | undefined =
              dragState !== null
                ? {
                    transform: `translate3d(0, ${sepShiftY}px, 0)`,
                    transition: 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
                    zIndex: 1,
                    position: 'relative',
                    WebkitTouchCallout: 'none',
                    WebkitUserSelect: 'none',
                    userSelect: 'none',
                  }
                : undefined;

            const interactive = canManageSeparators && !batchReorderMode;
            return (
              <div
                key={`top-sep-${pathKey}-${ordinal}`}
                role="separator"
                aria-label="分隔線"
                data-favorite-separator="true"
                data-separator-ordinal={ordinal}
                data-testid={`fav-separator-${ordinal}`}
                style={sepTransformStyle}
                onContextMenu={
                  interactive
                    ? (e) => {
                        e.preventDefault();
                        clearSeparatorHold();
                        setActionSheetSeparator(ordinal);
                      }
                    : undefined
                }
                onTouchStart={
                  interactive
                    ? (e) => {
                        const t = e.touches[0];
                        if (!t) return;
                        clearSeparatorHold();
                        separatorHoldTimerRef.current = {
                          x: t.clientX,
                          y: t.clientY,
                          timer: setTimeout(() => {
                            separatorHoldTimerRef.current = null;
                            tryVibrate(12);
                            setActionSheetSeparator(ordinal);
                          }, FAV_LONG_PRESS_DELAY_MS),
                        };
                      }
                    : undefined
                }
                onTouchMove={
                  interactive
                    ? (e) => {
                        const hold = separatorHoldTimerRef.current;
                        const t = e.touches[0];
                        if (!hold || !t) return;
                        if (
                          Math.abs(t.clientX - hold.x) > FAV_HOLD_CANCEL_MOVE_PX ||
                          Math.abs(t.clientY - hold.y) > FAV_HOLD_CANCEL_MOVE_PX
                        ) {
                          clearSeparatorHold();
                        }
                      }
                    : undefined
                }
                onTouchEnd={interactive ? clearSeparatorHold : undefined}
                onTouchCancel={interactive ? clearSeparatorHold : undefined}
                className={`group no-touch-callout relative flex select-none items-center rounded-xl px-2.5 transition-colors motion-reduce:transition-none ${
                  isUltraDensity ? 'min-h-[1.75rem] py-1.5' : 'min-h-[2rem] py-2'
                } ${interactive ? 'hover:bg-[var(--bg-hover)]/60' : ''}`}
              >
                <div
                  className={`flex min-w-0 flex-1 items-center gap-2.5 px-1 ${
                    batchReorderMode && canManageSeparators ? 'pl-9' : ''
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="h-px flex-1 bg-gradient-to-r from-transparent via-[var(--border-strong)]/65 to-[var(--border-strong)]/90"
                  />
                  <span className="shrink-0 text-[0.625rem] font-medium tracking-[0.18em] text-[var(--text-muted)]/75 transition-colors group-hover:text-[var(--text-secondary)]">
                    分隔線
                  </span>
                  <span
                    aria-hidden="true"
                    className="h-px flex-1 bg-gradient-to-l from-transparent via-[var(--border-strong)]/65 to-[var(--border-strong)]/90"
                  />
                </div>
                {canManageSeparators && (
                  <button
                    type="button"
                    disabled={separatorBusy}
                    onClick={(e) => {
                      e.stopPropagation();
                      clearSeparatorHold();
                      void removeFavoriteSeparator(ordinal);
                    }}
                    title="移除分隔線"
                    aria-label="移除分隔線"
                    data-testid={`fav-separator-remove-${ordinal}`}
                    className={`flex shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition active:scale-95 hover:bg-rose-500/15 hover:text-rose-400 disabled:opacity-40 ${
                      batchReorderMode
                        ? 'ml-1 h-8 w-10 md:h-7 md:w-8'
                        : 'hidden h-6 w-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 md:absolute md:right-1.5 md:flex'
                    }`}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          };

          const renderNestedTreeNode = (
            node: FavoriteTreeNode,
            pathKey: string,
            stableFolderKey?: string,
          ): React.ReactNode => {
            if (node.kind === 'folder') {
              return renderFavoriteFolderNode(node, pathKey, stableFolderKey ?? `${node.title}#0`);
            }
            if (node.kind === 'separator') {
              return renderFavoriteSeparatorNode(pathKey);
            }
            const info = hotMap.get(node.board.toLowerCase()) ?? getDirectoryBoard(node.board);
            const displayName = info?.name || node.board;
            const active = isBoardRowActive(node.board);
            const unread = isBoardUnread(node.board);
            return (
              <div
                key={`nested-board-${pathKey}-${node.board}`}
                data-favorite-board={node.board}
                data-favorite-nested="true"
                data-board-unread={unread ? 'true' : undefined}
                className={`group no-touch-callout flex select-none items-center justify-between gap-2 rounded-xl px-2.5 transition-colors ${boardRowPadding} ${
                  active
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectBoard(displayName)}
                  className="no-touch-callout min-w-0 flex-1 select-none text-left"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={`min-w-0 truncate font-semibold ${fontScale.boardName} ${
                        active ? 'text-[var(--accent-strong)]' : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {displayName}
                    </span>
                    {unread && (
                      <BoardUnreadIndicator
                        style={settings.pushColorStyle}
                        testId={`board-unread-${node.board}`}
                      />
                    )}
                  </div>
                  <p
                    className={`${isUltraDensity ? 'mt-0' : 'mt-0.5'} flex min-w-0 items-center gap-1.5 truncate text-[var(--text-secondary)] ${fontScale.subtitle}`}
                  >
                    {info?.className && (
                      <span
                        className={`shrink-0 whitespace-nowrap rounded bg-[var(--bg-elevated)] px-1.5 py-[0.0625rem] text-[var(--text-muted)] ${fontScale.badge}`}
                      >
                        {info.className}
                      </span>
                    )}
                    <span className="min-w-0 truncate">{info?.title || '自訂最愛看板'}</span>
                  </p>
                </button>
                {info?.nuserRaw && (
                  <div className="ml-1 flex shrink-0 items-center">
                    <span
                      className={`font-mono-num shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 font-semibold ${fontScale.badge} ${getHotnessColor(
                        info.nuser,
                        info.nuserRaw,
                      )}`}
                    >
                      {info.nuserRaw}
                    </span>
                  </div>
                )}
              </div>
            );
          };

          const renderFavoriteFolderNode = (
            folder: FavoriteFolderItem,
            pathKey: string,
            stableFolderKey: string,
            precedingTopBoards?: number,
          ): React.ReactNode => {
            const isExpanded = Boolean(expandedFolders[stableFolderKey]);
            const boardCount = countFavoriteFolderBoards(folder);
            const folderUnread = !isExpanded && folderHasUnreadBoard(folder, isBoardUnread);
            const childTitleOrdinals = new Map<string, number>();
            let folderShiftY = 0;
            const isTopLevelFolder = precedingTopBoards !== undefined;
            if (isTopLevelFolder && dragState !== null) {
              if (
                dragState.fromIndex < dragState.toIndex &&
                precedingTopBoards > dragState.fromIndex &&
                precedingTopBoards <= dragState.toIndex
              ) {
                folderShiftY = -dragState.draggedStride;
              } else if (
                dragState.fromIndex > dragState.toIndex &&
                precedingTopBoards > dragState.toIndex &&
                precedingTopBoards <= dragState.fromIndex
              ) {
                folderShiftY = dragState.draggedStride;
              }
            }
            const folderTransformStyle: React.CSSProperties | undefined =
              isTopLevelFolder && dragState !== null
                ? {
                    transform: `translate3d(0, ${folderShiftY}px, 0)`,
                    transition: 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
                    zIndex: 1,
                    position: 'relative',
                    WebkitTouchCallout: 'none',
                    WebkitUserSelect: 'none',
                    userSelect: 'none',
                  }
                : undefined;
            return (
              <div
                key={`folder-${stableFolderKey}`}
                data-favorite-folder={folder.title}
                style={folderTransformStyle}
                className="space-y-1 motion-reduce:transition-none"
              >
                <button
                  type="button"
                  data-testid={`fav-folder-${pathKey}`}
                  data-folder-title={folder.title}
                  data-folder-key={stableFolderKey}
                  aria-expanded={isExpanded}
                  onClick={() => toggleFolderExpanded(stableFolderKey)}
                  className={`no-touch-callout group flex w-full select-none items-center justify-between gap-2 rounded-xl px-2.5 text-left transition-colors ${
                    isUltraDensity ? 'py-1.5' : 'min-h-[2.75rem] py-2'
                  } ${
                    isExpanded
                      ? 'bg-[var(--bg-elevated)]/80 text-[var(--text-primary)]'
                      : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400">
                      {isExpanded ? (
                        <FolderOpen className="h-4 w-4 shrink-0" />
                      ) : (
                        <Folder className="h-4 w-4 shrink-0" />
                      )}
                    </span>
                    <span
                      className={`min-w-0 truncate font-semibold text-[var(--text-primary)] ${fontScale.boardName}`}
                    >
                      {folder.title}
                    </span>
                    {folderUnread && (
                      <BoardUnreadIndicator
                        style={settings.pushColorStyle}
                        title="目錄內有未讀新文章"
                        ariaLabel="目錄內有未讀新文章"
                        testId={`folder-unread-${pathKey}`}
                      />
                    )}
                  </div>
                  <div className="ml-1 flex shrink-0 items-center gap-1.5">
                    <span
                      className={`font-mono-num shrink-0 whitespace-nowrap rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 font-medium text-[var(--text-muted)] ${fontScale.badge}`}
                    >
                      {boardCount} 板
                    </span>
                    {isExpanded ? (
                      <ChevronDown className="h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform" />
                    ) : (
                      <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform" />
                    )}
                  </div>
                </button>

                {isExpanded && (
                  <div
                    data-testid={`fav-folder-items-${pathKey}`}
                    className="ml-3 space-y-1 border-l-2 border-[var(--border-subtle)]/70 pl-2.5"
                  >
                    {folder.items.length === 0 ? (
                      <div
                        className={`no-touch-callout select-none rounded-xl px-2.5 py-2 text-[var(--text-muted)] ${fontScale.subtitle}`}
                      >
                        此目錄目前沒有看板
                      </div>
                    ) : (
                      folder.items.map((child, childIdx) => {
                        let childStableKey: string | undefined;
                        if (child.kind === 'folder') {
                          const ord = childTitleOrdinals.get(child.title) ?? 0;
                          childTitleOrdinals.set(child.title, ord + 1);
                          childStableKey = `${stableFolderKey}/${child.title}#${ord}`;
                        }
                        return renderNestedTreeNode(child, `${pathKey}-${childIdx}`, childStableKey);
                      })
                    )}
                  </div>
                )}
              </div>
            );
          };

          let topBoardCursor = 0;
          let topSeparatorCursor = 0;
          const topFolderTitleOrdinals = new Map<string, number>();

          return (
            <div ref={favListRef} className="no-touch-callout relative select-none space-y-0.5">
              {batchReorderMode && (reorderableFavorites.length > 0 || hasFavoriteSeparators) && (
                <div className="px-2.5 pb-1 text-[0.6875rem] text-[var(--text-muted)]">
                  {hasFavoriteFolders
                    ? '拖曳左側把手調整頂層看板順序，或點右側 × 移出最愛（自訂目錄會保留於 PTT 中）'
                    : hasFavoriteSeparators
                      ? '拖曳左側把手調整順序，或點右側 × 移出看板與分隔線'
                      : '拖曳左側把手調整順序，或點右側 × 移出最愛'}
                </div>
              )}
              {dragState && (
                <div
                  aria-hidden="true"
                  data-drag-target-slot={dragState.toIndex}
                  style={{
                    top: `${dragState.targetSlotTop}px`,
                    height: `${dragState.draggedHeight}px`,
                    transition: 'top 160ms cubic-bezier(0.22, 1, 0.36, 1)',
                  }}
                  className="pointer-events-none absolute inset-x-0 z-0 rounded-xl border border-dashed border-[var(--accent)]/60 bg-[var(--accent-soft)]/50 motion-reduce:transition-none"
                />
              )}
              {favorites.length === 0 && !hasFavoriteStructure ? (
                syncingFavorites && !isPttFavorites ? (
                  <div className="space-y-2 p-2">
                    {Array.from({ length: 6 }).map((_, i) => (
                      <div
                        key={i}
                        className="h-12 animate-pulse rounded-xl bg-[var(--bg-elevated)]"
                      />
                    ))}
                  </div>
                ) : (
                  <div className="px-4 py-12 text-center">
                    <Star className="mx-auto mb-2 h-8 w-8 text-[var(--text-muted)] opacity-40" />
                    <p className="text-xs font-medium text-[var(--text-secondary)]">
                      {isSignedIn || isPttFavorites
                        ? 'PTT 我的最愛目前沒有看板'
                        : '尚未加入最愛看板'}
                    </p>
                    <p className="mt-1 text-[0.6875rem] text-[var(--text-muted)]">
                      可至熱門看板、分類目錄或搜尋頁點擊 ★ 加入
                    </p>
                  </div>
                )
              ) : ((hasFavoriteStructure && !batchReorderMode) ||
                  (hasFavoriteSeparators && batchReorderMode)) &&
                favoriteTree ? (
                favoriteTree.map((node, treeIdx) => {
                  if (node.kind === 'folder') {
                    if (batchReorderMode) return null;
                    const ord = topFolderTitleOrdinals.get(node.title) ?? 0;
                    topFolderTitleOrdinals.set(node.title, ord + 1);
                    return renderFavoriteFolderNode(
                      node,
                      String(treeIdx),
                      `${node.title}#${ord}`,
                      topBoardCursor,
                    );
                  }
                  if (node.kind === 'separator') {
                    const ordinal = topSeparatorCursor++;
                    return renderFavoriteSeparatorNode(String(treeIdx), {
                      ordinal,
                      precedingTopBoards: topBoardCursor,
                    });
                  }
                  const idx = topBoardCursor++;
                  return renderTopLevelFavoriteBoardRow(
                    node.board,
                    idx,
                    `top-board-${treeIdx}-${node.board}`,
                  );
                })
              ) : (
                reorderableFavorites.map((name, idx) => renderTopLevelFavoriteBoardRow(name, idx))
              )}
              {batchReorderMode && canManageSeparators && (
                <div className="px-1 pt-2">
                  <button
                    type="button"
                    disabled={separatorBusy}
                    data-testid="fav-batch-add-separator"
                    onClick={() => void addFavoriteSeparator(null, 'after')}
                    className="flex min-h-[2.375rem] w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border-strong)]/65 bg-transparent px-3 py-2 text-xs font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)]/35 hover:text-[var(--accent-strong)] active:scale-[0.99] disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span>新增分隔線</span>
                  </button>
                </div>
              )}
            </div>
          );
        })()}

        {tab === 'hot' && !isBoardSearchMode && (
          <div className="space-y-1.5">
            {/* Compact Ranking / Category Directory Sub-Switcher (mirrors www.ptt.cc 熱門看板 / 分類看板) */}
            <div className="flex items-center gap-1.5 px-0.5 pt-0.5">
              <button
                type="button"
                data-testid="boards-hot-mode-ranking"
                onClick={() => setHotSubMode('ranking')}
                aria-pressed={hotSubMode === 'ranking'}
                className={`inline-flex min-h-[2rem] flex-1 items-center justify-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs transition active:scale-[0.99] ${
                  hotSubMode === 'ranking'
                    ? 'border-[var(--accent)]/50 bg-[var(--accent-soft)] font-semibold text-[var(--accent-strong)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Flame className="h-3.5 w-3.5 shrink-0" />
                <span>熱門排行</span>
              </button>
              <button
                type="button"
                data-testid="boards-hot-mode-cls"
                onClick={() => setHotSubMode('cls')}
                aria-pressed={hotSubMode === 'cls'}
                className={`inline-flex min-h-[2rem] flex-1 items-center justify-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs transition active:scale-[0.99] ${
                  hotSubMode === 'cls'
                    ? 'border-[var(--accent)]/50 bg-[var(--accent-soft)] font-semibold text-[var(--accent-strong)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <FolderTree className="h-3.5 w-3.5 shrink-0" />
                <span>分類目錄</span>
              </button>
            </div>

            {hotSubMode === 'cls' ? (
              <BoardClassBrowser
                path={clsPath}
                entries={currentClsEntries}
                loading={clsLoading}
                error={clsError}
                isUltraDensity={isUltraDensity}
                boardRowPadding={boardRowPadding}
                fontScale={fontScale}
                isBoardRowActive={isBoardRowActive}
                isFavorite={isFavorite}
                getHotnessColor={getHotnessColor}
                onEnterClass={handleEnterClass}
                onNavigateBreadcrumb={handleNavigateBreadcrumb}
                onRetry={handleRetryBoardClass}
                onSelectBoard={onSelectBoard}
                onToggleFavorite={toggleFavorite}
              />
            ) : (
              <div className="space-y-0.5">
                {hotError && (
                  <div className="m-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                    {hotError}
                  </div>
                )}
                {loadingHot && hotBoards.length === 0 ? (
                  <div className="space-y-2 p-2">
                    {Array.from({ length: 10 }).map((_, i) => (
                      <div
                        key={i}
                        className="h-12 animate-pulse rounded-xl bg-[var(--bg-elevated)]"
                      />
                    ))}
                  </div>
                ) : (
                  hotBoards.map((board, idx) => (
                    <HotBoardRow
                      key={board.name}
                      board={board}
                      rank={idx + 1}
                      active={isBoardRowActive(board.name)}
                      fav={isFavorite(board.name)}
                      isUltraDensity={isUltraDensity}
                      boardRowPadding={boardRowPadding}
                      fontScale={fontScale}
                      onSelectBoard={onSelectBoard}
                      onToggleFavorite={toggleFavorite}
                    />
                  ))
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'bookmarks' && (
          <div className="space-y-1 pt-1">
            {filteredBookmarks.length === 0 ? (
              <div className="px-4 py-12 text-center">
                <Bookmark className="mx-auto mb-2 h-8 w-8 text-[var(--text-muted)] opacity-40" />
                <p className="text-xs font-medium text-[var(--text-secondary)]">
                  {bookmarks.length === 0 ? '尚未收藏任何文章' : '找不到符合的收藏文章'}
                </p>
                {bookmarks.length === 0 && (
                  <p className="mt-1 text-[0.6875rem] text-[var(--text-muted)]">
                    閱讀文章時點選書籤圖示，即可離線保留清單隨時重看
                  </p>
                )}
              </div>
            ) : (
              filteredBookmarks.map((bm) => (
                <BookmarkItemRow
                  key={`${bm.board}:${bm.id}`}
                  bookmark={bm}
                  isUltraDensity={isUltraDensity}
                  boardItemPadding={boardItemPadding}
                  fontScale={fontScale}
                  onSelectBookmark={onSelectBookmark}
                  onToggleBookmark={toggleBookmark}
                />
              ))
            )}
          </div>
        )}

        {tab === 'history' && (
          <div className="space-y-1 pt-1">
            {history.length > 0 && (
              <div className="flex items-center justify-between gap-2 px-2.5 pb-1 text-[0.6875rem] text-[var(--text-muted)]">
                <span>最近閱讀 {history.length} 篇</span>
                {confirmClearHistory ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setConfirmClearHistory(false)}
                      className="min-h-[2rem] rounded-lg bg-[var(--bg-elevated)] px-2 py-1 text-xs font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmClearHistory(false);
                        clearHistory();
                      }}
                      className="min-h-[2rem] rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-bold text-white transition active:scale-95"
                    >
                      確認清除？
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearHistory(true)}
                    className="min-h-[2rem] rounded-lg px-2 py-1 text-xs font-medium text-rose-400 transition active:scale-95 hover:bg-rose-500/10"
                  >
                    清除紀錄
                  </button>
                )}
              </div>
            )}
            {filteredHistory.length === 0 ? (
              <div className="px-4 py-12 text-center">
                <Clock className="mx-auto mb-2 h-8 w-8 text-[var(--text-muted)] opacity-40" />
                <p className="text-xs font-medium text-[var(--text-secondary)]">
                  {history.length === 0 ? '尚無瀏覽紀錄' : '找不到符合的瀏覽紀錄'}
                </p>
                {history.length === 0 && (
                  <p className="mt-1 text-[0.6875rem] text-[var(--text-muted)]">
                    閱讀過的文章會自動保留最近 100 篇，方便隨時回頭查看
                  </p>
                )}
              </div>
            ) : (
              filteredHistory.map((item) => (
                <HistoryItemRow
                  key={`${item.board}:${item.id}`}
                  item={item}
                  isUltraDensity={isUltraDensity}
                  boardItemPadding={boardItemPadding}
                  fontScale={fontScale}
                  onSelectBookmark={onSelectBookmark}
                  onRemoveHistoryItem={removeHistoryItem}
                />
              ))
            )}
          </div>
        )}
          </div>
        </div>
      </div>

      {/* Long-Press / Right-Click Favorite Board Action Bottom Sheet */}
      {actionSheetBoard && (() => {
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
                  className="no-touch-callout flex h-10 w-10 shrink-0 select-none items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* Actions */}
              <div
                ref={boardActionSwipe.scrollRef}
                className="no-touch-callout mt-2.5 flex-1 select-none space-y-1 overflow-y-auto overscroll-contain pb-3 sm:pb-0"
              >
                {showMarkAllRead && actionBoardLatest && (
                  <button
                    type="button"
                    data-testid="fav-action-mark-all-read"
                    onClick={() => {
                      markBoardReadUpTo(boardName, actionBoardLatest.id);
                      closeActionSheet();
                    }}
                    className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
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
                    className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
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
                    className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
                  >
                    <GripVertical className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                    批次拖曳排序
                  </button>
                )}

                {canManageSeparators && (
                  <div className="no-touch-callout flex min-h-[2.75rem] select-none items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-sm font-medium text-[var(--text-primary)]">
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
                    className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10"
                  >
                    <Trash2 className="h-4 w-4 shrink-0" />
                    移出我的最愛
                  </button>
                </div>
              </div>
          </BottomSheet>
        );
      })()}

      {/* Long-Press / Right-Click Favorite Separator Action Bottom Sheet */}
      {actionSheetSeparator !== null && canManageSeparators && (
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
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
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
                className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10 disabled:opacity-50"
              >
                <Trash2 className="h-4 w-4 shrink-0" />
                移除分隔線
              </button>
            </div>
        </BottomSheet>
      )}
    </div>
  );
});

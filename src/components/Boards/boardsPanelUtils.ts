import type {
  BoardPageResponse,
  FavoriteFolderItem,
  FavoriteTreeNode,
} from '../../../shared/types';
import { getDirectoryBoard } from '../../data/pttBoardDirectory';
import type { FontSizeScale } from '../../store/useAppStore';

export type BoardTab = 'favorites' | 'hot' | 'cls' | 'bookmarks' | 'history';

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

export const SCALED_BOARD_FONT_CLASSES: BoardFontScaleConfig = {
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
export const DEFAULT_FAV_ROW_STRIDE_PX = 56;
export const DEFAULT_FAV_ROW_HEIGHT_PX = 54;

export interface MeasuredRowSlot {
  top: number;
  localTop: number;
  height: number;
  midY: number;
}

export interface ActiveDragVisualState {
  board: string;
  fromIndex: number;
  toIndex: number;
  translateY: number;
  draggedHeight: number;
  draggedStride: number;
  targetSlotTop: number;
  hasMovedForDrag: boolean;
}

export interface ActiveDragSession {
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

export interface PendingHoldSession {
  board: string;
  index: number;
  channel: 'touch' | 'pointer' | 'mouse';
  pointerId: number | null;
  touchId: number | null;
  startClientX: number;
  startClientY: number;
  timer: ReturnType<typeof setTimeout>;
}

export function getTouchPoint(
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

export function measureFavoriteRows(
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

export function computeTargetIndex(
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

export function computeTargetSlotTop(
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

export const BOARD_TABS: readonly BoardTab[] = ['favorites', 'hot', 'cls', 'bookmarks', 'history'];

export type LiveBoardProbe =
  | { status: 'checking'; query: string }
  | { status: 'found'; query: string; board: string; subtitle: string; className?: string }
  | { status: 'not_found'; query: string }
  | { status: 'error'; query: string };

export const LIVE_PROBE_DEBOUNCE_MS = 350;

export function extractCanonicalBoardName(res: BoardPageResponse, fallback: string): string {
  const items = [...res.articles, ...res.pinnedArticles];
  for (const item of items) {
    if (!item.url) continue;
    const match = /\/bbs\/([A-Za-z0-9_.-]{1,32})\//i.exec(item.url);
    if (match?.[1]) return match[1];
  }
  return res.board || fallback;
}

export function extractLiveBoardSubtitle(res: BoardPageResponse, canonicalBoard: string): {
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

export function countFavoriteFolderBoards(folder: FavoriteFolderItem): number {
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

export function collectActiveFavoriteBoards(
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

export function folderHasUnreadBoard(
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

export function getHotnessColor(nuser: number, raw: string): string {
  if (raw === '爆' || nuser >= 5000) return 'text-fuchsia-400 bg-fuchsia-500/15';
  if (nuser >= 1000) return 'text-rose-400 bg-rose-500/15';
  if (nuser >= 300 || raw === 'HOT') return 'text-amber-400 bg-amber-500/15';
  return 'text-[var(--text-secondary)] bg-[var(--bg-elevated)]';
}

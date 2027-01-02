import { Capacitor } from '@capacitor/core';
import type { FavoriteTreeNode } from '../../shared/types';

export type AppTheme = 'dark' | 'oled' | 'light';
export type FontSizeScale = 'sm' | 'md' | 'lg' | 'xl';
export type PushColorStyle = 'modern' | 'classic';
export type ReaderDockSide = 'right' | 'left';
export type ReaderWidth = 'standard' | 'wide' | 'full';
export type LayoutMode = 'auto' | 'single';
export type ReadTitleStyle = 'distinct' | 'subtle';
export type HotFeedLayout = 'mixed' | 'by-board';
export type HotGroupSort = 'hot' | 'favorites' | 'popularity';
export type StartupPage = 'hot' | 'favorites' | 'hot_boards' | 'last_board';

export const FONT_SCALE_MIN = 75;
export const FONT_SCALE_MAX = 150;
export const FONT_SCALE_STEP = 5;
export const DEFAULT_FONT_SCALE = 100;

export function clampFontScale(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_FONT_SCALE;
  }
  const clamped = Math.max(FONT_SCALE_MIN, Math.min(FONT_SCALE_MAX, value));
  const stepped = Math.round(clamped / FONT_SCALE_STEP) * FONT_SCALE_STEP;
  return Math.max(FONT_SCALE_MIN, Math.min(FONT_SCALE_MAX, stepped));
}

export function legacyFontSizeToScale(size: FontSizeScale): number {
  switch (size) {
    case 'sm':
      return 85;
    case 'lg':
      return 115;
    case 'xl':
      return 130;
    case 'md':
    default:
      return 100;
  }
}

export function scaleToLegacyFontSize(scale: number): FontSizeScale {
  if (scale <= 92) return 'sm';
  if (scale <= 107) return 'md';
  if (scale <= 122) return 'lg';
  return 'xl';
}

export function detectPlatformAttr(): 'ios' | 'android' | 'web' {
  try {
    const cap = Capacitor.getPlatform();
    if (cap === 'ios' || cap === 'android') return cap;
    if (typeof navigator !== 'undefined') {
      const ua = navigator.userAgent || '';
      if (
        /iPhone|iPad|iPod/i.test(ua) ||
        (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
      ) {
        return 'ios';
      }
      if (/Android/i.test(ua)) return 'android';
    }
  } catch {
    // ignore
  }
  return 'web';
}

if (typeof document !== 'undefined') {
  document.documentElement.setAttribute('data-platform', detectPlatformAttr());
}

export interface BookmarkedArticle {
  id: string;
  board: string;
  title: string;
  author: string;
  date: string;
  savedAt: number;
}

export interface ReadingHistoryEntry {
  id: string;
  board: string;
  title: string;
  author: string;
  date: string;
  visitedAt: number;
}

export interface BoardReadWatermark {
  /** Unix publish timestamp (seconds) from PTT article ID (`M.<ts>.A.xxx` / `G.<ts>.A.xxx`). */
  ts: number;
  /** Canonical normalized article ID (without `.html`) used for deterministic same-second ordering. */
  id: string;
}

export interface BoardReadUndoSnapshot {
  board: string;
  prevWatermark: BoardReadWatermark | null;
  prevLatestRead?: BoardReadWatermark | null;
  removedReadIds: Record<string, number>;
  removedReadPushScores?: Record<string, number>;
}

export interface BoardLatestArticleRef {
  id: string;
  ts: number;
}

export interface AppSettings {
  theme: AppTheme;
  fontSize: FontSizeScale;
  fontScale: number;
  articleFontScale: number | null;
  pushColorStyle: PushColorStyle;
  readerDockSide: ReaderDockSide;
  readerWidth: ReaderWidth;
  layoutMode: LayoutMode;
  readTitleStyle: ReadTitleStyle;
  hideHotThumbnails: boolean;
  showBoardUnreadIndicator: boolean;
  /** Internal toggle (not exposed in Settings UI yet) for showing `+N` / `新推` on read article rows. */
  showArticleNewPushIndicator: boolean;
  autoLoadImages: boolean;
  showLinkPreviews: boolean;
  mergeConsecutivePushes: boolean;
  highlightSameIpPushes: boolean;
  autoTrackPosts: boolean;
  autoTrackPushes: boolean;
  notifyTrackedUpdates: boolean;
  dailyAutoLogin: boolean;
  reverseArticleList: boolean;
  over18Confirmed: boolean;
  pwaBannerDismissed: boolean;
  appendPostSignature: boolean;
  hotFeedLayout: HotFeedLayout;
  hotGroupSort: HotGroupSort;
  startupPage: StartupPage;
  boardPushThresholds: Record<string, number>;
}

export const DEFAULT_BOARD_PUSH_THRESHOLD = 30;
export const MIN_BOARD_PUSH_THRESHOLD = 1;
export const MAX_BOARD_PUSH_THRESHOLD = 99;
export const BOARD_PUSH_THRESHOLD_PRESETS = [5, 10, 15, 20, 30, 50] as const;
export const MAX_BOARD_PUSH_THRESHOLD_ENTRIES = 200;

export interface PersistedState {
  favorites: string[];
  pttFavorites: string[] | null;
  pttFavoritesOwner: string | null;
  pttFavoriteTree: FavoriteTreeNode[] | null;
  bookmarks: BookmarkedArticle[];
  history: ReadingHistoryEntry[];
  readIds: Record<string, number>;
  /** Last seen PTT `.nrec` push-score bucket (`-100..100`) per actually-opened `board:id`. */
  readPushScores: Record<string, number>;
  boardReadWatermarks: Record<string, BoardReadWatermark>;
  boardLatestRead: Record<string, BoardReadWatermark>;
  lastReadFloors: Record<string, number>;
  blockedAuthors: string[];
  blockedKeywords: string[];
  blockedBoards: string[];
  hiddenArticleKeys: string[];
  hiddenPushKeys: string[];
  settings: AppSettings;
}

export type FavoriteSyncPhase = 'idle' | 'waiting_reconnect' | 'saving' | 'saved' | 'error';

export interface FavoriteSyncState {
  phase: FavoriteSyncPhase;
  action?: 'add' | 'remove' | 'move';
  message?: string;
  pendingCount: number;
}

export interface FavoriteSyncDelegate {
  /**
   * Returns the signed-in username whenever the user has an active or saved/reconnecting account
   * (`accountState !== 'logged_out'`, i.e. `connected | reconnecting | offline_ready`).
   * Falls back to `getAuthenticatedUser` if omitted for backwards compatibility.
   */
  getSignedInUser?: () => string | null;
  /** Legacy getter kept for backwards compatibility with existing callers/tests. */
  getAuthenticatedUser?: () => string | null;
  /**
   * Returns true ONLY when the live BBS socket is currently connected & authenticated,
   * so the store can distinguish `'waiting_reconnect'` from `'saving'`.
   */
  isConnected?: () => boolean;
  /**
   * Optional subscription callback (e.g. `pttBbsSession.subscribe`) for 0ms transitions
   * from `'waiting_reconnect'` -> `'saving'` as soon as auto-reconnect succeeds.
   */
  subscribeConnection?: (listener: () => void) => () => void;
  addFavoriteBoard?: (board: string) => Promise<void>;
  removeFavoriteBoard?: (board: string) => Promise<void>;
  moveBoard?: (board: string, toIndex: number) => Promise<string[] | void>;
  addFavoriteSeparator?: (
    anchorBoard: string | null,
    position: 'before' | 'after',
  ) => Promise<{ boards: string[]; tree: FavoriteTreeNode[] }>;
  removeFavoriteSeparator?: (
    separatorOrdinal: number,
    expected?: { prevBoard?: string | null; nextBoard?: string | null },
  ) => Promise<{ boards: string[]; tree: FavoriteTreeNode[] }>;
  /** Returns the latest session-cached favorite tree (preserving spliced folder order after moves). */
  getCachedFavoriteTree?: () => FavoriteTreeNode[] | null;
  onError?: (message: string, board: string, action: 'add' | 'remove' | 'move') => void;
}

export const IDLE_FAVORITE_SYNC_STATE: FavoriteSyncState = {
  phase: 'idle',
  pendingCount: 0,
};

export const FAVORITE_SYNC_SAVED_RESET_MS = 2_000;
export const FAVORITE_SYNC_ERROR_RESET_MS = 4_000;

export function resolveSignedInUser(delegate: FavoriteSyncDelegate | null): string | null {
  if (!delegate) return null;
  if (typeof delegate.getSignedInUser === 'function') {
    return delegate.getSignedInUser()?.trim() || null;
  }
  return delegate.getAuthenticatedUser?.()?.trim() || null;
}

export function resolveIsConnected(delegate: FavoriteSyncDelegate | null): boolean {
  if (!delegate) return false;
  if (typeof delegate.isConnected === 'function') {
    return Boolean(delegate.isConnected());
  }
  return Boolean(delegate.getAuthenticatedUser?.()?.trim());
}

export function getSyncInProgressMessage(
  connected: boolean,
  action?: 'add' | 'remove' | 'move',
): string {
  if (!connected) {
    return '等待自動重連，連線後自動儲存至 PTT…';
  }
  return action === 'move' ? '正在儲存最愛排序至 PTT…' : '正在同步最愛變更至 PTT…';
}

export interface PendingFavoriteOp {
  action: 'add' | 'remove';
  board: string;
  owner: string;
  seq: number;
  epoch: number;
}

export interface PendingMoveOp {
  id: number;
  epoch: number;
  owner: string;
  board: string;
  fromIndex: number;
  toIndex: number;
  bbsFromIndex: number;
  bbsToIndex: number;
  version: number;
  prevOrder: string[];
  prevTree: FavoriteTreeNode[] | null;
  hadToggleAfter: boolean;
}

export interface FavSlice {
  favorites: string[];
  pttFavorites: string[] | null;
  pttFavoritesOwner: string | null;
  pttFavoriteTree: FavoriteTreeNode[] | null;
}

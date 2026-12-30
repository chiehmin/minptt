import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import {
  flattenFavoriteBoards,
  HOT_ARTICLES_BOARD,
  type FavoriteBoardItem,
  type FavoriteTreeNode,
} from '../../shared/types';
import { isValidBoardName, parseArticleTimestamp } from '../../shared/aid';
import { safeStorageSet } from '../lib/safeStorage';
import { PttNative } from '../native/pttNative';

export type AppTheme = 'dark' | 'oled' | 'light';
export type FontSizeScale = 'sm' | 'md' | 'lg' | 'xl';
export type PushColorStyle = 'modern' | 'classic';
export type ReaderDockSide = 'right' | 'left';
export type ReaderWidth = 'standard' | 'wide' | 'full';
export type LayoutMode = 'auto' | 'single';
export type ReadTitleStyle = 'distinct' | 'subtle';
export type ListDensity = 'comfortable' | 'compact' | 'ultra';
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

function detectPlatformAttr(): 'ios' | 'android' | 'web' {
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
  listDensity: ListDensity;
  hideHotThumbnailsInUltra: boolean;
  showBoardUnreadIndicator: boolean;
  autoLoadImages: boolean;
  mergeConsecutivePushes: boolean;
  highlightSameIpPushes: boolean;
  autoTrackPosts: boolean;
  autoTrackPushes: boolean;
  notifyTrackedUpdates: boolean;
  compactList: boolean;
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
const MAX_BOARD_PUSH_THRESHOLD_ENTRIES = 200;

interface PersistedState {
  favorites: string[];
  pttFavorites: string[] | null;
  pttFavoritesOwner: string | null;
  pttFavoriteTree: FavoriteTreeNode[] | null;
  bookmarks: BookmarkedArticle[];
  history: ReadingHistoryEntry[];
  readIds: Record<string, number>;
  boardReadWatermarks: Record<string, BoardReadWatermark>;
  boardLatestRead: Record<string, BoardReadWatermark>;
  lastReadFloors: Record<string, number>;
  blockedAuthors: string[];
  blockedKeywords: string[];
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

const IDLE_FAVORITE_SYNC_STATE: FavoriteSyncState = {
  phase: 'idle',
  pendingCount: 0,
};

const FAVORITE_SYNC_SAVED_RESET_MS = 2_000;
const FAVORITE_SYNC_ERROR_RESET_MS = 4_000;

function resolveSignedInUser(delegate: FavoriteSyncDelegate | null): string | null {
  if (!delegate) return null;
  if (typeof delegate.getSignedInUser === 'function') {
    return delegate.getSignedInUser()?.trim() || null;
  }
  return delegate.getAuthenticatedUser?.()?.trim() || null;
}

function resolveIsConnected(delegate: FavoriteSyncDelegate | null): boolean {
  if (!delegate) return false;
  if (typeof delegate.isConnected === 'function') {
    return Boolean(delegate.isConnected());
  }
  return Boolean(delegate.getAuthenticatedUser?.()?.trim());
}

function getSyncInProgressMessage(
  connected: boolean,
  action?: 'add' | 'remove' | 'move',
): string {
  if (!connected) {
    return '等待自動重連，連線後自動儲存至 PTT…';
  }
  return action === 'move' ? '正在儲存最愛排序至 PTT…' : '正在同步最愛變更至 PTT…';
}

interface PendingFavoriteOp {
  action: 'add' | 'remove';
  board: string;
  owner: string;
  seq: number;
  epoch: number;
}

interface PendingMoveOp {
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

interface FavSlice {
  favorites: string[];
  pttFavorites: string[] | null;
  pttFavoritesOwner: string | null;
  pttFavoriteTree: FavoriteTreeNode[] | null;
}

function sanitizeFavoriteTree(raw: unknown, depth = 0): FavoriteTreeNode[] | null {
  if (!Array.isArray(raw) || depth > 8) return null;
  const out: FavoriteTreeNode[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const pttIndex =
      typeof rec.pttIndex === 'number' && Number.isInteger(rec.pttIndex) && rec.pttIndex >= 0
        ? rec.pttIndex
        : undefined;
    if (rec.kind === 'board') {
      const board = typeof rec.board === 'string' ? rec.board.trim() : '';
      if (!board) continue;
      out.push(
        pttIndex !== undefined ? { kind: 'board', board, pttIndex } : { kind: 'board', board },
      );
    } else if (rec.kind === 'folder') {
      const title = typeof rec.title === 'string' ? rec.title.trim() : '';
      if (!title) continue;
      const items = Array.isArray(rec.items)
        ? (sanitizeFavoriteTree(rec.items, depth + 1) ?? [])
        : [];
      out.push(
        pttIndex !== undefined
          ? { kind: 'folder', title, pttIndex, items }
          : { kind: 'folder', title, items },
      );
    } else if (rec.kind === 'separator') {
      out.push(pttIndex !== undefined ? { kind: 'separator', pttIndex } : { kind: 'separator' });
    }
  }
  if (raw.length > 0 && out.length === 0) return null;
  return out;
}

function addTopLevelBoardToTree(
  tree: FavoriteTreeNode[] | null,
  board: string,
): FavoriteTreeNode[] | null {
  if (!tree) return null;
  const lower = board.toLowerCase();
  if (tree.some((node) => node.kind === 'board' && node.board.toLowerCase() === lower)) {
    return tree;
  }
  return [...tree, { kind: 'board', board }];
}

function removeTopLevelBoardFromTree(
  tree: FavoriteTreeNode[] | null,
  board: string,
): FavoriteTreeNode[] | null {
  if (!tree) return null;
  const lower = board.toLowerCase();
  const next = tree.filter(
    (node) => !(node.kind === 'board' && node.board.toLowerCase() === lower),
  );
  return next.length === tree.length ? tree : next;
}

function restoreTopLevelBoardInTree(
  tree: FavoriteTreeNode[] | null,
  board: string,
  topLevelIdx: number,
): FavoriteTreeNode[] | null {
  if (!tree) return null;
  const lower = board.toLowerCase();
  if (tree.some((node) => node.kind === 'board' && node.board.toLowerCase() === lower)) {
    return tree;
  }
  const next = [...tree];
  let seenTopBoards = 0;
  let insertAt = next.length;
  for (let i = 0; i < next.length; i++) {
    if (next[i].kind === 'board') {
      if (seenTopBoards === topLevelIdx) {
        insertAt = i;
        break;
      }
      seenTopBoards++;
    }
  }
  next.splice(insertAt, 0, { kind: 'board', board });
  return next;
}

function syncTreeTopLevelOrderFromBoards(
  tree: FavoriteTreeNode[] | null,
  orderedBoards: readonly string[],
): FavoriteTreeNode[] | null {
  if (!tree) return null;
  const topBoardByLower = new Map<string, FavoriteBoardItem>();
  const topBoardsInOrigOrder: FavoriteBoardItem[] = [];
  for (const node of tree) {
    if (node.kind === 'board') {
      const lower = node.board.toLowerCase();
      if (!topBoardByLower.has(lower)) {
        topBoardByLower.set(lower, node);
        topBoardsInOrigOrder.push(node);
      }
    }
  }
  if (topBoardsInOrigOrder.length <= 1) return tree;

  const reorderedTopBoards: FavoriteBoardItem[] = [];
  const used = new Set<string>();
  for (const board of orderedBoards) {
    const lower = board.toLowerCase();
    const node = topBoardByLower.get(lower);
    if (node && !used.has(lower)) {
      used.add(lower);
      reorderedTopBoards.push(node);
    }
  }
  for (const node of topBoardsInOrigOrder) {
    const lower = node.board.toLowerCase();
    if (!used.has(lower)) {
      used.add(lower);
      reorderedTopBoards.push(node);
    }
  }

  let cursor = 0;
  let changed = false;
  const nextTree = tree.map((node) => {
    if (node.kind !== 'board') return node;
    const replacement = reorderedTopBoards[cursor++] ?? node;
    if (replacement !== node) changed = true;
    return replacement;
  });
  return changed ? nextTree : tree;
}

function hasTopLevelBoard(tree: readonly FavoriteTreeNode[], lower: string): boolean {
  return tree.some((node) => node.kind === 'board' && node.board.toLowerCase() === lower);
}

function getTopLevelBoardIndex(tree: readonly FavoriteTreeNode[], lower: string): number {
  let idx = 0;
  for (const node of tree) {
    if (node.kind === 'board') {
      if (node.board.toLowerCase() === lower) return idx;
      idx++;
    }
  }
  return -1;
}

function sameTopLevelBoardOrder(
  tree: readonly FavoriteTreeNode[],
  expectedBoards: readonly string[],
): boolean {
  let idx = 0;
  for (const node of tree) {
    if (node.kind !== 'board') continue;
    if (idx >= expectedBoards.length) return false;
    if (node.board.toLowerCase() !== expectedBoards[idx].toLowerCase()) return false;
    idx++;
  }
  return idx === expectedBoards.length;
}

function moveTopLevelBoardByIndex(
  tree: FavoriteTreeNode[],
  fromTopIndex: number,
  toTopIndex: number,
): FavoriteTreeNode[] {
  const topBoardTreeIndices: number[] = [];
  for (let i = 0; i < tree.length; i++) {
    if (tree[i].kind === 'board') {
      topBoardTreeIndices.push(i);
    }
  }
  if (
    topBoardTreeIndices.length <= 1 ||
    fromTopIndex < 0 ||
    fromTopIndex >= topBoardTreeIndices.length
  ) {
    return tree;
  }
  const clampedTo = Math.max(0, Math.min(topBoardTreeIndices.length - 1, toTopIndex));
  if (fromTopIndex === clampedTo) return tree;
  const treeFromIdx = topBoardTreeIndices[fromTopIndex];
  const treeToIdx = topBoardTreeIndices[clampedTo];
  const next = [...tree];
  const [moved] = next.splice(treeFromIdx, 1);
  next.splice(treeToIdx, 0, moved);
  return next;
}

function moveTopLevelBoardInTree(
  tree: FavoriteTreeNode[],
  board: string,
  toTopIndex: number,
): FavoriteTreeNode[] {
  const lower = board.toLowerCase();
  const curIdx = getTopLevelBoardIndex(tree, lower);
  if (curIdx < 0) return tree;
  return moveTopLevelBoardByIndex(tree, curIdx, toTopIndex);
}

function reconcileTopLevelBoardsInTree(
  prevTree: FavoriteTreeNode[],
  incomingBoards: readonly string[],
): FavoriteTreeNode[] {
  const prevTopLowers = new Set<string>();
  const prevTopNodesByLower = new Map<string, FavoriteBoardItem>();
  for (const node of prevTree) {
    if (node.kind === 'board') {
      const lower = node.board.toLowerCase();
      prevTopLowers.add(lower);
      if (!prevTopNodesByLower.has(lower)) {
        prevTopNodesByLower.set(lower, node);
      }
    }
  }
  const folderBoardLowers = new Set(
    flattenFavoriteBoards(prevTree.filter((node) => node.kind === 'folder')).map((b) =>
      b.toLowerCase(),
    ),
  );

  const desiredTopBoards: FavoriteBoardItem[] = [];
  const desiredTopSet = new Set<string>();
  for (const rawBoard of incomingBoards) {
    const clean = rawBoard.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (desiredTopSet.has(lower)) continue;
    if (prevTopLowers.has(lower) || !folderBoardLowers.has(lower)) {
      desiredTopSet.add(lower);
      const prevNode = prevTopNodesByLower.get(lower);
      desiredTopBoards.push(
        prevNode?.pttIndex !== undefined
          ? { kind: 'board', board: clean, pttIndex: prevNode.pttIndex }
          : { kind: 'board', board: clean },
      );
    }
  }

  const keptNodes = prevTree.filter(
    (node) => node.kind !== 'board' || desiredTopSet.has(node.board.toLowerCase()),
  );
  let cursor = 0;
  const rebuilt = keptNodes.map((node) => {
    if (node.kind !== 'board') return node;
    return desiredTopBoards[cursor++] ?? node;
  });
  while (cursor < desiredTopBoards.length) {
    rebuilt.push(desiredTopBoards[cursor++]);
  }
  return rebuilt;
}

function applyPendingToggleOpsToTree(
  tree: FavoriteTreeNode[] | null,
  ownerLower: string,
  pendingOps: Map<string, PendingFavoriteOp>,
): FavoriteTreeNode[] | null {
  if (!tree || pendingOps.size === 0) return tree;
  let next: FavoriteTreeNode[] | null = tree;
  for (const [, op] of pendingOps.entries()) {
    if (op.owner !== ownerLower) continue;
    if (op.action === 'add') {
      next = addTopLevelBoardToTree(next, op.board);
    } else if (op.action === 'remove') {
      next = removeTopLevelBoardFromTree(next, op.board);
    }
  }
  return next;
}

function applyPendingToggleOps(
  boards: string[],
  ownerLower: string,
  pendingOps: Map<string, PendingFavoriteOp>,
): string[] {
  if (pendingOps.size === 0) return boards;
  const merged = [...boards];
  for (const [lower, op] of pendingOps.entries()) {
    if (op.owner !== ownerLower) continue;
    const idx = merged.findIndex((b) => b.toLowerCase() === lower);
    if (op.action === 'add' && idx < 0) {
      merged.push(op.board);
    } else if (op.action === 'remove' && idx >= 0) {
      merged.splice(idx, 1);
    }
  }
  return merged;
}

function markPendingMovesAfterToggle(
  pendingMoves: readonly PendingMoveOp[],
  ownerLower: string,
): void {
  for (const moveOp of pendingMoves) {
    if (moveOp.owner === ownerLower) {
      moveOp.hadToggleAfter = true;
    }
  }
}

function applyBoardMove(list: readonly string[], board: string, toIndex: number): string[] {
  if (list.length <= 1) return [...list];
  const lower = board.toLowerCase();
  const curIdx = list.findIndex((b) => b.toLowerCase() === lower);
  if (curIdx < 0) return [...list];
  const clampedTo = Math.max(0, Math.min(list.length - 1, toIndex));
  if (curIdx === clampedTo) return [...list];
  const next = [...list];
  const [moved] = next.splice(curIdx, 1);
  next.splice(clampedTo, 0, moved);
  return next;
}

const STORAGE_KEY = 'minptt_state_v1';
const THEME_STORAGE_KEY = 'minptt_theme_v1';
const LAST_VISITED_BOARD_STORAGE_KEY = 'minptt_last_board_v1';
const LAST_READ_FLOORS_STORAGE_KEY = 'minptt_read_floors_v1';
export const MAX_BLOCKED_AUTHORS = 500;
export const MAX_BLOCKED_KEYWORDS = 200;

const FORBIDDEN_MAP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeFloorMap(raw: unknown, into: Record<string, number>): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue;
    const sep = k.indexOf(':');
    const key = sep > 0 ? `${k.slice(0, sep).toLowerCase()}:${k.slice(sep + 1)}` : k;
    if (FORBIDDEN_MAP_KEYS.has(key)) continue;
    const prev = Object.hasOwn(into, key) ? into[key] : 0;
    into[key] = Math.max(prev, v);
  }
}

export function readLastVisitedBoard(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LAST_VISITED_BOARD_STORAGE_KEY)?.trim() ?? '';
    if (
      !raw ||
      raw === '.' ||
      raw === '..' ||
      raw === '_hot' ||
      raw === HOT_ARTICLES_BOARD ||
      !isValidBoardName(raw)
    ) {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

export function writeLastVisitedBoard(board: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = board?.trim() ?? '';
    if (
      !clean ||
      clean === '.' ||
      clean === '..' ||
      clean === '_hot' ||
      clean === HOT_ARTICLES_BOARD ||
      !isValidBoardName(clean)
    ) {
      return;
    }
    window.localStorage.setItem(LAST_VISITED_BOARD_STORAGE_KEY, clean);
  } catch {
    // Ignore storage quota/privacy mode failures
  }
}

export const DEFAULT_FAVORITES = [
  'Gossiping',
  'C_Chat',
  'Stock',
  'Tech_Job',
  'Lifeismoney',
  'NBA',
  'Baseball',
  'iOS',
  'MobileComm',
  'Beauty',
  'Soft_Job',
];

const DEFAULT_STATE: PersistedState = {
  favorites: DEFAULT_FAVORITES,
  pttFavorites: null,
  pttFavoritesOwner: null,
  pttFavoriteTree: null,
  bookmarks: [],
  history: [],
  readIds: {},
  boardReadWatermarks: {},
  boardLatestRead: {},
  lastReadFloors: {},
  blockedAuthors: [],
  blockedKeywords: [],
  hiddenArticleKeys: [],
  hiddenPushKeys: [],
  settings: {
    theme: 'dark',
    fontSize: 'md',
    fontScale: DEFAULT_FONT_SCALE,
    articleFontScale: null,
    pushColorStyle: 'modern',
    readerDockSide: 'right',
    readerWidth: 'standard',
    layoutMode: 'auto',
    readTitleStyle: 'distinct',
    listDensity: 'comfortable',
    hideHotThumbnailsInUltra: true,
    showBoardUnreadIndicator: false,
    autoLoadImages: true,
    mergeConsecutivePushes: true,
    highlightSameIpPushes: false,
    autoTrackPosts: true,
    autoTrackPushes: true,
    notifyTrackedUpdates: true,
    compactList: false,
    reverseArticleList: false,
    over18Confirmed: false,
    pwaBannerDismissed: false,
    appendPostSignature: true,
    hotFeedLayout: 'by-board',
    hotGroupSort: 'hot',
    startupPage: 'hot',
    boardPushThresholds: {},
  },
};

function sanitizeBoardPushThresholds(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries: Array<[string, number]> = [];
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const clean = key.trim().toLowerCase();
    if (!clean) continue;
    const num = typeof val === 'number' ? val : Number(val);
    if (!Number.isFinite(num)) continue;
    const clamped = Math.max(
      MIN_BOARD_PUSH_THRESHOLD,
      Math.min(MAX_BOARD_PUSH_THRESHOLD, Math.round(num)),
    );
    if (clamped === DEFAULT_BOARD_PUSH_THRESHOLD) continue;
    entries.push([clean, clamped]);
  }
  const trimmed =
    entries.length > MAX_BOARD_PUSH_THRESHOLD_ENTRIES
      ? entries.slice(-MAX_BOARD_PUSH_THRESHOLD_ENTRIES)
      : entries;
  return Object.fromEntries(trimmed);
}

function dedupeCaseInsensitive(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(clean);
  }
  return out;
}

function makeArticleKey(board: string, id: string): string {
  return `${board.toLowerCase()}:${id}`;
}

function makePushKey(board: string, id: string, floor: number): string {
  return `${board.toLowerCase()}:${id}:${floor}`;
}

const MAX_BOARD_READ_WATERMARKS = 300;

function normalizeArticleId(id: string): string {
  return id.replace(/\.html$/i, '').trim();
}

function isCoveredByReadWatermark(
  watermarks: Record<string, BoardReadWatermark>,
  board: string,
  id: string,
): boolean {
  const boardLower = board.toLowerCase();
  if (FORBIDDEN_MAP_KEYS.has(boardLower) || !Object.hasOwn(watermarks, boardLower)) return false;
  const wm = watermarks[boardLower];
  if (!wm) return false;
  const cleanId = normalizeArticleId(id);
  if (!cleanId) return false;
  if (cleanId === wm.id) return true;
  const ts = parseArticleTimestamp(cleanId);
  if (ts === null) return false;
  if (ts < wm.ts) return true;
  if (ts > wm.ts) return false;
  return cleanId <= wm.id;
}

function sanitizeBoardReadWatermarks(raw: unknown): Record<string, BoardReadWatermark> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries: Array<[string, BoardReadWatermark]> = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const boardLower = k.trim().toLowerCase();
    if (!boardLower || FORBIDDEN_MAP_KEYS.has(boardLower) || !v || typeof v !== 'object') continue;
    const rec = v as { ts?: unknown; id?: unknown };
    const cleanId = typeof rec.id === 'string' ? normalizeArticleId(rec.id) : '';
    const parsedTs = cleanId ? parseArticleTimestamp(cleanId) : null;
    const ts =
      parsedTs ?? (typeof rec.ts === 'number' && Number.isFinite(rec.ts) && rec.ts > 0 ? Math.trunc(rec.ts) : null);
    if (!cleanId || ts === null) continue;
    entries.push([boardLower, { ts, id: cleanId }]);
  }
  const trimmed =
    entries.length > MAX_BOARD_READ_WATERMARKS
      ? entries.slice(-MAX_BOARD_READ_WATERMARKS)
      : entries;
  return Object.fromEntries(trimmed);
}

function advanceBoardLatestReadMap(
  prevMap: Record<string, BoardReadWatermark>,
  board: string,
  id: string,
): Record<string, BoardReadWatermark> {
  const boardLower = board.trim().toLowerCase();
  const cleanId = normalizeArticleId(id);
  const ts = parseArticleTimestamp(cleanId);
  if (!boardLower || FORBIDDEN_MAP_KEYS.has(boardLower) || !cleanId || ts === null) {
    return prevMap;
  }
  const cur = Object.hasOwn(prevMap, boardLower) ? prevMap[boardLower] : undefined;
  if (cur) {
    if (cur.ts > ts) return prevMap;
    if (cur.ts === ts && cur.id === cleanId) return prevMap;
  }
  const next = { ...prevMap };
  delete next[boardLower];
  const entries = Object.entries(next);
  const trimmed =
    entries.length >= MAX_BOARD_READ_WATERMARKS
      ? Object.fromEntries(entries.slice(-(MAX_BOARD_READ_WATERMARKS - 1)))
      : next;
  trimmed[boardLower] = { ts, id: cleanId };
  return trimmed;
}

function seedBoardLatestRead(
  rawBoardLatestRead: unknown,
  watermarks: Record<string, BoardReadWatermark>,
  readIds: Record<string, number>,
  history: readonly ReadingHistoryEntry[],
): Record<string, BoardReadWatermark> {
  let merged = sanitizeBoardReadWatermarks(rawBoardLatestRead);
  for (const [boardLower, wm] of Object.entries(watermarks)) {
    merged = advanceBoardLatestReadMap(merged, boardLower, wm.id);
  }
  for (const key of Object.keys(readIds)) {
    const colonIdx = key.indexOf(':');
    if (colonIdx <= 0) continue;
    const boardLower = key.slice(0, colonIdx);
    const id = key.slice(colonIdx + 1);
    merged = advanceBoardLatestReadMap(merged, boardLower, id);
  }
  for (const item of history) {
    merged = advanceBoardLatestReadMap(merged, item.board, item.id);
  }
  return merged;
}

export function isBoardLatestArticleUnread(
  board: string,
  latest: BoardLatestArticleRef | null | undefined,
  readIds: Record<string, number>,
  boardReadWatermarks: Record<string, BoardReadWatermark>,
  boardLatestRead: Record<string, BoardReadWatermark>,
): boolean {
  if (!latest) return false;
  const boardLower = board.trim().toLowerCase();
  const cleanId = normalizeArticleId(latest.id);
  if (!boardLower || FORBIDDEN_MAP_KEYS.has(boardLower) || !cleanId) return false;
  if (Boolean(readIds[makeArticleKey(boardLower, cleanId)])) return false;
  if (isCoveredByReadWatermark(boardReadWatermarks, boardLower, cleanId)) return false;
  const maxRead = Object.hasOwn(boardLatestRead, boardLower) ? boardLatestRead[boardLower] : undefined;
  if (maxRead) {
    if (latest.ts < maxRead.ts) return false;
    if (latest.ts === maxRead.ts && cleanId === maxRead.id) return false;
  }
  return true;
}

const MAX_HIDDEN_CONTENT_KEYS = 500;

function sanitizeHiddenKeys(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_HIDDEN_CONTENT_KEYS) break;
  }
  return out;
}

const VALID_THEMES = new Set<AppTheme>(['dark', 'oled', 'light']);
const VALID_FONT_SIZES = new Set<FontSizeScale>(['sm', 'md', 'lg', 'xl']);
const VALID_PUSH_COLOR_STYLES = new Set<PushColorStyle>(['modern', 'classic']);
const VALID_READER_DOCK_SIDES = new Set<ReaderDockSide>(['right', 'left']);
const VALID_READER_WIDTHS = new Set<ReaderWidth>(['standard', 'wide', 'full']);
const VALID_LAYOUT_MODES = new Set<LayoutMode>(['auto', 'single']);
const VALID_READ_TITLE_STYLES = new Set<ReadTitleStyle>(['distinct', 'subtle']);
const VALID_LIST_DENSITIES = new Set<ListDensity>(['comfortable', 'compact', 'ultra']);
const VALID_HOT_FEED_LAYOUTS = new Set<HotFeedLayout>(['mixed', 'by-board']);
const VALID_HOT_GROUP_SORTS = new Set<HotGroupSort>(['hot', 'favorites', 'popularity']);
const VALID_STARTUP_PAGES = new Set<StartupPage>(['hot', 'favorites', 'hot_boards', 'last_board']);

function sanitizeBookmarks(raw: unknown): BookmarkedArticle[] {
  if (!Array.isArray(raw)) return [];
  const out: BookmarkedArticle[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const board = typeof rec.board === 'string' ? rec.board.trim() : '';
    if (!id || !board) continue;
    const dedupeKey = `${board.toLowerCase()}:${id}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      id,
      board,
      title: typeof rec.title === 'string' ? rec.title : '',
      author: typeof rec.author === 'string' ? rec.author : '',
      date: typeof rec.date === 'string' ? rec.date : '',
      savedAt: typeof rec.savedAt === 'number' && Number.isFinite(rec.savedAt) ? rec.savedAt : 0,
    });
    if (out.length >= 200) break;
  }
  return out;
}

function sanitizeHistory(raw: unknown): ReadingHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: ReadingHistoryEntry[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const board = typeof rec.board === 'string' ? rec.board.trim() : '';
    if (!id || !board) continue;
    const dedupeKey = `${board.toLowerCase()}:${id}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      id,
      board,
      title: typeof rec.title === 'string' ? rec.title : '',
      author: typeof rec.author === 'string' ? rec.author : '',
      date: typeof rec.date === 'string' ? rec.date : '',
      visitedAt:
        typeof rec.visitedAt === 'number' && Number.isFinite(rec.visitedAt) ? rec.visitedAt : 0,
    });
    if (out.length >= 100) break;
  }
  return out;
}

function persistStateToStorage(stateToSave: PersistedState): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stateToSave));
    return true;
  } catch {
    // QuotaExceededError recovery: evict expendable SWR cache keys and retry once.
    try {
      const swrKeys: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith('minptt_swr_')) {
          swrKeys.push(k);
        }
      }
      for (const k of swrKeys) {
        window.localStorage.removeItem(k);
      }
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stateToSave));
      return true;
    } catch {
      try {
        const compact: PersistedState = {
          ...stateToSave,
          history: stateToSave.history.slice(0, 30),
          readIds: Object.fromEntries(Object.entries(stateToSave.readIds).slice(-120)),
          lastReadFloors: Object.fromEntries(
            Object.entries(stateToSave.lastReadFloors).slice(-80),
          ),
        };
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(compact));
        return true;
      } catch {
        return false;
      }
    }
  }
}

function loadState(): PersistedState {
  try {
    let sidecarFloors: unknown = null;
    try {
      const sidecarFloorsRaw = window.localStorage.getItem(LAST_READ_FLOORS_STORAGE_KEY);
      sidecarFloors = sidecarFloorsRaw ? (JSON.parse(sidecarFloorsRaw) as unknown) : null;
    } catch {
      // Corrupt sidecar floors must never discard the main minptt_state_v1 payload
      sidecarFloors = null;
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      if (!sidecarFloors) return DEFAULT_STATE;
      const onlyFloors = Object.create(null) as Record<string, number>;
      normalizeFloorMap(sidecarFloors, onlyFloors);
      const entries = Object.entries(onlyFloors);
      return {
        ...DEFAULT_STATE,
        lastReadFloors: Object.fromEntries(entries.length > 350 ? entries.slice(-240) : entries),
      };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedState> | null;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_STATE;

    // Normalize legacy mixed-case readIds keys to lowercase board keys
    const normalizedReadIds = Object.create(null) as Record<string, number>;
    if (parsed.readIds && typeof parsed.readIds === 'object' && !Array.isArray(parsed.readIds)) {
      for (const [k, v] of Object.entries(parsed.readIds)) {
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        const sep = k.indexOf(':');
        const key = sep > 0 ? `${k.slice(0, sep).toLowerCase()}:${k.slice(sep + 1)}` : k;
        if (FORBIDDEN_MAP_KEYS.has(key)) continue;
        const prev = Object.hasOwn(normalizedReadIds, key) ? normalizedReadIds[key] : 0;
        normalizedReadIds[key] = Math.max(prev, v);
      }
    }
    const readEntries = Object.entries(normalizedReadIds);
    const cappedReadIds = Object.fromEntries(
      readEntries.length > 600 ? readEntries.slice(-400) : readEntries,
    );

    const normalizedFloors = Object.create(null) as Record<string, number>;
    normalizeFloorMap(parsed.lastReadFloors, normalizedFloors);
    normalizeFloorMap(sidecarFloors, normalizedFloors);
    const floorEntries = Object.entries(normalizedFloors);
    const cappedFloors = Object.fromEntries(
      floorEntries.length > 350 ? floorEntries.slice(-240) : floorEntries,
    );

    const rawPttOwner =
      typeof parsed.pttFavoritesOwner === 'string' && parsed.pttFavoritesOwner.trim().length > 0
        ? parsed.pttFavoritesOwner.trim()
        : null;
    const pttFavorites =
      rawPttOwner && Array.isArray(parsed.pttFavorites)
        ? dedupeCaseInsensitive(parsed.pttFavorites)
        : null;
    const pttFavoritesOwner = pttFavorites !== null ? rawPttOwner : null;
    const pttFavoriteTree =
      pttFavorites !== null && Array.isArray(parsed.pttFavoriteTree)
        ? sanitizeFavoriteTree(parsed.pttFavoriteTree)
        : null;
    const resolvedPttFavorites =
      pttFavoriteTree !== null
        ? dedupeCaseInsensitive(flattenFavoriteBoards(pttFavoriteTree))
        : pttFavorites;

    const rawSettings: Partial<Record<keyof AppSettings, unknown>> =
      parsed.settings && typeof parsed.settings === 'object'
        ? (parsed.settings as Partial<Record<keyof AppSettings, unknown>>)
        : {};

    const rawLegacyFontSize = VALID_FONT_SIZES.has(rawSettings.fontSize as FontSizeScale)
      ? (rawSettings.fontSize as FontSizeScale)
      : null;
    let resolvedFontScale: number;
    let resolvedFontSize: FontSizeScale;
    if (typeof rawSettings.fontScale === 'number' && Number.isFinite(rawSettings.fontScale)) {
      resolvedFontScale = clampFontScale(rawSettings.fontScale);
      const derivedFontSize = scaleToLegacyFontSize(resolvedFontScale);
      resolvedFontSize = derivedFontSize;
    } else if (rawLegacyFontSize !== null) {
      resolvedFontScale = legacyFontSizeToScale(rawLegacyFontSize);
      resolvedFontSize = rawLegacyFontSize;
    } else {
      resolvedFontScale = DEFAULT_FONT_SCALE;
      resolvedFontSize = DEFAULT_STATE.settings.fontSize;
    }

    const resolvedArticleFontScale =
      typeof rawSettings.articleFontScale === 'number' &&
      Number.isFinite(rawSettings.articleFontScale)
        ? clampFontScale(rawSettings.articleFontScale)
        : null;

    const resolvedPushColorStyle = VALID_PUSH_COLOR_STYLES.has(
      rawSettings.pushColorStyle as PushColorStyle,
    )
      ? (rawSettings.pushColorStyle as PushColorStyle)
      : DEFAULT_STATE.settings.pushColorStyle;

    const resolvedReaderDockSide = VALID_READER_DOCK_SIDES.has(
      rawSettings.readerDockSide as ReaderDockSide,
    )
      ? (rawSettings.readerDockSide as ReaderDockSide)
      : DEFAULT_STATE.settings.readerDockSide;

    const resolvedReaderWidth = VALID_READER_WIDTHS.has(rawSettings.readerWidth as ReaderWidth)
      ? (rawSettings.readerWidth as ReaderWidth)
      : DEFAULT_STATE.settings.readerWidth;

    const resolvedLayoutMode = VALID_LAYOUT_MODES.has(rawSettings.layoutMode as LayoutMode)
      ? (rawSettings.layoutMode as LayoutMode)
      : DEFAULT_STATE.settings.layoutMode;

    let resolvedListDensity: ListDensity;
    if (VALID_LIST_DENSITIES.has(rawSettings.listDensity as ListDensity)) {
      resolvedListDensity = rawSettings.listDensity as ListDensity;
    } else if (rawSettings.compactList === true) {
      resolvedListDensity = 'compact';
    } else {
      resolvedListDensity = DEFAULT_STATE.settings.listDensity;
    }
    const resolvedCompactList = resolvedListDensity !== 'comfortable';

    const resolvedHideHotThumbnailsInUltra =
      typeof rawSettings.hideHotThumbnailsInUltra === 'boolean'
        ? rawSettings.hideHotThumbnailsInUltra
        : DEFAULT_STATE.settings.hideHotThumbnailsInUltra;

    const sanitizedHistory = sanitizeHistory(parsed.history);
    const sanitizedWatermarks = sanitizeBoardReadWatermarks(parsed.boardReadWatermarks);
    const seededBoardLatestRead = seedBoardLatestRead(
      parsed.boardLatestRead,
      sanitizedWatermarks,
      cappedReadIds,
      sanitizedHistory,
    );

    return {
      favorites: Array.isArray(parsed.favorites)
        ? dedupeCaseInsensitive(parsed.favorites)
        : DEFAULT_FAVORITES,
      pttFavorites: resolvedPttFavorites,
      pttFavoritesOwner,
      pttFavoriteTree,
      bookmarks: sanitizeBookmarks(parsed.bookmarks),
      history: sanitizedHistory,
      readIds: cappedReadIds,
      boardReadWatermarks: sanitizedWatermarks,
      boardLatestRead: seededBoardLatestRead,
      lastReadFloors: cappedFloors,
      blockedAuthors: dedupeCaseInsensitive(parsed.blockedAuthors).slice(0, MAX_BLOCKED_AUTHORS),
      blockedKeywords: dedupeCaseInsensitive(parsed.blockedKeywords).slice(0, MAX_BLOCKED_KEYWORDS),
      hiddenArticleKeys: sanitizeHiddenKeys(parsed.hiddenArticleKeys),
      hiddenPushKeys: sanitizeHiddenKeys(parsed.hiddenPushKeys),
      settings: {
        theme: VALID_THEMES.has(rawSettings.theme as AppTheme)
          ? (rawSettings.theme as AppTheme)
          : DEFAULT_STATE.settings.theme,
        fontSize: resolvedFontSize,
        fontScale: resolvedFontScale,
        articleFontScale: resolvedArticleFontScale,
        pushColorStyle: resolvedPushColorStyle,
        readerDockSide: resolvedReaderDockSide,
        readerWidth: resolvedReaderWidth,
        layoutMode: resolvedLayoutMode,
        readTitleStyle: VALID_READ_TITLE_STYLES.has(rawSettings.readTitleStyle as ReadTitleStyle)
          ? (rawSettings.readTitleStyle as ReadTitleStyle)
          : DEFAULT_STATE.settings.readTitleStyle,
        listDensity: resolvedListDensity,
        hideHotThumbnailsInUltra: resolvedHideHotThumbnailsInUltra,
        showBoardUnreadIndicator:
          typeof rawSettings.showBoardUnreadIndicator === 'boolean'
            ? rawSettings.showBoardUnreadIndicator
            : DEFAULT_STATE.settings.showBoardUnreadIndicator,
        autoLoadImages:
          typeof rawSettings.autoLoadImages === 'boolean'
            ? rawSettings.autoLoadImages
            : DEFAULT_STATE.settings.autoLoadImages,
        mergeConsecutivePushes:
          typeof rawSettings.mergeConsecutivePushes === 'boolean'
            ? rawSettings.mergeConsecutivePushes
            : DEFAULT_STATE.settings.mergeConsecutivePushes,
        highlightSameIpPushes:
          typeof rawSettings.highlightSameIpPushes === 'boolean'
            ? rawSettings.highlightSameIpPushes
            : DEFAULT_STATE.settings.highlightSameIpPushes,
        autoTrackPosts:
          typeof rawSettings.autoTrackPosts === 'boolean'
            ? rawSettings.autoTrackPosts
            : DEFAULT_STATE.settings.autoTrackPosts,
        autoTrackPushes:
          typeof rawSettings.autoTrackPushes === 'boolean'
            ? rawSettings.autoTrackPushes
            : DEFAULT_STATE.settings.autoTrackPushes,
        notifyTrackedUpdates:
          typeof rawSettings.notifyTrackedUpdates === 'boolean'
            ? rawSettings.notifyTrackedUpdates
            : DEFAULT_STATE.settings.notifyTrackedUpdates,
        compactList: resolvedCompactList,
        reverseArticleList:
          typeof rawSettings.reverseArticleList === 'boolean'
            ? rawSettings.reverseArticleList
            : DEFAULT_STATE.settings.reverseArticleList,
        over18Confirmed:
          typeof rawSettings.over18Confirmed === 'boolean'
            ? rawSettings.over18Confirmed
            : DEFAULT_STATE.settings.over18Confirmed,
        pwaBannerDismissed:
          typeof rawSettings.pwaBannerDismissed === 'boolean'
            ? rawSettings.pwaBannerDismissed
            : DEFAULT_STATE.settings.pwaBannerDismissed,
        appendPostSignature:
          typeof rawSettings.appendPostSignature === 'boolean'
            ? rawSettings.appendPostSignature
            : DEFAULT_STATE.settings.appendPostSignature,
        hotFeedLayout: VALID_HOT_FEED_LAYOUTS.has(rawSettings.hotFeedLayout as HotFeedLayout)
          ? (rawSettings.hotFeedLayout as HotFeedLayout)
          : DEFAULT_STATE.settings.hotFeedLayout,
        hotGroupSort: VALID_HOT_GROUP_SORTS.has(rawSettings.hotGroupSort as HotGroupSort)
          ? (rawSettings.hotGroupSort as HotGroupSort)
          : DEFAULT_STATE.settings.hotGroupSort,
        startupPage: VALID_STARTUP_PAGES.has(rawSettings.startupPage as StartupPage)
          ? (rawSettings.startupPage as StartupPage)
          : DEFAULT_STATE.settings.startupPage,
        boardPushThresholds: sanitizeBoardPushThresholds(rawSettings.boardPushThresholds),
      },
    };
  } catch {
    return DEFAULT_STATE;
  }
}

interface AppStoreValue extends PersistedState {
  guestFavorites: string[];
  isPttFavorites: boolean;
  favoriteTree: FavoriteTreeNode[] | null;
  toggleFavorite: (board: string) => void;
  syncPttFavorites: (
    username: string,
    boards: string[],
    tree?: FavoriteTreeNode[] | null,
  ) => void;
  clearPttFavorites: () => void;
  setFavoriteSyncDelegate: (delegate: FavoriteSyncDelegate | null) => void;
  reorderFavorite: (fromIndex: number, toIndex: number) => void;
  moveFavoriteToTop: (board: string) => void;
  addFavoriteSeparator: (
    anchorBoard: string | null,
    position?: 'before' | 'after',
  ) => Promise<boolean>;
  removeFavoriteSeparator: (separatorOrdinal: number) => Promise<boolean>;
  isFavorite: (board: string) => boolean;
  toggleBookmark: (item: Omit<BookmarkedArticle, 'savedAt'>) => void;
  isBookmarked: (board: string, id: string) => boolean;
  recordArticleVisit: (item: Omit<ReadingHistoryEntry, 'visitedAt'>) => void;
  removeHistoryItem: (board: string, id: string) => void;
  clearHistory: () => void;
  isRead: (board: string, id: string) => boolean;
  hasBoardUnread: (board: string, latest: BoardLatestArticleRef | null | undefined) => boolean;
  markBoardReadUpTo: (board: string, id: string) => BoardReadUndoSnapshot | null;
  restoreBoardReadSnapshot: (snapshot: BoardReadUndoSnapshot) => void;
  getLastReadFloor: (board: string, id: string) => number;
  setLastReadFloor: (board: string, id: string, floor: number) => void;
  addBlockedAuthor: (author: string) => void;
  removeBlockedAuthor: (author: string) => void;
  isBlockedAuthor: (author: string) => boolean;
  addBlockedKeyword: (kw: string) => void;
  removeBlockedKeyword: (kw: string) => void;
  hideArticle: (board: string, id: string) => void;
  unhideArticle: (board: string, id: string) => void;
  isHiddenArticle: (board: string, id: string) => boolean;
  hidePush: (board: string, id: string, floor: number) => void;
  clearHiddenContent: () => void;
  updateSettings: (patch: Partial<AppSettings>) => void;
  clearReadHistory: () => void;
  /** Non-reactive ref-backed lookup for an article's saved bookmark/history metadata. */
  findSavedArticleMeta: (
    board: string,
    id: string,
  ) => { title?: string; author?: string; date?: string } | null;
}

export interface AppFavoritesSlice {
  favorites: string[];
  guestFavorites: string[];
  isPttFavorites: boolean;
  pttFavorites: string[] | null;
  pttFavoritesOwner: string | null;
  pttFavoriteTree: FavoriteTreeNode[] | null;
  favoriteTree: FavoriteTreeNode[] | null;
  isFavorite: (board: string) => boolean;
}

export interface AppReadingStateSlice {
  bookmarks: BookmarkedArticle[];
  history: ReadingHistoryEntry[];
  readIds: Record<string, number>;
  boardReadWatermarks: Record<string, BoardReadWatermark>;
  boardLatestRead: Record<string, BoardReadWatermark>;
  lastReadFloors: Record<string, number>;
  isBookmarked: (board: string, id: string) => boolean;
  isRead: (board: string, id: string) => boolean;
  hasBoardUnread: (board: string, latest: BoardLatestArticleRef | null | undefined) => boolean;
}

export interface AppModerationSlice {
  blockedAuthors: string[];
  blockedKeywords: string[];
  hiddenArticleKeys: string[];
  hiddenPushKeys: string[];
  isBlockedAuthor: (author: string) => boolean;
  isHiddenArticle: (board: string, id: string) => boolean;
}

export type AppStoreActionsSlice = Pick<
  AppStoreValue,
  | 'toggleFavorite'
  | 'syncPttFavorites'
  | 'clearPttFavorites'
  | 'setFavoriteSyncDelegate'
  | 'reorderFavorite'
  | 'moveFavoriteToTop'
  | 'addFavoriteSeparator'
  | 'removeFavoriteSeparator'
  | 'toggleBookmark'
  | 'recordArticleVisit'
  | 'removeHistoryItem'
  | 'clearHistory'
  | 'markBoardReadUpTo'
  | 'restoreBoardReadSnapshot'
  | 'getLastReadFloor'
  | 'setLastReadFloor'
  | 'addBlockedAuthor'
  | 'removeBlockedAuthor'
  | 'addBlockedKeyword'
  | 'removeBlockedKeyword'
  | 'hideArticle'
  | 'unhideArticle'
  | 'hidePush'
  | 'clearHiddenContent'
  | 'updateSettings'
  | 'clearReadHistory'
  | 'findSavedArticleMeta'
>;

type StoreReactState = Omit<PersistedState, 'lastReadFloors'>;

const AppStoreContext = createContext<AppStoreValue | null>(null);
const AppSettingsContext = createContext<AppSettings | null>(null);
const AppFavoritesContext = createContext<AppFavoritesSlice | null>(null);
const AppReadingStateContext = createContext<AppReadingStateSlice | null>(null);
const AppModerationContext = createContext<AppModerationSlice | null>(null);
const AppStoreActionsContext = createContext<AppStoreActionsSlice | null>(null);
const FavoriteSyncContext = createContext<FavoriteSyncState>(IDLE_FAVORITE_SYNC_STATE);

export function AppStoreProvider({
  children,
  favoriteSync,
}: {
  children: React.ReactNode;
  favoriteSync?: FavoriteSyncDelegate | null;
}) {
  const initialLoadedRef = useRef<PersistedState | null>(null);
  if (initialLoadedRef.current === null) {
    initialLoadedRef.current = loadState();
  }
  const lastReadFloorsRef = useRef<Record<string, number>>(
    initialLoadedRef.current.lastReadFloors,
  );
  const [state, setState] = useState<StoreReactState>(() => {
    const { lastReadFloors: _floors, ...rest } = initialLoadedRef.current!;
    return rest;
  });
  const latestStateRef = useRef(state);
  latestStateRef.current = state;
  const favSliceRef = useRef<FavSlice | null>(null);
  if (favSliceRef.current === null) {
    favSliceRef.current = {
      favorites: state.favorites,
      pttFavorites: state.pttFavorites,
      pttFavoritesOwner: state.pttFavoritesOwner,
      pttFavoriteTree: state.pttFavoriteTree,
    };
  }
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [favoriteSyncState, setFavoriteSyncState] = useState<FavoriteSyncState>(
    IDLE_FAVORITE_SYNC_STATE,
  );
  const favoriteSyncRef = useRef<FavoriteSyncDelegate | null>(favoriteSync ?? null);
  if (favoriteSync !== undefined) {
    favoriteSyncRef.current = favoriteSync;
  }
  const favoriteOpSeqRef = useRef<Map<string, number>>(new Map());
  const pendingFavoriteOpsRef = useRef<Map<string, PendingFavoriteOp>>(new Map());
  const favoriteMutationVersionRef = useRef(0);
  const moveOpIdRef = useRef(0);
  const moveQueueEpochRef = useRef(0);
  const pendingMoveOpsRef = useRef<PendingMoveOp[]>([]);
  const runningMoveEpochRef = useRef<number | null>(null);
  const inFlightToggleCountRef = useRef(0);
  const separatorOpInFlightRef = useRef(false);
  const lastSyncActionRef = useRef<'add' | 'remove' | 'move' | undefined>(undefined);
  const favoriteSyncResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectionUnsubRef = useRef<(() => void) | null>(null);

  const clearFavoriteSyncResetTimer = useCallback(() => {
    if (favoriteSyncResetTimerRef.current) {
      clearTimeout(favoriteSyncResetTimerRef.current);
      favoriteSyncResetTimerRef.current = null;
    }
  }, []);

  const getActivePendingCount = useCallback(
    () => inFlightToggleCountRef.current + pendingMoveOpsRef.current.length,
    [],
  );

  const updateInProgressSyncState = useCallback(
    (action?: 'add' | 'remove' | 'move') => {
      if (!mountedRef.current) return;
      const pendingCount = getActivePendingCount();
      if (pendingCount <= 0) return;
      if (action) {
        lastSyncActionRef.current = action;
      }
      const effectiveAction = action ?? lastSyncActionRef.current;
      clearFavoriteSyncResetTimer();
      const connected = resolveIsConnected(favoriteSyncRef.current);
      const phase: FavoriteSyncPhase = connected ? 'saving' : 'waiting_reconnect';
      const message = getSyncInProgressMessage(connected, effectiveAction);
      setFavoriteSyncState((prev) => {
        if (
          prev.phase === phase &&
          prev.action === effectiveAction &&
          prev.message === message &&
          prev.pendingCount === pendingCount
        ) {
          return prev;
        }
        return {
          phase,
          action: effectiveAction,
          message,
          pendingCount,
        };
      });
    },
    [clearFavoriteSyncResetTimer, getActivePendingCount],
  );

  const markSyncSavedIfIdle = useCallback(
    (action?: 'add' | 'remove' | 'move') => {
      if (!mountedRef.current) return;
      const pendingCount = getActivePendingCount();
      if (pendingCount > 0) {
        updateInProgressSyncState();
        return;
      }
      clearFavoriteSyncResetTimer();
      const effectiveAction = action ?? lastSyncActionRef.current;
      setFavoriteSyncState({
        phase: 'saved',
        action: effectiveAction,
        message: '已同步至 PTT',
        pendingCount: 0,
      });
      favoriteSyncResetTimerRef.current = setTimeout(() => {
        favoriteSyncResetTimerRef.current = null;
        if (!mountedRef.current) return;
        if (getActivePendingCount() === 0) {
          setFavoriteSyncState(IDLE_FAVORITE_SYNC_STATE);
        }
      }, FAVORITE_SYNC_SAVED_RESET_MS);
    },
    [clearFavoriteSyncResetTimer, getActivePendingCount, updateInProgressSyncState],
  );

  const markSyncError = useCallback(
    (action: 'add' | 'remove' | 'move', errorMessage: string) => {
      if (!mountedRef.current) return;
      const pendingCount = getActivePendingCount();
      if (pendingCount > 0) {
        updateInProgressSyncState();
        return;
      }
      clearFavoriteSyncResetTimer();
      setFavoriteSyncState({
        phase: 'error',
        action,
        message: errorMessage,
        pendingCount: 0,
      });
      favoriteSyncResetTimerRef.current = setTimeout(() => {
        favoriteSyncResetTimerRef.current = null;
        if (!mountedRef.current) return;
        if (getActivePendingCount() === 0) {
          setFavoriteSyncState(IDLE_FAVORITE_SYNC_STATE);
        }
      }, FAVORITE_SYNC_ERROR_RESET_MS);
    },
    [clearFavoriteSyncResetTimer, getActivePendingCount, updateInProgressSyncState],
  );

  const attachConnectionSubscription = useCallback(
    (delegate: FavoriteSyncDelegate | null) => {
      connectionUnsubRef.current?.();
      connectionUnsubRef.current = null;
      if (delegate?.subscribeConnection) {
        connectionUnsubRef.current = delegate.subscribeConnection(() => {
          updateInProgressSyncState();
        });
      }
    },
    [updateInProgressSyncState],
  );

  useEffect(() => {
    if (favoriteSync !== undefined) {
      attachConnectionSubscription(favoriteSync);
    }
    return () => {
      connectionUnsubRef.current?.();
      connectionUnsubRef.current = null;
    };
  }, [favoriteSync, attachConnectionSubscription]);

  useEffect(() => {
    return () => {
      clearFavoriteSyncResetTimer();
      connectionUnsubRef.current?.();
      connectionUnsubRef.current = null;
    };
  }, [clearFavoriteSyncResetTimer]);

  // Fallback transition watcher when a delegate provides isConnected() without subscribeConnection()
  useEffect(() => {
    if (favoriteSyncState.phase !== 'waiting_reconnect') return;
    if (favoriteSyncRef.current?.subscribeConnection) return;
    const timer = setInterval(() => {
      updateInProgressSyncState();
    }, 120);
    return () => clearInterval(timer);
  }, [favoriteSyncState.phase, updateInProgressSyncState]);

  const commitFavSlice = useCallback(
    (next: FavSlice, expectedPrev?: StoreReactState, prebuiltNext?: StoreReactState) => {
      favSliceRef.current = next;
      setState((prev) => {
        if (
          prev.favorites === next.favorites &&
          prev.pttFavorites === next.pttFavorites &&
          prev.pttFavoritesOwner === next.pttFavoritesOwner &&
          prev.pttFavoriteTree === next.pttFavoriteTree
        ) {
          return prev;
        }
        if (expectedPrev && prebuiltNext && prev === expectedPrev) {
          return prebuiltNext;
        }
        return {
          ...prev,
          favorites: next.favorites,
          pttFavorites: next.pttFavorites,
          pttFavoritesOwner: next.pttFavoritesOwner,
          pttFavoriteTree: next.pttFavoriteTree,
        };
      });
    },
    [],
  );

  const setFavoriteSyncDelegate = useCallback(
    (delegate: FavoriteSyncDelegate | null) => {
      favoriteSyncRef.current = delegate;
      attachConnectionSubscription(delegate);
    },
    [attachConnectionSubscription],
  );

  const isDirtyRef = useRef(false);
  const floorsDirtyRef = useRef(false);
  const hasMountedPersistRef = useRef(false);
  const lastFlushedStateRef = useRef<StoreReactState | null>(null);
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const floorPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const buildPersistedSnapshot = useCallback(
    (): PersistedState => ({
      ...latestStateRef.current,
      lastReadFloors: lastReadFloorsRef.current,
    }),
    [],
  );

  const clearSidecarFloors = useCallback(() => {
    try {
      window.localStorage.removeItem(LAST_READ_FLOORS_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }, []);

  const persistFloorsSidecar = useCallback(() => {
    try {
      window.localStorage.setItem(
        LAST_READ_FLOORS_STORAGE_KEY,
        JSON.stringify(lastReadFloorsRef.current),
      );
    } catch {
      // ignore quota/privacy errors; flushPersist will retry into STORAGE_KEY
    }
  }, []);

  const scheduleFloorPersist = useCallback(() => {
    floorsDirtyRef.current = true;
    if (floorPersistTimerRef.current !== null) {
      clearTimeout(floorPersistTimerRef.current);
    }
    floorPersistTimerRef.current = setTimeout(() => {
      floorPersistTimerRef.current = null;
      if (!floorsDirtyRef.current) return;
      // Avoid re-serializing the full minptt_state_v1 blob on every scroll-floor update;
      // flushPersist() folds lastReadFloors back into minptt_state_v1 on hide/unmount.
      persistFloorsSidecar();
    }, 300);
  }, [persistFloorsSidecar]);

  const schedulePersist = useCallback(() => {
    isDirtyRef.current = true;
    lastFlushedStateRef.current = null;
    if (persistTimerRef.current !== null) {
      clearTimeout(persistTimerRef.current);
    }
    persistTimerRef.current = setTimeout(() => {
      persistTimerRef.current = null;
      if (!isDirtyRef.current && !floorsDirtyRef.current) return;
      if (floorPersistTimerRef.current !== null) {
        clearTimeout(floorPersistTimerRef.current);
        floorPersistTimerRef.current = null;
      }
      if (persistStateToStorage(buildPersistedSnapshot())) {
        isDirtyRef.current = false;
        floorsDirtyRef.current = false;
        clearSidecarFloors();
      }
    }, 300);
  }, [buildPersistedSnapshot, clearSidecarFloors]);

  const flushPersist = useCallback(() => {
    if (persistTimerRef.current !== null) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    if (floorPersistTimerRef.current !== null) {
      clearTimeout(floorPersistTimerRef.current);
      floorPersistTimerRef.current = null;
    }
    if (!isDirtyRef.current && !floorsDirtyRef.current) return;
    if (persistStateToStorage(buildPersistedSnapshot())) {
      isDirtyRef.current = false;
      floorsDirtyRef.current = false;
      clearSidecarFloors();
    } else if (floorsDirtyRef.current) {
      persistFloorsSidecar();
    }
  }, [buildPersistedSnapshot, clearSidecarFloors, persistFloorsSidecar]);

  const flushPersistNow = useCallback((nextState: StoreReactState) => {
    if (persistTimerRef.current !== null) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    if (floorPersistTimerRef.current !== null) {
      clearTimeout(floorPersistTimerRef.current);
      floorPersistTimerRef.current = null;
    }
    const snapshot: PersistedState = {
      ...nextState,
      lastReadFloors: lastReadFloorsRef.current,
    };
    if (persistStateToStorage(snapshot)) {
      isDirtyRef.current = false;
      floorsDirtyRef.current = false;
      lastFlushedStateRef.current = nextState;
      clearSidecarFloors();
    } else {
      isDirtyRef.current = true;
      lastFlushedStateRef.current = null;
    }
  }, [clearSidecarFloors]);

  // Debounced localStorage persistence (only writes when state actually changes)
  useEffect(() => {
    if (!hasMountedPersistRef.current) {
      hasMountedPersistRef.current = true;
      return;
    }
    if (lastFlushedStateRef.current === state) {
      lastFlushedStateRef.current = null;
      return;
    }
    lastFlushedStateRef.current = null;
    schedulePersist();
  }, [state, schedulePersist]);

  // Flush dirty state immediately if app is backgrounded, closed, or unmounted before debounce completes
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushPersist();
      }
    };
    window.addEventListener('pagehide', flushPersist);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushPersist);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flushPersist();
    };
  }, [flushPersist]);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-platform', detectPlatformAttr());
    root.setAttribute('data-theme', state.settings.theme);
    safeStorageSet(THEME_STORAGE_KEY, state.settings.theme);
    const barColor =
      state.settings.theme === 'oled'
        ? '#000000'
        : state.settings.theme === 'light'
          ? '#f4f6fa'
          : '#0b0f17';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', state.settings.theme === 'light' ? '#ffffff' : barColor);
    }
    if (Capacitor.isNativePlatform()) {
      const syncAndroidBarBg = () => {
        if (Capacitor.getPlatform() !== 'android') return;
        try {
          void Promise.resolve(PttNative.setSystemBarBackground?.({ color: barColor })).catch(() => {});
        } catch {
          // Ignore on unsupported web/test environments
        }
      };
      try {
        // Run after SystemBars.setStyle because Capacitor 8 resets decorView to windowBackground
        // on Android WebView < 140 (leaving white status/nav bars behind white icons in Dark mode).
        void Promise.resolve(
          SystemBars.setStyle({
            style:
              state.settings.theme === 'light'
                ? SystemBarsStyle.Light
                : SystemBarsStyle.Dark,
          }),
        )
          .catch(() => {})
          .finally(syncAndroidBarBg);
      } catch {
        syncAndroidBarBg();
      }
    }
  }, [state.settings.theme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-read-style', state.settings.readTitleStyle);
  }, [state.settings.readTitleStyle]);

  useEffect(() => {
    const rootStyle = document.documentElement.style;
    const listScale = String(state.settings.fontScale / 100);
    const articleScale = String(
      (state.settings.articleFontScale ?? state.settings.fontScale) / 100,
    );
    rootStyle.setProperty('--list-font-scale', listScale);
    rootStyle.setProperty('--article-font-scale', articleScale);
  }, [state.settings.fontScale, state.settings.articleFontScale]);

  const isPttFavorites = state.pttFavorites !== null && state.pttFavoritesOwner !== null;
  const activeFavorites = useMemo(
    () => (isPttFavorites ? state.pttFavorites! : state.favorites),
    [isPttFavorites, state.pttFavorites, state.favorites],
  );
  const favoriteTree = useMemo(
    () => (isPttFavorites ? state.pttFavoriteTree : null),
    [isPttFavorites, state.pttFavoriteTree],
  );

  const toggleFavorite = useCallback(
    (board: string) => {
      const cleanBoard = board.trim();
      if (!cleanBoard) return;
      const lower = cleanBoard.toLowerCase();
      const delegate = favoriteSyncRef.current;
      const authUser = resolveSignedInUser(delegate);
      const cur = favSliceRef.current!;

      if (!authUser) {
        const usePtt = cur.pttFavorites !== null && cur.pttFavoritesOwner !== null;
        // When a sync delegate is wired and reports no signed-in user yet, never mutate
        // hydrated cached PTT favorites locally without syncing.
        if (usePtt && delegate !== null) return;
        const list = usePtt ? cur.pttFavorites! : cur.favorites;
        const exists = list.some((b) => b.toLowerCase() === lower);
        if (usePtt && cur.pttFavoriteTree !== null) {
          if (exists) {
            if (!hasTopLevelBoard(cur.pttFavoriteTree, lower)) {
              markSyncError('remove', '此看板位於自訂目錄內，請於 PTT 調整目錄');
              return;
            }
            const nextTree = removeTopLevelBoardFromTree(cur.pttFavoriteTree, cleanBoard)!;
            const nextPtt = dedupeCaseInsensitive(flattenFavoriteBoards(nextTree));
            commitFavSlice({ ...cur, pttFavorites: nextPtt, pttFavoriteTree: nextTree });
          } else {
            const nextTree = addTopLevelBoardToTree(cur.pttFavoriteTree, cleanBoard)!;
            const nextPtt = dedupeCaseInsensitive(flattenFavoriteBoards(nextTree));
            commitFavSlice({ ...cur, pttFavorites: nextPtt, pttFavoriteTree: nextTree });
          }
          return;
        }
        const next = exists
          ? list.filter((b) => b.toLowerCase() !== lower)
          : [cleanBoard, ...list];
        commitFavSlice(usePtt ? { ...cur, pttFavorites: next } : { ...cur, favorites: next });
        return;
      }

      const ownerLower = authUser.toLowerCase();
      // Never promote or mutate guest defaults (cur.favorites) before initial PTT sync completes.
      if (
        cur.pttFavorites === null ||
        !cur.pttFavoritesOwner ||
        cur.pttFavoritesOwner.toLowerCase() !== ownerLower
      ) {
        const inferredAction: 'add' | 'remove' = cur.favorites.some(
          (b) => b.toLowerCase() === lower,
        )
          ? 'remove'
          : 'add';
        const msg = '尚未同步 PTT 我的最愛，請稍候再試';
        markSyncError(inferredAction, msg);
        delegate?.onError?.(msg, cleanBoard, inferredAction);
        return;
      }
      const curBase = cur.pttFavorites;
      const baseIdx = curBase.findIndex((b) => b.toLowerCase() === lower);
      const pending = pendingFavoriteOpsRef.current.get(lower);
      const isCurrentlyFav =
        pending && pending.owner === ownerLower ? pending.action === 'add' : baseIdx >= 0;
      const action: 'add' | 'remove' = isCurrentlyFav ? 'remove' : 'add';
      if (separatorOpInFlightRef.current) {
        const msg = '正在同步分隔線變更，請稍候再調整最愛';
        markSyncError(action, msg);
        delegate?.onError?.(msg, cleanBoard, action);
        return;
      }
      const existingIdx = baseIdx >= 0 ? baseIdx : 0;
      const targetBoard = baseIdx >= 0 ? curBase[baseIdx] : cleanBoard;
      const existingTopTreeIdx = cur.pttFavoriteTree
        ? getTopLevelBoardIndex(cur.pttFavoriteTree, lower)
        : -1;

      // Never strip a folder-only board from favorites or issue a no-op top-level delete to PTT
      if (action === 'remove' && cur.pttFavoriteTree !== null && existingTopTreeIdx < 0) {
        const msg = '此看板位於自訂目錄內，請於 PTT 調整目錄';
        markSyncError('remove', msg);
        delegate?.onError?.(msg, targetBoard, 'remove');
        return;
      }

      const seq = (favoriteOpSeqRef.current.get(lower) ?? 0) + 1;
      favoriteOpSeqRef.current.set(lower, seq);
      favoriteMutationVersionRef.current += 1;
      markPendingMovesAfterToggle(pendingMoveOpsRef.current, ownerLower);

      const opEpoch = moveQueueEpochRef.current;
      const remoteFn =
        action === 'add' ? delegate?.addFavoriteBoard : delegate?.removeFavoriteBoard;
      if (remoteFn) {
        pendingFavoriteOpsRef.current.set(lower, {
          action,
          board: targetBoard,
          owner: ownerLower,
          seq,
          epoch: opEpoch,
        });
      }

      // Optimistically update the logged-in user's PTT favorites without mutating guest favorites
      const nextTree =
        action === 'remove'
          ? removeTopLevelBoardFromTree(cur.pttFavoriteTree, targetBoard)
          : addTopLevelBoardToTree(cur.pttFavoriteTree, targetBoard);
      const nextPtt =
        nextTree !== null
          ? dedupeCaseInsensitive(flattenFavoriteBoards(nextTree))
          : action === 'remove'
            ? curBase.filter((b) => b.toLowerCase() !== lower)
            : curBase.some((b) => b.toLowerCase() === lower)
              ? curBase
              : [...curBase, targetBoard];
      commitFavSlice({
        ...cur,
        pttFavorites: nextPtt,
        pttFavoritesOwner: authUser,
        pttFavoriteTree: nextTree,
      });

      if (!remoteFn) return;

      inFlightToggleCountRef.current += 1;
      updateInProgressSyncState(action);

      void remoteFn(targetBoard).then(
        () => {
          if (opEpoch !== moveQueueEpochRef.current) return;
          inFlightToggleCountRef.current = Math.max(0, inFlightToggleCountRef.current - 1);
          const activePending = pendingFavoriteOpsRef.current.get(lower);
          if (activePending && activePending.seq === seq && activePending.epoch === opEpoch) {
            pendingFavoriteOpsRef.current.delete(lower);
          }
          if (favoriteOpSeqRef.current.get(lower) === seq) {
            markSyncSavedIfIdle(action);
          } else if (getActivePendingCount() > 0) {
            updateInProgressSyncState();
          }
        },
        (err: unknown) => {
          if (opEpoch !== moveQueueEpochRef.current) return;
          inFlightToggleCountRef.current = Math.max(0, inFlightToggleCountRef.current - 1);
          const activePending = pendingFavoriteOpsRef.current.get(lower);
          if (activePending && activePending.seq === seq && activePending.epoch === opEpoch) {
            pendingFavoriteOpsRef.current.delete(lower);
          }
          // Ignore rollback if a newer toggle superseded this op
          if (favoriteOpSeqRef.current.get(lower) !== seq) {
            if (getActivePendingCount() > 0) {
              updateInProgressSyncState();
            }
            return;
          }
          if (!mountedRef.current) return;

          const latest = favSliceRef.current!;
          if (
            latest.pttFavorites !== null &&
            latest.pttFavoritesOwner &&
            latest.pttFavoritesOwner.toLowerCase() === ownerLower
          ) {
            let rolledBack = false;
            if (action === 'add') {
              const rolledTree = removeTopLevelBoardFromTree(latest.pttFavoriteTree, targetBoard);
              const rolledPtt =
                rolledTree !== null
                  ? dedupeCaseInsensitive(flattenFavoriteBoards(rolledTree))
                  : latest.pttFavorites.filter((b) => b.toLowerCase() !== lower);
              commitFavSlice({
                ...latest,
                pttFavorites: rolledPtt,
                pttFavoriteTree: rolledTree,
              });
              rolledBack = true;
            } else if (latest.pttFavoriteTree !== null && existingTopTreeIdx >= 0) {
              if (!hasTopLevelBoard(latest.pttFavoriteTree, lower)) {
                const restoredTree = restoreTopLevelBoardInTree(
                  latest.pttFavoriteTree,
                  targetBoard,
                  existingTopTreeIdx,
                )!;
                commitFavSlice({
                  ...latest,
                  pttFavorites: dedupeCaseInsensitive(flattenFavoriteBoards(restoredTree)),
                  pttFavoriteTree: restoredTree,
                });
                rolledBack = true;
              }
            } else if (!latest.pttFavorites.some((b) => b.toLowerCase() === lower)) {
              const restored = [...latest.pttFavorites];
              const insertAt = Math.min(Math.max(0, existingIdx), restored.length);
              restored.splice(insertAt, 0, targetBoard);
              commitFavSlice({
                ...latest,
                pttFavorites: restored,
              });
              rolledBack = true;
            }
            if (rolledBack) {
              favoriteMutationVersionRef.current += 1;
              markPendingMovesAfterToggle(pendingMoveOpsRef.current, ownerLower);
            }
          }

          const reason = err instanceof Error && err.message ? err.message : '請稍後重試';
          const toastMsg =
            action === 'add'
              ? `無法加入「${targetBoard}」至 PTT 最愛：${reason}`
              : `無法從 PTT 最愛移除「${targetBoard}」：${reason}`;
          markSyncError(action, toastMsg);
          delegate?.onError?.(toastMsg, targetBoard, action);
        },
      );
    },
    [
      commitFavSlice,
      getActivePendingCount,
      markSyncError,
      markSyncSavedIfIdle,
      updateInProgressSyncState,
    ],
  );

  const syncPttFavorites = useCallback(
    (username: string, boards: string[], tree?: FavoriteTreeNode[] | null) => {
      const cleanUser = username.trim();
      if (!cleanUser) return;
      const ownerLower = cleanUser.toLowerCase();
      const dedupedBoards = dedupeCaseInsensitive(boards);
      const cur = favSliceRef.current!;

      const sameOwner =
        cur.pttFavorites !== null &&
        cur.pttFavoritesOwner !== null &&
        cur.pttFavoritesOwner.toLowerCase() === ownerLower;

      // Account switch: unconditionally clear all pending toggle/move state and sync status
      const switchedFromAnotherOwner = cur.pttFavoritesOwner !== null && !sameOwner;
      if (switchedFromAnotherOwner) {
        clearFavoriteSyncResetTimer();
        pendingFavoriteOpsRef.current.clear();
        favoriteOpSeqRef.current.clear();
        moveQueueEpochRef.current += 1;
        favoriteMutationVersionRef.current += 1;
        pendingMoveOpsRef.current = [];
        inFlightToggleCountRef.current = 0;
        separatorOpInFlightRef.current = false;
        lastSyncActionRef.current = undefined;
        if (mountedRef.current) {
          setFavoriteSyncState(IDLE_FAVORITE_SYNC_STATE);
        }
      }

      // Do not clobber an in-flight drag reorder or separator mutation with an overlapping background sync
      const hasInFlightMoveForOwner =
        sameOwner &&
        (separatorOpInFlightRef.current ||
          pendingMoveOpsRef.current.some(
            (op) => op.epoch === moveQueueEpochRef.current && op.owner === ownerLower,
          ));
      if (hasInFlightMoveForOwner) {
        return;
      }

      let baseTree: FavoriteTreeNode[] | null = null;
      if (tree !== undefined) {
        baseTree = tree !== null ? sanitizeFavoriteTree(tree) : null;
      } else if (sameOwner && cur.pttFavoriteTree !== null) {
        baseTree = reconcileTopLevelBoardsInTree(cur.pttFavoriteTree, dedupedBoards);
      }

      const mergedTree = applyPendingToggleOpsToTree(
        baseTree,
        ownerLower,
        pendingFavoriteOpsRef.current,
      );
      const mergedBoards =
        mergedTree !== null
          ? dedupeCaseInsensitive(flattenFavoriteBoards(mergedTree))
          : applyPendingToggleOps(dedupedBoards, ownerLower, pendingFavoriteOpsRef.current);

      commitFavSlice({
        ...cur,
        pttFavorites: mergedBoards,
        pttFavoritesOwner: cleanUser,
        pttFavoriteTree: mergedTree,
      });
    },
    [clearFavoriteSyncResetTimer, commitFavSlice],
  );

  const clearPttFavorites = useCallback(() => {
    clearFavoriteSyncResetTimer();
    pendingFavoriteOpsRef.current.clear();
    separatorOpInFlightRef.current = false;
    favoriteOpSeqRef.current.clear();
    pendingMoveOpsRef.current = [];
    inFlightToggleCountRef.current = 0;
    lastSyncActionRef.current = undefined;
    moveQueueEpochRef.current += 1;
    favoriteMutationVersionRef.current += 1;
    if (mountedRef.current) {
      setFavoriteSyncState(IDLE_FAVORITE_SYNC_STATE);
    }
    const cur = favSliceRef.current!;
    if (
      cur.pttFavorites === null &&
      cur.pttFavoritesOwner === null &&
      cur.pttFavoriteTree === null
    ) {
      return;
    }
    const nextFav: FavSlice = {
      ...cur,
      pttFavorites: null,
      pttFavoritesOwner: null,
      pttFavoriteTree: null,
    };
    const prevBaseline = latestStateRef.current;
    const nextState: StoreReactState = {
      ...prevBaseline,
      favorites: nextFav.favorites,
      pttFavorites: null,
      pttFavoritesOwner: null,
      pttFavoriteTree: null,
    };
    flushPersistNow(nextState);
    commitFavSlice(nextFav, prevBaseline, nextState);
  }, [clearFavoriteSyncResetTimer, commitFavSlice, flushPersistNow]);

  const pumpMoveQueue = useCallback(() => {
    const pumpEpoch = moveQueueEpochRef.current;
    if (runningMoveEpochRef.current === pumpEpoch) return;
    if (pendingMoveOpsRef.current.length === 0) return;

    runningMoveEpochRef.current = pumpEpoch;

    const runLoop = async () => {
      try {
        while (pendingMoveOpsRef.current.length > 0) {
          if (!mountedRef.current || moveQueueEpochRef.current !== pumpEpoch) {
            break;
          }
          const op = pendingMoveOpsRef.current[0];
          if (!op) break;

          if (op.epoch !== pumpEpoch) {
            pendingMoveOpsRef.current.shift();
            continue;
          }

          const delegate = favoriteSyncRef.current;
          const authUser = resolveSignedInUser(delegate);
          const moveBoardFn = delegate?.moveBoard;
          if (!authUser || authUser.toLowerCase() !== op.owner || !moveBoardFn) {
            pendingMoveOpsRef.current.shift();
            if (mountedRef.current && getActivePendingCount() === 0) {
              setFavoriteSyncState(IDLE_FAVORITE_SYNC_STATE);
            }
            continue;
          }

          updateInProgressSyncState('move');

          try {
            const canonical = await moveBoardFn(op.board, op.bbsToIndex);
            if (!mountedRef.current || moveQueueEpochRef.current !== pumpEpoch) {
              break;
            }
            if (pendingMoveOpsRef.current[0]?.id === op.id) {
              pendingMoveOpsRef.current.shift();
            }

            const cur = favSliceRef.current!;
            if (
              cur.pttFavorites === null ||
              !cur.pttFavoritesOwner ||
              cur.pttFavoritesOwner.toLowerCase() !== op.owner
            ) {
              markSyncSavedIfIdle('move');
              continue;
            }

            if (Array.isArray(canonical)) {
              const deduped = dedupeCaseInsensitive(canonical);
              let nextTree: FavoriteTreeNode[] | null = null;
              if (cur.pttFavoriteTree !== null) {
                const rawCachedTree = delegate?.getCachedFavoriteTree?.() ?? null;
                const cachedTree = rawCachedTree ? sanitizeFavoriteTree(rawCachedTree) : null;
                const expectedAfterOp =
                  !op.hadToggleAfter && op.prevTree !== null
                    ? moveTopLevelBoardInTree(op.prevTree, op.board, op.bbsToIndex)
                    : null;
                const baseTree =
                  cachedTree && sameTopLevelBoardOrder(cachedTree, deduped)
                    ? cachedTree
                    : expectedAfterOp && sameTopLevelBoardOrder(expectedAfterOp, deduped)
                      ? expectedAfterOp
                      : sameTopLevelBoardOrder(cur.pttFavoriteTree, deduped)
                        ? cur.pttFavoriteTree
                        : syncTreeTopLevelOrderFromBoards(cur.pttFavoriteTree, deduped)!;
                nextTree = applyPendingToggleOpsToTree(
                  baseTree,
                  op.owner,
                  pendingFavoriteOpsRef.current,
                );
              }
              const merged =
                nextTree !== null
                  ? dedupeCaseInsensitive(flattenFavoriteBoards(nextTree))
                  : applyPendingToggleOps(deduped, op.owner, pendingFavoriteOpsRef.current);
              if (pendingMoveOpsRef.current.length > 0) {
                const nextOp = pendingMoveOpsRef.current[0];
                if (nextOp && nextOp.epoch === op.epoch && !op.hadToggleAfter) {
                  nextOp.prevOrder = merged;
                  nextOp.prevTree = nextTree;
                }
              }
              if (
                favoriteMutationVersionRef.current === op.version &&
                pendingMoveOpsRef.current.length === 0
              ) {
                commitFavSlice({
                  ...cur,
                  pttFavorites: merged,
                  pttFavoriteTree: nextTree,
                });
              }
            }
            markSyncSavedIfIdle('move');
          } catch (err: unknown) {
            if (!mountedRef.current || moveQueueEpochRef.current !== pumpEpoch) {
              break;
            }
            if (pendingMoveOpsRef.current[0]?.id === op.id) {
              pendingMoveOpsRef.current.shift();
            }

            const cur = favSliceRef.current!;
            if (
              cur.pttFavorites !== null &&
              cur.pttFavoritesOwner &&
              cur.pttFavoritesOwner.toLowerCase() === op.owner
            ) {
              const remainingForOwner = pendingMoveOpsRef.current.filter(
                (m) => m.epoch === op.epoch && m.owner === op.owner,
              );

              if (
                favoriteMutationVersionRef.current === op.version &&
                remainingForOwner.length === 0
              ) {
                const restoredOrder = [...op.prevOrder];
                commitFavSlice({
                  ...cur,
                  pttFavorites: restoredOrder,
                  pttFavoriteTree: op.prevTree,
                });
              } else if (!op.hadToggleAfter) {
                let replayed = [...op.prevOrder];
                let replayedTree = op.prevTree;
                for (const nextOp of remainingForOwner) {
                  nextOp.prevOrder = [...replayed];
                  nextOp.prevTree = replayedTree;
                  if (replayedTree !== null) {
                    replayedTree = moveTopLevelBoardInTree(
                      replayedTree,
                      nextOp.board,
                      nextOp.bbsToIndex,
                    );
                    replayed = dedupeCaseInsensitive(flattenFavoriteBoards(replayedTree));
                  } else {
                    replayed = applyBoardMove(replayed, nextOp.board, nextOp.toIndex);
                  }
                }
                commitFavSlice({
                  ...cur,
                  pttFavorites: replayed,
                  pttFavoriteTree: replayedTree,
                });
              } else if (cur.pttFavoriteTree !== null) {
                const restoredTree = moveTopLevelBoardInTree(
                  cur.pttFavoriteTree,
                  op.board,
                  op.bbsFromIndex,
                );
                const restored = dedupeCaseInsensitive(flattenFavoriteBoards(restoredTree));
                for (const nextOp of remainingForOwner) {
                  if (nextOp.prevTree !== null) {
                    nextOp.prevTree = moveTopLevelBoardInTree(
                      nextOp.prevTree,
                      op.board,
                      op.bbsFromIndex,
                    );
                    nextOp.prevOrder = dedupeCaseInsensitive(flattenFavoriteBoards(nextOp.prevTree));
                  } else {
                    nextOp.prevOrder = applyBoardMove(nextOp.prevOrder, op.board, op.fromIndex);
                  }
                }
                commitFavSlice({
                  ...cur,
                  pttFavorites: restored,
                  pttFavoriteTree: restoredTree,
                });
              } else {
                const restored = applyBoardMove(cur.pttFavorites, op.board, op.fromIndex);
                for (const nextOp of remainingForOwner) {
                  nextOp.prevOrder = applyBoardMove(nextOp.prevOrder, op.board, op.fromIndex);
                }
                commitFavSlice({
                  ...cur,
                  pttFavorites: restored,
                });
              }
            }

            const reason = err instanceof Error && err.message ? err.message : '請稍後重試';
            const toastMsg = `同步最愛排序至 PTT 失敗：${reason}`;
            markSyncError('move', toastMsg);
            favoriteSyncRef.current?.onError?.(toastMsg, op.board, 'move');
          }
        }
      } finally {
        if (runningMoveEpochRef.current === pumpEpoch) {
          runningMoveEpochRef.current = null;
        }
        if (
          mountedRef.current &&
          moveQueueEpochRef.current === pumpEpoch &&
          pendingMoveOpsRef.current.length > 0
        ) {
          pumpMoveQueue();
        }
      }
    };

    void runLoop();
  }, [
    commitFavSlice,
    getActivePendingCount,
    markSyncError,
    markSyncSavedIfIdle,
    updateInProgressSyncState,
  ]);

  // Optimistically reorder favorites with 0ms UI lag. When signed in with synced PTT favorites
  // and a moveBoard delegate, serialize background PTT `(M)移動位置` writes in order, protect
  // in-flight reorders from overlapping syncs, and roll back cleanly on failure.
  // When `pttFavoriteTree` is present, `fromIndex` and `toIndex` are strictly 0-based top-level
  // board indices (matching `pttBbsSession.moveFavoriteBoard` and avoiding duplicate folder copies).
  const performReorder = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (
        !Number.isInteger(fromIndex) ||
        !Number.isInteger(toIndex) ||
        fromIndex === toIndex
      ) {
        return;
      }

      const cur = favSliceRef.current!;
      const usePtt = cur.pttFavorites !== null && cur.pttFavoritesOwner !== null;
      const delegate = favoriteSyncRef.current;
      const authUser = resolveSignedInUser(delegate);

      if (!usePtt) {
        if (authUser) {
          const msg = '尚未同步 PTT 我的最愛，請稍候再試';
          markSyncError('move', msg);
          delegate?.onError?.(msg, '', 'move');
          return;
        }
        const list = cur.favorites;
        if (
          fromIndex < 0 ||
          fromIndex >= list.length ||
          toIndex < 0 ||
          toIndex >= list.length
        ) {
          return;
        }
        const next = [...list];
        const [movedBoard] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, movedBoard);
        commitFavSlice({
          ...cur,
          favorites: next,
        });
        return;
      }

      const ownerLower = cur.pttFavoritesOwner!.toLowerCase();
      if (separatorOpInFlightRef.current) {
        const msg = '正在同步分隔線變更，請稍候再調整排序';
        markSyncError('move', msg);
        delegate?.onError?.(msg, '', 'move');
        return;
      }
      // When a sync delegate is wired, never locally mutate cached PTT favorites if no user
      // (or a different user) is currently signed in.
      if (delegate !== null && (!authUser || authUser.toLowerCase() !== ownerLower)) {
        if (authUser) {
          const msg = '尚未同步 PTT 我的最愛，請稍候再試';
          markSyncError('move', msg);
          delegate?.onError?.(msg, '', 'move');
        }
        return;
      }

      const prevOrder = [...cur.pttFavorites!];
      const prevTree = cur.pttFavoriteTree;
      let nextTree = prevTree;
      let nextPtt: string[];
      let movedBoard: string;
      const bbsFromIndex = fromIndex;
      const bbsToIndex = toIndex;

      if (prevTree !== null) {
        const topBoards = prevTree.filter(
          (node): node is FavoriteBoardItem => node.kind === 'board',
        );
        if (
          fromIndex < 0 ||
          fromIndex >= topBoards.length ||
          toIndex < 0 ||
          toIndex >= topBoards.length
        ) {
          return;
        }
        movedBoard = topBoards[fromIndex].board;
        nextTree = moveTopLevelBoardByIndex(prevTree, fromIndex, toIndex);
        if (nextTree === prevTree) {
          return;
        }
        nextPtt = dedupeCaseInsensitive(flattenFavoriteBoards(nextTree));
      } else {
        const list = cur.pttFavorites!;
        if (
          fromIndex < 0 ||
          fromIndex >= list.length ||
          toIndex < 0 ||
          toIndex >= list.length
        ) {
          return;
        }
        const next = [...list];
        [movedBoard] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, movedBoard);
        nextPtt = next;
      }

      commitFavSlice({
        ...cur,
        pttFavorites: nextPtt,
        pttFavoriteTree: nextTree,
      });

      if (!authUser || authUser.toLowerCase() !== ownerLower || !delegate?.moveBoard) {
        return;
      }

      const version = ++favoriteMutationVersionRef.current;
      const id = ++moveOpIdRef.current;
      pendingMoveOpsRef.current.push({
        id,
        epoch: moveQueueEpochRef.current,
        owner: ownerLower,
        board: movedBoard,
        fromIndex,
        toIndex,
        bbsFromIndex,
        bbsToIndex,
        version,
        prevOrder,
        prevTree,
        hadToggleAfter: false,
      });
      updateInProgressSyncState('move');
      pumpMoveQueue();
    },
    [commitFavSlice, markSyncError, pumpMoveQueue, updateInProgressSyncState],
  );

  const reorderFavorite = useCallback(
    (fromIndex: number, toIndex: number) => {
      performReorder(fromIndex, toIndex);
    },
    [performReorder],
  );

  const moveFavoriteToTop = useCallback(
    (board: string) => {
      const cleanBoard = board.trim();
      const lower = cleanBoard.toLowerCase();
      if (!lower) return;
      const cur = favSliceRef.current!;
      const usePtt = cur.pttFavorites !== null && cur.pttFavoritesOwner !== null;
      const delegate = favoriteSyncRef.current;
      const authUser = resolveSignedInUser(delegate);
      if (!usePtt && authUser) {
        const msg = '尚未同步 PTT 我的最愛，請稍候再試';
        markSyncError('move', msg);
        delegate?.onError?.(msg, cleanBoard, 'move');
        return;
      }
      if (usePtt && cur.pttFavoriteTree !== null) {
        const topIdx = getTopLevelBoardIndex(cur.pttFavoriteTree, lower);
        if (topIdx <= 0) return;
        performReorder(topIdx, 0);
        return;
      }
      const list = usePtt ? cur.pttFavorites! : cur.favorites;
      const idx = list.findIndex((b) => b.toLowerCase() === lower);
      if (idx <= 0) return;
      performReorder(idx, 0);
    },
    [markSyncError, performReorder],
  );

  const addFavoriteSeparator = useCallback(
    async (
      anchorBoard: string | null,
      position: 'before' | 'after' = 'after',
    ): Promise<boolean> => {
      const cur = favSliceRef.current!;
      const usePtt = cur.pttFavorites !== null && cur.pttFavoritesOwner !== null;
      const delegate = favoriteSyncRef.current;
      const authUser = resolveSignedInUser(delegate);

      if (!usePtt) {
        const msg = authUser
          ? '尚未同步 PTT 我的最愛，請稍候再試'
          : '請先登入 PTT 帳號以同步我的最愛分隔線';
        markSyncError('add', msg);
        delegate?.onError?.(msg, '', 'add');
        return false;
      }
      const ownerName = cur.pttFavoritesOwner!;
      const ownerLower = ownerName.toLowerCase();
      if (delegate !== null && (!authUser || authUser.toLowerCase() !== ownerLower)) {
        const msg = '尚未同步 PTT 我的最愛，請稍候再試';
        markSyncError('add', msg);
        delegate?.onError?.(msg, '', 'add');
        return false;
      }
      if (
        separatorOpInFlightRef.current ||
        pendingMoveOpsRef.current.length > 0 ||
        pendingFavoriteOpsRef.current.size > 0
      ) {
        const msg = '請稍候目前最愛變更儲存完成再調整分隔線';
        markSyncError('add', msg);
        delegate?.onError?.(msg, '', 'add');
        return false;
      }

      const prevPtt = [...cur.pttFavorites!];
      const prevTree = cur.pttFavoriteTree;
      const baseTree: FavoriteTreeNode[] =
        prevTree !== null
          ? [...prevTree]
          : prevPtt.map((board) => ({ kind: 'board' as const, board }));

      const cleanAnchor = anchorBoard?.trim() || null;
      let insertIdx: number;
      if (cleanAnchor === null) {
        insertIdx = position === 'before' ? 0 : baseTree.length;
      } else {
        const anchorLower = cleanAnchor.toLowerCase();
        const foundIdx = baseTree.findIndex(
          (node) => node.kind === 'board' && node.board.toLowerCase() === anchorLower,
        );
        if (foundIdx < 0) {
          const msg = '找不到目標看板，請重新整理後再試';
          markSyncError('add', msg);
          delegate?.onError?.(msg, cleanAnchor, 'add');
          return false;
        }
        insertIdx = position === 'before' ? foundIdx : foundIdx + 1;
      }

      const nextTree = [...baseTree];
      nextTree.splice(insertIdx, 0, { kind: 'separator' });
      const version = ++favoriteMutationVersionRef.current;
      const opEpoch = moveQueueEpochRef.current;
      commitFavSlice({
        ...cur,
        pttFavorites: prevPtt,
        pttFavoriteTree: nextTree,
      });

      const remoteFn = delegate?.addFavoriteSeparator;
      if (!authUser || !remoteFn) {
        return true;
      }

      separatorOpInFlightRef.current = true;
      inFlightToggleCountRef.current += 1;
      updateInProgressSyncState('add');
      let errorMsg: string | null = null;
      try {
        const result = await remoteFn(cleanAnchor, position);
        if (opEpoch === moveQueueEpochRef.current && mountedRef.current) {
          const latest = favSliceRef.current!;
          if (latest.pttFavoritesOwner?.toLowerCase() === ownerLower) {
            const sanitized = sanitizeFavoriteTree(result.tree);
            const mergedBoards = sanitized
              ? dedupeCaseInsensitive(flattenFavoriteBoards(sanitized))
              : dedupeCaseInsensitive(result.boards);
            commitFavSlice({
              ...latest,
              pttFavorites: mergedBoards,
              pttFavoritesOwner: authUser,
              pttFavoriteTree: sanitized,
            });
          }
        }
        return true;
      } catch (err) {
        errorMsg = err instanceof Error && err.message ? err.message : '新增分隔線失敗';
        if (opEpoch === moveQueueEpochRef.current && mountedRef.current) {
          const latest = favSliceRef.current!;
          if (
            latest.pttFavoritesOwner?.toLowerCase() === ownerLower &&
            favoriteMutationVersionRef.current === version
          ) {
            commitFavSlice({
              ...latest,
              pttFavorites: prevPtt,
              pttFavoriteTree: prevTree,
            });
          }
        }
        return false;
      } finally {
        if (opEpoch === moveQueueEpochRef.current) {
          separatorOpInFlightRef.current = false;
          inFlightToggleCountRef.current = Math.max(0, inFlightToggleCountRef.current - 1);
          if (mountedRef.current) {
            if (errorMsg !== null) {
              markSyncError('add', errorMsg);
              delegate?.onError?.(errorMsg, cleanAnchor ?? '', 'add');
            } else {
              markSyncSavedIfIdle('add');
            }
          }
        }
      }
    },
    [commitFavSlice, markSyncError, markSyncSavedIfIdle, updateInProgressSyncState],
  );

  const removeFavoriteSeparator = useCallback(
    async (separatorOrdinal: number): Promise<boolean> => {
      if (!Number.isInteger(separatorOrdinal) || separatorOrdinal < 0) return false;
      const cur = favSliceRef.current!;
      const usePtt = cur.pttFavorites !== null && cur.pttFavoritesOwner !== null;
      const delegate = favoriteSyncRef.current;
      const authUser = resolveSignedInUser(delegate);

      if (!usePtt || cur.pttFavoriteTree === null) {
        return false;
      }
      const ownerName = cur.pttFavoritesOwner!;
      const ownerLower = ownerName.toLowerCase();
      if (delegate !== null && (!authUser || authUser.toLowerCase() !== ownerLower)) {
        const msg = '尚未同步 PTT 我的最愛，請稍候再試';
        markSyncError('remove', msg);
        delegate?.onError?.(msg, '', 'remove');
        return false;
      }
      if (
        separatorOpInFlightRef.current ||
        pendingMoveOpsRef.current.length > 0 ||
        pendingFavoriteOpsRef.current.size > 0
      ) {
        const msg = '請稍候目前最愛變更儲存完成再調整分隔線';
        markSyncError('remove', msg);
        delegate?.onError?.(msg, '', 'remove');
        return false;
      }

      const prevPtt = [...cur.pttFavorites!];
      const prevTree = cur.pttFavoriteTree;
      let seen = 0;
      let targetTreeIdx = -1;
      for (let i = 0; i < prevTree.length; i++) {
        if (prevTree[i].kind === 'separator') {
          if (seen === separatorOrdinal) {
            targetTreeIdx = i;
            break;
          }
          seen += 1;
        }
      }
      if (targetTreeIdx < 0) return false;

      let prevBoard: string | null = null;
      for (let i = targetTreeIdx - 1; i >= 0; i--) {
        const node = prevTree[i];
        if (node.kind === 'board') {
          prevBoard = node.board;
          break;
        }
      }
      let nextBoard: string | null = null;
      for (let i = targetTreeIdx + 1; i < prevTree.length; i++) {
        const node = prevTree[i];
        if (node.kind === 'board') {
          nextBoard = node.board;
          break;
        }
      }

      const nextTree = [...prevTree];
      nextTree.splice(targetTreeIdx, 1);
      const version = ++favoriteMutationVersionRef.current;
      const opEpoch = moveQueueEpochRef.current;
      commitFavSlice({
        ...cur,
        pttFavorites: prevPtt,
        pttFavoriteTree: nextTree,
      });

      const remoteFn = delegate?.removeFavoriteSeparator;
      if (!authUser || !remoteFn) {
        return true;
      }

      separatorOpInFlightRef.current = true;
      inFlightToggleCountRef.current += 1;
      updateInProgressSyncState('remove');
      let errorMsg: string | null = null;
      try {
        const result = await remoteFn(separatorOrdinal, { prevBoard, nextBoard });
        if (opEpoch === moveQueueEpochRef.current && mountedRef.current) {
          const latest = favSliceRef.current!;
          if (latest.pttFavoritesOwner?.toLowerCase() === ownerLower) {
            const sanitized = sanitizeFavoriteTree(result.tree);
            const mergedBoards = sanitized
              ? dedupeCaseInsensitive(flattenFavoriteBoards(sanitized))
              : dedupeCaseInsensitive(result.boards);
            commitFavSlice({
              ...latest,
              pttFavorites: mergedBoards,
              pttFavoritesOwner: authUser,
              pttFavoriteTree: sanitized,
            });
          }
        }
        return true;
      } catch (err) {
        errorMsg = err instanceof Error && err.message ? err.message : '移除分隔線失敗';
        if (opEpoch === moveQueueEpochRef.current && mountedRef.current) {
          const latest = favSliceRef.current!;
          if (
            latest.pttFavoritesOwner?.toLowerCase() === ownerLower &&
            favoriteMutationVersionRef.current === version
          ) {
            commitFavSlice({
              ...latest,
              pttFavorites: prevPtt,
              pttFavoriteTree: prevTree,
            });
          }
        }
        return false;
      } finally {
        if (opEpoch === moveQueueEpochRef.current) {
          separatorOpInFlightRef.current = false;
          inFlightToggleCountRef.current = Math.max(0, inFlightToggleCountRef.current - 1);
          if (mountedRef.current) {
            if (errorMsg !== null) {
              markSyncError('remove', errorMsg);
              delegate?.onError?.(errorMsg, '', 'remove');
            } else {
              markSyncSavedIfIdle('remove');
            }
          }
        }
      }
    },
    [commitFavSlice, markSyncError, markSyncSavedIfIdle, updateInProgressSyncState],
  );

  const favoriteBoardLowerSet = useMemo(
    () => new Set(activeFavorites.map((b) => b.toLowerCase())),
    [activeFavorites],
  );

  const isFavorite = useCallback(
    (board: string) => favoriteBoardLowerSet.has(board.toLowerCase()),
    [favoriteBoardLowerSet],
  );

  const bookmarkKeySet = useMemo(
    () => new Set(state.bookmarks.map((b) => makeArticleKey(b.board, b.id))),
    [state.bookmarks],
  );

  const toggleBookmark = useCallback((item: Omit<BookmarkedArticle, 'savedAt'>) => {
    setState((prev) => {
      const exists = prev.bookmarks.some(
        (b) => b.board.toLowerCase() === item.board.toLowerCase() && b.id === item.id,
      );
      const bookmarks = exists
        ? prev.bookmarks.filter(
            (b) => !(b.board.toLowerCase() === item.board.toLowerCase() && b.id === item.id),
          )
        : [{ ...item, savedAt: Date.now() }, ...prev.bookmarks].slice(0, 200);
      return { ...prev, bookmarks };
    });
  }, []);

  const isBookmarked = useCallback(
    (board: string, id: string) => bookmarkKeySet.has(makeArticleKey(board, id)),
    [bookmarkKeySet],
  );

  const recordArticleVisit = useCallback((item: Omit<ReadingHistoryEntry, 'visitedAt'>) => {
    const key = makeArticleKey(item.board, item.id);
    setState((prev) => {
      const now = Date.now();
      const rest = prev.history.filter((h) => makeArticleKey(h.board, h.id) !== key);
      const nextEntry: ReadingHistoryEntry = {
        ...item,
        visitedAt: now,
      };
      let nextReadIds = prev.readIds;
      if (!isCoveredByReadWatermark(prev.boardReadWatermarks, item.board, item.id)) {
        // Delete before re-inserting so revisited articles move to the end (true MRU)
        const baseReadIds = { ...prev.readIds };
        delete baseReadIds[key];
        const entries = Object.entries(baseReadIds);
        const trimmed = entries.length > 600 ? Object.fromEntries(entries.slice(-400)) : baseReadIds;
        nextReadIds = { ...trimmed, [key]: now };
      }
      const nextBoardLatestRead = advanceBoardLatestReadMap(
        prev.boardLatestRead,
        item.board,
        item.id,
      );
      return {
        ...prev,
        readIds: nextReadIds,
        boardLatestRead: nextBoardLatestRead,
        history: [nextEntry, ...rest].slice(0, 100),
      };
    });
  }, []);

  const removeHistoryItem = useCallback((board: string, id: string) => {
    const key = makeArticleKey(board, id);
    setState((prev) => ({
      ...prev,
      history: prev.history.filter((h) => makeArticleKey(h.board, h.id) !== key),
    }));
  }, []);

  const clearHistory = useCallback(() => {
    setState((prev) => ({ ...prev, history: [] }));
  }, []);

  const readIdsRef = useRef(state.readIds);
  readIdsRef.current = state.readIds;
  const boardReadWatermarksRef = useRef(state.boardReadWatermarks);
  boardReadWatermarksRef.current = state.boardReadWatermarks;
  const boardLatestReadRef = useRef(state.boardLatestRead);
  boardLatestReadRef.current = state.boardLatestRead;

  const isRead = useCallback(
    (board: string, id: string) =>
      Boolean(state.readIds[makeArticleKey(board, id)]) ||
      isCoveredByReadWatermark(state.boardReadWatermarks, board, id),
    [state.readIds, state.boardReadWatermarks],
  );

  const hasBoardUnread = useCallback(
    (board: string, latest: BoardLatestArticleRef | null | undefined) =>
      isBoardLatestArticleUnread(
        board,
        latest,
        state.readIds,
        state.boardReadWatermarks,
        state.boardLatestRead,
      ),
    [state.readIds, state.boardReadWatermarks, state.boardLatestRead],
  );

  const markBoardReadUpTo = useCallback(
    (board: string, id: string): BoardReadUndoSnapshot | null => {
      const boardLower = board.trim().toLowerCase();
      const cleanId = normalizeArticleId(id);
      const ts = parseArticleTimestamp(cleanId);
      if (!boardLower || FORBIDDEN_MAP_KEYS.has(boardLower) || !cleanId || ts === null) return null;

      const prefix = `${boardLower}:`;
      const removedReadIds: Record<string, number> = {};
      for (const [k, v] of Object.entries(readIdsRef.current)) {
        if (k.startsWith(prefix)) {
          removedReadIds[k] = v;
        }
      }
      const snapshot: BoardReadUndoSnapshot = {
        board: boardLower,
        prevWatermark: Object.hasOwn(boardReadWatermarksRef.current, boardLower)
          ? boardReadWatermarksRef.current[boardLower]
          : null,
        prevLatestRead: Object.hasOwn(boardLatestReadRef.current, boardLower)
          ? boardLatestReadRef.current[boardLower]
          : null,
        removedReadIds,
      };
      const nextWatermark: BoardReadWatermark = { ts, id: cleanId };

      setState((prev) => {
        const nextReadIds: Record<string, number> = {};
        for (const [k, v] of Object.entries(prev.readIds)) {
          if (!k.startsWith(prefix)) {
            nextReadIds[k] = v;
          }
        }
        const nextWatermarks = { ...prev.boardReadWatermarks };
        delete nextWatermarks[boardLower];
        const entries = Object.entries(nextWatermarks);
        const trimmed =
          entries.length >= MAX_BOARD_READ_WATERMARKS
            ? Object.fromEntries(entries.slice(-(MAX_BOARD_READ_WATERMARKS - 1)))
            : nextWatermarks;
        const finalWatermarks = { ...trimmed, [boardLower]: nextWatermark };
        const nextLatestRead = advanceBoardLatestReadMap(prev.boardLatestRead, boardLower, cleanId);
        return {
          ...prev,
          readIds: nextReadIds,
          boardReadWatermarks: finalWatermarks,
          boardLatestRead: nextLatestRead,
        };
      });

      return snapshot;
    },
    [],
  );

  const restoreBoardReadSnapshot = useCallback((snapshot: BoardReadUndoSnapshot) => {
    const boardLower = snapshot.board.trim().toLowerCase();
    if (!boardLower) return;
    setState((prev) => {
      const nextReadIds = { ...prev.readIds, ...snapshot.removedReadIds };
      const nextWatermarks = { ...prev.boardReadWatermarks };
      if (snapshot.prevWatermark) {
        nextWatermarks[boardLower] = snapshot.prevWatermark;
      } else {
        delete nextWatermarks[boardLower];
      }
      let nextLatestRead = prev.boardLatestRead;
      if (snapshot.prevLatestRead !== undefined) {
        nextLatestRead = { ...prev.boardLatestRead };
        if (snapshot.prevLatestRead) {
          nextLatestRead[boardLower] = snapshot.prevLatestRead;
        } else {
          delete nextLatestRead[boardLower];
        }
      }
      return {
        ...prev,
        readIds: nextReadIds,
        boardReadWatermarks: nextWatermarks,
        boardLatestRead: nextLatestRead,
      };
    });
  }, []);

  const getLastReadFloor = useCallback(
    (board: string, id: string) => lastReadFloorsRef.current[makeArticleKey(board, id)] ?? 0,
    [],
  );

  const setLastReadFloor = useCallback(
    (board: string, id: string, floor: number) => {
      if (floor <= 0) return;
      const key = makeArticleKey(board, id);
      const prevFloors = lastReadFloorsRef.current;
      const cur = prevFloors[key] ?? 0;
      if (floor <= cur) return;
      // Delete before re-inserting so frequently revisited threads move to the end (true MRU)
      const nextFloors = { ...prevFloors };
      delete nextFloors[key];
      const entries = Object.entries(nextFloors);
      const trimmed =
        entries.length >= 350 ? Object.fromEntries(entries.slice(-240)) : nextFloors;
      lastReadFloorsRef.current = { ...trimmed, [key]: floor };
      scheduleFloorPersist();
    },
    [scheduleFloorPersist],
  );

  const addBlockedAuthor = useCallback((author: string) => {
    const clean = author.trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    setState((prev) => {
      if (prev.blockedAuthors.some((a) => a.toLowerCase() === lower)) return prev;
      return {
        ...prev,
        blockedAuthors: [clean, ...prev.blockedAuthors].slice(0, MAX_BLOCKED_AUTHORS),
      };
    });
  }, []);

  const removeBlockedAuthor = useCallback((author: string) => {
    const lower = author.trim().toLowerCase();
    setState((prev) => ({
      ...prev,
      blockedAuthors: prev.blockedAuthors.filter((a) => a.toLowerCase() !== lower),
    }));
  }, []);

  const blockedAuthorLowerSet = useMemo(
    () => new Set(state.blockedAuthors.map((a) => a.toLowerCase())),
    [state.blockedAuthors],
  );

  const isBlockedAuthor = useCallback(
    (author: string) => {
      const lower = author.trim().toLowerCase();
      return lower.length > 0 && blockedAuthorLowerSet.has(lower);
    },
    [blockedAuthorLowerSet],
  );

  const addBlockedKeyword = useCallback((kw: string) => {
    const clean = kw.trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    setState((prev) => {
      if (prev.blockedKeywords.some((k) => k.toLowerCase() === lower)) return prev;
      return {
        ...prev,
        blockedKeywords: [clean, ...prev.blockedKeywords].slice(0, MAX_BLOCKED_KEYWORDS),
      };
    });
  }, []);

  const removeBlockedKeyword = useCallback((kw: string) => {
    const lower = kw.trim().toLowerCase();
    setState((prev) => ({
      ...prev,
      blockedKeywords: prev.blockedKeywords.filter((k) => k.toLowerCase() !== lower),
    }));
  }, []);

  const hideArticle = useCallback((board: string, id: string) => {
    const cleanBoard = board.trim();
    const cleanId = id.trim();
    if (!cleanBoard || !cleanId) return;
    const key = makeArticleKey(cleanBoard, cleanId);
    setState((prev) => {
      if (prev.hiddenArticleKeys.includes(key)) return prev;
      return {
        ...prev,
        hiddenArticleKeys: [key, ...prev.hiddenArticleKeys].slice(0, MAX_HIDDEN_CONTENT_KEYS),
      };
    });
  }, []);

  const unhideArticle = useCallback((board: string, id: string) => {
    const key = makeArticleKey(board.trim(), id.trim());
    setState((prev) => ({
      ...prev,
      hiddenArticleKeys: prev.hiddenArticleKeys.filter((k) => k !== key),
    }));
  }, []);

  const hiddenArticleKeySet = useMemo(
    () => new Set(state.hiddenArticleKeys),
    [state.hiddenArticleKeys],
  );

  const isHiddenArticle = useCallback(
    (board: string, id: string) => {
      const cleanBoard = board.trim();
      const cleanId = id.trim();
      if (!cleanBoard || !cleanId) return false;
      return hiddenArticleKeySet.has(makeArticleKey(cleanBoard, cleanId));
    },
    [hiddenArticleKeySet],
  );

  const hidePush = useCallback((board: string, id: string, floor: number) => {
    const cleanBoard = board.trim();
    const cleanId = id.trim();
    if (!cleanBoard || !cleanId || !Number.isFinite(floor) || floor <= 0) return;
    const key = makePushKey(cleanBoard, cleanId, Math.trunc(floor));
    setState((prev) => {
      if (prev.hiddenPushKeys.includes(key)) return prev;
      return {
        ...prev,
        hiddenPushKeys: [key, ...prev.hiddenPushKeys].slice(0, MAX_HIDDEN_CONTENT_KEYS),
      };
    });
  }, []);

  const clearHiddenContent = useCallback(() => {
    setState((prev) => ({
      ...prev,
      hiddenArticleKeys: [],
      hiddenPushKeys: [],
    }));
  }, []);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setState((prev) => {
      const next: AppSettings = { ...prev.settings, ...patch };
      if (patch.fontScale !== undefined) {
        const clamped = clampFontScale(patch.fontScale);
        next.fontScale = clamped;
        if (patch.fontSize === undefined) {
          next.fontSize = scaleToLegacyFontSize(clamped);
        }
      } else if (patch.fontSize !== undefined && VALID_FONT_SIZES.has(patch.fontSize)) {
        next.fontScale = legacyFontSizeToScale(patch.fontSize);
      }
      if (patch.articleFontScale !== undefined) {
        next.articleFontScale =
          patch.articleFontScale === null ? null : clampFontScale(patch.articleFontScale);
      }
      if (patch.pushColorStyle !== undefined) {
        next.pushColorStyle = VALID_PUSH_COLOR_STYLES.has(patch.pushColorStyle)
          ? patch.pushColorStyle
          : prev.settings.pushColorStyle;
      }
      if (patch.readerDockSide !== undefined) {
        next.readerDockSide = VALID_READER_DOCK_SIDES.has(patch.readerDockSide)
          ? patch.readerDockSide
          : prev.settings.readerDockSide;
      }
      if (patch.readerWidth !== undefined) {
        next.readerWidth = VALID_READER_WIDTHS.has(patch.readerWidth)
          ? patch.readerWidth
          : prev.settings.readerWidth;
      }
      if (patch.layoutMode !== undefined) {
        next.layoutMode = VALID_LAYOUT_MODES.has(patch.layoutMode)
          ? patch.layoutMode
          : prev.settings.layoutMode;
      }
      if (patch.readTitleStyle !== undefined) {
        next.readTitleStyle = VALID_READ_TITLE_STYLES.has(patch.readTitleStyle)
          ? patch.readTitleStyle
          : prev.settings.readTitleStyle;
      }
      if (patch.startupPage !== undefined) {
        next.startupPage = VALID_STARTUP_PAGES.has(patch.startupPage)
          ? patch.startupPage
          : prev.settings.startupPage;
      }
      if (patch.listDensity !== undefined) {
        const validDensity = VALID_LIST_DENSITIES.has(patch.listDensity)
          ? patch.listDensity
          : prev.settings.listDensity;
        next.listDensity = validDensity;
        next.compactList = validDensity !== 'comfortable';
      } else if (patch.compactList !== undefined) {
        const compact = Boolean(patch.compactList);
        next.compactList = compact;
        next.listDensity = compact ? 'compact' : 'comfortable';
      }
      if (patch.hideHotThumbnailsInUltra !== undefined) {
        next.hideHotThumbnailsInUltra = Boolean(patch.hideHotThumbnailsInUltra);
      }
      if (patch.mergeConsecutivePushes !== undefined) {
        next.mergeConsecutivePushes = Boolean(patch.mergeConsecutivePushes);
      }
      if (patch.highlightSameIpPushes !== undefined) {
        next.highlightSameIpPushes = Boolean(patch.highlightSameIpPushes);
      }
      if (patch.autoTrackPosts !== undefined) {
        next.autoTrackPosts = Boolean(patch.autoTrackPosts);
      }
      if (patch.autoTrackPushes !== undefined) {
        next.autoTrackPushes = Boolean(patch.autoTrackPushes);
      }
      if (patch.notifyTrackedUpdates !== undefined) {
        next.notifyTrackedUpdates = Boolean(patch.notifyTrackedUpdates);
      }
      if (patch.boardPushThresholds !== undefined) {
        next.boardPushThresholds = sanitizeBoardPushThresholds(patch.boardPushThresholds);
      }
      if (patch.showBoardUnreadIndicator !== undefined) {
        next.showBoardUnreadIndicator = Boolean(patch.showBoardUnreadIndicator);
      }
      return { ...prev, settings: next };
    });
  }, []);

  const clearReadHistory = useCallback(() => {
    lastReadFloorsRef.current = {};
    floorsDirtyRef.current = true;
    if (floorPersistTimerRef.current !== null) {
      clearTimeout(floorPersistTimerRef.current);
      floorPersistTimerRef.current = null;
    }
    clearSidecarFloors();
    setState((prev) => ({
      ...prev,
      readIds: {},
      boardReadWatermarks: {},
      boardLatestRead: {},
      history: [],
    }));
  }, [clearSidecarFloors]);

  const findSavedArticleMeta = useCallback(
    (board: string, id: string): { title?: string; author?: string; date?: string } | null => {
      const boardLower = board.toLowerCase();
      const cur = latestStateRef.current;
      const fromBookmark = cur.bookmarks.find(
        (b) => b.board.toLowerCase() === boardLower && b.id === id,
      );
      const fromHistory = cur.history.find(
        (h) => h.board.toLowerCase() === boardLower && h.id === id,
      );
      if (!fromBookmark && !fromHistory) return null;
      return {
        title: fromBookmark?.title || fromHistory?.title,
        author: fromBookmark?.author || fromHistory?.author,
        date: fromBookmark?.date || fromHistory?.date,
      };
    },
    [],
  );

  const favoritesSlice = useMemo<AppFavoritesSlice>(
    () => ({
      favorites: activeFavorites,
      guestFavorites: state.favorites,
      isPttFavorites,
      pttFavorites: state.pttFavorites,
      pttFavoritesOwner: state.pttFavoritesOwner,
      pttFavoriteTree: state.pttFavoriteTree,
      favoriteTree,
      isFavorite,
    }),
    [
      activeFavorites,
      state.favorites,
      isPttFavorites,
      state.pttFavorites,
      state.pttFavoritesOwner,
      state.pttFavoriteTree,
      favoriteTree,
      isFavorite,
    ],
  );

  const readingStateSlice = useMemo<AppReadingStateSlice>(
    () => ({
      bookmarks: state.bookmarks,
      history: state.history,
      readIds: state.readIds,
      boardReadWatermarks: state.boardReadWatermarks,
      boardLatestRead: state.boardLatestRead,
      get lastReadFloors() {
        return lastReadFloorsRef.current;
      },
      isBookmarked,
      isRead,
      hasBoardUnread,
    }),
    [
      state.bookmarks,
      state.history,
      state.readIds,
      state.boardReadWatermarks,
      state.boardLatestRead,
      isBookmarked,
      isRead,
      hasBoardUnread,
    ],
  );

  const moderationSlice = useMemo<AppModerationSlice>(
    () => ({
      blockedAuthors: state.blockedAuthors,
      blockedKeywords: state.blockedKeywords,
      hiddenArticleKeys: state.hiddenArticleKeys,
      hiddenPushKeys: state.hiddenPushKeys,
      isBlockedAuthor,
      isHiddenArticle,
    }),
    [
      state.blockedAuthors,
      state.blockedKeywords,
      state.hiddenArticleKeys,
      state.hiddenPushKeys,
      isBlockedAuthor,
      isHiddenArticle,
    ],
  );

  const actionsSlice = useMemo<AppStoreActionsSlice>(
    () => ({
      toggleFavorite,
      syncPttFavorites,
      clearPttFavorites,
      setFavoriteSyncDelegate,
      reorderFavorite,
      moveFavoriteToTop,
      addFavoriteSeparator,
      removeFavoriteSeparator,
      toggleBookmark,
      recordArticleVisit,
      removeHistoryItem,
      clearHistory,
      markBoardReadUpTo,
      restoreBoardReadSnapshot,
      getLastReadFloor,
      setLastReadFloor,
      addBlockedAuthor,
      removeBlockedAuthor,
      addBlockedKeyword,
      removeBlockedKeyword,
      hideArticle,
      unhideArticle,
      hidePush,
      clearHiddenContent,
      updateSettings,
      clearReadHistory,
      findSavedArticleMeta,
    }),
    [
      toggleFavorite,
      syncPttFavorites,
      clearPttFavorites,
      setFavoriteSyncDelegate,
      reorderFavorite,
      moveFavoriteToTop,
      addFavoriteSeparator,
      removeFavoriteSeparator,
      toggleBookmark,
      recordArticleVisit,
      removeHistoryItem,
      clearHistory,
      markBoardReadUpTo,
      restoreBoardReadSnapshot,
      getLastReadFloor,
      setLastReadFloor,
      addBlockedAuthor,
      removeBlockedAuthor,
      addBlockedKeyword,
      removeBlockedKeyword,
      hideArticle,
      unhideArticle,
      hidePush,
      clearHiddenContent,
      updateSettings,
      clearReadHistory,
      findSavedArticleMeta,
    ],
  );

  const value = useMemo<AppStoreValue>(
    () => ({
      settings: state.settings,
      ...favoritesSlice,
      ...readingStateSlice,
      get lastReadFloors() {
        return lastReadFloorsRef.current;
      },
      ...moderationSlice,
      ...actionsSlice,
    }),
    [state.settings, favoritesSlice, readingStateSlice, moderationSlice, actionsSlice],
  );

  return (
    <AppStoreActionsContext.Provider value={actionsSlice}>
      <AppSettingsContext.Provider value={state.settings}>
        <AppFavoritesContext.Provider value={favoritesSlice}>
          <AppReadingStateContext.Provider value={readingStateSlice}>
            <AppModerationContext.Provider value={moderationSlice}>
              <AppStoreContext.Provider value={value}>
                <FavoriteSyncContext.Provider value={favoriteSyncState}>
                  {children}
                </FavoriteSyncContext.Provider>
              </AppStoreContext.Provider>
            </AppModerationContext.Provider>
          </AppReadingStateContext.Provider>
        </AppFavoritesContext.Provider>
      </AppSettingsContext.Provider>
    </AppStoreActionsContext.Provider>
  );
}

export function useAppStore(): AppStoreValue {
  const ctx = useContext(AppStoreContext);
  if (!ctx) throw new Error('useAppStore must be used inside AppStoreProvider');
  return ctx;
}

export function useAppSettings(): AppSettings {
  const ctx = useContext(AppSettingsContext);
  if (!ctx) throw new Error('useAppSettings must be used inside AppStoreProvider');
  return ctx;
}

export function useAppFavorites(): AppFavoritesSlice {
  const ctx = useContext(AppFavoritesContext);
  if (!ctx) throw new Error('useAppFavorites must be used inside AppStoreProvider');
  return ctx;
}

export function useAppReadingState(): AppReadingStateSlice {
  const ctx = useContext(AppReadingStateContext);
  if (!ctx) throw new Error('useAppReadingState must be used inside AppStoreProvider');
  return ctx;
}

export function useAppModeration(): AppModerationSlice {
  const ctx = useContext(AppModerationContext);
  if (!ctx) throw new Error('useAppModeration must be used inside AppStoreProvider');
  return ctx;
}

export function useAppStoreActions(): AppStoreActionsSlice {
  const ctx = useContext(AppStoreActionsContext);
  if (!ctx) throw new Error('useAppStoreActions must be used inside AppStoreProvider');
  return ctx;
}

export function useFavoriteSyncState(): FavoriteSyncState {
  return useContext(FavoriteSyncContext);
}

import type { ArticleSummary, BoardPageResponse } from '../../shared/types';
import { parseArticleTimestamp } from '../../shared/aid';
import { LruTtlCache } from '../../shared/ttlCache';
import { readSwrCache, safeStorageRemove, writeSwrCache } from './safeStorage';

export const BOARD_PAGE_FRESH_TTL_MS = 60_000;
export const BOARD_PAGE_STALE_TTL_MS = 10 * 60_000;
export const BOARD_PAGE_CACHE_MAX_ENTRIES = 60;

const BOARD_LATEST_META_STORAGE_KEY = 'minptt_swr_board_latest_v1';
const BOARD_LATEST_META_MAX_AGE_MS = 24 * 60 * 60_000;
const BOARD_LATEST_META_MAX_ENTRIES = 120;
const BOARD_LATEST_PERSIST_DEBOUNCE_MS = 400;

export interface BoardLatestArticle {
  id: string;
  ts: number;
}

export interface BoardLatestMetaEntry {
  latest: BoardLatestArticle | null;
  checkedAt: number;
  over18: boolean;
}

export interface CachedBoardPageEntry {
  response: BoardPageResponse;
  fetchedAt: number;
  isFresh: boolean;
}

interface StoredBoardPageRecord {
  response: BoardPageResponse;
  fetchedAt: number;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const boardPageLru = new LruTtlCache<string, StoredBoardPageRecord>({
  maxEntries: BOARD_PAGE_CACHE_MAX_ENTRIES,
  defaultTtlMs: BOARD_PAGE_STALE_TTL_MS,
});

const over18SkippedBoards = new Set<string>();
const listeners = new Set<() => void>();
const boardInvalidationEpochs = new Map<string, number>();

let globalCacheEpoch = 0;
let nextInvalidationEpoch = 1;
let latestMetaHydrated = false;
let latestMetaMap: Record<string, BoardLatestMetaEntry> = {};
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function normalizeBoardKey(board: string): string {
  const clean = board.trim().toLowerCase();
  if (!clean || FORBIDDEN_KEYS.has(clean)) return '';
  return clean;
}

function getPageCacheKey(boardLower: string, over18: boolean): string {
  return `${boardLower}:over18=${over18 ? 1 : 0}`;
}

function sanitizeLatestMetaRecord(raw: unknown): Record<string, BoardLatestMetaEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries: Array<[string, BoardLatestMetaEntry]> = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const boardLower = normalizeBoardKey(k);
    if (!boardLower || !v || typeof v !== 'object') continue;
    const rec = v as {
      latest?: { id?: unknown; ts?: unknown } | null;
      checkedAt?: unknown;
      over18?: unknown;
    };
    const checkedAt =
      typeof rec.checkedAt === 'number' && Number.isFinite(rec.checkedAt) && rec.checkedAt >= 0
        ? rec.checkedAt
        : 0;
    const over18 = Boolean(rec.over18);
    let latest: BoardLatestArticle | null = null;
    if (rec.latest && typeof rec.latest === 'object') {
      const id =
        typeof rec.latest.id === 'string'
          ? rec.latest.id.replace(/\.html$/i, '').trim()
          : '';
      const parsedTs = id ? parseArticleTimestamp(id) : null;
      const ts =
        parsedTs ??
        (typeof rec.latest.ts === 'number' && Number.isFinite(rec.latest.ts) && rec.latest.ts > 0
          ? Math.trunc(rec.latest.ts)
          : null);
      if (id && ts !== null) {
        latest = { id, ts };
      }
    }
    entries.push([boardLower, { latest, checkedAt, over18 }]);
  }
  const trimmed =
    entries.length > BOARD_LATEST_META_MAX_ENTRIES
      ? entries.slice(-BOARD_LATEST_META_MAX_ENTRIES)
      : entries;
  return Object.fromEntries(trimmed);
}

function ensureLatestMetaHydrated(): void {
  if (latestMetaHydrated) return;
  latestMetaHydrated = true;
  const saved = readSwrCache<Record<string, BoardLatestMetaEntry>>(
    BOARD_LATEST_META_STORAGE_KEY,
    BOARD_LATEST_META_MAX_AGE_MS,
  );
  if (saved) {
    latestMetaMap = sanitizeLatestMetaRecord(saved);
  }
}

function emitLatestMetaChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function scheduleLatestMetaPersist(): void {
  if (persistTimer !== null) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    writeSwrCache(BOARD_LATEST_META_STORAGE_KEY, latestMetaMap);
  }, BOARD_LATEST_PERSIST_DEBOUNCE_MS);
}

/**
 * Extract the newest non-pinned, non-deleted article from a board's first-page
 * article list. Because PTT board pages are parsed newest-first (`articles[0]`
 * is the newest directory entry), same-second timestamp ties preserve the earlier
 * (newer) entry in the array.
 */
export function extractLatestNormalArticle(
  articles: readonly ArticleSummary[],
): BoardLatestArticle | null {
  let best: BoardLatestArticle | null = null;
  for (const art of articles) {
    if (art.isPinned || art.isDeleted) continue;
    const cleanId = art.id.replace(/\.html$/i, '').trim();
    if (!cleanId) continue;
    const ts = parseArticleTimestamp(cleanId);
    if (ts === null) continue;
    if (best === null || ts > best.ts) {
      best = { id: cleanId, ts };
    }
  }
  return best;
}

export function getCachedBoardPage(
  board: string,
  over18: boolean,
  now = Date.now(),
): CachedBoardPageEntry | null {
  const boardLower = normalizeBoardKey(board);
  if (!boardLower) return null;
  const record = boardPageLru.get(getPageCacheKey(boardLower, over18), now);
  if (!record) return null;
  return {
    response: record.response,
    fetchedAt: record.fetchedAt,
    isFresh: now - record.fetchedAt <= BOARD_PAGE_FRESH_TTL_MS,
  };
}

export function recordBoardPageSnapshot(
  board: string,
  over18: boolean,
  response: BoardPageResponse,
  now = Date.now(),
): void {
  const boardLower = normalizeBoardKey(board);
  if (!boardLower || response.requiresOver18) return;

  // Clear any prior over18 skip marker once a non-over18-gated page succeeds
  if (over18) {
    over18SkippedBoards.delete(boardLower);
  }

  boardPageLru.set(
    getPageCacheKey(boardLower, over18),
    { response, fetchedAt: now },
    BOARD_PAGE_STALE_TTL_MS,
    now,
  );

  ensureLatestMetaHydrated();
  const latest = extractLatestNormalArticle(response.articles);
  const prev = Object.hasOwn(latestMetaMap, boardLower) ? latestMetaMap[boardLower] : undefined;
  const nextEntry: BoardLatestMetaEntry = {
    latest,
    checkedAt: now,
    over18,
  };

  // Move to end for MRU trimming
  const nextMap: Record<string, BoardLatestMetaEntry> = { ...latestMetaMap };
  delete nextMap[boardLower];
  const entries = Object.entries(nextMap);
  const trimmed =
    entries.length >= BOARD_LATEST_META_MAX_ENTRIES
      ? Object.fromEntries(entries.slice(-(BOARD_LATEST_META_MAX_ENTRIES - 1)))
      : nextMap;
  trimmed[boardLower] = nextEntry;
  latestMetaMap = trimmed;

  const visualChanged =
    prev?.latest?.id !== latest?.id ||
    prev?.latest?.ts !== latest?.ts ||
    prev?.over18 !== over18;
  scheduleLatestMetaPersist();
  if (visualChanged) {
    emitLatestMetaChange();
  }
}

export function getBoardInvalidationEpoch(board: string): number {
  const boardLower = normalizeBoardKey(board);
  if (!boardLower) return globalCacheEpoch;
  return boardInvalidationEpochs.get(boardLower) ?? globalCacheEpoch;
}

export function invalidateBoardPageCache(board: string): void {
  const boardLower = normalizeBoardKey(board);
  if (!boardLower) return;
  boardInvalidationEpochs.set(boardLower, nextInvalidationEpoch++);
  boardPageLru.delete(getPageCacheKey(boardLower, true));
  boardPageLru.delete(getPageCacheKey(boardLower, false));

  ensureLatestMetaHydrated();
  if (Object.hasOwn(latestMetaMap, boardLower)) {
    const prev = latestMetaMap[boardLower];
    if (prev.checkedAt !== 0) {
      latestMetaMap = {
        ...latestMetaMap,
        [boardLower]: { ...prev, checkedAt: 0 },
      };
      scheduleLatestMetaPersist();
    }
  }
}

export function markBoardOver18Skipped(board: string): void {
  const boardLower = normalizeBoardKey(board);
  if (!boardLower) return;
  over18SkippedBoards.add(boardLower);
}

export function isBoardOver18Skipped(board: string): boolean {
  const boardLower = normalizeBoardKey(board);
  if (!boardLower) return false;
  return over18SkippedBoards.has(boardLower);
}

export function clearBoardOver18Skipped(): void {
  over18SkippedBoards.clear();
}

export function getBoardLatestMeta(board: string): BoardLatestMetaEntry | null {
  ensureLatestMetaHydrated();
  const boardLower = normalizeBoardKey(board);
  if (!boardLower || !Object.hasOwn(latestMetaMap, boardLower)) return null;
  return latestMetaMap[boardLower] ?? null;
}

export function getBoardLatestMetaSnapshot(): Readonly<Record<string, BoardLatestMetaEntry>> {
  ensureLatestMetaHydrated();
  return latestMetaMap;
}

export function subscribeBoardLatestMeta(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function clearBoardPageCacheForTests(clearStorage = false): void {
  boardPageLru.clear();
  over18SkippedBoards.clear();
  globalCacheEpoch = nextInvalidationEpoch++;
  boardInvalidationEpochs.clear();
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  latestMetaMap = {};
  latestMetaHydrated = false;
  if (clearStorage) {
    safeStorageRemove(BOARD_LATEST_META_STORAGE_KEY);
  }
  emitLatestMetaChange();
}

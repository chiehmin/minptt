import { useSyncExternalStore } from 'react';
import { parseArticleJumpTarget } from '../../shared/aid';
import { safeStorageGet, safeStorageRemove, safeStorageSet } from './safeStorage';

export const SEARCH_HISTORY_STORAGE_KEY = 'minptt_search_history_v1';
export const MAX_BOARD_SEARCH_HISTORY = 8;
export const MAX_TRACKED_BOARDS = 30;
export const MAX_GLOBAL_SEARCH_HISTORY = 12;
export const MAX_DIRECTORY_SEARCH_HISTORY = 8;
export const MAX_READER_SEARCH_HISTORY = 10;
export const MAX_SEARCH_QUERY_LENGTH = 120;

export type ReaderSearchMode = 'content' | 'user';

export interface SearchHistoryEntry {
  query: string;
  updatedAt: number;
}

export interface ReaderSearchHistoryEntry {
  query: string;
  mode: ReaderSearchMode;
  updatedAt: number;
}

export interface SearchHistorySnapshot {
  version: 1;
  boards: Record<string, readonly SearchHistoryEntry[]>;
  global: readonly SearchHistoryEntry[];
  directory: readonly SearchHistoryEntry[];
  reader: readonly ReaderSearchHistoryEntry[];
}

const INCOMPLETE_PREFIX_RE = /^(?:author|thread|recommend):$/i;
const BARE_RECOMMEND_RE = /^recommend:(\d+)$/i;
const STATIC_RECOMMEND_PRESETS = new Set([20, 50, 100]);

function createEmptySnapshot(): SearchHistorySnapshot {
  return {
    version: 1,
    boards: Object.create(null) as Record<string, readonly SearchHistoryEntry[]>,
    global: [],
    directory: [],
    reader: [],
  };
}

const EMPTY_SNAPSHOT: SearchHistorySnapshot = createEmptySnapshot();

let lastRaw: string | null = null;
let cachedSnapshot: SearchHistorySnapshot = EMPTY_SNAPSHOT;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function normalizeSearchQuery(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').slice(0, MAX_SEARCH_QUERY_LENGTH);
}

export function isIncompleteSearchPrefix(raw: string): boolean {
  return INCOMPLETE_PREFIX_RE.test(raw.trim());
}

export function shouldRecordBoardArticleQuery(
  raw: string,
  options?: { pushThreshold?: number; isDirectJump?: boolean },
): boolean {
  if (options?.isDirectJump) return false;
  const normalized = normalizeSearchQuery(raw);
  if (!normalized) return false;
  if (isIncompleteSearchPrefix(normalized)) return false;
  if (parseArticleJumpTarget(normalized, null)) return false;
  const recMatch = BARE_RECOMMEND_RE.exec(normalized);
  if (recMatch) {
    const threshold = Number.parseInt(recMatch[1], 10);
    if (STATIC_RECOMMEND_PRESETS.has(threshold) || threshold === options?.pushThreshold) {
      return false;
    }
  }
  return true;
}

function sanitizeEntries(raw: unknown, limit: number): SearchHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SearchHistoryEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { query?: unknown; updatedAt?: unknown };
    if (typeof rec.query !== 'string') continue;
    const query = normalizeSearchQuery(rec.query);
    if (!query) continue;
    const key = query.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const updatedAt =
      typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt > 0
        ? rec.updatedAt
        : 0;
    out.push({ query, updatedAt });
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out.slice(0, limit);
}

function sanitizeReaderEntries(raw: unknown, limit: number): ReaderSearchHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: ReaderSearchHistoryEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as { query?: unknown; mode?: unknown; updatedAt?: unknown };
    if (typeof rec.query !== 'string') continue;
    const query = normalizeSearchQuery(rec.query);
    if (!query) continue;
    const mode: ReaderSearchMode = rec.mode === 'user' ? 'user' : 'content';
    const key = `${mode}\0${query.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const updatedAt =
      typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) && rec.updatedAt > 0
        ? rec.updatedAt
        : 0;
    out.push({ query, mode, updatedAt });
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out.slice(0, limit);
}

function pruneBoardsMap(
  boards: Record<string, readonly SearchHistoryEntry[]>,
): Record<string, readonly SearchHistoryEntry[]> {
  const keys = Object.keys(boards).filter((k) => k && boards[k].length > 0);
  if (keys.length > MAX_TRACKED_BOARDS) {
    keys.sort((a, b) => (boards[b][0]?.updatedAt ?? 0) - (boards[a][0]?.updatedAt ?? 0));
    keys.length = MAX_TRACKED_BOARDS;
  }
  const clean = Object.create(null) as Record<string, readonly SearchHistoryEntry[]>;
  for (const k of keys) {
    clean[k] = boards[k];
  }
  return clean;
}

function parseSnapshot(raw: string | null): SearchHistorySnapshot {
  if (!raw) return EMPTY_SNAPSHOT;
  try {
    const parsed = JSON.parse(raw) as Partial<SearchHistorySnapshot> | null;
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) return EMPTY_SNAPSHOT;
    const boardsRaw =
      parsed.boards && typeof parsed.boards === 'object' && !Array.isArray(parsed.boards)
        ? (parsed.boards as Record<string, unknown>)
        : {};
    const boards = Object.create(null) as Record<string, readonly SearchHistoryEntry[]>;
    for (const key of Object.keys(boardsRaw)) {
      if (!Object.prototype.hasOwnProperty.call(boardsRaw, key)) continue;
      const boardKey = key.trim().toLowerCase();
      if (!boardKey) continue;
      const existing = boards[boardKey] ?? [];
      const incoming = sanitizeEntries(boardsRaw[key], MAX_BOARD_SEARCH_HISTORY);
      if (existing.length > 0) {
        boards[boardKey] = sanitizeEntries([...existing, ...incoming], MAX_BOARD_SEARCH_HISTORY);
      } else if (incoming.length > 0) {
        boards[boardKey] = incoming;
      }
    }
    return {
      version: 1,
      boards: pruneBoardsMap(boards),
      global: sanitizeEntries(parsed.global, MAX_GLOBAL_SEARCH_HISTORY),
      directory: sanitizeEntries(parsed.directory, MAX_DIRECTORY_SEARCH_HISTORY),
      reader: sanitizeReaderEntries(parsed.reader, MAX_READER_SEARCH_HISTORY),
    };
  } catch {
    return EMPTY_SNAPSHOT;
  }
}

export function getSearchHistorySnapshot(): SearchHistorySnapshot {
  const raw = safeStorageGet(SEARCH_HISTORY_STORAGE_KEY);
  if (raw === lastRaw) return cachedSnapshot;
  lastRaw = raw;
  cachedSnapshot = parseSnapshot(raw);
  return cachedSnapshot;
}

function getServerSnapshot(): SearchHistorySnapshot {
  return EMPTY_SNAPSHOT;
}

export function subscribeSearchHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSearchHistory(): SearchHistorySnapshot {
  return useSyncExternalStore(
    subscribeSearchHistory,
    getSearchHistorySnapshot,
    getServerSnapshot,
  );
}

function upsertEntry(
  list: readonly SearchHistoryEntry[],
  query: string,
  now: number,
  limit: number,
): SearchHistoryEntry[] {
  const lower = query.toLowerCase();
  const next: SearchHistoryEntry[] = [{ query, updatedAt: now }];
  for (const item of list) {
    if (item.query.toLowerCase() === lower) continue;
    next.push(item);
    if (next.length >= limit) break;
  }
  return next;
}

function removeEntry(
  list: readonly SearchHistoryEntry[],
  query: string,
): SearchHistoryEntry[] | null {
  const lower = normalizeSearchQuery(query).toLowerCase();
  if (!lower) return null;
  const next = list.filter((item) => item.query.toLowerCase() !== lower);
  return next.length === list.length ? null : next;
}

function commit(
  updater: (prev: SearchHistorySnapshot) => SearchHistorySnapshot | null,
): boolean {
  const prev = getSearchHistorySnapshot();
  const next = updater(prev);
  if (!next) return false;
  let serialized: string;
  try {
    serialized = JSON.stringify(next);
  } catch {
    return false;
  }
  // Never mutate the in-memory snapshot if persistence fails (e.g. quota exceeded).
  if (!safeStorageSet(SEARCH_HISTORY_STORAGE_KEY, serialized)) {
    return false;
  }
  lastRaw = serialized;
  cachedSnapshot = next;
  notify();
  return true;
}

export function recordBoardArticleSearch(
  board: string,
  rawQuery: string,
  options?: { pushThreshold?: number; isDirectJump?: boolean; now?: number },
): boolean {
  const boardKey = board.trim().toLowerCase();
  if (!boardKey || !shouldRecordBoardArticleQuery(rawQuery, options)) return false;
  const query = normalizeSearchQuery(rawQuery);
  const now = options?.now ?? Date.now();
  return commit((prev) => {
    const nextBoards = Object.assign(
      Object.create(null) as Record<string, readonly SearchHistoryEntry[]>,
      prev.boards,
    );
    const existing = nextBoards[boardKey] ?? [];
    nextBoards[boardKey] = upsertEntry(existing, query, now, MAX_BOARD_SEARCH_HISTORY);
    return {
      ...prev,
      boards: pruneBoardsMap(nextBoards),
      global: upsertEntry(prev.global, query, now, MAX_GLOBAL_SEARCH_HISTORY),
    };
  });
}

export function removeBoardSearchEntry(board: string, query: string): boolean {
  const boardKey = board.trim().toLowerCase();
  if (!boardKey) return false;
  return commit((prev) => {
    const existing = prev.boards[boardKey];
    if (!existing) return null;
    const updated = removeEntry(existing, query);
    if (!updated) return null;
    const nextBoards = Object.assign(
      Object.create(null) as Record<string, readonly SearchHistoryEntry[]>,
      prev.boards,
    );
    if (updated.length === 0) delete nextBoards[boardKey];
    else nextBoards[boardKey] = updated;
    return { ...prev, boards: nextBoards };
  });
}

export function clearBoardSearchHistory(board: string): boolean {
  const boardKey = board.trim().toLowerCase();
  if (!boardKey) return false;
  return commit((prev) => {
    if (!prev.boards[boardKey] || prev.boards[boardKey].length === 0) return null;
    const nextBoards = Object.assign(
      Object.create(null) as Record<string, readonly SearchHistoryEntry[]>,
      prev.boards,
    );
    delete nextBoards[boardKey];
    return { ...prev, boards: nextBoards };
  });
}

export function removeGlobalSearchEntry(query: string): boolean {
  return commit((prev) => {
    const updated = removeEntry(prev.global, query);
    return updated ? { ...prev, global: updated } : null;
  });
}

export function clearGlobalSearchHistory(): boolean {
  return commit((prev) => (prev.global.length === 0 ? null : { ...prev, global: [] }));
}

export function recordDirectorySearch(rawQuery: string, now = Date.now()): boolean {
  const query = normalizeSearchQuery(rawQuery);
  if (!query || parseArticleJumpTarget(query, null)) return false;
  return commit((prev) => ({
    ...prev,
    directory: upsertEntry(prev.directory, query, now, MAX_DIRECTORY_SEARCH_HISTORY),
  }));
}

export function removeDirectorySearchEntry(query: string): boolean {
  return commit((prev) => {
    const updated = removeEntry(prev.directory, query);
    return updated ? { ...prev, directory: updated } : null;
  });
}

export function clearDirectorySearchHistory(): boolean {
  return commit((prev) => (prev.directory.length === 0 ? null : { ...prev, directory: [] }));
}

export function recordReaderSearch(
  rawQuery: string,
  mode: ReaderSearchMode,
  now = Date.now(),
): boolean {
  const query = normalizeSearchQuery(rawQuery);
  if (!query) return false;
  return commit((prev) => {
    const key = `${mode}\0${query.toLowerCase()}`;
    const next: ReaderSearchHistoryEntry[] = [{ query, mode, updatedAt: now }];
    for (const item of prev.reader) {
      if (`${item.mode}\0${item.query.toLowerCase()}` === key) continue;
      next.push(item);
      if (next.length >= MAX_READER_SEARCH_HISTORY) break;
    }
    return { ...prev, reader: next };
  });
}

export function removeReaderSearchEntry(query: string, mode: ReaderSearchMode): boolean {
  const lower = normalizeSearchQuery(query).toLowerCase();
  if (!lower) return false;
  return commit((prev) => {
    const next = prev.reader.filter(
      (item) => !(item.mode === mode && item.query.toLowerCase() === lower),
    );
    return next.length === prev.reader.length ? null : { ...prev, reader: next };
  });
}

export function clearReaderSearchHistory(): boolean {
  return commit((prev) => (prev.reader.length === 0 ? null : { ...prev, reader: [] }));
}

export function clearAllSearchHistory(): boolean {
  const prev = getSearchHistorySnapshot();
  const isEmpty =
    Object.keys(prev.boards).length === 0 &&
    prev.global.length === 0 &&
    prev.directory.length === 0 &&
    prev.reader.length === 0;
  if (isEmpty && lastRaw === null) return false;
  safeStorageRemove(SEARCH_HISTORY_STORAGE_KEY);
  const after = safeStorageGet(SEARCH_HISTORY_STORAGE_KEY);
  if (after !== null) {
    // Fallback: overwrite with empty snapshot if removeItem failed/blocked; never poison cache.
    return commit(() => createEmptySnapshot());
  }
  lastRaw = null;
  cachedSnapshot = EMPTY_SNAPSHOT;
  notify();
  return true;
}

export function getBoardHistoryEntries(
  snapshot: SearchHistorySnapshot,
  board: string,
): readonly SearchHistoryEntry[] {
  const boardKey = board.trim().toLowerCase();
  return boardKey ? snapshot.boards[boardKey] ?? [] : [];
}

/**
 * Returns cross-board recent queries excluding any query already displayed in `exclude`.
 */
export function getDeduplicatedGlobalHistory(
  snapshot: SearchHistorySnapshot,
  exclude: readonly SearchHistoryEntry[],
): SearchHistoryEntry[] {
  if (snapshot.global.length === 0) return [];
  if (exclude.length === 0) return [...snapshot.global];
  const seen = new Set(exclude.map((e) => e.query.toLowerCase()));
  return snapshot.global.filter((e) => !seen.has(e.query.toLowerCase()));
}

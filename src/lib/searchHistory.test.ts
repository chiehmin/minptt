// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as safeStorage from './safeStorage';
import {
  clearAllSearchHistory,
  clearBoardSearchHistory,
  clearDirectorySearchHistory,
  clearGlobalSearchHistory,
  clearReaderSearchHistory,
  getBoardHistoryEntries,
  getDeduplicatedGlobalHistory,
  getSearchHistorySnapshot,
  isIncompleteSearchPrefix,
  MAX_BOARD_SEARCH_HISTORY,
  MAX_DIRECTORY_SEARCH_HISTORY,
  MAX_GLOBAL_SEARCH_HISTORY,
  MAX_READER_SEARCH_HISTORY,
  MAX_TRACKED_BOARDS,
  recordBoardArticleSearch,
  recordDirectorySearch,
  recordReaderSearch,
  removeBoardSearchEntry,
  removeDirectorySearchEntry,
  removeGlobalSearchEntry,
  removeReaderSearchEntry,
  SEARCH_HISTORY_STORAGE_KEY,
  shouldRecordBoardArticleQuery,
  subscribeSearchHistory,
} from './searchHistory';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe('searchHistory (#94)', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    // Force snapshot cache reload against the fresh empty storage.
    getSearchHistorySnapshot();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('filters out blanks, incomplete prefixes, #AID/URL jumps, and bare quick presets', () => {
    expect(isIncompleteSearchPrefix('author:')).toBe(true);
    expect(isIncompleteSearchPrefix('THREAD:')).toBe(true);
    expect(isIncompleteSearchPrefix('recommend:')).toBe(true);
    expect(isIncompleteSearchPrefix('author:alice')).toBe(false);

    expect(shouldRecordBoardArticleQuery('   ')).toBe(false);
    expect(shouldRecordBoardArticleQuery('author:')).toBe(false);
    expect(shouldRecordBoardArticleQuery('thread:')).toBe(false);
    expect(shouldRecordBoardArticleQuery('recommend:')).toBe(false);
    expect(shouldRecordBoardArticleQuery('#1hCFuM_d')).toBe(false);
    expect(shouldRecordBoardArticleQuery('#1hCFuM_d MobileComm')).toBe(false);
    expect(
      shouldRecordBoardArticleQuery('https://www.ptt.cc/bbs/NBA/M.1798265140.A.C62.html'),
    ).toBe(false);
    expect(shouldRecordBoardArticleQuery('ptt.cc/bbs/NBA/M.1798265140.A.C62.html')).toBe(false);
    expect(shouldRecordBoardArticleQuery('Gossiping/#1hCFuM_d')).toBe(false);
    expect(shouldRecordBoardArticleQuery('M.1419434423.A.DF0')).toBe(false);
    expect(recordDirectorySearch('M.1419434423.A.DF0')).toBe(false);
    expect(recordDirectorySearch('ptt.cc/bbs/NBA/M.1798265140.A.C62.html')).toBe(false);
    expect(shouldRecordBoardArticleQuery('anything', { isDirectJump: true })).toBe(false);
    expect(shouldRecordBoardArticleQuery('recommend:20')).toBe(false);
    expect(shouldRecordBoardArticleQuery('recommend:50')).toBe(false);
    expect(shouldRecordBoardArticleQuery('recommend:100')).toBe(false);
    expect(shouldRecordBoardArticleQuery('recommend:30', { pushThreshold: 30 })).toBe(false);

    // Custom thresholds and compound queries ARE recorded.
    expect(shouldRecordBoardArticleQuery('recommend:75', { pushThreshold: 30 })).toBe(true);
    expect(shouldRecordBoardArticleQuery('author:alice')).toBe(true);
    expect(shouldRecordBoardArticleQuery('Pixel recommend:50')).toBe(true);
  });

  it('deduplicates case-insensitively, bumps recency, and caps per-board and global lists', () => {
    for (let i = 1; i <= MAX_BOARD_SEARCH_HISTORY + 3; i++) {
      expect(recordBoardArticleSearch('MobileComm', `query-${i}`, { now: i * 1000 })).toBe(true);
    }
    const snap1 = getSearchHistorySnapshot();
    const boardEntries = getBoardHistoryEntries(snap1, 'mobilecomm');
    expect(boardEntries).toHaveLength(MAX_BOARD_SEARCH_HISTORY);
    expect(boardEntries[0].query).toBe(`query-${MAX_BOARD_SEARCH_HISTORY + 3}`);

    // Re-recording an existing item with different casing moves it to the front.
    expect(recordBoardArticleSearch('MobileComm', 'QUERY-4', { now: 99_000 })).toBe(true);
    const boardEntries2 = getBoardHistoryEntries(getSearchHistorySnapshot(), 'MobileComm');
    expect(boardEntries2[0].query).toBe('QUERY-4');
    expect(boardEntries2.filter((e) => e.query.toLowerCase() === 'query-4')).toHaveLength(1);

    // Global cap & deduplication across boards.
    for (let i = 1; i <= MAX_GLOBAL_SEARCH_HISTORY + 5; i++) {
      recordBoardArticleSearch('NBA', `nba-${i}`, { now: 200_000 + i * 1000 });
    }
    const snap2 = getSearchHistorySnapshot();
    expect(snap2.global).toHaveLength(MAX_GLOBAL_SEARCH_HISTORY);
    const nbaEntries = getBoardHistoryEntries(snap2, 'NBA');
    const dedupGlobal = getDeduplicatedGlobalHistory(snap2, nbaEntries);
    const nbaSet = new Set(nbaEntries.map((e) => e.query.toLowerCase()));
    expect(dedupGlobal.every((e) => !nbaSet.has(e.query.toLowerCase()))).toBe(true);
  });

  it('evicts least-recently-used boards past MAX_TRACKED_BOARDS', () => {
    for (let i = 1; i <= MAX_TRACKED_BOARDS + 4; i++) {
      recordBoardArticleSearch(`Board${i}`, `kw${i}`, { now: i * 1000 });
    }
    const snap = getSearchHistorySnapshot();
    expect(Object.keys(snap.boards)).toHaveLength(MAX_TRACKED_BOARDS);
    expect(getBoardHistoryEntries(snap, 'Board1')).toHaveLength(0);
    expect(getBoardHistoryEntries(snap, 'Board4')).toHaveLength(0);
    expect(getBoardHistoryEntries(snap, 'Board5')).toHaveLength(1);
    expect(getBoardHistoryEntries(snap, `Board${MAX_TRACKED_BOARDS + 4}`)).toHaveLength(1);
  });

  it('recovers from corrupted JSON and handles __proto__/constructor board names safely', () => {
    window.localStorage.setItem(SEARCH_HISTORY_STORAGE_KEY, '{not-valid-json');
    const empty = getSearchHistorySnapshot();
    expect(empty.global).toEqual([]);
    // Stable reference on repeated reads (required by useSyncExternalStore).
    expect(getSearchHistorySnapshot()).toBe(empty);

    window.localStorage.removeItem(SEARCH_HISTORY_STORAGE_KEY);
    expect(recordBoardArticleSearch('__proto__', 'safe-proto', { now: 1000 })).toBe(true);
    expect(recordBoardArticleSearch('constructor', 'safe-ctor', { now: 2000 })).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('0');

    // Force fresh parse from persisted raw string.
    const raw = window.localStorage.getItem(SEARCH_HISTORY_STORAGE_KEY)!;
    window.localStorage.setItem(SEARCH_HISTORY_STORAGE_KEY, ` ${raw}`);
    const reloaded = getSearchHistorySnapshot();
    expect(getBoardHistoryEntries(reloaded, '__proto__')[0]?.query).toBe('safe-proto');
    expect(getBoardHistoryEntries(reloaded, 'constructor')[0]?.query).toBe('safe-ctor');
  });

  it('does NOT poison in-memory cache or notify subscribers when safeStorageSet fails (quota)', () => {
    expect(recordBoardArticleSearch('Stock', '台積電', { now: 1000 })).toBe(true);
    const before = getSearchHistorySnapshot();
    const listener = vi.fn();
    const unsub = subscribeSearchHistory(listener);

    vi.spyOn(safeStorage, 'safeStorageSet').mockReturnValue(false);
    expect(recordBoardArticleSearch('Stock', '聯發科', { now: 2000 })).toBe(false);
    expect(getSearchHistorySnapshot()).toBe(before);
    expect(getBoardHistoryEntries(getSearchHistorySnapshot(), 'Stock')).toHaveLength(1);
    expect(listener).not.toHaveBeenCalled();

    unsub();
  });

  it('supports directory, reader (mode+query dedup), removal, and clearAllSearchHistory', () => {
    for (let i = 1; i <= MAX_DIRECTORY_SEARCH_HISTORY + 2; i++) {
      recordDirectorySearch(`dir${i}`, i * 100);
    }
    expect(getSearchHistorySnapshot().directory).toHaveLength(MAX_DIRECTORY_SEARCH_HISTORY);
    expect(removeDirectorySearchEntry('dir5')).toBe(true);
    expect(clearDirectorySearchHistory()).toBe(true);
    expect(getSearchHistorySnapshot().directory).toHaveLength(0);

    // Reader keeps (content, "alice") and (user, "alice") distinct while deduplicating case.
    expect(recordReaderSearch('alice', 'content', 1000)).toBe(true);
    expect(recordReaderSearch('alice', 'user', 2000)).toBe(true);
    expect(recordReaderSearch('ALICE', 'content', 3000)).toBe(true);
    const readerEntries = getSearchHistorySnapshot().reader;
    expect(readerEntries).toHaveLength(2);
    expect(readerEntries[0]).toMatchObject({ query: 'ALICE', mode: 'content' });
    expect(readerEntries[1]).toMatchObject({ query: 'alice', mode: 'user' });

    for (let i = 0; i < MAX_READER_SEARCH_HISTORY + 4; i++) {
      recordReaderSearch(`term-${i}`, 'content', 4000 + i);
    }
    expect(getSearchHistorySnapshot().reader).toHaveLength(MAX_READER_SEARCH_HISTORY);
    expect(removeReaderSearchEntry('term-0', 'content')).toBe(false);
    expect(removeReaderSearchEntry(`term-${MAX_READER_SEARCH_HISTORY + 3}`, 'content')).toBe(true);
    expect(clearReaderSearchHistory()).toBe(true);

    recordBoardArticleSearch('NBA', 'Lakers', { now: 100 });
    recordBoardArticleSearch('NBA', 'Nuggets', { now: 200 });
    expect(removeBoardSearchEntry('NBA', 'Lakers')).toBe(true);
    expect(getBoardHistoryEntries(getSearchHistorySnapshot(), 'NBA')).toHaveLength(1);
    expect(removeGlobalSearchEntry('Nuggets')).toBe(true);
    expect(clearBoardSearchHistory('NBA')).toBe(true);
    expect(clearGlobalSearchHistory()).toBe(true);

    recordBoardArticleSearch('C_Chat', '動畫', { now: 500 });
    recordDirectorySearch('C_Chat', 600);
    recordReaderSearch('推爆', 'content', 700);
    expect(clearAllSearchHistory()).toBe(true);
    const cleared = getSearchHistorySnapshot();
    expect(Object.keys(cleared.boards)).toHaveLength(0);
    expect(cleared.global).toHaveLength(0);
    expect(cleared.directory).toHaveLength(0);
    expect(cleared.reader).toHaveLength(0);
    expect(window.localStorage.getItem(SEARCH_HISTORY_STORAGE_KEY)).toBeNull();
  });
});

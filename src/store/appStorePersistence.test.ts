import { afterEach, describe, expect, it } from 'vitest';
import { HOT_ARTICLES_BOARD } from '../../shared/types';
import { MAX_BOARD_PUSH_THRESHOLD, MIN_BOARD_PUSH_THRESHOLD } from './appStoreTypes';
import {
  advanceBoardLatestReadMap,
  DEFAULT_STATE,
  dedupeCaseInsensitive,
  isBoardLatestArticleUnread,
  isCoveredByReadWatermark,
  LAST_READ_FLOORS_STORAGE_KEY,
  LAST_VISITED_BOARD_STORAGE_KEY,
  loadState,
  MAX_HIDDEN_CONTENT_KEYS,
  normalizeFloorMap,
  persistStateToStorage,
  readLastVisitedBoard,
  sanitizeBoardPushThresholds,
  sanitizeBookmarks,
  sanitizeHiddenKeys,
  sanitizeHistory,
  seedBoardLatestRead,
  STORAGE_KEY,
  writeLastVisitedBoard,
} from './appStorePersistence';

function installMemoryStorage(opts: { failUntilRemoved?: number } = {}) {
  const store = new Map<string, string>();
  let removed = 0;
  const localStorage = {
    get length() {
      return store.size;
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (k === STORAGE_KEY && opts.failUntilRemoved && removed < opts.failUntilRemoved) {
        throw new Error('QuotaExceededError');
      }
      store.set(k, v);
    },
    removeItem: (k: string) => {
      if (store.delete(k)) removed += 1;
    },
    clear: () => store.clear(),
  };
  const orig = globalThis.window;
  (globalThis as unknown as Record<string, unknown>).window = { localStorage };
  return {
    store,
    restore: () => {
      (globalThis as unknown as Record<string, unknown>).window = orig;
    },
  };
}

describe('appStorePersistence sanitization, watermarks & quota recovery', () => {
  let restore: (() => void) | null = null;

  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('blocks prototype-pollution keys and normalizes board casing in floor maps & thresholds', () => {
    const into = Object.create(null) as Record<string, number>;
    normalizeFloorMap(
      {
        'Gossiping:M.1.A.001': 12,
        'gossiping:M.1.A.001': 5,
        'GOSSIPING:M.1.A.001': 30,
        '__proto__': 99,
        constructor: 99,
        prototype: 99,
        'Stock:M.2.A.002': -1,
        'Stock:M.3.A.003': Number.NaN,
      },
      into,
    );
    expect(into).toEqual({ 'gossiping:M.1.A.001': 30 });

    expect(
      sanitizeBoardPushThresholds({
        ' Stock ': '25.6',
        '__proto__': 10,
        constructor: 10,
        NBA: 99999,
        C_Chat: -500,
        bad: 'nope',
      }),
    ).toEqual({ stock: 26, nba: MAX_BOARD_PUSH_THRESHOLD, c_chat: MIN_BOARD_PUSH_THRESHOLD });
  });

  it('dedupes case-insensitively and enforces hidden/bookmark/history caps', () => {
    expect(dedupeCaseInsensitive(['Stock', ' stock ', 'NBA', 42, ''])).toEqual(['Stock', 'NBA']);
    const many = Array.from({ length: MAX_HIDDEN_CONTENT_KEYS + 25 }, (_, i) => `k:${i}`);
    expect(sanitizeHiddenKeys(many)).toHaveLength(MAX_HIDDEN_CONTENT_KEYS);

    const bm = sanitizeBookmarks([
      { id: 'M.1.A.001', board: 'Stock', title: 'A', author: 'u', date: '1/1', savedAt: 10 },
      { id: 'M.1.A.001', board: 'stock', title: 'dup', author: 'u', date: '1/1', savedAt: 20 },
      { id: '', board: 'Stock' },
      null,
    ]);
    expect(bm).toHaveLength(1);
    expect(bm[0].title).toBe('A');

    const hist = sanitizeHistory([
      { id: 'M.2.A.002', board: 'NBA', title: 'B', visitedAt: 99 },
      { id: 'M.2.A.002', board: 'nba', title: 'dup', visitedAt: 1 },
    ]);
    expect(hist).toHaveLength(1);
    expect(hist[0].visitedAt).toBe(99);
  });

  it('validates last visited board against traversal and reserved hot aliases', () => {
    const env = installMemoryStorage();
    restore = env.restore;
    writeLastVisitedBoard('../etc');
    writeLastVisitedBoard('_hot');
    writeLastVisitedBoard(HOT_ARTICLES_BOARD);
    expect(readLastVisitedBoard()).toBeNull();
    writeLastVisitedBoard('C_Chat');
    expect(readLastVisitedBoard()).toBe('C_Chat');
    env.store.set(LAST_VISITED_BOARD_STORAGE_KEY, '..');
    expect(readLastVisitedBoard()).toBeNull();
  });

  it('tracks board read watermarks and latest-read seeding without resurrecting history after rewind', () => {
    const wm = { stock: { ts: 1700000200, id: 'M.1700000200.A.002' } };
    expect(isCoveredByReadWatermark(wm, 'Stock', 'M.1700000100.A.001')).toBe(true);
    expect(isCoveredByReadWatermark(wm, 'Stock', 'M.1700000200.A.002.html')).toBe(true);
    expect(isCoveredByReadWatermark(wm, 'Stock', 'M.1700000300.A.003')).toBe(false);
    expect(isCoveredByReadWatermark(wm, '__proto__', 'M.1.A.001')).toBe(false);

    const advanced = advanceBoardLatestReadMap({}, 'Stock', 'M.1700000200.A.002');
    expect(advanceBoardLatestReadMap(advanced, 'Stock', 'M.1700000100.A.001')).toBe(advanced);

    const hist = [
      { id: 'M.1700000500.A.005', board: 'NBA', title: 't', author: 'a', date: '1/1', visitedAt: 1 },
    ];
    expect(seedBoardLatestRead(undefined, {}, {}, hist).nba?.ts).toBe(1700000500);
    expect(seedBoardLatestRead({}, {}, {}, hist).nba).toBeUndefined();

    expect(
      isBoardLatestArticleUnread(
        'Stock',
        { id: 'M.1700000300.A.003', ts: 1700000300 },
        {},
        wm,
        advanced,
      ),
    ).toBe(true);
    expect(
      isBoardLatestArticleUnread(
        'Stock',
        { id: 'M.1700000300.A.003', ts: 1700000300 },
        { 'stock:M.1700000300.A.003': 1 },
        wm,
        advanced,
      ),
    ).toBe(false);
  });

  it('evicts expendable SWR cache on quota failure and merges sidecar floors without discarding state on corrupt sidecar', () => {
    const env = installMemoryStorage({ failUntilRemoved: 1 });
    restore = env.restore;
    env.store.set('minptt_swr_board_stock', '{"big":true}');
    env.store.set('minptt_other_keep', '1');
    expect(persistStateToStorage(DEFAULT_STATE)).toBe(true);
    expect(env.store.has('minptt_swr_board_stock')).toBe(false);
    expect(env.store.get('minptt_other_keep')).toBe('1');

    env.store.set(LAST_READ_FLOORS_STORAGE_KEY, '{corrupt json');
    expect(loadState().settings.theme).toBe('dark');

    env.store.set(LAST_READ_FLOORS_STORAGE_KEY, JSON.stringify({ 'Stock:M.1.A.001': 77 }));
    expect(loadState().lastReadFloors['stock:M.1.A.001']).toBe(77);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import type { ArticleSummary } from '../../shared/types';
import {
  applyRecentlyDeletedSummaries,
  buildDeletedTombstoneTitle,
  deleteFromArticleMap,
  isMeaningfulArticleTitle,
  loadRecentlyDeletedMap,
  normalizeRecentlyDeletedKey,
  persistRecentlyDeletedMap,
  RECENTLY_DELETED_MAX_ENTRIES,
  RECENTLY_DELETED_STORAGE_KEY,
  resolveAnchoredAccountUsername,
  shouldDeferHotFeedUpdate,
} from './appOptimistic';

function installMemoryStorage() {
  const store = new Map<string, string>();
  const orig = globalThis.window;
  (globalThis as unknown as Record<string, unknown>).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  return {
    store,
    restore: () => {
      (globalThis as unknown as Record<string, unknown>).window = orig;
    },
  };
}

function makeSummary(overrides: Partial<ArticleSummary> = {}): ArticleSummary {
  return {
    id: 'M.1700000001.A.001',
    board: 'TestClassic',
    title: 'Hello World',
    category: null,
    cleanTitle: 'Hello World',
    isReply: false,
    author: 'alice',
    date: '12/31',
    pushRaw: '1',
    pushScore: 1,
    url: 'https://www.ptt.cc/bbs/TestClassic/M.1700000001.A.001.html',
    aid: '#1bTest01',
    isPinned: false,
    isDeleted: false,
    ...overrides,
  };
}

describe('appOptimistic tombstone, title & persistence helpers', () => {
  let restore: (() => void) | null = null;

  afterEach(() => {
    restore?.();
    restore = null;
  });

  it('validates titles, normalizes keys, and builds tombstone titles', () => {
    expect(isMeaningfulArticleTitle('Hello')).toBe(true);
    expect(isMeaningfulArticleTitle('(無標題)')).toBe(false);
    expect(isMeaningfulArticleTitle('   ')).toBe(false);
    expect(isMeaningfulArticleTitle(null)).toBe(false);

    expect(normalizeRecentlyDeletedKey('Stock:m.1.a.00a')).toBe('stock:M.1.A.00A');
    expect(normalizeRecentlyDeletedKey('badkey')).toBeNull();
    expect(normalizeRecentlyDeletedKey(':M.1.A.001')).toBeNull();

    expect(buildDeletedTombstoneTitle('alice')).toBe('(本文已被刪除) [alice]');
    expect(buildDeletedTombstoneTitle('-')).toBe('(本文已被刪除)');
    expect(buildDeletedTombstoneTitle('')).toBe('(本文已被刪除)');
  });

  it('resolves anchored account username strictly when connected or offline_ready/reconnecting', () => {
    expect(
      resolveAnchoredAccountUsername({ isAuthenticated: true, username: 'alice', savedUsername: 'bob' }),
    ).toBe('alice');
    expect(
      resolveAnchoredAccountUsername({
        isAuthenticated: false,
        accountState: 'offline_ready',
        hasSavedCredentials: true,
        username: null,
        savedUsername: 'bob',
      }),
    ).toBe('bob');
    expect(
      resolveAnchoredAccountUsername({
        isAuthenticated: false,
        accountState: 'logged_out',
        hasSavedCredentials: false,
        username: null,
        savedUsername: 'bob',
      }),
    ).toBeNull();
  });

  it('persists, reloads, expires, and caps recently deleted entries in localStorage', () => {
    const env = installMemoryStorage();
    restore = env.restore;
    const now = 1_000_000;
    const input = new Map<string, { deletedAt: number; author: string }>();
    input.set('Stock:M.0.A.000', { deletedAt: now - 20 * 60_000, author: 'expired' });
    for (let i = 1; i <= RECENTLY_DELETED_MAX_ENTRIES + 5; i++) {
      input.set(`Stock:M.${i}.A.001`, { deletedAt: now - (1000 - i), author: `u${i}` });
    }
    persistRecentlyDeletedMap(input, now);
    const loaded = loadRecentlyDeletedMap(now);
    expect(loaded.size).toBe(RECENTLY_DELETED_MAX_ENTRIES);
    expect(loaded.has('stock:M.0.A.000')).toBe(false);
    expect(loaded.has(`stock:M.${RECENTLY_DELETED_MAX_ENTRIES + 5}.A.001`)).toBe(true);

    persistRecentlyDeletedMap(new Map(), now);
    expect(env.store.has(RECENTLY_DELETED_STORAGE_KEY)).toBe(false);
  });

  it('applies tombstones on board lists (case-insensitive id) and removes rows from hot feed', () => {
    const now = 1_000_000;
    const deleted = new Map([['testclassic:M.1700000001.A.001', { deletedAt: now, author: 'alice' }]]);
    const list = [
      makeSummary({ id: 'M.1700000001.A.001' }),
      makeSummary({ id: 'M.1700000002.A.002', title: 'Keep' }),
    ];

    const boardNext = applyRecentlyDeletedSummaries(list, deleted, { isHotFeed: false, now });
    expect(boardNext[0].isDeleted).toBe(true);
    expect(boardNext[0].title).toBe('(本文已被刪除) [alice]');
    expect(boardNext[0].aid).toBeNull();
    expect(boardNext[1].title).toBe('Keep');

    const hotNext = applyRecentlyDeletedSummaries(list, deleted, { isHotFeed: true, now });
    expect(hotNext.map((x) => x.id)).toEqual(['M.1700000002.A.002']);

    const alreadyDeleted = applyRecentlyDeletedSummaries(boardNext, deleted, { isHotFeed: false, now });
    expect(alreadyDeleted).toBe(boardNext);
  });

  it('deletes mixed-case article ids from maps and defers hot feed updates only when scrolled', () => {
    const map = new Map([
      ['stock:m.1.a.00a', 1],
      ['stock:M.2.A.00B', 2],
    ]);
    deleteFromArticleMap(map, 'stock', 'M.1.A.00A');
    expect(Array.from(map.keys())).toEqual(['stock:M.2.A.00B']);

    const a = [makeSummary({ pushRaw: '1' })];
    const b = [makeSummary({ pushRaw: '2' })];
    expect(shouldDeferHotFeedUpdate(true, 0, a, b)).toBe(false);
    expect(shouldDeferHotFeedUpdate(false, 500, a, b)).toBe(false);
    expect(shouldDeferHotFeedUpdate(true, 500, a, a)).toBe(false);
    expect(shouldDeferHotFeedUpdate(true, 500, a, b)).toBe(true);
  });
});

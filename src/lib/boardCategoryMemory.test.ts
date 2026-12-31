// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  areSearchResultsStaleOrEmpty,
  BOARD_CATEGORY_HALF_LIFE_MS,
  BOARD_CATEGORY_MAX_BOARDS,
  BOARD_CATEGORY_MAX_IDLE_MS,
  BOARD_CATEGORY_MAX_PER_BOARD,
  BOARD_CATEGORY_MEMORY_STORAGE_KEY,
  BOARD_CATEGORY_STALE_RESULT_AGE_MS,
  buildCategorySearchQuery,
  categoriesMatch,
  evictRememberedBoardCategory,
  previewBoardCategories,
  recordBoardCategories,
} from './boardCategoryMemory';

const DAY_MS = 24 * 60 * 60 * 1000;
const BASE_NOW = new Date('2027-01-01T00:00:00Z').getTime();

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

function makeArt(id: string, category: string | null, isDeleted = false) {
  return { id, category, isDeleted };
}

describe('boardCategoryMemory (Option 2+3)', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
  });

  it('seeds major boards on first visit and merges observed counts without mutating on preview', () => {
    const batch = [makeArt('M.1798761000.A.001', '問題'), makeArt('M.1798761001.A.002', '問題')];
    const preview = previewBoardCategories('iOS', batch, { now: BASE_NOW });
    expect(preview[0]).toBe('問題');
    expect(preview).toHaveLength(6);
    expect(preview).toEqual(expect.arrayContaining(['討論', '情報', '心得', '新聞', '教學']));
    expect(window.localStorage.getItem(BOARD_CATEGORY_MEMORY_STORAGE_KEY)).toBeNull();

    const recorded = recordBoardCategories('iOS', batch, { now: BASE_NOW });
    expect(recorded).toEqual(preview);
    expect(window.localStorage.getItem(BOARD_CATEGORY_MEMORY_STORAGE_KEY)).not.toBeNull();
  });

  it('leaves unseeded boards purely driven by observed categories and ignores deleted/invalid labels', () => {
    const cats = recordBoardCategories(
      'CustomSmallBoard',
      [
        makeArt('M.1798761000.A.001', '雜談'),
        makeArt('M.1798761001.A.002', '雜談'),
        makeArt('M.1798761002.A.003', '已刪', true),
        makeArt('M.1798761003.A.004', '[壞掉]'),
        makeArt('M.1798761004.A.005', '__proto__'),
        makeArt('M.1798761005.A.006', '   '),
      ],
      { now: BASE_NOW },
    );
    expect(cats).toEqual(['雜談']);
  });

  it('decays and eventually prunes retired categories across visits and idle time (including seeds)', () => {
    // Visit 1 on iOS (seeds 教學 at 1.0)
    recordBoardCategories('iOS', [makeArt('M.1798761000.A.001', '討論')], { now: BASE_NOW });
    expect(previewBoardCategories('iOS', [], { now: BASE_NOW })).toContain('教學');

    // Simulate 8 subsequent distinct visits without 教學 -> 1.0 * 0.8^8 = 0.167 < 0.25 -> pruned
    let now = BASE_NOW;
    for (let i = 1; i <= 8; i += 1) {
      now += 60 * 60 * 1000;
      recordBoardCategories(
        'iOS',
        [
          makeArt(`M.${1798761000 + i}.A.001`, '討論'),
          makeArt(`M.${1798761000 + i}.A.002`, '情報'),
        ],
        { now },
      );
    }
    const afterVisits = previewBoardCategories('iOS', [], { now });
    expect(afterVisits).not.toContain('教學');
    expect(afterVisits[0]).toBe('討論');

    // Time decay: after 1 half-life score halves; after > MAX_IDLE_MS (30d) unseen category is dropped
    recordBoardCategories(
      'QuietBoard',
      [makeArt('M.1798761000.A.001', '舊分類'), makeArt('M.1798761000.A.002', '舊分類')],
      { now: BASE_NOW },
    );
    expect(
      previewBoardCategories('QuietBoard', [], { now: BASE_NOW + BOARD_CATEGORY_HALF_LIFE_MS }),
    ).toEqual(['舊分類']);
    expect(
      previewBoardCategories('QuietBoard', [], { now: BASE_NOW + BOARD_CATEGORY_MAX_IDLE_MS + DAY_MS }),
    ).toEqual([]);
  });

  it('skips double-decaying when recording the exact same cached batch signature unless forced', () => {
    const batch = [makeArt('M.1798761000.A.001', '討論')];
    recordBoardCategories('UnseededA', batch, { now: BASE_NOW });
    const raw1 = window.localStorage.getItem(BOARD_CATEGORY_MEMORY_STORAGE_KEY);
    recordBoardCategories('UnseededA', batch, { now: BASE_NOW + 10_000 });
    expect(window.localStorage.getItem(BOARD_CATEGORY_MEMORY_STORAGE_KEY)).toBe(raw1);

    recordBoardCategories('UnseededA', batch, { now: BASE_NOW + 20_000, force: true });
    expect(window.localStorage.getItem(BOARD_CATEGORY_MEMORY_STORAGE_KEY)).not.toBe(raw1);
  });

  it('evicts a category on demand without re-seeding removed seeds while other entries remain', () => {
    recordBoardCategories('Gossiping', [makeArt('M.1798761000.A.001', '問卦')], { now: BASE_NOW });
    expect(previewBoardCategories('Gossiping', [], { now: BASE_NOW })).toContain('協尋');
    expect(evictRememberedBoardCategory('Gossiping', '協尋')).toBe(true);
    expect(evictRememberedBoardCategory('Gossiping', '協尋')).toBe(false);
    expect(previewBoardCategories('Gossiping', [], { now: BASE_NOW })).not.toContain('協尋');
  });

  it('bounds stored categories per board and LRU-evicts oldest boards past limit', () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      makeArt(`M.${1798761000 + i}.A.001`, `分類${i}`),
    );
    recordBoardCategories('Crowded', many, { now: BASE_NOW });
    const parsed1 = JSON.parse(window.localStorage.getItem(BOARD_CATEGORY_MEMORY_STORAGE_KEY)!);
    expect(Object.keys(parsed1.boards.crowded.categories).length).toBe(BOARD_CATEGORY_MAX_PER_BOARD);

    for (let b = 0; b < BOARD_CATEGORY_MAX_BOARDS + 5; b += 1) {
      recordBoardCategories(`Board_${b}`, [makeArt(`M.${1798761000 + b}.A.001`, '閒聊')], {
        now: BASE_NOW + b * 1000,
      });
    }
    const parsed2 = JSON.parse(window.localStorage.getItem(BOARD_CATEGORY_MEMORY_STORAGE_KEY)!);
    expect(Object.keys(parsed2.boards).length).toBe(BOARD_CATEGORY_MAX_BOARDS);
    expect(parsed2.boards.board_0).toBeUndefined();
    expect(parsed2.boards[`board_${BOARD_CATEGORY_MAX_BOARDS + 4}`]).toBeDefined();
  });

  it('rejects prototype keys and ignores __hot__ sentinel', () => {
    expect(recordBoardCategories('constructor', [makeArt('M.1.A.1', '新聞')], { now: BASE_NOW })).toEqual([
      '新聞',
    ]);
    expect(window.localStorage.getItem(BOARD_CATEGORY_MEMORY_STORAGE_KEY)).toBeNull();
  });

  it('detects empty or stale (> 90d) category search results while sparing synthetic IDs', () => {
    expect(areSearchResultsStaleOrEmpty([], BASE_NOW)).toBe(true);
    expect(areSearchResultsStaleOrEmpty([{ id: 'M.1798761000.A.001', isDeleted: true }], BASE_NOW)).toBe(true);

    const recentSec = Math.floor((BASE_NOW - 10 * DAY_MS) / 1000);
    const staleSec = Math.floor((BASE_NOW - BOARD_CATEGORY_STALE_RESULT_AGE_MS - DAY_MS) / 1000);
    expect(areSearchResultsStaleOrEmpty([{ id: `M.${recentSec}.A.001`, isDeleted: false }], BASE_NOW)).toBe(false);
    expect(areSearchResultsStaleOrEmpty([{ id: `M.${staleSec}.A.001`, isDeleted: false }], BASE_NOW)).toBe(true);
    expect(areSearchResultsStaleOrEmpty([{ id: 'synthetic-id', isDeleted: false }], BASE_NOW)).toBe(false);
  });

  it('re-seeds infrequent seeded boards after full idle expiry or a newer release seed, while preserving active user history', () => {
    // 1. Visit iOS on day 0 and add a custom one-off category
    recordBoardCategories(
      'iOS',
      [makeArt('M.1798761000.A.001', '舊活動'), makeArt('M.1798761001.A.002', '舊活動')],
      { now: BASE_NOW, seedUpdatedAtMs: BASE_NOW - DAY_MS },
    );
    expect(previewBoardCategories('iOS', [], { now: BASE_NOW })).toContain('舊活動');

    // 2. Active user returning 3 days later after a newer release seed keeps personalized history
    const day3 = BASE_NOW + 3 * DAY_MS;
    const seedDay2 = BASE_NOW + 2 * DAY_MS;
    expect(
      previewBoardCategories('iOS', [], { now: day3, seedUpdatedAtMs: seedDay2 }),
    ).toContain('舊活動');

    // 3. Infrequent user returning 16 days later after a newer release seed resets to the fresh seed
    const day16 = BASE_NOW + 16 * DAY_MS;
    const seedDay10 = BASE_NOW + 10 * DAY_MS;
    const infrequentCats = previewBoardCategories('iOS', [], { now: day16, seedUpdatedAtMs: seedDay10 });
    expect(infrequentCats).not.toContain('舊活動');
    expect(infrequentCats).toEqual(expect.arrayContaining(['討論', '問題', '情報', '心得', '新聞', '教學']));

    // 4. Returning > 30 days later (all entries expired) even without a newer seed re-seeds instead of staying empty
    const day45 = BASE_NOW + 45 * DAY_MS;
    const expiredCats = recordBoardCategories(
      'iOS',
      [makeArt('M.1799999999.A.001', '討論')],
      { now: day45, seedUpdatedAtMs: BASE_NOW - DAY_MS },
    );
    expect(expiredCats).not.toContain('舊活動');
    expect(expiredCats).toHaveLength(6);
    expect(expiredCats).toEqual(expect.arrayContaining(['討論', '問題', '情報', '心得', '新聞', '教學']));

    // 5. Same 45-day gap on an unseeded board cleanly drops stale history and uses only live posts
    recordBoardCategories('ColdUnseeded', [makeArt('M.1798761000.A.001', '過時')], { now: BASE_NOW });
    expect(
      recordBoardCategories('ColdUnseeded', [makeArt('M.1799999999.A.001', '全新')], { now: day45 }),
    ).toEqual(['全新']);
  });

  it('deduplicates categories case-insensitively and ignores optimistic IDs', () => {
    expect(categoriesMatch('Live', 'LIVE')).toBe(true);
    expect(categoriesMatch('BOX', ' box ')).toBe(true);
    const cats = recordBoardCategories(
      'CaseBoard',
      [
        makeArt('M.1798761000.A.001', 'Live'),
        makeArt('M.1798761001.A.002', 'LIVE'),
        makeArt('M.1798761002.A.003', 'live'),
        makeArt('M.1798761003.A.004', '討論'),
        makeArt('optimistic-12345', '臨時'),
      ],
      { now: BASE_NOW },
    );
    expect(cats).toEqual(['Live', '討論']);
    expect(evictRememberedBoardCategory('CaseBoard', 'LIVE', BASE_NOW)).toBe(true);
    expect(previewBoardCategories('CaseBoard', [], { now: BASE_NOW })).toEqual(['討論']);
  });

  it('builds prefix queries for padded/3-letter ASCII categories like [BOX ] and avoids false eviction on saturated prefix pages', () => {
    expect(buildCategorySearchQuery('BOX')).toBe('[BOX');
    expect(
      buildCategorySearchQuery('Fw', [{ title: 'Re: [Fw ] 轉錄', isDeleted: false }]),
    ).toBe('[Fw');
    expect(buildCategorySearchQuery('協尋')).toBe('[協尋]');
    expect(buildCategorySearchQuery('問')).toBe('[問]');
    expect(buildCategorySearchQuery('Live')).toBe('[Live]');

    const recentSec = Math.floor((BASE_NOW - 2 * DAY_MS) / 1000);
    // Saturated with 16 unrelated [BOXING] posts must not evict BOX
    const unrelated = Array.from({ length: 16 }, (_, i) => ({
      id: `M.${recentSec - i}.A.001`,
      isDeleted: false,
      category: 'BOXING',
    }));
    expect(areSearchResultsStaleOrEmpty(unrelated, BASE_NOW, 'BOX')).toBe(false);
    // Small non-matching result set IS empty for BOX
    expect(areSearchResultsStaleOrEmpty(unrelated.slice(0, 3), BASE_NOW, 'BOX')).toBe(true);
    // Case-insensitive match counts as fresh
    expect(
      areSearchResultsStaleOrEmpty(
        [{ id: `M.${recentSec}.A.001`, isDeleted: false, category: 'box' }],
        BASE_NOW,
        'BOX',
      ),
    ).toBe(false);
  });

  it('does not resurrect evicted seeds when emptying the last category, and evicts seeds before first record', () => {
    // Evicting before first recordBoardCategories still persists on seeded boards
    expect(evictRememberedBoardCategory('Gossiping', '協尋', BASE_NOW)).toBe(true);
    expect(evictRememberedBoardCategory('Gossiping', '協尋', BASE_NOW)).toBe(false);
    expect(previewBoardCategories('Gossiping', [], { now: BASE_NOW })).not.toContain('協尋');

    // Evicting the remaining seeds keeps the board empty until full 30-day idle expiry
    for (const cat of ['問卦', '新聞', '爆卦']) {
      expect(evictRememberedBoardCategory('Gossiping', cat, BASE_NOW)).toBe(true);
    }
    expect(previewBoardCategories('Gossiping', [], { now: BASE_NOW + DAY_MS })).toEqual([]);
    expect(
      previewBoardCategories('Gossiping', [], { now: BASE_NOW + BOARD_CATEGORY_MAX_IDLE_MS + DAY_MS }),
    ).toEqual(['問卦', '新聞', '爆卦', '協尋']);
  });

  it('matches recordBoardCategories ranking when previewing with applyVisitDecay and caches parsed storage by raw string', () => {
    recordBoardCategories(
      'ParityBoard',
      [
        ...Array.from({ length: 5 }, (_, i) => makeArt(`M.${1798761000 + i}.A.001`, '舊分類')),
        makeArt('M.1798761010.A.001', '新分類'),
        makeArt('M.1798761011.A.002', '新分類'),
      ],
      { now: BASE_NOW },
    );
    const nextBatch = [
      makeArt('M.1798762000.A.001', '新分類'),
      makeArt('M.1798762001.A.002', '新分類'),
      makeArt('M.1798762002.A.003', '新分類'),
    ];
    // 舊分類: 5 * 0.8 = 4.0 vs 新分類: 2 * 0.8 + 3 = 4.6 (without decay: 5 vs 5 tie)
    const preview = previewBoardCategories('ParityBoard', nextBatch, {
      now: BASE_NOW + 60_000,
      applyVisitDecay: true,
    });
    const parseSpy = vi.spyOn(JSON, 'parse');
    previewBoardCategories('ParityBoard', nextBatch, {
      now: BASE_NOW + 60_000,
      applyVisitDecay: true,
    });
    expect(parseSpy).not.toHaveBeenCalled();
    parseSpy.mockRestore();

    const recorded = recordBoardCategories('ParityBoard', nextBatch, { now: BASE_NOW + 60_000 });
    expect(recorded).toEqual(preview);
    expect(recorded[0]).toBe('新分類');
  });
});

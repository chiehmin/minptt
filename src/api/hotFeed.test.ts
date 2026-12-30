// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleSummary, BoardInfo, BoardPageResponse } from '../../shared/types';

const mocks = vi.hoisted(() => ({
  isNative: true,
  fetchHotBoards: vi.fn<(refresh?: boolean) => Promise<BoardInfo[]>>(),
  fetchBoardPage: vi.fn<
    (params: {
      board: string;
      page?: number | null;
      query?: string | null;
      over18?: boolean;
      refresh?: boolean;
    }) => Promise<BoardPageResponse>
  >(),
}));

vi.mock('../native/pttNative', () => ({
  isNativeApp: () => mocks.isNative,
  PttNative: {},
}));

vi.mock('./pttApi', () => ({
  fetchHotBoards: (refresh?: boolean) => mocks.fetchHotBoards(refresh),
  fetchBoardPage: (params: {
    board: string;
    page?: number | null;
    query?: string | null;
    over18?: boolean;
    refresh?: boolean;
  }) => mocks.fetchBoardPage(params),
}));

import {
  clearHotFeedCacheForTests,
  clearHotFeedSwrCache,
  fetchHotArticles,
  fetchMissingFavoriteHotBoards,
  getBoardHotSearchQuery,
  getMissingActiveFavoriteBoards,
  getStaleHotArticles,
  prioritizeFavoriteBoards,
  selectUnifiedHotScanBoards,
} from './hotFeed';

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

function makeBoard(name: string, nuser: number): BoardInfo {
  return {
    name,
    nuser,
    nuserRaw: String(nuser),
    className: '綜合',
    title: `${name} 看板`,
  };
}

function makeArticle(
  board: string,
  nowSec: number,
  idx: number,
  pushScore: number,
  ageHours = 2,
): ArticleSummary {
  const ts = Math.floor(nowSec - ageHours * 3600) - idx * 30;
  const hex = (0x100 + idx).toString(16).toUpperCase().slice(-3);
  const id = `M.${ts}.A.${hex}`;
  return {
    id,
    board,
    title: `[討論] ${board} 熱門文章 #${idx}`,
    category: '討論',
    cleanTitle: `${board} 熱門文章 #${idx}`,
    isReply: false,
    author: `user${idx}`,
    date: '12/27',
    pushRaw: pushScore >= 100 ? '爆' : String(pushScore),
    pushScore,
    url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
    aid: null,
    isPinned: false,
    isDeleted: false,
  };
}

/**
 * Realistic 55-board `.fav` fixture reproducing the user bug report:
 * - Indices 0..29 are mostly quiet/niche boards (with only Lifeismoney & PC_Shopping active)
 * - Indices 30..54 hold the user's high-traffic boards (Gossiping, Stock, NBA, C_Chat, Baseball, iOS, etc.)
 */
function build55FavoriteFixture(): { favorites55: string[]; liveHotBoards: BoardInfo[] } {
  const quietPrefix = Array.from({ length: 30 }, (_, i) => {
    if (i === 10) return 'Lifeismoney';
    if (i === 15) return 'PC_Shopping';
    return `QuietBoard${String(i).padStart(2, '0')}`;
  });
  const busyTail = [
    'Gossiping',
    'Stock',
    'NBA',
    'C_Chat',
    'Baseball',
    'iOS',
    'MobileComm',
    'Tech_Job',
    'Japan_Travel',
    'HardwareSale',
    'MacShop',
    'Soft_Job',
    'movie',
    'Beauty',
    'car',
    'LoL',
    'WomenTalk',
    'Coffee',
    'Audio',
    'DSLR',
    'Steam',
    'PlayStation',
    'NSwitch',
    'E-shopping',
    'CreditCard',
  ];
  const favorites55 = [...quietPrefix, ...busyTail];

  const liveHotBoards: BoardInfo[] = [
    makeBoard('Gossiping', 12500),
    makeBoard('C_Chat', 7200),
    makeBoard('Stock', 6800),
    makeBoard('NBA', 4100),
    makeBoard('Baseball', 3900),
    makeBoard('HatePolitics', 3100),
    makeBoard('BaseballXXXX', 2400),
    makeBoard('Lifeismoney', 1900),
    makeBoard('LoL', 1750),
    makeBoard('PC_Shopping', 1500),
    makeBoard('KoreaStar', 1400),
    makeBoard('Boy-Girl', 1300),
    makeBoard('Beauty', 1200),
    makeBoard('MobileComm', 1100),
    makeBoard('car', 1050),
    makeBoard('WomenTalk', 980),
    makeBoard('Tech_Job', 900),
    makeBoard('Japan_Travel', 850),
    makeBoard('movie', 820),
    makeBoard('iOS', 780),
    makeBoard('HardwareSale', 650),
    makeBoard('Steam', 620),
    makeBoard('MacShop', 580),
    makeBoard('NSwitch', 540),
    makeBoard('CreditCard', 500),
    makeBoard('Soft_Job', 420),
    makeBoard('E-shopping', 360),
    makeBoard('PlayStation', 280),
    makeBoard('Coffee', 180),
    makeBoard('Audio', 120),
    makeBoard('DSLR', 90),
  ];

  return { favorites55, liveHotBoards };
}

describe('hotFeed unified board selection & 55-favorites prioritization', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
    clearHotFeedCacheForTests();
    mocks.isNative = true;
    mocks.fetchHotBoards.mockReset();
    mocks.fetchBoardPage.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prioritizes busy boards at indices 30..54 of a 55-board .fav list by live hotBoards online count desc', () => {
    const { favorites55, liveHotBoards } = build55FavoriteFixture();
    expect(favorites55).toHaveLength(55);

    const prioritized = prioritizeFavoriteBoards(favorites55, liveHotBoards);

    // Top live-traffic boards from indices 30..54 MUST appear first, NOT QuietBoard00..QuietBoard19
    expect(prioritized.slice(0, 8)).toEqual([
      'Gossiping',
      'C_Chat',
      'Stock',
      'NBA',
      'Baseball',
      'Lifeismoney',
      'LoL',
      'PC_Shopping',
    ]);
    expect(prioritized.slice(0, 18)).toContain('iOS');
    expect(prioritized.slice(0, 18)).toContain('Japan_Travel');
    expect(prioritized.slice(0, 18)).toContain('Tech_Job');
    expect(prioritized.slice(0, 18)).not.toContain('QuietBoard00');
  });

  it('builds a deduplicated unified scan list combining top global + top active favorite boards (<= 32)', () => {
    const { favorites55, liveHotBoards } = build55FavoriteFixture();
    const scanBoards = selectUnifiedHotScanBoards({
      hotBoards: liveHotBoards,
      favorites: favorites55,
      maxGlobalBoards: 16,
      maxFavoriteBoards: 18,
      maxTotalBoards: 32,
    });

    // No case-insensitive duplicates
    const lowerSet = new Set(scanBoards.map((b) => b.toLowerCase()));
    expect(lowerSet.size).toBe(scanBoards.length);
    expect(scanBoards.length).toBeLessThanOrEqual(32);

    // Batch 1 (first 6) MUST be the user's top 6 live-nuser favorites so the default「我的最愛」screen fills immediately
    expect(scanBoards.slice(0, 6)).toEqual([
      'Gossiping',
      'C_Chat',
      'Stock',
      'NBA',
      'Baseball',
      'Lifeismoney',
    ]);

    // Covers top global boards NOT in favorites (HatePolitics, KoreaStar, Boy-Girl)
    expect(scanBoards).toContain('HatePolitics');
    expect(scanBoards).toContain('KoreaStar');
    expect(scanBoards).toContain('Boy-Girl');

    // Covers busy favorites from indices 30..54 (including those outside top 16 global!)
    expect(scanBoards).toContain('Gossiping');
    expect(scanBoards).toContain('Stock');
    expect(scanBoards).toContain('NBA');
    expect(scanBoards).toContain('C_Chat');
    expect(scanBoards).toContain('Baseball');
    expect(scanBoards).toContain('iOS');
    expect(scanBoards).toContain('Japan_Travel');
    expect(scanBoards).toContain('Tech_Job');
    expect(scanBoards).toContain('movie');
    expect(scanBoards).toContain('HardwareSale');

    // Quiet unlisted boards near index 0 must NOT consume the budget
    expect(scanBoards).not.toContain('QuietBoard00');
    expect(scanBoards).not.toContain('QuietBoard05');
  });

  it('selects adaptive per-board search thresholds so mega boards keep bursts while mid/small favorites stay rich', () => {
    const nuserMap = new Map<string, number>([
      ['gossiping', 12000],
      ['stock', 5000],
      ['lifeismoney', 1600],
      ['pc_shopping', 1100],
      ['ios', 650],
      ['coffee', 180],
    ]);

    expect(getBoardHotSearchQuery('Gossiping', nuserMap, true)).toBe('recommend:30');
    expect(getBoardHotSearchQuery('Stock', nuserMap, true)).toBe('recommend:30');
    expect(getBoardHotSearchQuery('Lifeismoney', nuserMap, true)).toBe('recommend:10');
    expect(getBoardHotSearchQuery('PC_Shopping', nuserMap, true)).toBe('recommend:10');
    expect(getBoardHotSearchQuery('iOS', nuserMap, true)).toBe('recommend:10');
    expect(getBoardHotSearchQuery('Coffee', nuserMap, true)).toBe('recommend:5');
    expect(getBoardHotSearchQuery('UnlistedNicheFav', nuserMap, true)).toBe('recommend:5');
  });

  it('fetches live hotBoards first when omitted, scans busy 55-favorite boards, and returns rich favorite coverage', async () => {
    const { favorites55, liveHotBoards } = build55FavoriteFixture();
    const nowSec = Math.floor(Date.now() / 1000);

    mocks.fetchHotBoards.mockResolvedValueOnce(liveHotBoards);

    const queriedByBoard = new Map<string, string | null | undefined>();
    mocks.fetchBoardPage.mockImplementation(async ({ board, query }) => {
      queriedByBoard.set(board, query);
      // Quiet boards have 0 hot articles; active boards return 6 articles each
      if (board.startsWith('QuietBoard')) {
        return {
          board,
          page: null,
          prevPage: null,
          nextPage: null,
          query: query ?? null,
          articles: [],
          pinnedArticles: [],
        };
      }
      const isMega = ['Gossiping', 'C_Chat', 'Stock', 'NBA', 'Baseball', 'HatePolitics'].includes(
        board,
      );
      const basePush = isMega ? 95 : 22;
      const articles = Array.from({ length: 6 }, (_, idx) =>
        makeArticle(board, nowSec, idx, basePush - idx * 2, 1.5 + idx * 0.5),
      );
      return {
        board,
        page: null,
        prevPage: null,
        nextPage: null,
        query: query ?? null,
        articles,
        pinnedArticles: [],
      };
    });

    const res = await fetchHotArticles({
      hotBoards: [], // simulates cold launch before App state has hotBoards
      favorites: favorites55,
      over18: true,
    });

    // Must fetch live hotBoards first to prioritize the 55 favorites
    expect(mocks.fetchHotBoards).toHaveBeenCalledTimes(1);

    // Must scan busy tail favorites (indices 30..54) with adaptive search queries
    expect(queriedByBoard.get('Gossiping')).toBe('recommend:30');
    expect(queriedByBoard.get('Stock')).toBe('recommend:30');
    expect(queriedByBoard.get('NBA')).toBe('recommend:30');
    expect(queriedByBoard.get('iOS')).toBe('recommend:10');
    expect(queriedByBoard.get('Lifeismoney')).toBe('recommend:10');
    expect(queriedByBoard.has('QuietBoard00')).toBe(false);

    // Rich unified pool with strong favorite board coverage (far beyond 2 boards / 3 articles!)
    const favSet = new Set(favorites55.map((f) => f.toLowerCase()));
    const favArticles = res.articles.filter((a) => favSet.has(a.board.toLowerCase()));
    const distinctFavBoards = new Set(favArticles.map((a) => a.board));

    expect(distinctFavBoards.size).toBeGreaterThanOrEqual(15);
    expect(favArticles.length).toBeGreaterThanOrEqual(80);
    expect(distinctFavBoards.has('Gossiping')).toBe(true);
    expect(distinctFavBoards.has('Stock')).toBe(true);
    expect(distinctFavBoards.has('NBA')).toBe(true);
    expect(distinctFavBoards.has('iOS')).toBe(true);
    expect(distinctFavBoards.has('Japan_Travel')).toBe(true);

    // Unified SWR cache persisted
    const stale = getStaleHotArticles('all', true);
    expect(stale?.articles.length).toBe(res.articles.length);
  });

  it('incrementally fetches ONLY newly synced missing active favorite boards and merges smoothly', async () => {
    const { favorites55, liveHotBoards } = build55FavoriteFixture();
    const nowSec = Math.floor(Date.now() / 1000);

    // Initial scan only covered top 10 global boards (before PTT favorites auto-synced)
    const initialScanned = liveHotBoards.slice(0, 10).map((b) => b.name);
    const initialArticles = initialScanned.flatMap((board, bIdx) => [
      makeArticle(board, nowSec, bIdx, 100, 1),
    ]);

    const missing = getMissingActiveFavoriteBoards({
      favorites: favorites55,
      hotBoards: liveHotBoards,
      scannedBoards: initialScanned,
      maxFavoriteBoards: 18,
    });
    expect(missing).toContain('iOS');
    expect(missing).toContain('Japan_Travel');
    expect(missing).toContain('Tech_Job');
    expect(missing).not.toContain('Gossiping'); // already scanned
    expect(missing).not.toContain('Stock'); // already scanned

    const fetchedBoards: string[] = [];
    mocks.fetchBoardPage.mockImplementation(async ({ board, query }) => {
      fetchedBoards.push(board);
      return {
        board,
        page: null,
        prevPage: null,
        nextPage: null,
        query: query ?? null,
        articles: [makeArticle(board, nowSec, 1, 35, 1.5)],
        pinnedArticles: [],
      };
    });

    const merged = await fetchMissingFavoriteHotBoards({
      existingArticles: initialArticles,
      scannedBoards: initialScanned,
      hotBoards: liveHotBoards,
      favorites: favorites55,
      over18: true,
    });

    expect(merged).not.toBeNull();
    // Should ONLY fetch missing boards, NEVER re-fetch already-scanned global boards
    expect(fetchedBoards).not.toContain('Gossiping');
    expect(fetchedBoards).not.toContain('Stock');
    expect(fetchedBoards).toContain('iOS');
    expect(fetchedBoards).toContain('Japan_Travel');
    expect(merged!.scannedBoards).toEqual(expect.arrayContaining([...initialScanned, 'iOS', 'Japan_Travel']));
    expect(merged!.articles.some((a) => a.board === 'iOS')).toBe(true);
    expect(merged!.articles.some((a) => a.board === 'Japan_Travel')).toBe(true);
    expect(merged!.articles.some((a) => a.board === 'Gossiping')).toBe(true);

    // Second call with the merged scannedBoards performs ZERO network requests
    mocks.fetchBoardPage.mockClear();
    const second = await fetchMissingFavoriteHotBoards({
      existingArticles: merged!.articles,
      scannedBoards: merged!.scannedBoards,
      hotBoards: liveHotBoards,
      favorites: favorites55,
      over18: true,
    });
    expect(second).toBeNull();
    expect(mocks.fetchBoardPage).not.toHaveBeenCalled();
  });

  it('sends live-popularity-sorted favorites (not raw slice 0..20) on Web/PWA mode', async () => {
    mocks.isNative = false;
    const { favorites55, liveHotBoards } = build55FavoriteFixture();

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          mode: 'all',
          articles: [],
          scannedBoards: ['Gossiping', 'Stock', 'iOS'],
          skippedOver18Boards: [],
          failedBoards: [],
          updatedAt: Date.now(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await fetchHotArticles({
      hotBoards: liveHotBoards,
      favorites: favorites55,
      over18: true,
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const reqUrl = String(fetchSpy.mock.calls[0][0]);
    const url = new URL(reqUrl, 'https://example.test');
    expect(url.searchParams.get('mode')).toBe('unified');
    const sentFavs = (url.searchParams.get('favorites') || '').split(',');
    expect(sentFavs).toContain('Gossiping');
    expect(sentFavs).toContain('Stock');
    expect(sentFavs).toContain('NBA');
    expect(sentFavs).toContain('iOS');
    expect(sentFavs).not.toContain('QuietBoard00');
  });

  it('falls back to legacy v1 SWR cache when unified v2 cache is not yet stored', () => {
    const legacyPayload = {
      savedAt: Date.now(),
      data: {
        mode: 'all',
        articles: [makeArticle('Stock', Math.floor(Date.now() / 1000), 1, 80, 1)],
        scannedBoards: ['Stock'],
        skippedOver18Boards: [],
        failedBoards: [],
        updatedAt: Date.now(),
      },
    };
    window.localStorage.setItem(
      'minptt_swr_hotarticles_v1:all:over18=1',
      JSON.stringify(legacyPayload),
    );

    const hydrated = getStaleHotArticles('all', true);
    expect(hydrated?.scannedBoards).toEqual(['Stock']);
    expect(hydrated?.articles).toHaveLength(1);
  });

  it('respects AbortSignal in fetchHotArticles and fetchMissingFavoriteHotBoards', async () => {
    const ctrl = new AbortController();
    ctrl.abort();

    await expect(
      fetchHotArticles({
        hotBoards: [makeBoard('Gossiping', 5000)],
        favorites: ['Gossiping'],
        signal: ctrl.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    await expect(
      fetchMissingFavoriteHotBoards({
        existingArticles: [],
        scannedBoards: [],
        hotBoards: [makeBoard('Stock', 4000)],
        favorites: ['Stock'],
        signal: ctrl.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(mocks.fetchBoardPage).not.toHaveBeenCalled();
  });

  it('rejects malformed non-array SWR articles and clears unified + legacy SWR keys', () => {
    window.localStorage.setItem(
      'minptt_swr_hotarticles_v2:unified:over18=1',
      JSON.stringify({ savedAt: Date.now(), data: { articles: 'not-an-array' } }),
    );
    expect(getStaleHotArticles('all', true)).toBeNull();

    const keys = [
      'minptt_swr_hotarticles_v2:unified:over18=1',
      'minptt_swr_hotarticles_v2:unified:over18=0',
      'minptt_swr_hotarticles_v1:all:over18=1',
      'minptt_swr_hotarticles_v1:all:over18=0',
      'minptt_swr_hotarticles_v1:favorites:over18=1',
      'minptt_swr_hotarticles_v1:favorites:over18=0',
    ];
    for (const key of keys) {
      window.localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data: { articles: [] } }));
    }
    window.localStorage.setItem('unrelated_key', 'keep');

    clearHotFeedSwrCache();

    for (const key of keys) {
      expect(window.localStorage.getItem(key)).toBeNull();
    }
    expect(window.localStorage.getItem('unrelated_key')).toBe('keep');
  });
});

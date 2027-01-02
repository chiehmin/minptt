// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, ArticleSummary } from '../../../shared/types';
import { HOT_ARTICLES_BOARD } from '../../../shared/types';

const mocks = vi.hoisted(() => ({
  bbsSnapshot: {
    status: 'logged_in' as const,
    statusText: '已登入 PTT（myuser）',
    username: 'myuser' as string | null,
    savedUsername: 'myuser' as string | null,
    effectiveUsername: 'myuser' as string | null,
    accountState: 'connected' as const,
    savedAccounts: ['myuser'],
    isAuthenticated: true,
    isReconnecting: false,
    hasSavedCredentials: true,
    isBusy: false,
    lastError: null as string | null,
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => false,
    getPlatform: () => 'web',
  },
  registerPlugin: () => ({}),
  SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT', Default: 'DEFAULT' },
  SystemBars: { setStyle: vi.fn(async () => {}) },
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async () => ({ remove: async () => {} })),
  },
}));

vi.mock('../../hooks/useBbsSession', () => ({
  useBbsSession: () => mocks.bbsSnapshot,
  useBbsSessionSelector: (selector: (snap: unknown) => unknown) => selector(mocks.bbsSnapshot),
}));

vi.mock('../../backend/bbsSessionProxy', () => ({
  pttBbsSession: {
    getSnapshot: () => mocks.bbsSnapshot,
    getDdosBlockedUntil: vi.fn(() => null),
    disconnect: vi.fn(),
    reconnectNow: vi.fn(async () => {}),
    loginSavedAccount: vi.fn(async () => {}),
    switchAccount: vi.fn(async () => {}),
    removeSavedAccount: vi.fn(async () => {}),
    deleteArticle: vi.fn(async () => {}),
  },
}));

vi.mock('../../lib/hotThumbnailHydrator', () => ({
  getThumbCacheKey: (board: string, id: string) => `${board.toLowerCase()}:${id}`,
  hydrateHotThumbnails: () => () => {},
}));

vi.mock('../../native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('../../native/pttNative')>(
    '../../native/pttNative',
  );
  return {
    ...actual,
    isNativeApp: () => false,
    shareArticleNative: vi.fn(async () => 'copied' as const),
    openExternalUrl: vi.fn(async () => {}),
  };
});

import {
  DEFAULT_STATE,
  formatArticleNewPushBadge,
  getDetailPushScoreBucket,
  loadState,
  MAX_READ_PUSH_SCORES,
  normalizePushScoreBucket,
  normalizeReadPushScoresMap,
  STORAGE_KEY,
  TRIMMED_READ_PUSH_SCORES,
} from '../../store/appStorePersistence';
import { AppStoreProvider, useAppStore, type BoardReadUndoSnapshot } from '../../store/useAppStore';
import { getTrackedThreadKey } from '../../lib/trackedThreads';
import { trackedThreadsStore } from '../../lib/trackedThreadsStore';
import { ArticleList } from './ArticleList';
import { areHotGroupedSectionPropsEqual, type HotGroupedSectionProps } from './HotGroupedSection';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function installMemoryStorage(): Storage {
  const map = new Map<string, string>();
  const storage: Storage = {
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
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  return storage;
}

function makeArticle(overrides: Partial<ArticleSummary> = {}): ArticleSummary {
  const id = overrides.id ?? 'M.1798000100.A.001';
  const board = overrides.board ?? 'Bank_Service';
  return {
    id,
    board,
    title: '[新聞] 測試文章標題',
    category: '新聞',
    cleanTitle: '測試文章標題',
    isReply: false,
    author: 'egles',
    date: '12/31',
    pushRaw: '11',
    pushScore: 11,
    url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
    aid: '#1hB--asE',
    isPinned: false,
    isDeleted: false,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<ArticleDetail> = {}): ArticleDetail {
  return {
    id: 'M.1798000100.A.001',
    board: 'Bank_Service',
    aid: '#1hB--asE',
    author: 'egles',
    authorId: 'egles',
    title: '[新聞] 測試文章標題',
    category: '新聞',
    cleanTitle: '測試文章標題',
    date: 'Wed Dec 31 12:00:00 2026',
    url: 'https://www.ptt.cc/bbs/Bank_Service/M.1798000100.A.001.html',
    lines: [],
    pushes: [],
    media: [],
    stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
    ...overrides,
  };
}

describe('Article new-push badge pure helpers', () => {
  it('buckets numeric scores to match PTT Web .nrec display tiers', () => {
    expect(normalizePushScoreBucket(Number.NaN)).toBe(0);
    expect(normalizePushScoreBucket(Number.POSITIVE_INFINITY)).toBe(0);
    expect(normalizePushScoreBucket(0)).toBe(0);
    expect(normalizePushScoreBucket(-1)).toBe(0);
    expect(normalizePushScoreBucket(-9)).toBe(0);
    expect(normalizePushScoreBucket(-10)).toBe(-10);
    expect(normalizePushScoreBucket(-19)).toBe(-10);
    expect(normalizePushScoreBucket(-20)).toBe(-20);
    expect(normalizePushScoreBucket(-99)).toBe(-90);
    expect(normalizePushScoreBucket(-100)).toBe(-100);
    expect(normalizePushScoreBucket(-250)).toBe(-100);
    expect(normalizePushScoreBucket(1)).toBe(1);
    expect(normalizePushScoreBucket(99.9)).toBe(99);
    expect(normalizePushScoreBucket(100)).toBe(100);
    expect(normalizePushScoreBucket(450)).toBe(100);
  });

  it('extracts rating.score for Nest articles and stats.score for legacy articles', () => {
    expect(
      getDetailPushScoreBucket(makeDetail({ stats: { total: 20, push: 15, boo: 3, arrow: 2, score: 12 } })),
    ).toBe(12);
    expect(
      getDetailPushScoreBucket(
        makeDetail({
          commentMode: 'nest',
          stats: { total: 50, push: 0, boo: 0, arrow: 50, score: 0 },
          rating: { upvotes: 40, downvotes: 3, score: 37 },
        }),
      ),
    ).toBe(37);
  });

  it('sanitizes readPushScores preserving 0 and negative buckets and trimming at cap', () => {
    const raw: Record<string, unknown> = {
      'Bank_Service:M.1.A.001': 0,
      'bank_service:M.1.A.001': -20,
      'Gossiping:M.2.A.001': -15,
      'Stock:M.3.A.001': 180,
      'Stock:M.4.A.001': 'bad',
      '__proto__': 99,
      'constructor': 50,
    };
    const normalized = normalizeReadPushScoresMap(raw);
    expect(normalized).toEqual({
      'bank_service:M.1.A.001': 0,
      'gossiping:M.2.A.001': -10,
      'stock:M.3.A.001': 100,
    });

    const large: Record<string, number> = {};
    for (let i = 0; i <= MAX_READ_PUSH_SCORES + 10; i++) {
      large[`test:M.${i}.A.001`] = i % 50;
    }
    const trimmed = normalizeReadPushScoresMap(large);
    expect(Object.keys(trimmed)).toHaveLength(TRIMMED_READ_PUSH_SCORES);
    expect(Object.hasOwn(trimmed, 'test:M.0.A.001')).toBe(false);
    expect(Object.hasOwn(trimmed, `test:M.${MAX_READ_PUSH_SCORES + 10}.A.001`)).toBe(true);
  });

  it('formats +N, +99+, 新推, and suppresses unread/selected/deleted/unchanged/booed/no-baseline', () => {
    expect(formatArticleNewPushBadge({ read: false, currentPushScore: 20, seenPushScore: 5 })).toBeUndefined();
    expect(formatArticleNewPushBadge({ read: true, selected: true, currentPushScore: 20, seenPushScore: 5 })).toBeUndefined();
    expect(formatArticleNewPushBadge({ read: true, isDeleted: true, currentPushScore: 20, seenPushScore: 5 })).toBeUndefined();
    // Legacy read article with no recorded baseline must NOT flash +20
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 20 })).toBeUndefined();
    // Zero baseline IS valid
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 3, seenPushScore: 0 })).toBe('+3');
    // Unchanged or booed lower without tracked unread -> hidden
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 11, seenPushScore: 11 })).toBeUndefined();
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 9, seenPushScore: 11 })).toBeUndefined();
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: -20, seenPushScore: -10 })).toBeUndefined();
    // Exact delta in 0..99
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 11, seenPushScore: 8 })).toBe('+3');
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 99, seenPushScore: 0 })).toBe('+99');
    // Climbing into 爆 (100) or out of coarse X bucket -> 新推
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 100, seenPushScore: 98 })).toBe('新推');
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: -10, seenPushScore: -20 })).toBe('新推');
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 0, seenPushScore: -10 })).toBe('新推');
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 5, seenPushScore: -10 })).toBe('新推');
    // Already 爆 without tracked unread -> hidden
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 100, seenPushScore: 100 })).toBeUndefined();
    // Tracked unread wins over stale/capped .nrec and takes max with fresher .nrec
    expect(
      formatArticleNewPushBadge({ read: true, currentPushScore: 100, seenPushScore: 100, trackedUnreadCount: 6 }),
    ).toBe('+6');
    expect(
      formatArticleNewPushBadge({ read: true, currentPushScore: 100, seenPushScore: 98, trackedUnreadCount: 12 }),
    ).toBe('+12');
    expect(
      formatArticleNewPushBadge({ read: true, currentPushScore: 15, seenPushScore: 10, trackedUnreadCount: 2 }),
    ).toBe('+5');
    expect(
      formatArticleNewPushBadge({ read: true, currentPushScore: 100, seenPushScore: 100, trackedUnreadCount: 140 }),
    ).toBe('+99+');
  });

  it('defaults showArticleNewPushIndicator to true and hydrates false when persisted', () => {
    installMemoryStorage();
    expect(DEFAULT_STATE.settings.showArticleNewPushIndicator).toBe(true);
    expect(loadState().settings.showArticleNewPushIndicator).toBe(true);

    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        settings: { showArticleNewPushIndicator: false },
        readPushScores: { 'Bank_Service:M.1798000100.A.001': 0 },
      }),
    );
    const loaded = loadState();
    expect(loaded.settings.showArticleNewPushIndicator).toBe(false);
    expect(loaded.readPushScores).toEqual({ 'bank_service:M.1798000100.A.001': 0 });
  });
});

describe('ArticleNewPushBadge store & UI integration', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    installMemoryStorage();
    trackedThreadsStore.resetForTests();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    container?.remove();
    trackedThreadsStore.resetForTests();
  });

  it('renders +N / 新推 next to the date for board, pinned, and hot feed rows, and honors the internal toggle', () => {
    const articles = [
      makeArticle({ id: 'M.1798000101.A.001', pushRaw: '11', pushScore: 11, date: '12/31' }), // read at 8 -> +3
      makeArticle({ id: 'M.1798000102.A.002', pushRaw: '爆', pushScore: 100, date: '12/31' }), // read at 98 -> 新推
      makeArticle({ id: 'M.1798000103.A.003', pushRaw: '爆', pushScore: 100, date: '12/31' }), // read at 100 + tracked 6 -> +6
      makeArticle({ id: 'M.1798000104.A.004', pushRaw: 'X2', pushScore: -20, date: '12/31' }), // read at X1 (-10) -> hidden
      makeArticle({ id: 'M.1798000105.A.005', pushRaw: '5', pushScore: 5, date: '1/01' }), // unread -> hidden
      makeArticle({ id: 'M.1798000106.A.006', pushRaw: '3', pushScore: 3, date: '12/31' }), // legacy read, no baseline -> hidden
      makeArticle({ id: 'M.1798000107.A.007', pushRaw: '4', pushScore: 4, date: '12/31' }), // read at 0 -> +4
    ];
    const pinned = [
      makeArticle({
        id: 'M.1798000001.A.000',
        title: '[公告] 置底板規',
        pushRaw: '10',
        pushScore: 10,
        author: 'modTeam',
        isPinned: true,
      }),
    ];

    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        readIds: {
          'bank_service:M.1798000101.A.001': 1000,
          'bank_service:M.1798000102.A.002': 1000,
          'bank_service:M.1798000103.A.003': 1000,
          'bank_service:M.1798000104.A.004': 1000,
          'bank_service:M.1798000106.A.006': 1000,
          'bank_service:M.1798000107.A.007': 1000,
          'bank_service:M.1798000001.A.000': 1000,
        },
        readPushScores: {
          'bank_service:M.1798000101.A.001': 8,
          'bank_service:M.1798000102.A.002': 98,
          'bank_service:M.1798000103.A.003': 100,
          'bank_service:M.1798000104.A.004': -10,
          'bank_service:M.1798000107.A.007': 0,
          'bank_service:M.1798000001.A.000': 8,
        },
      }),
    );

    trackedThreadsStore.upsert('myuser', {
      board: 'Bank_Service',
      articleId: 'M.1798000103.A.003',
      title: '爆文',
      author: 'financePro',
      source: 'manual',
      lastSeenFloor: 120,
      latestKnownFloor: 126,
    });

    let storeApi: ReturnType<typeof useAppStore> | null = null;
    function Harness({ selectedKey = null }: { selectedKey?: string | null }) {
      storeApi = useAppStore();
      return (
        <ArticleList
          board="Bank_Service"
          articles={articles}
          pinnedArticles={pinned}
          selectedArticleKey={selectedKey}
          loading={false}
          loadingMore={false}
          error={null}
          requiresOver18={false}
          activeQuery=""
          hasMore={false}
          onSelectArticle={vi.fn()}
          onRefresh={vi.fn()}
          onLoadMore={vi.fn()}
          onSearch={vi.fn()}
          onConfirmOver18={vi.fn()}
        />
      );
    }

    act(() => {
      root.render(
        <AppStoreProvider>
          <Harness />
        </AppStoreProvider>,
      );
    });

    const rowBadge = (id: string) =>
      container
        .querySelector(`[data-article-key="Bank_Service:${id}"] [data-testid="article-row-new-push"]`)
        ?.textContent?.trim();

    expect(rowBadge('M.1798000101.A.001')).toBe('+3');
    expect(rowBadge('M.1798000102.A.002')).toBe('新推');
    expect(rowBadge('M.1798000103.A.003')).toBe('+6');
    expect(rowBadge('M.1798000104.A.004')).toBeUndefined();
    expect(rowBadge('M.1798000105.A.005')).toBeUndefined();
    expect(rowBadge('M.1798000106.A.006')).toBeUndefined();
    expect(rowBadge('M.1798000107.A.007')).toBe('+4');

    // Badge sits inside meta-trail immediately before date
    const trail = container.querySelector(
      '[data-article-key="Bank_Service:M.1798000101.A.001"] [data-testid="article-row-meta-trail"]',
    );
    const children = Array.from(trail?.children ?? []).map((el) => el.getAttribute('data-testid'));
    expect(children.indexOf('article-row-new-push')).toBeLessThan(children.indexOf('article-row-date'));

    // Expand pinned section and verify pinned badge
    const pinnedToggle = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('置底公告'),
    );
    expect(pinnedToggle).toBeTruthy();
    act(() => {
      pinnedToggle!.click();
    });
    const pinnedBadge = container.querySelector('[data-new-push="+2"] [data-testid="article-row-new-push"]');
    expect(pinnedBadge?.textContent?.trim()).toBe('+2');

    // Selecting the row immediately hides its badge
    act(() => {
      root.render(
        <AppStoreProvider>
          <Harness selectedKey="Bank_Service:M.1798000101.A.001" />
        </AppStoreProvider>,
      );
    });
    expect(rowBadge('M.1798000101.A.001')).toBeUndefined();

    // Updating readPushScore clears the badge even after deselecting (monotonic Math.max)
    act(() => {
      storeApi!.setLastReadPushScore('Bank_Service', 'M.1798000101.A.001', 11);
      storeApi!.setLastReadPushScore('Bank_Service', 'M.1798000101.A.001', 9); // stale lower ignored
      root.render(
        <AppStoreProvider>
          <Harness selectedKey={null} />
        </AppStoreProvider>,
      );
    });
    expect(rowBadge('M.1798000101.A.001')).toBeUndefined();
    expect(storeApi!.readPushScores['bank_service:M.1798000101.A.001']).toBe(11);

    // Turning off internal toggle hides all badges immediately
    act(() => {
      storeApi!.updateSettings({ showArticleNewPushIndicator: false });
    });
    expect(container.querySelectorAll('[data-testid="article-row-new-push"]')).toHaveLength(0);

    // Turning it back on restores remaining badges
    act(() => {
      storeApi!.updateSettings({ showArticleNewPushIndicator: true });
    });
    expect(rowBadge('M.1798000103.A.003')).toBe('+6');

    // markBoardReadUpTo clears board push scores (matching readIds), undo restores them
    let snap: BoardReadUndoSnapshot | null = null;
    act(() => {
      snap = storeApi!.markBoardReadUpTo('Bank_Service', 'M.1798000102.A.002');
    });
    expect(rowBadge('M.1798000102.A.002')).toBeUndefined();
    expect(Object.hasOwn(storeApi!.readPushScores, 'bank_service:M.1798000102.A.002')).toBe(false);
    expect(Object.hasOwn(storeApi!.readPushScores, 'bank_service:M.1798000107.A.007')).toBe(false);

    act(() => {
      storeApi!.restoreBoardReadSnapshot(snap!);
    });
    expect(rowBadge('M.1798000102.A.002')).toBe('新推');
    expect(rowBadge('M.1798000107.A.007')).toBe('+4');

    act(() => {
      storeApi!.clearReadHistory();
    });
    expect(storeApi!.readPushScores).toEqual({});
  });

  it('keeps trackedThreadsStore.getUnreadCounts reference-stable when unread counts do not change', () => {
    const empty1 = trackedThreadsStore.getUnreadCounts('myuser');
    const empty2 = trackedThreadsStore.getUnreadCounts('myuser');
    expect(empty1).toBe(empty2);
    expect(Object.keys(empty1)).toHaveLength(0);

    trackedThreadsStore.upsert('myuser', {
      board: 'Bank_Service',
      articleId: 'M.1798000103.A.003',
      title: 'T',
      author: 'a',
      source: 'manual',
      lastSeenFloor: 10,
      latestKnownFloor: 14,
    });
    const map1 = trackedThreadsStore.getUnreadCounts('myuser');
    expect(map1[getTrackedThreadKey('Bank_Service', 'M.1798000103.A.003')]).toBe(4);
    expect(trackedThreadsStore.getUnreadCounts('myuser')).toBe(map1);

    // Adding a thread with 0 unread keeps the exact same map reference
    trackedThreadsStore.upsert('myuser', {
      board: 'Bank_Service',
      articleId: 'M.1798000109.A.009',
      title: 'T2',
      author: 'b',
      source: 'manual',
      lastSeenFloor: 5,
      latestKnownFloor: 5,
    });
    expect(trackedThreadsStore.getUnreadCounts('myuser')).toBe(map1);
  });

  it('updates HotGroupedSection memo comparison only when a group article badge actually changes', () => {
    const art = makeArticle({ id: 'M.1798000101.A.001', pushScore: 12 });
    const base: HotGroupedSectionProps = {
      group: { key: 'bank_service', board: 'Bank_Service', articles: [art], maxHotScore: 10 },
      isExpanded: false,
      selectedArticleKey: null,
      isRead: () => true,
      isBookmarked: () => false,
      getNewPushBadge: () => '+2',
      fontSize: 'md',
      autoLoadImages: false,
      hotThumbs: {},
      brokenThumbs: {},
      onOpenBoard: vi.fn(),
      onToggleExpand: vi.fn(),
      onSelect: vi.fn(),
      onOpenActions: vi.fn(),
      onLongPressTouchEnd: vi.fn(),
      onThumbError: vi.fn(),
    };
    expect(areHotGroupedSectionPropsEqual(base, { ...base, getNewPushBadge: () => '+2' })).toBe(true);
    expect(areHotGroupedSectionPropsEqual(base, { ...base, getNewPushBadge: () => '+4' })).toBe(false);
    expect(HOT_ARTICLES_BOARD).toBe('__HOT__');
  });

  it('strips pushScore from saved history entries in recordArticleVisit while saving readPushScores', () => {
    let storeApi: ReturnType<typeof useAppStore> | null = null;
    function Probe() {
      storeApi = useAppStore();
      return null;
    }
    act(() => {
      root.render(
        <AppStoreProvider>
          <Probe />
        </AppStoreProvider>,
      );
    });
    act(() => {
      storeApi!.recordArticleVisit({
        id: 'M.1798000200.A.001',
        board: 'Bank_Service',
        title: 'Test',
        author: 'alice',
        date: '1/02',
        pushScore: 0,
      });
    });
    expect(storeApi!.readPushScores['bank_service:M.1798000200.A.001']).toBe(0);
    expect(Object.hasOwn(storeApi!.history[0], 'pushScore')).toBe(false);
  });
});

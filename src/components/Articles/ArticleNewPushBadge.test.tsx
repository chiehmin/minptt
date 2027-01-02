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
  formatArticleNewPushSrLabel,
  getDetailPushScoreBucket,
  hasReliableDetailPushScore,
  loadState,
  MAX_READ_PUSH_SCORES,
  normalizePushScoreBucket,
  normalizeReadPushScoresMap,
  persistStateToStorage,
  STORAGE_KEY,
  TRIMMED_READ_PUSH_SCORES,
} from '../../store/appStorePersistence';
import {
  AppStoreProvider,
  useAppReadingState,
  useAppReadPushScores,
  useAppStore,
  type BoardReadUndoSnapshot,
} from '../../store/useAppStore';
import { getTrackedThreadKey } from '../../lib/trackedThreads';
import { trackedThreadsStore, useTrackedUnreadCounts } from '../../lib/trackedThreadsStore';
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
    const raw = JSON.parse(
      '{"Bank_Service:M.1.A.001":0,"bank_service:M.1.A.001":-20,"Gossiping:M.2.A.001":-15,"Stock:M.3.A.001":180,"Stock:M.4.A.001":"bad","__proto__":99,"constructor":50}',
    ) as Record<string, unknown>;
    expect(Object.hasOwn(raw, '__proto__')).toBe(true);
    const normalized = normalizeReadPushScoresMap(raw);
    expect(Object.hasOwn(normalized, '__proto__')).toBe(false);
    expect(Object.hasOwn(normalized, 'constructor')).toBe(false);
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
    // Non-finite currentPushScore must never emit a false 新推 on negative X1..XX baselines
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(formatArticleNewPushBadge({ read: true, currentPushScore: bad, seenPushScore: -20 })).toBeUndefined();
    }
    // Stale trackedUnreadCount cannot override a larger guaranteed .nrec overflow lower bound
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 100, seenPushScore: 10, trackedUnreadCount: 2 })).toBe('新推');
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 20, seenPushScore: -50, trackedUnreadCount: 2 })).toBe('新推');
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 100, seenPushScore: 98, trackedUnreadCount: 1 })).toBe('新推');
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 100, seenPushScore: 98, trackedUnreadCount: 12 })).toBe('+12');
    expect(formatArticleNewPushBadge({ read: true, currentPushScore: 100, seenPushScore: 10, trackedUnreadCount: 120 })).toBe('+99+');
    // Screen-reader wording avoids stuttering on 新推 and double-plus on +99+
    expect(formatArticleNewPushSrLabel('新推')).toBe('有新推文');
    expect(formatArticleNewPushSrLabel('+99+')).toBe('有超過 99 則新推文');
    expect(formatArticleNewPushSrLabel('+3')).toBe('有 3 則新推文');
    // Unreliable detail baselines (truncated or rating-less Nest) are rejected
    expect(hasReliableDetailPushScore({ commentMode: 'legacy', truncatedWarning: 'truncated' })).toBe(false);
    expect(hasReliableDetailPushScore({ commentMode: 'nest', rating: undefined })).toBe(false);
    expect(hasReliableDetailPushScore({ commentMode: 'nest', rating: { upvotes: 3, downvotes: 0, score: 3 } })).toBe(true);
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
    expect(
      container
        .querySelector('[data-article-key="Bank_Service:M.1798000101.A.001"] [data-testid="article-row-read-status"]')
        ?.textContent?.trim(),
    ).toBe('已讀，有 3 則新推文，');
    expect(
      container
        .querySelector('[data-article-key="Bank_Service:M.1798000102.A.002"] [data-testid="article-row-read-status"]')
        ?.textContent?.trim(),
    ).toBe('已讀，有新推文，');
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

  it('keeps restoreBoardReadSnapshot monotonic, enforces cap, isolates useAppReadPushScores, and compacts on QuotaExceededError', () => {
    let storeApi: ReturnType<typeof useAppStore> | null = null;
    let latestScores: Record<string, number> = {};
    let readingStateRenders = 0;

    function ReadingStateConsumer() {
      useAppReadingState();
      readingStateRenders += 1;
      return null;
    }
    function ScoresConsumer() {
      latestScores = useAppReadPushScores();
      return null;
    }
    function StoreProbe() {
      storeApi = useAppStore();
      return null;
    }

    act(() => {
      root.render(
        <AppStoreProvider>
          <ReadingStateConsumer />
          <ScoresConsumer />
          <StoreProbe />
        </AppStoreProvider>,
      );
    });

    const rendersBeforeScore = readingStateRenders;
    act(() => {
      storeApi!.setLastReadPushScore('Gossiping', 'M.1.A.001', 5);
    });
    expect(latestScores['gossiping:M.1.A.001']).toBe(5);
    expect(readingStateRenders).toBe(rendersBeforeScore);

    let snap: BoardReadUndoSnapshot | null = null;
    act(() => {
      snap = storeApi!.markBoardReadUpTo('Gossiping', 'M.1.A.001');
      // Newer push score arrives (e.g. live 2-pane reader) before Undo is clicked.
      storeApi!.setLastReadPushScore('Gossiping', 'M.1.A.001', 15);
    });
    act(() => {
      storeApi!.restoreBoardReadSnapshot(snap!);
    });
    expect(latestScores['gossiping:M.1.A.001']).toBe(15);

    // Restoring a snapshot that pushes total entries past MAX_READ_PUSH_SCORES trims cleanly.
    const hugeRemoved: Record<string, number> = {};
    for (let i = 0; i < MAX_READ_PUSH_SCORES + 5; i++) {
      hugeRemoved[`old:M.${i}.A.001`] = 2;
    }
    act(() => {
      storeApi!.restoreBoardReadSnapshot({
        board: 'old',
        prevWatermark: null,
        removedReadIds: {},
        removedReadPushScores: hugeRemoved,
      });
    });
    expect(Object.keys(latestScores)).toHaveLength(TRIMMED_READ_PUSH_SCORES);
    expect(latestScores['gossiping:M.1.A.001']).toBe(15);

    // QuotaExceededError retries once after evicting SWR cache, then compacts readPushScores to 120.
    window.localStorage.setItem('minptt_swr_dummy', '{}');
    const rawSetItem = window.localStorage.setItem.bind(window.localStorage);
    let attempts = 0;
    const quotaSpy = vi.spyOn(window.localStorage, 'setItem').mockImplementation((k, v) => {
      attempts += 1;
      if (attempts <= 2) {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
      rawSetItem(k, v);
    });
    const ok = persistStateToStorage({ ...DEFAULT_STATE, readPushScores: hugeRemoved });
    quotaSpy.mockRestore();
    expect(ok).toBe(true);
    expect(attempts).toBe(3);
    expect(window.localStorage.getItem('minptt_swr_dummy')).toBeNull();
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}') as {
      readPushScores?: Record<string, number>;
    };
    expect(Object.keys(saved.readPushScores ?? {})).toHaveLength(120);
  });

  it('renders +N badge in real Hot feed (mixed & grouped) and tracks useTrackedUnreadCounts lifecycle', () => {
    const hotArt = makeArticle({ id: 'M.1798000301.A.001', board: 'Stock', pushRaw: '14', pushScore: 14 });
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        readIds: { 'stock:M.1798000301.A.001': 1000 },
        readPushScores: { 'stock:M.1798000301.A.001': 9 },
        settings: { hotFeedLayout: 'mixed' },
      }),
    );

    const renderHot = (layout: 'mixed' | 'by-board') => {
      let api: ReturnType<typeof useAppStore> | null = null;
      function HotHarness() {
        api = useAppStore();
        return (
          <ArticleList
            board={HOT_ARTICLES_BOARD}
            isHotFeed={true}
            hotMode="all"
            articles={[hotArt]}
            pinnedArticles={[]}
            selectedArticleKey={null}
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
            <HotHarness />
          </AppStoreProvider>,
        );
      });
      act(() => {
        api!.updateSettings({ hotFeedLayout: layout });
      });
      if (layout === 'by-board') {
        const section = container.querySelector('[data-testid="hot-board-section-Stock"]');
        expect(section).not.toBeNull();
        expect(
          section
            ?.querySelector('[data-article-key="Stock:M.1798000301.A.001"] [data-testid="article-row-new-push"]')
            ?.textContent?.trim(),
        ).toBe('+5');
      } else {
        expect(container.querySelector('[data-testid="hot-board-section-Stock"]')).toBeNull();
        const row = container.querySelector('[data-article-key="Stock:M.1798000301.A.001"]');
        expect(row?.querySelector('[data-testid="article-row-board-badge"]')?.textContent?.trim()).toBe('Stock');
        expect(row?.querySelector('[data-testid="article-row-new-push"]')?.textContent?.trim()).toBe('+5');
      }
    };
    renderHot('mixed');
    renderHot('by-board');

    let observed: Readonly<Record<string, number>> = {};
    function UnreadProbe({ owner }: { owner: string | null }) {
      observed = useTrackedUnreadCounts(owner);
      return null;
    }
    const key = getTrackedThreadKey('Stock', 'M.1798000301.A.001');
    act(() => {
      root.render(<UnreadProbe owner={null} />);
    });
    expect(observed).toEqual({});
    act(() => {
      trackedThreadsStore.upsert('alice', {
        board: 'Stock',
        articleId: 'M.1798000301.A.001',
        title: 't',
        author: 'a',
        source: 'manual',
        lastSeenFloor: 10,
        latestKnownFloor: 14,
      });
      root.render(<UnreadProbe owner="alice" />);
    });
    expect(observed[key]).toBe(4);
    act(() => {
      trackedThreadsStore.toggleMuted('alice', 'Stock', 'M.1798000301.A.001');
    });
    expect(observed[key]).toBeUndefined();
    act(() => {
      trackedThreadsStore.toggleMuted('alice', 'Stock', 'M.1798000301.A.001');
      root.render(<UnreadProbe owner="bob" />);
    });
    expect(observed).toEqual({});
    act(() => {
      root.render(<UnreadProbe owner="alice" />);
    });
    expect(observed[key]).toBe(4);
    act(() => {
      trackedThreadsStore.markRead('alice', 'Stock', 'M.1798000301.A.001');
    });
    expect(observed[key]).toBeUndefined();
    act(() => {
      trackedThreadsStore.remove('alice', 'Stock', 'M.1798000301.A.001');
    });
    expect(observed).toEqual({});
  });

  it('throttles readPushScores-only persistence to 1500ms without delaying 300ms non-score writes', () => {
    vi.useFakeTimers();
    try {
      const setItemSpy = vi.spyOn(window.localStorage, 'setItem');
      let api: ReturnType<typeof useAppStore> | null = null;
      function Probe() {
        api = useAppStore();
        return null;
      }
      act(() => {
        root.render(
          <AppStoreProvider>
            <Probe />
          </AppStoreProvider>,
        );
      });
      setItemSpy.mockClear();

      // (a) Rapid score-only updates do not write at 300ms and coalesce into one write at 1500ms (non-starving).
      act(() => {
        api!.setLastReadPushScore('Gossiping', 'M.1.A.001', 1);
      });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(setItemSpy).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(500); // t=800
        api!.setLastReadPushScore('Gossiping', 'M.1.A.001', 2);
      });
      act(() => {
        vi.advanceTimersByTime(699); // t=1499
      });
      expect(setItemSpy).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(1); // t=1500
      });
      expect(setItemSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(setItemSpy.mock.calls[0][1]).readPushScores['gossiping:M.1.A.001']).toBe(2);
      setItemSpy.mockClear();

      // (b) A pending 300ms non-score write is not delayed past 300ms by an intervening score-only write.
      act(() => {
        api!.updateSettings({ showArticleNewPushIndicator: false });
      });
      act(() => {
        vi.advanceTimersByTime(100);
        api!.setLastReadPushScore('Gossiping', 'M.1.A.001', 3);
      });
      act(() => {
        vi.advanceTimersByTime(200); // t=300
      });
      expect(setItemSpy).toHaveBeenCalledTimes(1);
      setItemSpy.mockClear();

      // (c) A pending 1500ms score-only write is pulled forward to 300ms by a subsequent non-score mutation.
      act(() => {
        api!.setLastReadPushScore('Gossiping', 'M.1.A.001', 4);
      });
      act(() => {
        vi.advanceTimersByTime(100);
        api!.updateSettings({ showArticleNewPushIndicator: true });
      });
      act(() => {
        vi.advanceTimersByTime(299);
      });
      expect(setItemSpy).not.toHaveBeenCalled();
      act(() => {
        vi.advanceTimersByTime(1); // 300ms after non-score mutation
      });
      expect(setItemSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(setItemSpy.mock.calls[0][1]).readPushScores['gossiping:M.1.A.001']).toBe(4);
      setItemSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });
});

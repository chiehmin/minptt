// @vitest-environment happy-dom
/**
 * Deterministic performance regression guards (100% offline, zero wall-clock flake).
 * Locks down request counts, cache reuse, simulated RTT/byte savings, React.memo commit
 * stability, and CORS blob concurrency against the pinned 2,000-article (100-page) fixture.
 */
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleSummary } from '../../shared/types';
import {
  buildGossipingPerfDataset,
  buildHotBoardsFixture,
  buildQuietBoardPerfDataset,
  computeLegacyClientPaginationCost,
  createMockPttSearchBackend,
  PERF_POWER_AUTHOR,
  PERF_THREAD_TITLE,
} from './fixtures';

const nativeMocks = vi.hoisted(() => ({
  isNative: true,
  httpGet: vi.fn<(opts: { url: string }) => Promise<{ status: number; body: string; url: string }>>(),
  bbsSnapshot: {
    status: 'disconnected' as const,
    statusMessage: '尚未登入',
    username: null as string | null,
    savedUsername: null as string | null,
    effectiveUsername: null as string | null,
    isAuthenticated: false,
    isReconnecting: false,
    accountState: 'logged_out' as const,
    hasSavedCredentials: false,
    savedAccounts: [] as string[],
    isBusy: false,
    lastError: null as string | null,
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => nativeMocks.isNative,
    getPlatform: () => (nativeMocks.isNative ? 'ios' : 'web'),
  },
  registerPlugin: () => ({
    httpGet: (opts: { url: string }) => nativeMocks.httpGet(opts),
  }),
  SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT', Default: 'DEFAULT' },
  SystemBars: { setStyle: vi.fn(async () => {}) },
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async () => ({ remove: async () => {} })),
  },
}));

vi.mock('../hooks/useBbsSession', () => ({
  useBbsSession: () => nativeMocks.bbsSnapshot,
  useBbsSessionSelector: (selector: (snap: unknown) => unknown) => selector(nativeMocks.bbsSnapshot),
}));

vi.mock('../backend/bbsSessionProxy', () => ({
  pttBbsSession: {
    getSnapshot: () => nativeMocks.bbsSnapshot,
    deleteArticle: vi.fn(async () => {}),
  },
}));

vi.mock('../lib/hotThumbnailHydrator', () => ({
  getThumbCacheKey: (board: string, id: string) => `${board.toLowerCase()}:${id}`,
  hydrateHotThumbnails: vi.fn(() => () => {}),
}));

import { clearPttApiCacheForTests, fetchBoardPage } from '../api/pttApi';
import { clearBoardPageCacheForTests } from '../lib/boardPageCache';
import { clearCorsImageBlobCacheForTests, fetchCorsImageBlob } from '../lib/corsImageBlob';
import { searchAllBoards } from '../data/pttBoardDirectory';
import { AppStoreProvider } from '../store/useAppStore';
import { ArticleList } from '../components/Articles/ArticleList';
import { clearAllBackHandlers } from '../lib/backButton';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function installMemoryStorage(): Storage {
  const map = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  };
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true, writable: true });
  return storage;
}

async function flushMicrotasks(rounds = 8) {
  await act(async () => {
    for (let i = 0; i < rounds; i++) {
      await Promise.resolve();
    }
  });
}

describe('Deterministic performance regression suite', () => {
  const gossiping = buildGossipingPerfDataset();
  const quiet = buildQuietBoardPerfDataset();
  let backend: ReturnType<typeof createMockPttSearchBackend>;

  beforeEach(() => {
    vi.useRealTimers();
    installMemoryStorage();
    clearAllBackHandlers();
    clearPttApiCacheForTests();
    clearBoardPageCacheForTests(true);
    clearCorsImageBlobCacheForTests();
    nativeMocks.isNative = true;
    backend = createMockPttSearchBackend([gossiping, quiet]);
    nativeMocks.httpGet.mockReset().mockImplementation(async ({ url }) => backend.handleNativeHttpGet(url));
  });

  afterEach(() => {
    clearAllBackHandlers();
    clearPttApiCacheForTests();
    clearBoardPageCacheForTests(true);
    clearCorsImageBlobCacheForTests();
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('maintains deterministic 2,000-article (100-page) fixture integrity', () => {
    expect(gossiping.stats.total).toBe(2_000);
    expect(gossiping.totalPages).toBe(100);
    // Pages 1..30 contain 0 爆 posts so client-side pagination regressions are cleanly exposed
    expect(gossiping.stats.firstBoomIndex).toBe(600);
    expect(gossiping.stats.firstBoomPage).toBe(31);
    expect(gossiping.stats.boomCount).toBe(55);
    expect(gossiping.stats.firstHot30Index).toBeGreaterThanOrEqual(100);
    expect(gossiping.stats.threadCount).toBe(15);
    expect(gossiping.stats.threadBoomCount).toBe(2);
    expect(gossiping.stats.powerAuthorHot10Count).toBe(25);
    expect(gossiping.fingerprint).toBe(buildGossipingPerfDataset().fingerprint);

    expect(quiet.stats.total).toBe(40);
    expect(quiet.stats.boomCount).toBe(0);
  });

  it('resolves 爆, N推+, custom threshold, combos, pagination, and cache reuse in <= 1 HTTP request on 2,000-article Gossiping', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T10:20:00Z'));

    let currentBoard = 'Gossiping';
    let currentQuery = '';
    let currentArticles: ArticleSummary[] = [];
    let currentPrevPage: number | null = null;
    let loading = false;
    let loadingMore = false;
    let root: Root | null = null;
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const rerender = () => {
      act(() => {
        root!.render(
          <AppStoreProvider>
            <ArticleList
              board={currentBoard}
              boardTitle={gossiping.boardTitle}
              articles={currentArticles}
              pinnedArticles={[]}
              selectedArticleKey={null}
              loading={loading}
              loadingMore={loadingMore}
              error={null}
              requiresOver18={false}
              activeQuery={currentQuery}
              hasMore={currentPrevPage !== null}
              isHotFeed={false}
              isVisible={true}
              onSelectArticle={() => {}}
              onRefresh={() => {}}
              onLoadMore={async () => {
                if (!currentPrevPage || loadingMore) return;
                loadingMore = true;
                rerender();
                const res = await fetchBoardPage({
                  board: currentBoard,
                  page: currentPrevPage,
                  query: currentQuery || null,
                  over18: true,
                });
                currentArticles = [...currentArticles, ...res.articles];
                currentPrevPage = res.prevPage;
                loadingMore = false;
                rerender();
              }}
              onSearch={async (q) => {
                currentQuery = q;
                loading = true;
                rerender();
                const res = await fetchBoardPage({
                  board: currentBoard,
                  query: q || null,
                  over18: true,
                });
                currentArticles = res.articles;
                currentPrevPage = res.prevPage;
                loading = false;
                rerender();
              }}
              onConfirmOver18={() => {}}
            />
          </AppStoreProvider>,
        );
      });
    };

    // Initial board entry (page 1 = newest 20, 0 爆 posts)
    const initial = await fetchBoardPage({ board: 'Gossiping', over18: true });
    currentArticles = initial.articles;
    currentPrevPage = initial.prevPage;
    rerender();
    expect(backend.requests).toHaveLength(1);
    expect(currentArticles.filter((a) => a.pushScore >= 100)).toHaveLength(0);

    const findChip = (label: string) =>
      Array.from(container.querySelectorAll('[data-testid="board-category-strip"] button')).find(
        (b) => b.textContent?.trim() === label,
      ) as HTMLButtonElement;

    // 1. Tap 爆 -> strictly 1 search request, 20 爆 articles, 0 indexN.html requests
    backend.reset();
    act(() => findChip('爆').click());
    await flushMicrotasks();
    expect(backend.requests).toHaveLength(1);
    expect(backend.requests[0]).toMatchObject({ kind: 'search', query: 'recommend:100', resultCount: 20 });
    expect(backend.requests.filter((r) => r.kind === 'index')).toHaveLength(0);
    expect(currentArticles).toHaveLength(20);
    expect(currentArticles.every((a) => a.pushScore >= 100)).toBe(true);

    // Compare against exact legacy client-side pagination cost (first 1 & first 20 爆 posts)
    const legacy1 = computeLegacyClientPaginationCost(gossiping, (a) => a.pushScore >= 100, 1);
    const legacy20 = computeLegacyClientPaginationCost(gossiping, (a) => a.pushScore >= 100, 20);
    expect(legacy1.extraPages).toBe(30);
    expect(legacy20.extraPages).toBeGreaterThanOrEqual(50);
    expect(backend.getTotalBytes() * 15).toBeLessThan(legacy20.htmlBytes);

    // 2. Toggle 爆 -> 全部 -> 0 HTTP requests (served from fresh boardPageCache)
    backend.reset();
    act(() => findChip('全部').click());
    await flushMicrotasks();
    expect(backend.requests).toHaveLength(0);

    // 3. Re-tap 爆 within 30s TTL -> 0 HTTP requests (30s recommend:100 native cache hit)
    vi.advanceTimersByTime(15_000);
    backend.reset();
    act(() => findChip('爆').click());
    await flushMicrotasks();
    expect(backend.requests).toHaveLength(0);
    expect(currentArticles).toHaveLength(20);

    // 4. Load page 2 of recommend:100 -> 1 request, next 20 distinct 爆 articles
    backend.reset();
    const page2 = await fetchBoardPage({
      board: 'Gossiping',
      page: currentPrevPage,
      query: 'recommend:100',
      over18: true,
    });
    expect(backend.requests).toHaveLength(1);
    expect(page2.articles).toHaveLength(20);
    expect(new Set([...currentArticles, ...page2.articles].map((a) => a.id)).size).toBe(40);

    // 5. Hot-feed recommend:30 prefetch followed by 30推+ chip -> 0 extra requests
    await fetchBoardPage({ board: 'Gossiping', query: 'recommend:30', over18: true });
    backend.reset();
    const thresholdBtn = container.querySelector<HTMLButtonElement>('[data-testid="board-push-threshold-pill"]')!;
    act(() => thresholdBtn.click());
    await flushMicrotasks();
    expect(backend.requests).toHaveLength(0);
    expect(currentArticles).toHaveLength(20);

    // 6. Keyword + 爆 combo -> 1 request (`recommend:100 新聞`)
    act(() => findChip('全部').click());
    await flushMicrotasks();
    currentQuery = '新聞';
    const kwRes = await fetchBoardPage({ board: 'Gossiping', query: '新聞', over18: true });
    currentArticles = kwRes.articles;
    currentPrevPage = kwRes.prevPage;
    rerender();
    backend.reset();
    act(() => findChip('爆').click());
    await flushMicrotasks();
    expect(backend.requests).toHaveLength(1);
    expect(backend.requests[0].query).toBe('recommend:100 新聞');

    // 7. author: + recommend:10 via fetchBoardPage -> 1 request, 20 results
    backend.reset();
    const authRes = await fetchBoardPage({
      board: 'Gossiping',
      query: `recommend:10 author:${PERF_POWER_AUTHOR}`,
      over18: true,
    });
    expect(backend.requests).toHaveLength(1);
    expect(authRes.articles).toHaveLength(20);

    // 8. thread: + 爆 stays strictly local (0 extra requests, preserves both 爆 posts in thread)
    const threadQuery = `thread:${PERF_THREAD_TITLE}`;
    const threadRes = await fetchBoardPage({ board: 'Gossiping', query: threadQuery, over18: true });
    currentQuery = threadQuery;
    currentArticles = threadRes.articles;
    currentPrevPage = threadRes.prevPage;
    rerender();
    // Reset chip state to all before tapping 爆 inside thread
    const allChip = findChip('全部');
    act(() => allChip.click());
    await flushMicrotasks();
    backend.reset();
    act(() => findChip('爆').click());
    await flushMicrotasks();
    expect(backend.requests).toHaveLength(0);
    const renderedRows = container.querySelectorAll('[data-testid="article-list-items"] button');
    expect(renderedRows.length).toBe(2);

    // 9. Quiet board with 0 爆 posts -> strictly 1 request, 0 results, 0 runaway retries
    currentBoard = 'Coffee';
    currentQuery = '';
    const quietInit = await fetchBoardPage({ board: 'Coffee', over18: true });
    currentArticles = quietInit.articles;
    currentPrevPage = quietInit.prevPage;
    rerender();
    backend.reset();
    act(() => findChip('爆').click());
    await flushMicrotasks();
    expect(backend.requests).toHaveLength(1);
    expect(currentArticles).toHaveLength(0);

    act(() => root!.unmount());
    container.remove();
  });

  it('bounds reversed-mode 爆 search to 1 request (no 3-page auto-fill waterfall)', async () => {
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ settings: { reverseArticleList: true, over18Confirmed: true } }),
    );
    let currentQuery = '';
    const init = await fetchBoardPage({ board: 'Gossiping', over18: true });
    let currentArticles = init.articles;
    let currentPrevPage = init.prevPage;
    let loadMoreCalls = 0;

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const rerender = () => {
      act(() => {
        root.render(
          <AppStoreProvider>
            <ArticleList
              board="Gossiping"
              articles={currentArticles}
              pinnedArticles={[]}
              selectedArticleKey={null}
              loading={false}
              loadingMore={false}
              error={null}
              requiresOver18={false}
              activeQuery={currentQuery}
              hasMore={currentPrevPage !== null}
              isHotFeed={false}
              isVisible={true}
              onSelectArticle={() => {}}
              onRefresh={() => {}}
              onLoadMore={() => {
                loadMoreCalls += 1;
              }}
              onSearch={async (q) => {
                currentQuery = q;
                const res = await fetchBoardPage({ board: 'Gossiping', query: q || null, over18: true });
                currentArticles = res.articles;
                currentPrevPage = res.prevPage;
                rerender();
              }}
              onConfirmOver18={() => {}}
            />
          </AppStoreProvider>,
        );
      });
    };
    rerender();
    backend.reset();
    loadMoreCalls = 0;

    const boomChip = Array.from(
      container.querySelectorAll('[data-testid="board-category-strip"] button'),
    ).find((b) => b.textContent?.trim() === '爆') as HTMLButtonElement;
    act(() => boomChip.click());
    await flushMicrotasks();

    expect(backend.requests).toHaveLength(1);
    expect(loadMoreCalls).toBe(0);
    expect(currentArticles).toHaveLength(20);

    act(() => root.unmount());
    container.remove();
  });

  it('keeps ArticleList memoized across unrelated parent rerenders and deduplicates/caps corsImageBlob fetches', async () => {
    expect((ArticleList as unknown as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for('react.memo'));
    const innerRenderSpy = vi.spyOn(
      ArticleList as unknown as { type: (...args: unknown[]) => unknown },
      'type',
    );
    const articles = gossiping.articles.slice(0, 20);
    const pinned = gossiping.pinnedArticles;
    const noop = () => {};

    let setTick!: (n: number) => void;
    function Parent() {
      const [tick, _setTick] = useState(0);
      setTick = _setTick;
      return (
        <div data-tick={tick}>
          <ArticleList
            board="Gossiping"
            articles={articles}
            pinnedArticles={pinned}
            selectedArticleKey={null}
            loading={false}
            loadingMore={false}
            error={null}
            requiresOver18={false}
            activeQuery=""
            hasMore={true}
            isHotFeed={false}
            isVisible={true}
            onSelectArticle={noop}
            onRefresh={noop}
            onLoadMore={noop}
            onSearch={noop}
            onConfirmOver18={noop}
          />
        </div>
      );
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          <AppStoreProvider>
            <Parent />
          </AppStoreProvider>,
        ),
      );
      const baselineCalls = innerRenderSpy.mock.calls.length;
      expect(baselineCalls).toBeGreaterThanOrEqual(1);
      for (let t = 1; t <= 10; t++) {
        act(() => setTick(t));
      }
      expect(innerRenderSpy.mock.calls.length - baselineCalls).toBe(0);
    } finally {
      innerRenderSpy.mockRestore();
      act(() => root.unmount());
      container.remove();
    }

    // corsImageBlob dedupe (20 same URL -> 1 fetch) + concurrency cap (20 distinct -> max 4 in flight)
    const origFetch = globalThis.fetch;
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:perf-${Math.random()}`);
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    let active = 0;
    let maxActive = 0;
    const fetchMock = vi.fn(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      await Promise.resolve();
      active -= 1;
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      await Promise.all(
        Array.from({ length: 20 }, () => fetchCorsImageBlob('https://i.verb.tw/same.jpg')),
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);

      fetchMock.mockClear();
      maxActive = 0;
      await Promise.all(
        Array.from({ length: 20 }, (_, i) => fetchCorsImageBlob(`https://i.verb.tw/d-${i}.jpg`)),
      );
      expect(fetchMock).toHaveBeenCalledTimes(20);
      expect(maxActive).toBeLessThanOrEqual(4);
    } finally {
      globalThis.fetch = origFetch;
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }

    // searchAllBoards ranking accuracy over 128 hotboards + full directory + 50 favorites
    const hotBoards = buildHotBoardsFixture(128);
    const favs = hotBoards.slice(0, 50).map((b) => b.name);
    expect(searchAllBoards('Gossiping', hotBoards, favs).hasExactMatch).toBe(true);
    expect(searchAllBoards('八卦', hotBoards, favs).matchedFavorites.length + searchAllBoards('八卦', hotBoards, favs).matchedSiteBoards.length).toBeGreaterThan(0);
    expect(searchAllBoards('zzzznotaboard', hotBoards, favs).matchedSiteBoards).toHaveLength(0);
  });
});

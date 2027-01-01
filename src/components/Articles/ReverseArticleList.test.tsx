// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOT_ARTICLES_BOARD,
  type ArticleSummary,
  type HotArticleItem,
  type HotArticlesMode,
} from '../../../shared/types';

const mocks = vi.hoisted(() => ({
  bbsSnapshot: {
    status: 'logged_in' as const,
    statusText: '已登入 PTT（myuser）',
    username: 'myuser' as string | null,
    effectiveUsername: 'myuser' as string | null,
    accountState: 'connected' as const,
    savedAccounts: ['myuser'],
    isAuthenticated: true,
    hasSavedCredentials: true,
    lastError: null as string | null,
  },
  usePullToRefreshCalls: [] as Array<{ enabled?: boolean }>,
  usePullUpToRefreshCalls: [] as Array<{ enabled?: boolean }>,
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
  hydrateHotThumbnails: vi.fn(() => () => {}),
}));

vi.mock('../../hooks/useMobileGestures', async () => {
  const actual = await vi.importActual<typeof import('../../hooks/useMobileGestures')>(
    '../../hooks/useMobileGestures',
  );
  return {
    ...actual,
    usePullToRefresh: (opts: Parameters<typeof actual.usePullToRefresh>[0]) => {
      mocks.usePullToRefreshCalls.push({ enabled: opts.enabled });
      return actual.usePullToRefresh(opts);
    },
    usePullUpToRefresh: (opts: Parameters<typeof actual.usePullUpToRefresh>[0]) => {
      mocks.usePullUpToRefreshCalls.push({ enabled: opts.enabled });
      return actual.usePullUpToRefresh(opts);
    },
  };
});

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

import { AppStoreProvider, useAppStore } from '../../store/useAppStore';
import { ArticleList } from './ArticleList';
import { SettingsPanel } from '../Settings/SettingsPanel';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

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

function seedPersistedState(partial: Record<string, unknown>) {
  window.localStorage.setItem('minptt_state_v1', JSON.stringify(partial));
}

function makeArticle(
  index: number,
  overrides: Partial<ArticleSummary> = {},
): ArticleSummary {
  const id = `M.1735000${String(index).padStart(3, '0')}.A.AAA`;
  return {
    id,
    board: 'Gossiping',
    title: `[問卦] 測試文章 #${index}`,
    category: '問卦',
    cleanTitle: `[問卦] 測試文章 #${index}`,
    isReply: false,
    author: `user${index}`,
    date: '12/27',
    pushRaw: '15',
    pushScore: 15,
    url: `https://www.ptt.cc/bbs/Gossiping/${id}.html`,
    aid: `#1Test${String(index).padStart(3, '0')}`,
    isPinned: false,
    isDeleted: false,
    ...overrides,
  };
}

function makeHotArticle(index: number, overrides: Partial<HotArticleItem> = {}): HotArticleItem {
  const id = `M.1735001${String(index).padStart(3, '0')}.A.HOT`;
  return {
    id,
    board: 'Gossiping',
    title: `[爆卦] 熱門文章 #${index}`,
    category: '爆卦',
    cleanTitle: `[爆卦] 熱門文章 #${index}`,
    isReply: false,
    author: `hotuser${index}`,
    date: '12/27',
    pushRaw: '爆',
    pushScore: 100,
    url: `https://www.ptt.cc/bbs/Gossiping/${id}.html`,
    aid: `#1Hot${String(index).padStart(3, '0')}`,
    isPinned: false,
    isDeleted: false,
    hotScore: 300 - index * 20,
    ageHours: 1,
    createdAt: Math.floor(Date.now() / 1000) - 3600,
    ...overrides,
  };
}

function makeDefaultBoardProps(
  overrides: Partial<React.ComponentProps<typeof ArticleList>> = {},
): React.ComponentProps<typeof ArticleList> {
  // PTT board API returns newest-first: [newest (#3), middle (#2), oldest (#1)]
  return {
    board: 'Gossiping',
    boardTitle: '綜合 ◎ 八卦板',
    articles: [
      makeArticle(3, { title: '[問卦] 最新文章 #3' }),
      makeArticle(2, { title: '[問卦] 中間文章 #2' }),
      makeArticle(1, { title: '[問卦] 最舊文章 #1' }),
    ],
    pinnedArticles: [
      makeArticle(99, {
        id: 'M.1730000001.A.PIN',
        title: '[公告] 八卦板板規',
        category: '公告',
        isPinned: true,
      }),
    ],
    selectedArticleKey: null,
    loading: false,
    loadingMore: false,
    error: null,
    requiresOver18: false,
    activeQuery: '',
    hasMore: true,
    isHotFeed: false,
    isVisible: true,
    onSelectArticle: vi.fn(),
    onRefresh: vi.fn(),
    onLoadMore: vi.fn(),
    onSearch: vi.fn(),
    onConfirmOver18: vi.fn(),
    ...overrides,
  };
}

function renderWithStore(ui: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(<AppStoreProvider>{ui}</AppStoreProvider>);
  });
  return {
    container,
    rerender(nextUi: React.ReactElement) {
      act(() => {
        root.render(<AppStoreProvider>{nextUi}</AppStoreProvider>);
      });
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function setScrollMetrics(
  el: HTMLElement,
  {
    scrollHeight,
    scrollTop,
    clientHeight,
  }: { scrollHeight: number; scrollTop?: number; clientHeight?: number },
) {
  Object.defineProperty(el, 'scrollHeight', {
    value: scrollHeight,
    configurable: true,
  });
  if (clientHeight !== undefined) {
    Object.defineProperty(el, 'clientHeight', {
      value: clientHeight,
      configurable: true,
    });
  }
  if (scrollTop !== undefined) {
    el.scrollTop = scrollTop;
  }
}

function makeTouchEvent(
  type: string,
  x: number,
  y: number,
  opts: {
    touches?: Array<{ clientX: number; clientY: number }>;
    cancelable?: boolean;
  } = {},
): Event {
  const evt = new Event(type, { bubbles: true, cancelable: opts.cancelable ?? true });
  const touchList = opts.touches ?? (type === 'touchend' ? [] : [{ clientX: x, clientY: y }]);
  Object.defineProperty(evt, 'touches', { value: touchList });
  Object.defineProperty(evt, 'changedTouches', { value: [{ clientX: x, clientY: y }] });
  return evt;
}

describe('Reverse Article List (classic PTT bottom-newest order)', () => {
  beforeEach(() => {
    const memStorage = createMemoryStorage();
    Object.defineProperty(window, 'localStorage', {
      value: memStorage,
      configurable: true,
      writable: true,
    });
    vi.clearAllMocks();
    mocks.usePullToRefreshCalls.length = 0;
    mocks.usePullUpToRefreshCalls.length = 0;
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('defaults reverseArticleList to false (including legacy localStorage), rendering newest first, pinned at top, and 載入更舊文章 at bottom', () => {
    seedPersistedState({
      settings: {
        theme: 'dark',
        fontSize: 'md',
        autoLoadImages: true,
        over18Confirmed: true,
        pwaBannerDismissed: false,
        appendPostSignature: true,
        hotFeedLayout: 'by-board',
      },
    });

    let observedReverse: boolean | undefined;
    function Inspector() {
      const { settings } = useAppStore();
      observedReverse = settings.reverseArticleList;
      return null;
    }

    const view = renderWithStore(
      <>
        <Inspector />
        <ArticleList {...makeDefaultBoardProps()} />
      </>,
    );

    expect(observedReverse).toBe(false);

    const itemsWrap = view.container.querySelector('[data-testid="article-list-items"]')!;
    const rowButtons = Array.from(itemsWrap.querySelectorAll('button'));
    expect(rowButtons.map((b) => b.textContent)).toEqual([
      expect.stringContaining('最新文章 #3'),
      expect.stringContaining('中間文章 #2'),
      expect.stringContaining('最舊文章 #1'),
    ]);

    const pinned = view.container.querySelector('[data-testid="pinned-articles-section"]')!;
    const loadMore = view.container.querySelector('[data-testid="article-list-load-more"]')!;
    expect(pinned.textContent).toContain('置底公告（1）');
    expect(loadMore.textContent).toContain('載入更舊文章');

    // DOM order: pinned BEFORE articles, loadMore AFTER articles
    expect(pinned.compareDocumentPosition(itemsWrap) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(itemsWrap.compareDocumentPosition(loadMore) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Pull-to-refresh remains enabled in normal mode, while bottom pull-up refresh is disabled & not rendered
    expect(mocks.usePullToRefreshCalls.at(-1)?.enabled).toBe(true);
    expect(mocks.usePullUpToRefreshCalls.at(-1)?.enabled).toBe(false);
    expect(view.container.querySelector('[data-testid="reversed-pullup-footer"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="reversed-pullup-indicator"]')).toBeNull();

    view.unmount();
  });

  it('reverses regular board order when reverseArticleList is true: oldest first, newest at bottom, 置底公告 at bottom, zero permanent bottom refresh button and zero chunky top load-more button when idle', () => {
    seedPersistedState({
      settings: {
        theme: 'dark',
        fontSize: 'md',
        autoLoadImages: true,
        reverseArticleList: true,
        over18Confirmed: true,
        pwaBannerDismissed: false,
        appendPostSignature: true,
        hotFeedLayout: 'by-board',
      },
    });

    const onLoadMore = vi.fn();
    const onRefresh = vi.fn();
    // 14 articles so initial viewport is already full (no auto-fill triggered)
    const fullPageArticles = Array.from({ length: 14 }, (_, idx) => {
      const num = 14 - idx;
      return makeArticle(num, { title: `[問卦] 測試文章 #${num}` });
    });

    // Simulate initial loading=true, articles=[] so we can attach realistic scrollHeight before articles arrive
    const view = renderWithStore(
      <ArticleList
        {...makeDefaultBoardProps({
          articles: [],
          loading: true,
          onLoadMore,
          onRefresh,
        })}
      />,
    );

    const scrollEl = view.container.querySelector(
      '[data-testid="article-list-scroll"]',
    ) as HTMLDivElement;
    expect(scrollEl).toBeTruthy();
    setScrollMetrics(scrollEl, { scrollHeight: 1600, clientHeight: 600, scrollTop: 0 });

    // Articles finish loading
    view.rerender(
      <ArticleList
        {...makeDefaultBoardProps({
          articles: fullPageArticles,
          loading: false,
          onLoadMore,
          onRefresh,
        })}
      />,
    );

    // 1. Auto-scrolled directly to bottom on initial board entry without spurious auto-fill
    expect(scrollEl.scrollTop).toBe(1600);
    expect(onLoadMore).toHaveBeenCalledTimes(0);

    // 2. Oldest renders first, newest renders at bottom, with contentVisibility disabled to avoid scrollHeight drift
    const itemsWrap = view.container.querySelector('[data-testid="article-list-items"]')!;
    const rowButtons = Array.from(itemsWrap.querySelectorAll('button'));
    expect(rowButtons[0].textContent).toContain('測試文章 #1');
    expect(rowButtons[rowButtons.length - 1].textContent).toContain('測試文章 #14');
    for (const btn of rowButtons) {
      expect((btn as HTMLElement).style.contentVisibility).toBe('');
    }

    // 3. DOM order: lightweight top sentinel BEFORE articles, 置底公告 AFTER articles, ZERO chunky buttons when idle
    const loadMore = view.container.querySelector('[data-testid="article-list-load-more"]')!;
    const pinned = view.container.querySelector('[data-testid="pinned-articles-section"]')!;
    expect(loadMore).toBeTruthy();
    expect(loadMore.querySelector('button')).toBeNull();
    expect(loadMore.textContent).toBe('');
    expect(pinned.textContent).toContain('置底公告（1）');

    // ZERO permanent bottom refresh card/button when idle
    expect(view.container.querySelector('[data-testid="reversed-pullup-footer"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="reversed-pullup-indicator"]')).toBeNull();
    expect(view.container.textContent).not.toContain('上拉或點擊');
    expect(view.container.textContent).not.toContain('載入更舊文章');

    expect(loadMore.compareDocumentPosition(itemsWrap) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(itemsWrap.compareDocumentPosition(pinned) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 4. While loadingMore=true, top sentinel shows minimal spinner + 載入更舊文章中… (still zero button)
    view.rerender(
      <ArticleList
        {...makeDefaultBoardProps({
          articles: fullPageArticles,
          loading: false,
          loadingMore: true,
          onLoadMore,
          onRefresh,
        })}
      />,
    );
    const loadingSentinel = view.container.querySelector('[data-testid="article-list-load-more"]')!;
    expect(loadingSentinel.querySelector('button')).toBeNull();
    expect(loadingSentinel.querySelector('.animate-spin')).toBeTruthy();
    expect(loadingSentinel.textContent).toContain('載入更舊文章中…');

    // 5. Top pull-to-refresh is strictly disabled, bottom pull-up is enabled, no 下拉 hint appears, and header refresh button is visible on mobile
    expect(mocks.usePullToRefreshCalls.at(-1)?.enabled).toBe(false);
    expect(mocks.usePullUpToRefreshCalls.at(-1)?.enabled).toBe(true);
    expect(view.container.textContent).not.toContain('下拉');
    const refreshBtn = view.container.querySelector('button[aria-label="重新整理文章列表"]')!;
    expect(refreshBtn.className).toContain('flex');
    expect(refreshBtn.className).not.toContain('hidden');

    view.unmount();
  });

  it('auto-fills short initial reversed pages (e.g. 2 articles where scrollHeight <= clientHeight), stays anchored at bottom, and bounds auto-fill cleanly at 3 attempts', () => {
    seedPersistedState({
      settings: {
        theme: 'dark',
        fontSize: 'md',
        autoLoadImages: true,
        reverseArticleList: true,
        over18Confirmed: true,
      },
    });

    const onLoadMore = vi.fn();
    const initial2 = [
      makeArticle(20, { title: '[問卦] 剛翻頁最新文章 #20' }),
      makeArticle(19, { title: '[問卦] 剛翻頁次新文章 #19' }),
    ];

    // Mount with loading=true so we can configure realistic short scrollHeight <= clientHeight before page 1 renders
    const view = renderWithStore(
      <ArticleList
        {...makeDefaultBoardProps({
          articles: [],
          loading: true,
          hasMore: true,
          onLoadMore,
        })}
      />,
    );
    const scrollEl = view.container.querySelector(
      '[data-testid="article-list-scroll"]',
    ) as HTMLDivElement;
    setScrollMetrics(scrollEl, { scrollHeight: 180, clientHeight: 640, scrollTop: 0 });

    // Page 1 arrives with only 2 articles (scrollHeight <= clientHeight) -> auto-fill #1 fires immediately!
    view.rerender(
      <ArticleList
        {...makeDefaultBoardProps({
          articles: initial2,
          loading: false,
          hasMore: true,
          onLoadMore,
        })}
      />,
    );
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    // Page 2 arrives (still short: 4 articles total, scrollHeight 320 <= 640 + 160) -> stays anchored at bottom & auto-fill #2 fires
    const page2 = [
      ...initial2,
      makeArticle(18, { title: '[問卦] 舊文章 #18' }),
      makeArticle(17, { title: '[問卦] 舊文章 #17' }),
    ];
    setScrollMetrics(scrollEl, { scrollHeight: 320, clientHeight: 640 });
    view.rerender(
      <ArticleList
        {...makeDefaultBoardProps({
          articles: page2,
          loading: false,
          loadingMore: false,
          hasMore: true,
          onLoadMore,
        })}
      />,
    );
    expect(scrollEl.scrollTop).toBe(320);
    expect(onLoadMore).toHaveBeenCalledTimes(2);

    // Page 3 arrives (still short: 6 articles total, scrollHeight 460) -> stays anchored at bottom & auto-fill #3 fires
    const page3 = [
      ...page2,
      makeArticle(16, { title: '[問卦] 舊文章 #16' }),
      makeArticle(15, { title: '[問卦] 舊文章 #15' }),
    ];
    setScrollMetrics(scrollEl, { scrollHeight: 460, clientHeight: 640 });
    view.rerender(
      <ArticleList
        {...makeDefaultBoardProps({
          articles: page3,
          loading: false,
          loadingMore: false,
          hasMore: true,
          onLoadMore,
        })}
      />,
    );
    expect(scrollEl.scrollTop).toBe(460);
    expect(onLoadMore).toHaveBeenCalledTimes(3);

    // Page 4 arrives (still short: 8 articles total, scrollHeight 600) -> anchored at bottom, capped at 3 (NO infinite loop!)
    const page4 = [
      ...page3,
      makeArticle(14, { title: '[問卦] 舊文章 #14' }),
      makeArticle(13, { title: '[問卦] 舊文章 #13' }),
    ];
    setScrollMetrics(scrollEl, { scrollHeight: 600, clientHeight: 640 });
    view.rerender(
      <ArticleList
        {...makeDefaultBoardProps({
          articles: page4,
          loading: false,
          loadingMore: false,
          hasMore: true,
          onLoadMore,
        })}
      />,
    );
    expect(scrollEl.scrollTop).toBe(600);
    expect(onLoadMore).toHaveBeenCalledTimes(3);

    view.unmount();
  });

  it('auto-triggers onLoadMore seamlessly on scroll-up (scrollTop <= 240) and top IntersectionObserver, preserving scroll position on prepend without jump', () => {
    seedPersistedState({
      settings: {
        theme: 'dark',
        fontSize: 'md',
        autoLoadImages: true,
        reverseArticleList: true,
        over18Confirmed: true,
      },
    });

    const originalIO = globalThis.IntersectionObserver;
    let observerCallback: IntersectionObserverCallback | null = null;
    let observedTarget: Element | null = null;
    let observerInit: IntersectionObserverInit | undefined;
    class MockIntersectionObserver implements IntersectionObserver {
      readonly root: Element | Document | null = null;
      readonly rootMargin: string = '';
      readonly thresholds: ReadonlyArray<number> = [];
      constructor(cb: IntersectionObserverCallback, init?: IntersectionObserverInit) {
        observerCallback = cb;
        observerInit = init;
      }
      observe(target: Element) {
        observedTarget = target;
      }
      unobserve() {}
      disconnect() {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      value: MockIntersectionObserver,
      configurable: true,
      writable: true,
    });

    try {
      const onLoadMore = vi.fn();
      const fullPageArticles = Array.from({ length: 14 }, (_, idx) => {
        const num = 14 - idx;
        return makeArticle(num, { title: `[問卦] 文章 #${num}` });
      });
      const initialProps = makeDefaultBoardProps({
        articles: fullPageArticles,
        onLoadMore,
      });

      const view = renderWithStore(<ArticleList {...initialProps} />);
      const scrollEl = view.container.querySelector(
        '[data-testid="article-list-scroll"]',
      ) as HTMLDivElement;

      // Top sentinel is observed with root: feedScrollEl and top rootMargin 220px
      const topSentinel = view.container.querySelector('[data-testid="article-list-load-more"]');
      expect(observedTarget).toBe(topSentinel);
      expect(observerInit?.root).toBe(scrollEl);
      expect(observerInit?.rootMargin).toBe('220px 0px 0px 0px');
      expect(onLoadMore).toHaveBeenCalledTimes(0);

      // Scrolling up near top (scrollTop = 200 <= 240) triggers onLoadMore even on compact overflow heights
      setScrollMetrics(scrollEl, { scrollHeight: 1200, clientHeight: 600, scrollTop: 200 });
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      expect(onLoadMore).toHaveBeenCalledTimes(1);

      // Older articles arrive (appended to newest-first `articles` array -> prepended at TOP in reversed UI)
      // Simulate DOM growing by +800px from prepended older articles
      const expandedArticles = [
        ...fullPageArticles,
        makeArticle(0, { id: 'M.1734999999.A.OLD', title: '[問卦] 更舊文章 #0' }),
        makeArticle(-1, { id: 'M.1734999998.A.OLD', title: '[問卦] 最早文章 #-1' }),
      ];
      setScrollMetrics(scrollEl, { scrollHeight: 2000, clientHeight: 600 });
      view.rerender(
        <ArticleList
          {...makeDefaultBoardProps({
            articles: expandedArticles,
            onLoadMore,
          })}
        />,
      );

      // scrollTop shifted by exactly +(2000 - 1200) = +800 -> 200 + 800 = 1000 (zero jump!)
      expect(scrollEl.scrollTop).toBe(1000);

      // Verify new oldest article is at top and newest remains at bottom
      const itemsWrap = view.container.querySelector('[data-testid="article-list-items"]')!;
      const rowTexts = Array.from(itemsWrap.querySelectorAll('button')).map((b) => b.textContent);
      expect(rowTexts[0]).toContain('最早文章 #-1');
      expect(rowTexts[rowTexts.length - 1]).toContain('文章 #14');

      // IntersectionObserver entering top sentinel also seamlessly triggers next older page
      act(() => {
        observerCallback?.(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      });
      expect(onLoadMore).toHaveBeenCalledTimes(2);

      // scrollToTopSignal scrolls to the newest end (bottom = scrollHeight) in reversed mode
      const scrollToSpy = vi.fn();
      scrollEl.scrollTo = scrollToSpy;
      view.rerender(
        <ArticleList
          {...makeDefaultBoardProps({
            articles: expandedArticles,
            scrollToTopSignal: 1,
            onLoadMore,
          })}
        />,
      );
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 2000, behavior: 'smooth' });

      view.unmount();
    } finally {
      Object.defineProperty(globalThis, 'IntersectionObserver', {
        value: originalIO,
        configurable: true,
        writable: true,
      });
    }
  });

  it('never reverses Hot Feed even when reverseArticleList is true', () => {
    seedPersistedState({
      favorites: ['Gossiping'],
      settings: {
        theme: 'dark',
        fontSize: 'md',
        autoLoadImages: true,
        reverseArticleList: true,
        over18Confirmed: true,
        hotFeedLayout: 'mixed',
      },
    });

    const hotArticles = [
      makeHotArticle(1, { title: '[爆卦] 第一名熱門' }),
      makeHotArticle(2, { title: '[爆卦] 第二名熱門' }),
      makeHotArticle(3, { title: '[爆卦] 第三名熱門' }),
    ];

    const view = renderWithStore(
      <ArticleList
        {...makeDefaultBoardProps({
          board: HOT_ARTICLES_BOARD,
          isHotFeed: true,
          hotMode: 'all' as HotArticlesMode,
          articles: hotArticles,
          pinnedArticles: [],
          hasMore: false,
        })}
      />,
    );

    const itemsWrap = view.container.querySelector('[data-testid="article-list-items"]')!;
    const rowButtons = Array.from(itemsWrap.querySelectorAll('button'));
    expect(rowButtons.map((b) => b.textContent)).toEqual([
      expect.stringContaining('第一名熱門'),
      expect.stringContaining('第二名熱門'),
      expect.stringContaining('第三名熱門'),
    ]);
    expect(view.container.querySelector('[data-testid="reversed-pullup-footer"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="reversed-pullup-indicator"]')).toBeNull();
    expect(mocks.usePullToRefreshCalls.at(-1)?.enabled).toBe(true);
    expect(mocks.usePullUpToRefreshCalls.at(-1)?.enabled).toBe(false);

    view.unmount();
  });

  it('supports directional pull gestures in both modes: normal mode uses top pull-down only; reversed mode uses bottom pull-up only (even with hasMore: false) and stays anchored at bottom after refresh', () => {
    vi.useFakeTimers();

    // --- Part A: Normal mode (reverseArticleList: false) ---
    seedPersistedState({
      settings: {
        theme: 'dark',
        fontSize: 'md',
        autoLoadImages: true,
        reverseArticleList: false,
        over18Confirmed: true,
      },
    });

    const onRefreshNormal = vi.fn();
    const normalProps = makeDefaultBoardProps({
      hasMore: false,
      onRefresh: onRefreshNormal,
    });
    const normalView = renderWithStore(<ArticleList {...normalProps} />);
    const normalScroll = normalView.container.querySelector(
      '[data-testid="article-list-scroll"]',
    ) as HTMLDivElement;
    expect(normalView.container.querySelector('[data-testid="reversed-pullup-footer"]')).toBeNull();
    expect(
      normalView.container.querySelector('[data-testid="reversed-pullup-indicator"]'),
    ).toBeNull();
    expect(mocks.usePullToRefreshCalls.at(-1)?.enabled).toBe(true);
    expect(mocks.usePullUpToRefreshCalls.at(-1)?.enabled).toBe(false);

    // Bottom pull-up in normal mode MUST NOT trigger onRefresh
    setScrollMetrics(normalScroll, { scrollHeight: 1200, clientHeight: 600, scrollTop: 600 });
    act(() => {
      normalScroll.dispatchEvent(makeTouchEvent('touchstart', 180, 500));
      normalScroll.dispatchEvent(makeTouchEvent('touchmove', 180, 320));
      normalScroll.dispatchEvent(makeTouchEvent('touchend', 180, 320));
    });
    expect(onRefreshNormal).toHaveBeenCalledTimes(0);

    // Top pull-down in normal mode transitions 下拉更新 -> 放開立即更新 -> triggers onRefresh -> 更新中…
    setScrollMetrics(normalScroll, { scrollHeight: 1200, clientHeight: 600, scrollTop: 0 });
    act(() => {
      normalScroll.dispatchEvent(makeTouchEvent('touchstart', 180, 120));
      normalScroll.dispatchEvent(makeTouchEvent('touchmove', 180, 180)); // dy = +60 -> pulling
    });
    expect(normalView.container.textContent).toContain('下拉更新');

    act(() => {
      normalScroll.dispatchEvent(makeTouchEvent('touchmove', 180, 280)); // dy = +160 -> ready
    });
    expect(normalView.container.textContent).toContain('放開立即更新');

    act(() => {
      normalScroll.dispatchEvent(makeTouchEvent('touchend', 180, 280));
    });
    expect(onRefreshNormal).toHaveBeenCalledTimes(1);

    normalView.rerender(<ArticleList {...normalProps} loading={true} />);
    expect(normalView.container.textContent).toContain('更新中…');
    normalView.unmount();

    // --- Part B: Reversed mode (reverseArticleList: true, hasMore: false) ---
    mocks.usePullToRefreshCalls.length = 0;
    mocks.usePullUpToRefreshCalls.length = 0;
    seedPersistedState({
      settings: {
        theme: 'dark',
        fontSize: 'md',
        autoLoadImages: true,
        reverseArticleList: true,
        over18Confirmed: true,
      },
    });

    const onRefreshReversed = vi.fn();
    const reversedProps = makeDefaultBoardProps({
      hasMore: false,
      onRefresh: onRefreshReversed,
    });
    const revView = renderWithStore(<ArticleList {...reversedProps} />);
    const revScroll = revView.container.querySelector(
      '[data-testid="article-list-scroll"]',
    ) as HTMLDivElement;
    const pullUpWrapper = revView.container.querySelector('[data-pullup-offset]') as HTMLDivElement;

    // Idle reversed mode: ZERO permanent bottom refresh button and ZERO visible pull-up indicator
    expect(revView.container.querySelector('[data-testid="reversed-pullup-footer"]')).toBeNull();
    expect(revView.container.querySelector('[data-testid="reversed-pullup-indicator"]')).toBeNull();
    expect(revView.container.textContent).not.toContain('上拉或點擊');
    expect(mocks.usePullToRefreshCalls.at(-1)?.enabled).toBe(false);
    expect(mocks.usePullUpToRefreshCalls.at(-1)?.enabled).toBe(true);

    // 1. Top pull-down at scrollTop = 0 MUST NOT trigger onRefresh even when hasMore === false!
    setScrollMetrics(revScroll, { scrollHeight: 1600, clientHeight: 600, scrollTop: 0 });
    act(() => {
      revScroll.dispatchEvent(makeTouchEvent('touchstart', 180, 120));
      revScroll.dispatchEvent(makeTouchEvent('touchmove', 180, 300));
      revScroll.dispatchEvent(makeTouchEvent('touchend', 180, 300));
    });
    expect(onRefreshReversed).toHaveBeenCalledTimes(0);
    expect(revView.container.textContent).not.toContain('下拉');
    expect(revView.container.querySelector('[data-testid="reversed-pullup-indicator"]')).toBeNull();

    // 2. Bottom pull-up gesture at bottom transitions idle (hidden) -> pulling -> ready -> triggers onRefresh
    setScrollMetrics(revScroll, { scrollHeight: 1600, clientHeight: 600, scrollTop: 1000 });
    act(() => {
      revScroll.dispatchEvent(makeTouchEvent('touchstart', 180, 520));
      revScroll.dispatchEvent(makeTouchEvent('touchmove', 180, 460)); // dy = -60 -> pulling
    });
    const indicatorPulling = revView.container.querySelector(
      '[data-testid="reversed-pullup-indicator"]',
    ) as HTMLDivElement;
    expect(indicatorPulling).toBeTruthy();
    expect(indicatorPulling.getAttribute('data-pull-state')).toBe('pulling');
    expect(indicatorPulling.textContent).toContain('繼續上拉更新文章');
    expect(Number(pullUpWrapper.getAttribute('data-pullup-offset'))).toBeGreaterThan(0);
    expect(pullUpWrapper.style.transform).toMatch(/^translate3d\(0, -\d+px, 0\)$/);

    act(() => {
      revScroll.dispatchEvent(makeTouchEvent('touchmove', 180, 360)); // dy = -160 -> ready
    });
    const indicatorReady = revView.container.querySelector(
      '[data-testid="reversed-pullup-indicator"]',
    ) as HTMLDivElement;
    expect(indicatorReady).toBeTruthy();
    expect(indicatorReady.getAttribute('data-pull-state')).toBe('ready');
    expect(indicatorReady.textContent).toContain('放開載入最新文章');

    act(() => {
      revScroll.dispatchEvent(makeTouchEvent('touchend', 180, 360));
    });
    expect(onRefreshReversed).toHaveBeenCalledTimes(1);

    // 3. Loading state renders compact refreshing indicator with spinner + 正在更新最新文章…
    revView.rerender(<ArticleList {...reversedProps} loading={true} />);
    const indicatorRefreshing = revView.container.querySelector(
      '[data-testid="reversed-pullup-indicator"]',
    ) as HTMLDivElement;
    expect(indicatorRefreshing).toBeTruthy();
    expect(indicatorRefreshing.getAttribute('data-pull-state')).toBe('refreshing');
    expect(indicatorRefreshing.textContent).toContain('正在更新最新文章…');
    expect(indicatorRefreshing.querySelector('.animate-spin')).toBeTruthy();

    // 4. Fresh articles arrive at bottom (scrollHeight grows 1600 -> 2100) -> stays anchored cleanly at bottom!
    setScrollMetrics(revScroll, { scrollHeight: 2100, clientHeight: 600 });
    revView.rerender(
      <ArticleList
        {...reversedProps}
        loading={false}
        articles={[
          makeArticle(5, { title: '[問卦] 全新文章 #5' }),
          makeArticle(4, { title: '[問卦] 全新文章 #4' }),
          ...reversedProps.articles,
        ]}
      />,
    );
    expect(revScroll.scrollTop).toBe(2100);

    // After settle timer, indicator collapses cleanly back to 0px / hidden when idle
    act(() => {
      vi.advanceTimersByTime(150);
    });
    expect(revView.container.querySelector('[data-testid="reversed-pullup-indicator"]')).toBeNull();
    expect(revView.container.textContent).not.toContain('繼續上拉');
    expect(revView.container.textContent).not.toContain('正在更新最新文章');

    revView.unmount();
  });

  it('SettingsPanel displays updated font-size hint and toggles + persists reverseArticleList in localStorage', () => {
    vi.useFakeTimers();

    const view = renderWithStore(<SettingsPanel />);

    // Font size section clarifies it applies to 看板列表、文章列表與內文
    expect(view.container.textContent).toContain('看板列表、文章列表與內文');

    // Toggle label & subtitle match requirements
    expect(view.container.textContent).toContain('文章列表反轉（新文章在下方）');
    expect(view.container.textContent).toContain(
      '經典 PTT 方向：最新文章顯示於列表底部，置底公告排在最下方',
    );

    const toggle = view.container.querySelector(
      '[data-testid="settings-reverse-article-list"]',
    ) as HTMLButtonElement;
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute('aria-checked')).toBe('false');

    // Turn ON
    act(() => {
      toggle.click();
    });
    expect(toggle.getAttribute('aria-checked')).toBe('true');

    // Wait for debounced localStorage persistence (300ms)
    act(() => {
      vi.advanceTimersByTime(350);
    });

    const persistedRaw = window.localStorage.getItem('minptt_state_v1');
    expect(persistedRaw).toBeTruthy();
    const persisted = JSON.parse(persistedRaw!) as {
      settings?: { reverseArticleList?: boolean };
    };
    expect(persisted.settings?.reverseArticleList).toBe(true);

    view.unmount();

    // Re-mount fresh AppStoreProvider and verify persisted value hydrates cleanly
    const view2 = renderWithStore(<SettingsPanel />);
    const toggle2 = view2.container.querySelector(
      '[data-testid="settings-reverse-article-list"]',
    ) as HTMLButtonElement;
    expect(toggle2.getAttribute('aria-checked')).toBe('true');
    view2.unmount();
  });

  it('resets scrollTop to 0 when toggling reverseArticleList from true to false, does not clobber live scroll in normal mode, and preserves saved scrollTop when prepend completes while hidden', () => {
    seedPersistedState({
      settings: {
        theme: 'dark',
        fontSize: 'md',
        autoLoadImages: true,
        reverseArticleList: true,
        over18Confirmed: true,
      },
    });

    let toggleReverseFn: ((next: boolean) => void) | null = null;
    function Harness(props: React.ComponentProps<typeof ArticleList>) {
      const { updateSettings } = useAppStore();
      toggleReverseFn = (next: boolean) => updateSettings({ reverseArticleList: next });
      return <ArticleList {...props} />;
    }

    const baseProps = makeDefaultBoardProps({ articles: [], loading: true });
    const view = renderWithStore(<Harness {...baseProps} />);
    const scrollEl = view.container.querySelector(
      '[data-testid="article-list-scroll"]',
    ) as HTMLDivElement;

    // 1. Enter board in reversed mode -> auto-scrolls to bottom (1600)
    setScrollMetrics(scrollEl, { scrollHeight: 1600, scrollTop: 0 });
    const loadedProps = makeDefaultBoardProps({ loading: false });
    view.rerender(<Harness {...loadedProps} />);
    expect(scrollEl.scrollTop).toBe(1600);

    // 2. Toggle reverseArticleList true -> false: must reset scrollTop to 0 (not stay stranded at 1600)
    act(() => {
      toggleReverseFn?.(false);
    });
    expect(scrollEl.scrollTop).toBe(0);

    // 3. In normal mode, user scrolls to 220 (without updating saved via scroll event, e.g. smooth scroll)
    // and loadingMore flips: normal-mode layout effect must NOT overwrite live scrollTop back to 0
    scrollEl.scrollTop = 220;
    view.rerender(<Harness {...loadedProps} loadingMore={true} />);
    expect(scrollEl.scrollTop).toBe(220);

    // 4. Toggle back to reversed mode, scroll to 110, hide (navigate to Reader where display:none resets scrollTop to 0),
    // prepend older articles while hidden, then return -> restores 110 + delta (600) = 710
    act(() => {
      toggleReverseFn?.(true);
    });
    expect(scrollEl.scrollTop).toBe(1600);

    setScrollMetrics(scrollEl, { scrollHeight: 1600, scrollTop: 110 });
    act(() => {
      scrollEl.dispatchEvent(new Event('scroll'));
    });

    // Hide ArticleList (mobile Reader open) and simulate browser resetting hidden container scrollTop to 0
    view.rerender(<Harness {...loadedProps} isVisible={false} />);
    scrollEl.scrollTop = 0;

    // Older articles arrive while hidden (scrollHeight grows 1600 -> 2200, delta = +600)
    setScrollMetrics(scrollEl, { scrollHeight: 2200 });
    view.rerender(
      <Harness
        {...loadedProps}
        isVisible={true}
        articles={[
          ...loadedProps.articles,
          makeArticle(0, { id: 'M.1734999990.A.HID', title: '[問卦] 隱藏時載入的舊文' }),
        ]}
      />,
    );
    expect(scrollEl.scrollTop).toBe(710);

    view.unmount();
  });

  it('recovers from a silently dropped async onLoadMore without wedging reversed auto-load, and throttles rapid scroll retries', async () => {
    vi.useFakeTimers();
    seedPersistedState({
      settings: {
        theme: 'dark',
        fontSize: 'md',
        autoLoadImages: true,
        reverseArticleList: true,
        over18Confirmed: true,
      },
    });

    let resolveFirst: (() => void) | null = null;
    const onLoadMore = vi.fn(() => {
      if (onLoadMore.mock.calls.length === 1) {
        return new Promise<void>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve();
    });

    // 14 articles: filled viewport, no initial auto-fill
    const fullPage = Array.from({ length: 14 }, (_, idx) => makeArticle(14 - idx));
    const view = renderWithStore(
      <ArticleList {...makeDefaultBoardProps({ articles: [], loading: true, onLoadMore })} />,
    );
    const scrollEl = view.container.querySelector(
      '[data-testid="article-list-scroll"]',
    ) as HTMLDivElement;
    setScrollMetrics(scrollEl, { scrollHeight: 1600, clientHeight: 600, scrollTop: 0 });
    view.rerender(
      <ArticleList {...makeDefaultBoardProps({ articles: fullPage, loading: false, onLoadMore })} />,
    );
    expect(onLoadMore).toHaveBeenCalledTimes(0);

    // Scroll to top -> fires onLoadMore #1
    setScrollMetrics(scrollEl, { scrollHeight: 1600, clientHeight: 600, scrollTop: 0 });
    act(() => {
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    // Duplicate scroll while in-flight stays deduped
    act(() => {
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    // Parent drops/aborts request without ever flipping loadingMore to true
    await act(async () => {
      resolveFirst?.();
      await Promise.resolve();
      await Promise.resolve();
    });

    // 1-tap fallback button appears instead of a permanently blank stuck sentinel
    const manualBtn = view.container.querySelector(
      '[data-testid="article-list-load-more-manual"]',
    ) as HTMLButtonElement | null;
    expect(manualBtn).toBeTruthy();

    // Immediate scroll within 300ms throttle does not spam onLoadMore
    act(() => {
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    // After 300ms throttle, scrolling near top retries cleanly without switching category pills
    act(() => {
      vi.advanceTimersByTime(310);
      scrollEl.scrollTop = 10;
      scrollEl.dispatchEvent(new Event('scroll'));
    });
    expect(onLoadMore).toHaveBeenCalledTimes(2);

    // Once parent enters loadingMore=true, fallback button clears and spinner renders
    view.rerender(
      <ArticleList
        {...makeDefaultBoardProps({
          articles: fullPage,
          loading: false,
          loadingMore: true,
          onLoadMore,
        })}
      />,
    );
    expect(view.container.querySelector('[data-testid="article-list-load-more-manual"]')).toBeNull();
    expect(view.container.textContent).toContain('載入更舊文章中…');

    view.unmount();
  });

  it('allows filtered reversed auto-fill to advance when newly fetched older articles do not match the active category', () => {
    seedPersistedState({
      settings: {
        theme: 'dark',
        fontSize: 'md',
        autoLoadImages: true,
        reverseArticleList: true,
        over18Confirmed: true,
      },
    });

    const onLoadMore = vi.fn();
    const page1 = Array.from({ length: 14 }, (_, idx) =>
      makeArticle(20 - idx, {
        category: idx === 0 ? '爆卦' : '新聞',
        title: idx === 0 ? '[爆卦] 唯一爆卦' : `[新聞] 新聞 #${20 - idx}`,
      }),
    );

    const view = renderWithStore(
      <ArticleList {...makeDefaultBoardProps({ articles: [], loading: true, onLoadMore })} />,
    );
    const scrollEl = view.container.querySelector(
      '[data-testid="article-list-scroll"]',
    ) as HTMLDivElement;
    setScrollMetrics(scrollEl, { scrollHeight: 1600, clientHeight: 600, scrollTop: 0 });
    view.rerender(
      <ArticleList {...makeDefaultBoardProps({ articles: page1, loading: false, onLoadMore })} />,
    );
    expect(onLoadMore).toHaveBeenCalledTimes(0);

    // Filter to 爆卦 (only 1 visible article) -> auto-fill #1 fires
    const discussBtn = Array.from(view.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '爆卦',
    );
    expect(discussBtn).toBeTruthy();
    setScrollMetrics(scrollEl, { scrollHeight: 120, clientHeight: 600 });
    act(() => {
      discussBtn!.click();
    });
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    // Page 2 arrives with 0 討論 articles (articles.length grows 14 -> 16 while visibleArticles.length stays 1)
    const page2 = [
      ...page1,
      makeArticle(6, { category: '新聞', title: '[新聞] 舊新聞 #6' }),
      makeArticle(5, { category: '新聞', title: '[新聞] 舊新聞 #5' }),
    ];
    view.rerender(
      <ArticleList {...makeDefaultBoardProps({ articles: page2, loading: false, onLoadMore })} />,
    );
    // Must advance to auto-fill #2 instead of stalling because visibleArticles.length stayed 1
    expect(onLoadMore).toHaveBeenCalledTimes(2);

    view.unmount();
  });

  it('clears the 300ms dropped-promise cooldown on scope change, rolls back dropped auto-fill quota, and restores manual button if a manual tap is also dropped', async () => {
    vi.useFakeTimers();
    seedPersistedState({
      settings: {
        theme: 'dark',
        fontSize: 'md',
        autoLoadImages: true,
        reverseArticleList: true,
        over18Confirmed: true,
      },
    });

    try {
      let resolveDropped!: () => void;
      const onLoadMore = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveDropped = resolve;
          }),
      );
      const shortPage = [makeArticle(2, { title: '[討論] 短文 #2' })];
      const view = renderWithStore(
        <ArticleList {...makeDefaultBoardProps({ articles: [], loading: true, onLoadMore })} />,
      );
      const scrollEl = view.container.querySelector(
        '[data-testid="article-list-scroll"]',
      ) as HTMLDivElement;
      setScrollMetrics(scrollEl, { scrollHeight: 100, clientHeight: 640, scrollTop: 0 });
      view.rerender(
        <ArticleList {...makeDefaultBoardProps({ articles: shortPage, loading: false, onLoadMore })} />,
      );
      expect(onLoadMore).toHaveBeenCalledTimes(1);

      // Drop attempt #1 without flipping loadingMore=true -> manual fallback appears
      await act(async () => {
        resolveDropped();
        await Promise.resolve();
        await Promise.resolve();
      });
      const manualBtn = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="article-list-load-more-manual"]',
      );
      expect(manualBtn).toBeTruthy();

      // Clicking manual button immediately triggers attempt #2; if dropped again, button returns
      act(() => {
        manualBtn!.click();
      });
      expect(onLoadMore).toHaveBeenCalledTimes(2);
      await act(async () => {
        resolveDropped();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(
        view.container.querySelector('[data-testid="article-list-load-more-manual"]'),
      ).toBeTruthy();

      // Switching boards within the 300ms cooldown immediately clears cooldown and fires auto-fill
      view.rerender(
        <ArticleList
          {...makeDefaultBoardProps({
            board: 'Stock',
            articles: shortPage,
            loading: false,
            onLoadMore,
          })}
        />,
      );
      expect(onLoadMore).toHaveBeenCalledTimes(3);

      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('supports compact mobile bottom search dock and restores bottom-pinned scrollTop after keyboard clamp on reversed lists', async () => {
    const origMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    vi.useFakeTimers();
    seedPersistedState({
      settings: {
        theme: 'dark',
        fontSize: 'md',
        autoLoadImages: true,
        reverseArticleList: true,
        over18Confirmed: true,
      },
    });

    try {
      const onSearch = vi.fn();
      const rows = Array.from({ length: 16 }, (_, idx) =>
        makeArticle(16 - idx, { category: '問卦', title: `[問卦] 第 ${16 - idx} 篇` }),
      );
      const view = renderWithStore(
        <ArticleList {...makeDefaultBoardProps({ board: 'Gossiping', articles: rows, onSearch })} />,
      );
      const scrollEl = view.container.querySelector<HTMLDivElement>(
        '[data-testid="article-list-scroll"]',
      )!;
      let scrollHeight = 1600;
      let clientHeight = 700;
      let scrollTop = 900;
      Object.defineProperty(scrollEl, 'scrollHeight', { get: () => scrollHeight, configurable: true });
      Object.defineProperty(scrollEl, 'clientHeight', { get: () => clientHeight, configurable: true });
      Object.defineProperty(scrollEl, 'scrollTop', {
        get: () => scrollTop,
        set: (v: number) => {
          scrollTop = Math.max(0, Math.min(Math.max(0, scrollHeight - clientHeight), v));
        },
        configurable: true,
      });

      // Record resting bottom-pinned state (900 = 1600 - 700)
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      const dock = view.container.querySelector<HTMLElement>('[data-testid="board-category-dock"]')!;
      expect(dock.getAttribute('data-dock-hidden')).toBe('false');

      // 1. Open BoardSearchSheet -> keyboard opens -> mobile-bottom-nav hides -> clientHeight grows 700 -> 780
      //    and browser clamps scrollTop 900 -> 820 (emitting scroll).
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      const sheet = document.querySelector<HTMLElement>('[data-testid="board-search-sheet"]')!;
      expect(sheet).not.toBeNull();
      await act(async () => {
        document.documentElement.setAttribute('data-keyboard-open', 'true');
        clientHeight = 780;
        scrollTop = 820;
        scrollEl.dispatchEvent(new Event('scroll'));
        await Promise.resolve();
      });

      // Empty Enter inside sheet dismisses without wiping query
      const input = sheet.querySelector<HTMLInputElement>('input')!;
      act(() => {
        input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(document.querySelector('[data-testid="board-search-sheet"]')).toBeNull();
      expect(onSearch).not.toHaveBeenCalled();

      // 2. Keyboard closes -> mobile-bottom-nav returns (clientHeight 780 -> 700) -> scrollTop restores to 900!
      await act(async () => {
        document.documentElement.setAttribute('data-keyboard-open', 'false');
        clientHeight = 700;
        await Promise.resolve();
      });
      expect(scrollTop).toBe(900);
      expect(dock.getAttribute('data-dock-hidden')).toBe('true');

      // 2b. Genuine user scroll during the 220ms hold is NOT dropped or snapped back at 220ms
      scrollTop = 420;
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      act(() => vi.advanceTimersByTime(220));
      expect(scrollTop).toBe(420);
      // Scroll back to bottom for next sub-step
      scrollTop = 900;
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      expect(dock.getAttribute('data-dock-hidden')).toBe('false');

      // 3. Submitting a query in reversed mode calls onSearch, closes sheet, and clearing restores ''
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      const sheetInput2 = document.querySelector<HTMLInputElement>('[data-testid="board-search-sheet"] input')!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      act(() => {
        setter.call(sheetInput2, '測試');
        sheetInput2.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => {
        sheetInput2.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(onSearch).toHaveBeenLastCalledWith('測試');
      expect(document.querySelector('[data-testid="board-search-sheet"]')).toBeNull();

      view.rerender(
        <ArticleList
          {...makeDefaultBoardProps({
            board: 'Gossiping',
            articles: rows.slice(0, 3),
            activeQuery: '測試',
            onSearch,
          })}
        />,
      );
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-clear"]')!.click();
      });
      expect(onSearch).toHaveBeenLastCalledWith('');

      view.unmount();
    } finally {
      document.documentElement.removeAttribute('data-keyboard-open');
      vi.useRealTimers();
      window.matchMedia = origMatchMedia;
    }
  });
});

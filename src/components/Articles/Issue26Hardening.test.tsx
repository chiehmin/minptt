// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOT_ARTICLES_BOARD,
  type ArticleSummary,
  type HotArticleItem,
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
  lastHydrateOnBatch: null as ((updates: Record<string, string>) => void) | null,
  openExternalUrl: vi.fn<(url: string) => Promise<void>>(async () => {}),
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
    disconnect: vi.fn(),
    deleteArticle: vi.fn(async () => {}),
  },
}));

vi.mock('../../lib/hotThumbnailHydrator', () => ({
  getThumbCacheKey: (board: string, id: string) => `${board.toLowerCase()}:${id}`,
  hydrateHotThumbnails: vi.fn((opts: { onBatch: (u: Record<string, string>) => void }) => {
    mocks.lastHydrateOnBatch = opts.onBatch;
    return () => {};
  }),
}));

vi.mock('../../native/pttNative', async () => {
  const actual = await vi.importActual<typeof import('../../native/pttNative')>(
    '../../native/pttNative',
  );
  return {
    ...actual,
    isNativeApp: () => false,
    shareArticleNative: vi.fn(async () => 'copied' as const),
    openExternalUrl: mocks.openExternalUrl,
  };
});

import { getBoardCategorySeed } from '../../data/pttBoardCategorySeeds';
import { AppStoreProvider } from '../../store/useAppStore';
import { ArticleList } from './ArticleList';
import { ErrorBoundary } from '../Layout/ErrorBoundary';
import { UpdateBanner } from '../Update/UpdateBanner';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (key: string) => map.delete(key),
    setItem: (key: string, val: string) => map.set(key, String(val)),
  };
}

function makeArticle(index: number, overrides: Partial<ArticleSummary> = {}): ArticleSummary {
  const id = `M.1735000${String(index).padStart(3, '0')}.A.AAA`;
  return {
    id,
    board: 'Gossiping',
    title: `[問卦] 文章 #${index}`,
    category: '問卦',
    cleanTitle: `文章 #${index}`,
    isReply: false,
    author: `user${index}`,
    date: '12/27',
    pushRaw: '10',
    pushScore: 10,
    url: `https://www.ptt.cc/bbs/Gossiping/${id}.html`,
    aid: `#1Test${String(index).padStart(3, '0')}`,
    isPinned: false,
    isDeleted: false,
    ...overrides,
  };
}

function makeHotArticle(index: number): HotArticleItem {
  const id = `M.1735001${String(index).padStart(3, '0')}.A.HOT`;
  return {
    ...makeArticle(index, { id, title: `[爆卦] 熱門 #${index}` }),
    hotScore: 200 - index,
    ageHours: 1,
    createdAt: Math.floor(Date.now() / 1000) - 3600,
  };
}

function mount(ui: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(ui);
  });
  return {
    container,
    rerender(nextUi: React.ReactElement) {
      act(() => {
        root.render(nextUi);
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

function baseProps(
  overrides: Partial<React.ComponentProps<typeof ArticleList>> = {},
): React.ComponentProps<typeof ArticleList> {
  return {
    board: 'Gossiping',
    articles: Array.from({ length: 14 }, (_, i) => makeArticle(14 - i)),
    pinnedArticles: [],
    selectedArticleKey: null,
    loading: false,
    loadingMore: false,
    loadMoreError: null,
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

describe('Issue #26 hardening (ArticleList, ErrorBoundary, UpdateBanner)', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    mocks.lastHydrateOnBatch = null;
    vi.clearAllMocks();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('pauses IntersectionObserver / onScroll auto-load while loadMoreError is set and exposes inline retry in both normal and reversed modes', () => {
    const originalIO = globalThis.IntersectionObserver;
    let observeCalls = 0;
    let ioCallback: IntersectionObserverCallback | null = null;
    class MockIO implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '';
      readonly thresholds = [];
      constructor(cb: IntersectionObserverCallback) {
        ioCallback = cb;
      }
      observe() {
        observeCalls++;
      }
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      value: MockIO,
      configurable: true,
      writable: true,
    });

    try {
      // Normal mode
      const onLoadMore = vi.fn();
      const view = mount(
        <AppStoreProvider>
          <ArticleList {...baseProps({ onLoadMore, loadMoreError: '網路逾時' })} />
        </AppStoreProvider>,
      );
      expect(observeCalls).toBe(0);
      expect(view.container.textContent).toContain('網路逾時');
      const retryBtn = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="article-list-load-more-retry"]',
      )!;
      expect(retryBtn).not.toBeNull();
      act(() => {
        retryBtn.click();
      });
      expect(onLoadMore).toHaveBeenCalledTimes(1);

      // Clearing loadMoreError re-attaches observer
      view.rerender(
        <AppStoreProvider>
          <ArticleList {...baseProps({ onLoadMore, loadMoreError: null })} />
        </AppStoreProvider>,
      );
      expect(observeCalls).toBe(1);
      act(() => {
        ioCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      });
      expect(onLoadMore).toHaveBeenCalledTimes(2);
      view.unmount();

      // Reversed mode: loadMoreError blocks IO, auto-fill, and onScroll
      observeCalls = 0;
      const onLoadMoreRev = vi.fn();
      window.localStorage.setItem(
        'minptt_state_v1',
        JSON.stringify({ settings: { reverseArticleList: true, over18Confirmed: true } }),
      );
      const revView = mount(
        <AppStoreProvider>
          <ArticleList {...baseProps({ onLoadMore: onLoadMoreRev, loadMoreError: '502 錯誤' })} />
        </AppStoreProvider>,
      );
      expect(observeCalls).toBe(0);
      const scrollEl = revView.container.querySelector<HTMLDivElement>(
        '[data-testid="article-list-scroll"]',
      )!;
      Object.defineProperty(scrollEl, 'scrollHeight', { value: 1400, configurable: true });
      Object.defineProperty(scrollEl, 'clientHeight', { value: 600, configurable: true });
      scrollEl.scrollTop = 20;
      act(() => {
        scrollEl.dispatchEvent(new Event('scroll'));
      });
      expect(onLoadMoreRev).not.toHaveBeenCalled();

      const revRetry = revView.container.querySelector<HTMLButtonElement>(
        '[data-testid="article-list-load-more-retry"]',
      )!;
      expect(revRetry).not.toBeNull();
      act(() => {
        revRetry.click();
      });
      expect(onLoadMoreRev).toHaveBeenCalledTimes(1);
      revView.unmount();
    } finally {
      Object.defineProperty(globalThis, 'IntersectionObserver', {
        value: originalIO,
        configurable: true,
        writable: true,
      });
    }
  });

  it('reversed mode uses overlay pull-up indicator, anchors prepend by article element identity, anchors header refresh to bottom, places error at bottom, and scrolls expanded pinned into view', () => {
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ settings: { reverseArticleList: true, over18Confirmed: true } }),
    );
    const onRefresh = vi.fn();
    const pinned = [makeArticle(99, { id: 'M.1700000001.A.PIN', title: '[公告] 板規', isPinned: true })];
    const initial = Array.from({ length: 14 }, (_, i) => makeArticle(14 - i));

    const view = mount(
      <AppStoreProvider>
        <ArticleList {...baseProps({ articles: [], pinnedArticles: pinned, loading: true, onRefresh })} />
      </AppStoreProvider>,
    );
    const scrollEl = view.container.querySelector<HTMLDivElement>(
      '[data-testid="article-list-scroll"]',
    )!;
    Object.defineProperty(scrollEl, 'scrollHeight', { value: 1400, configurable: true });
    Object.defineProperty(scrollEl, 'clientHeight', { value: 600, configurable: true });
    scrollEl.getBoundingClientRect = () =>
      ({ top: 100, bottom: 700, height: 600, left: 0, right: 360, width: 360, x: 0, y: 100, toJSON: () => {} });

    // Load initial articles
    view.rerender(
      <AppStoreProvider>
        <ArticleList {...baseProps({ articles: initial, pinnedArticles: pinned, loading: false, onRefresh })} />
      </AppStoreProvider>,
    );

    // 1. Pull-up indicator is an absolute overlay (never shrinks scrollport)
    const overlay = view.container.querySelector<HTMLDivElement>(
      '[data-testid="reversed-pullup-overlay"]',
    )!;
    expect(overlay).not.toBeNull();
    expect(overlay.className).toContain('absolute');
    expect(overlay.className).toContain('pointer-events-none');

    // 2. Top sentinel keeps reserved min-h-[2.25rem] when idle to prevent jump
    const sentinel = view.container.querySelector<HTMLDivElement>(
      '[data-testid="article-list-load-more"]',
    )!;
    expect(sentinel.className).toContain('min-h-[2.25rem]');

    // 3. Element-identity prepend anchoring: user scrolled to view article #5 at offsetTop=0 (top=100)
    const assignRowRects = (baseTopOffset: number) => {
      const rows = scrollEl.querySelectorAll<HTMLElement>('[data-article-key]');
      rows.forEach((row, idx) => {
        const top = 100 + baseTopOffset + idx * 80;
        row.getBoundingClientRect = () =>
          ({ top, bottom: top + 80, height: 80, left: 0, right: 360, width: 360, x: 0, y: top, toJSON: () => {} });
      });
    };
    // Article #5 is index 4 in reversed list [1..14] -> place index 4 flush at viewport top (100)
    assignRowRects(-4 * 80);
    scrollEl.scrollTop = 300;
    act(() => {
      scrollEl.dispatchEvent(new Event('scroll'));
    });

    // Prepend 2 older articles (2 * 80px + unexpected +15px shift -> every existing row shifts down by +175px)
    // Intentionally set scrollHeight delta to only +100 to prove element-identity anchoring wins over scrollHeight!
    const expanded = [
      ...initial,
      makeArticle(0, { id: 'M.1734999999.A.OLD' }),
      makeArticle(999, { id: 'M.1734999998.A.OLD' }),
    ];
    Object.defineProperty(scrollEl, 'scrollHeight', { value: 1500, configurable: true });
    scrollEl.querySelectorAll<HTMLElement>('[data-article-key]').forEach((row, idx) => {
      const top = 100 - 4 * 80 + idx * 80 + 175;
      row.getBoundingClientRect = () =>
        ({ top, bottom: top + 80, height: 80, left: 0, right: 360, width: 360, x: 0, y: top, toJSON: () => {} });
    });

    view.rerender(
      <AppStoreProvider>
        <ArticleList {...baseProps({ articles: expanded, pinnedArticles: pinned, loading: false, onRefresh })} />
      </AppStoreProvider>,
    );
    // 300 + (275 - 100 - 0) = 300 + 175 = 475
    expect(scrollEl.scrollTop).toBe(475);

    // 4. Header refresh anchors back to bottom once loading finishes
    const refreshBtn = view.container.querySelector<HTMLButtonElement>(
      'button[aria-label="重新整理文章列表"]',
    )!;
    act(() => {
      refreshBtn.click();
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    view.rerender(
      <AppStoreProvider>
        <ArticleList {...baseProps({ articles: expanded, pinnedArticles: pinned, loading: true, onRefresh })} />
      </AppStoreProvider>,
    );
    Object.defineProperty(scrollEl, 'scrollHeight', { value: 1800, configurable: true });
    view.rerender(
      <AppStoreProvider>
        <ArticleList {...baseProps({ articles: initial, pinnedArticles: pinned, loading: false, onRefresh })} />
      </AppStoreProvider>,
    );
    expect(scrollEl.scrollTop).toBe(1800);

    // 5. Error banner renders AFTER article-list-items in reversed mode
    view.rerender(
      <AppStoreProvider>
        <ArticleList
          {...baseProps({ articles: initial, pinnedArticles: pinned, loading: false, error: '載入失敗', onRefresh })}
        />
      </AppStoreProvider>,
    );
    const items = view.container.querySelector('[data-testid="article-list-items"]')!;
    const errBox = view.container.querySelector('[data-testid="article-list-error"]')!;
    expect(items.compareDocumentPosition(errBox) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 6. Expanding bottom pinned notices calls scrollIntoView
    const pinnedSection = view.container.querySelector<HTMLElement>(
      '[data-testid="pinned-articles-section"]',
    )!;
    const scrollIntoViewSpy = vi.fn();
    pinnedSection.scrollIntoView = scrollIntoViewSpy;
    const pinnedToggle = pinnedSection.querySelector('button')!;
    act(() => {
      pinnedToggle.click();
    });
    expect(scrollIntoViewSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'nearest' });

    view.unmount();
  });

  it('keeps selected static category chip visible even when reloaded articles contain zero matches', () => {
    const rareCat = getBoardCategorySeed('Gossiping').find((c) => c !== '問卦' && c !== '新聞')!;
    expect(rareCat).toBeTruthy();
    const initial = [
      makeArticle(1, { category: rareCat, title: `[${rareCat}] #1` }),
      makeArticle(2, { category: '問卦', title: '[問卦] #2' }),
      makeArticle(3, { category: '新聞', title: '[新聞] #3' }),
    ];

    const view = mount(
      <AppStoreProvider>
        <ArticleList {...baseProps({ articles: initial })} />
      </AppStoreProvider>,
    );
    const strip = view.container.querySelector('[data-testid="board-category-strip"]')!;
    const rareBtn = Array.from(strip.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === rareCat,
    )!;
    expect(rareBtn).toBeTruthy();
    act(() => {
      rareBtn.click();
    });

    // Reload with 18 articles of other categories (0 rareCat rows); static chip must remain visible
    const nextArticles: ArticleSummary[] = [];
    let seq = 1;
    for (const cat of ['問卦', '新聞', '心得', '討論', '情報', '閒聊'].filter((c) => c !== rareCat)) {
      for (let k = 0; k < 3; k++) {
        nextArticles.push(makeArticle(seq++, { category: cat, title: `[${cat}] #${seq}` }));
      }
    }
    view.rerender(
      <AppStoreProvider>
        <ArticleList {...baseProps({ articles: nextArticles })} />
      </AppStoreProvider>,
    );
    const updatedStrip = view.container.querySelector('[data-testid="board-category-strip"]')!;
    expect(
      Array.from(updatedStrip.querySelectorAll('button')).some(
        (b) => b.textContent?.trim() === rareCat,
      ),
    ).toBe(true);
    view.unmount();
  });

  it('bounds hotThumbs cache map at 80 entries by evicting oldest entries', () => {
    const hotArticles = [makeHotArticle(1), makeHotArticle(2), makeHotArticle(100)];
    const view = mount(
      <AppStoreProvider>
        <ArticleList
          {...baseProps({
            board: HOT_ARTICLES_BOARD,
            isHotFeed: true,
            hotMode: 'all',
            articles: hotArticles,
            hasMore: false,
          })}
        />
      </AppStoreProvider>,
    );

    expect(mocks.lastHydrateOnBatch).not.toBeNull();
    const firstKey = `gossiping:${makeHotArticle(1).id}`;
    const lastKey = `gossiping:${makeHotArticle(100).id}`;
    const batch: Record<string, string> = {};
    batch[firstKey] = 'https://i.imgur.com/first001.jpg';
    for (let i = 2; i <= 99; i++) {
      batch[`gossiping:M.1735001${String(i).padStart(3, '0')}.A.HOT`] = `https://i.imgur.com/pic${i}.jpg`;
    }
    batch[lastKey] = 'https://i.imgur.com/last100.jpg';

    act(() => {
      mocks.lastHydrateOnBatch?.(batch);
    });

    const imgs = Array.from(view.container.querySelectorAll('img')).map((img) =>
      img.getAttribute('src'),
    );
    expect(imgs).toContain('https://i.imgur.com/last100.jpg');
    expect(imgs).not.toContain('https://i.imgur.com/first001.jpg');
    view.unmount();
  });

  it('supports ErrorBoundary onBack (resetting error) and fallback={null}, and positions UpdateBanner on desktop bottom-left', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      let crash = true;
      const onBack = vi.fn(() => {
        crash = false;
      });
      function Bomb() {
        if (crash) throw new Error('reader boom');
        return <div data-testid="ok">recovered</div>;
      }
      const eb = mount(
        <ErrorBoundary variant="panel" onBack={onBack}>
          <Bomb />
        </ErrorBoundary>,
      );
      const backBtn = Array.from(eb.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('返回'),
      )!;
      expect(backBtn).toBeTruthy();
      act(() => {
        backBtn.click();
      });
      expect(onBack).toHaveBeenCalledTimes(1);
      expect(eb.container.querySelector('[data-testid="ok"]')).not.toBeNull();
      eb.unmount();

      // fallback={null} silently isolates UpdateBanner crashes
      const silentEb = mount(
        <ErrorBoundary fallback={null}>
          {(() => {
            function AlwaysCrash(): React.ReactElement {
              throw new Error('banner boom');
            }
            return <AlwaysCrash />;
          })()}
        </ErrorBoundary>,
      );
      expect(silentEb.container.innerHTML).toBe('');
      silentEb.unmount();
    } finally {
      consoleSpy.mockRestore();
    }

    // UpdateBanner desktop left-rail anchors away from right-pane QuickPushBar and centered globalToast
    const bannerView = mount(
      <UpdateBanner
        enabled={true}
        dismissed={false}
        navPlacement="left"
        onDismiss={() => {}}
        update={{
          currentVersion: '0.4.0',
          latestVersion: '0.4.1',
          releaseUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.4.1',
          downloadUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.4.1',
          downloadLabel: '前往下載',
          downloadHint: undefined as unknown as string,
          assetSizeBytes: null,
          assetSizeLabel: null,
          releaseNotes: null as unknown as string,
          publishedAt: null,
          channel: 'sideload',
          providerId: 'mock',
        }}
      />,
    );
    const wrapper = bannerView.container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain('md:left-[calc(5.5rem+env(safe-area-inset-left,0px))]');
    expect(wrapper.className).toContain('md:right-auto');
    expect(bannerView.container.textContent).toContain('GitHub Releases 已發布最新版本');
    bannerView.unmount();

    // UpdateBanner in bottom-nav layout (incl. >= md layoutMode='single') stays above bottom nav
    const bottomBannerView = mount(
      <UpdateBanner
        enabled={true}
        dismissed={false}
        navPlacement="bottom"
        onDismiss={() => {}}
        update={{
          currentVersion: '0.4.0',
          latestVersion: '0.4.1',
          releaseUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.4.1',
          downloadUrl: 'https://github.com/chiehmin/minptt/releases/tag/v0.4.1',
          downloadLabel: '前往下載',
          downloadHint: 'hint',
          assetSizeBytes: null,
          assetSizeLabel: null,
          releaseNotes: '',
          publishedAt: null,
          channel: 'sideload',
          providerId: 'mock',
        }}
      />,
    );
    const bottomWrapper = bottomBannerView.container.firstElementChild as HTMLElement;
    expect(bottomWrapper.className).not.toContain('md:left-[calc(5.25rem');
    expect(bottomWrapper.className).not.toContain('md:bottom-[calc(1rem');
    bottomBannerView.unmount();
  });

  it('bounds normal-mode IntersectionObserver auto-pagination at 3 unfilled loads, skips hidden or 0-visible lists, and resets on manual load-more click', () => {
    const originalIO = globalThis.IntersectionObserver;
    let observeCalls = 0;
    let ioCallback: IntersectionObserverCallback | null = null;
    class MockIO implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '';
      readonly thresholds = [];
      constructor(cb: IntersectionObserverCallback) {
        ioCallback = cb;
      }
      observe() {
        observeCalls++;
      }
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      value: MockIO,
      configurable: true,
      writable: true,
    });

    try {
      const onLoadMore = vi.fn();
      const rareCat = getBoardCategorySeed('Gossiping').find((c) => c !== '問卦')!;
      // Only 1 matching rare article -> unfilled viewport in normal mode
      const page1 = [
        makeArticle(1, { category: rareCat, title: `[${rareCat}] 第一篇` }),
        ...Array.from({ length: 10 }, (_, i) =>
          makeArticle(i + 2, { category: '問卦', title: `[問卦] 其他 #${i}` }),
        ),
      ];

      // 1. When isVisible=false, observer must NOT attach at all
      const view = mount(
        <AppStoreProvider>
          <ArticleList {...baseProps({ articles: page1, isVisible: false, onLoadMore })} />
        </AppStoreProvider>,
      );
      expect(observeCalls).toBe(0);

      // Become visible & select the rare category (1 visible row -> unfilled viewport)
      view.rerender(
        <AppStoreProvider>
          <ArticleList {...baseProps({ articles: page1, isVisible: true, onLoadMore })} />
        </AppStoreProvider>,
      );
      const scrollEl = view.container.querySelector<HTMLDivElement>(
        '[data-testid="article-list-scroll"]',
      )!;
      Object.defineProperty(scrollEl, 'clientHeight', { value: 700, configurable: true });
      Object.defineProperty(scrollEl, 'scrollHeight', { value: 260, configurable: true });

      const strip = view.container.querySelector('[data-testid="board-category-strip"]')!;
      const rareBtn = Array.from(strip.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === rareCat,
      )!;
      act(() => {
        rareBtn.click();
      });

      // Simulate 4 successive pages where each page appends non-matching articles -> cap at 3 auto-loads!
      let curArticles = [...page1];
      for (let step = 1; step <= 4; step++) {
        act(() => {
          ioCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
        });
        curArticles = [
          ...curArticles,
          makeArticle(100 + step, { category: '問卦', title: `[問卦] 舊頁 #${step}` }),
        ];
        view.rerender(
          <AppStoreProvider>
            <ArticleList {...baseProps({ articles: curArticles, isVisible: true, onLoadMore })} />
          </AppStoreProvider>,
        );
      }
      expect(onLoadMore).toHaveBeenCalledTimes(3);

      // Manual click on 載入更舊文章 button resets the auto-fill counter and triggers immediately
      const manualBtn = Array.from(
        view.container.querySelectorAll<HTMLButtonElement>('[data-testid="article-list-load-more"] button'),
      ).find((b) => b.textContent?.includes('載入更舊文章'))!;
      expect(manualBtn).toBeTruthy();
      act(() => {
        manualBtn.click();
      });
      expect(onLoadMore).toHaveBeenCalledTimes(4);

      // Refreshing the board (loading: true -> false) resets the cap even when page 1 has the
      // same short article count as before refresh
      view.rerender(
        <AppStoreProvider>
          <ArticleList {...baseProps({ articles: page1, loading: true, isVisible: true, onLoadMore })} />
        </AppStoreProvider>,
      );
      view.rerender(
        <AppStoreProvider>
          <ArticleList {...baseProps({ articles: page1, loading: false, isVisible: true, onLoadMore })} />
        </AppStoreProvider>,
      );
      act(() => {
        ioCallback?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      });
      expect(onLoadMore).toHaveBeenCalledTimes(5);

      // 2. When client-side filter leaves visibleArticles.length === 0, observer does NOT attach
      observeCalls = 0;
      const zeroMatchArticles = Array.from({ length: 10 }, (_, i) =>
        makeArticle(200 + i, { category: '問卦', title: `[問卦] 無匹配 #${i}` }),
      );
      view.rerender(
        <AppStoreProvider>
          <ArticleList {...baseProps({ articles: zeroMatchArticles, isVisible: true, onLoadMore })} />
        </AppStoreProvider>,
      );
      expect(observeCalls).toBe(0);
      view.unmount();
    } finally {
      Object.defineProperty(globalThis, 'IntersectionObserver', {
        value: originalIO,
        configurable: true,
        writable: true,
      });
    }
  });

  it('preserves ArticleList search when Escape closes an open dialog overlay (2-pane & sheet precedence)', () => {
    const view = mount(
      <AppStoreProvider>
        <ArticleList {...baseProps({ activeQuery: 'NBA' })} />
      </AppStoreProvider>,
    );
    // activeQuery='NBA' opens search bar
    const searchInput = () =>
      view.container.querySelector<HTMLInputElement>('input[placeholder*="搜尋"]');
    expect(searchInput()).not.toBeNull();

    // 1. Simulate a 2-pane Reader dialog or inline floor-ref-preview popup (even when searchInput retains focus!)
    const externalDialog = document.createElement('div');
    externalDialog.setAttribute('role', 'dialog');
    document.body.appendChild(externalDialog);
    try {
      const inputEl = searchInput()!;
      inputEl.focus();
      const inputEv = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      act(() => {
        inputEl.dispatchEvent(inputEv);
      });
      // Neither <input onKeyDown> nor window listener may swallow Escape while a dialog is open
      expect(inputEv.defaultPrevented).toBe(false);
      expect(searchInput()).not.toBeNull();
    } finally {
      externalDialog.remove();
    }

    const floorPreview = document.createElement('div');
    floorPreview.setAttribute('data-testid', 'floor-ref-preview');
    document.body.appendChild(floorPreview);
    try {
      const inputEl = searchInput()!;
      inputEl.focus();
      const previewEv = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      act(() => {
        inputEl.dispatchEvent(previewEv);
      });
      expect(previewEv.defaultPrevented).toBe(false);
      expect(searchInput()).not.toBeNull();
    } finally {
      floorPreview.remove();
    }

    // 2. Once dialog is gone, Escape closes ArticleList's search bar cleanly
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    });
    expect(searchInput()).toBeNull();
    view.unmount();
  });
});

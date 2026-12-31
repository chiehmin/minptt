// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOT_ARTICLES_BOARD,
  type BoardInfo,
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
  hydrateHotThumbnails: vi.fn<
    (opts: {
      articles: Array<{ board: string; id: string }>;
      over18: boolean;
      maxArticles?: number;
      concurrency?: number;
      onBatch: (updates: Record<string, string>) => void;
    }) => () => void
  >(() => () => {}),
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
  hydrateHotThumbnails: (opts: {
    articles: Array<{ board: string; id: string }>;
    over18: boolean;
    maxArticles?: number;
    concurrency?: number;
    onBatch: (updates: Record<string, string>) => void;
  }) => mocks.hydrateHotThumbnails(opts),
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

import { AppStoreProvider, useAppStore } from '../../store/useAppStore';
import { ArticleList, areHotGroupedSectionPropsEqual } from './ArticleList';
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

function makeHotArticle(
  board: string,
  index: number,
  overrides: Partial<HotArticleItem> = {},
): HotArticleItem {
  const id = `M.1735000${String(index).padStart(3, '0')}.A.${board.slice(0, 3).toUpperCase()}`;
  return {
    id,
    board,
    title: `[討論] ${board} 熱門文章 #${index}`,
    category: '討論',
    cleanTitle: `[討論] ${board} 熱門文章 #${index}`,
    isReply: false,
    author: `author${index}`,
    date: '12/27',
    pushRaw: '50',
    pushScore: 50,
    url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
    aid: `#1Test${String(index).padStart(3, '0')}`,
    isPinned: false,
    isDeleted: false,
    hotScore: 100 - index,
    ageHours: 2,
    createdAt: Math.floor(Date.now() / 1000) - 7200,
    ...overrides,
  };
}

const SAMPLE_HOT_BOARDS: BoardInfo[] = [
  { name: 'Tech_Job', title: '科技業工作板', className: '工作', nuser: 1200, nuserRaw: '1200' },
  { name: 'Soft_Job', title: '軟體工程師板', className: '工作', nuser: 900, nuserRaw: '900' },
  { name: 'Stock', title: '股票投資板', className: '理財', nuser: 4500, nuserRaw: '4500' },
];

function seedPersistedState(partial: Record<string, unknown>) {
  window.localStorage.setItem('minptt_state_v1', JSON.stringify(partial));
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

function makeDefaultListProps(overrides: Partial<React.ComponentProps<typeof ArticleList>> = {}) {
  return {
    board: HOT_ARTICLES_BOARD,
    articles: [
      makeHotArticle('Tech_Job', 1, { hotScore: 220 }),
      makeHotArticle('Soft_Job', 2, { hotScore: 150 }),
      makeHotArticle('Tech_Job', 3, { hotScore: 130 }),
    ],
    pinnedArticles: [],
    selectedArticleKey: null,
    loading: false,
    loadingMore: false,
    error: null,
    requiresOver18: false,
    activeQuery: '',
    hasMore: false,
    isHotFeed: true,
    hotMode: 'favorites' as HotArticlesMode,
    hotBoards: SAMPLE_HOT_BOARDS,
    onHotModeChange: vi.fn(),
    onOpenBoard: vi.fn(),
    onSelectArticle: vi.fn(),
    onRefresh: vi.fn(),
    onLoadMore: vi.fn(),
    onSearch: vi.fn(),
    onConfirmOver18: vi.fn(),
    ...overrides,
  };
}

describe('Hot Articles Grouped-by-Board View', () => {
  beforeEach(() => {
    const memStorage = createMemoryStorage();
    Object.defineProperty(window, 'localStorage', {
      value: memStorage,
      configurable: true,
      writable: true,
    });
    vi.clearAllMocks();
    mocks.hydrateHotThumbnails.mockImplementation(() => () => {});
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('defaults hotFeedLayout to "by-board" for fresh and legacy persisted settings, renders board sections out of the box with 分區 first, and preserves explicit saved "mixed"', () => {
    // 1. Legacy persisted state without `hotFeedLayout`
    seedPersistedState({
      favorites: ['Tech_Job', 'Soft_Job'],
      settings: {
        theme: 'dark',
        fontSize: 'md',
        autoLoadImages: true,
        over18Confirmed: false,
        pwaBannerDismissed: false,
        appendPostSignature: true,
      },
    });

    let observedLayout: string | undefined;
    function Inspector() {
      const { settings } = useAppStore();
      observedLayout = settings.hotFeedLayout;
      return null;
    }

    const view = renderWithStore(
      <>
        <Inspector />
        <ArticleList {...makeDefaultListProps()} />
      </>,
    );

    expect(observedLayout).toBe('by-board');

    // Toggle puts 分區 first (active) and 混搭 second
    const toggle = view.container.querySelector('[data-testid="hot-layout-toggle"]')!;
    expect(toggle).not.toBeNull();
    const toggleButtons = Array.from(toggle.querySelectorAll('button'));
    expect(toggleButtons.map((b) => b.textContent?.trim())).toEqual(['分區', '混搭']);
    expect(toggleButtons[0].getAttribute('aria-pressed')).toBe('true');
    expect(toggleButtons[1].getAttribute('aria-pressed')).toBe('false');

    // Grouped board sections render out of the box with board name + Chinese title + 進入 ›
    const techSection = view.container.querySelector('[data-testid="hot-board-section-Tech_Job"]');
    const softSection = view.container.querySelector('[data-testid="hot-board-section-Soft_Job"]');
    expect(techSection).not.toBeNull();
    expect(softSection).not.toBeNull();
    expect(techSection!.querySelector('h2')?.textContent?.trim()).toBe('Tech_Job');
    expect(techSection!.textContent).toContain('科技業工作板');
    expect(techSection!.textContent).toContain('進入 ›');
    expect(techSection!.querySelector('button[aria-label="進入 Tech_Job 看板"]')).not.toBeNull();
    expect(softSection!.querySelector('h2')?.textContent?.trim()).toBe('Soft_Job');
    expect(softSection!.textContent).toContain('軟體工程師板');
    expect(softSection!.textContent).toContain('進入 ›');

    // Grouped rows do NOT render redundant board badges inside section cards
    expect(techSection!.querySelectorAll('[data-testid="article-row-board-badge"]').length).toBe(0);
    expect(softSection!.querySelectorAll('[data-testid="article-row-board-badge"]').length).toBe(0);

    view.unmount();

    // 2. Explicit saved 'mixed' preference is preserved on load
    seedPersistedState({
      favorites: ['Tech_Job', 'Soft_Job'],
      settings: { hotFeedLayout: 'mixed' },
    });
    const mixedView = renderWithStore(
      <>
        <Inspector />
        <ArticleList {...makeDefaultListProps()} />
      </>,
    );
    expect(observedLayout).toBe('mixed');
    expect(mixedView.container.querySelector('[data-testid="hot-board-section-Tech_Job"]')).toBeNull();
    expect(
      mixedView.container.querySelectorAll('[data-testid="article-row-board-badge"]').length,
    ).toBe(3);
    mixedView.unmount();
  });

  it('clicking 混搭 switches to flat list with board badges and persists hotFeedLayout: "mixed"', () => {
    vi.useFakeTimers();
    seedPersistedState({
      favorites: ['Tech_Job', 'Soft_Job'],
    });

    const view = renderWithStore(<ArticleList {...makeDefaultListProps()} />);

    // Initially grouped without row board badges
    expect(view.container.querySelector('[data-testid="hot-board-section-Tech_Job"]')).not.toBeNull();
    expect(view.container.querySelectorAll('[data-testid="article-row-board-badge"]').length).toBe(0);

    const toggle = view.container.querySelector('[data-testid="hot-layout-toggle"]')!;
    const mixedBtn = Array.from(toggle.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '混搭',
    )!;

    act(() => {
      mixedBtn.click();
    });

    expect(mixedBtn.getAttribute('aria-pressed')).toBe('true');
    expect(view.container.querySelector('[data-testid="hot-board-section-Tech_Job"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="hot-board-section-Soft_Job"]')).toBeNull();

    // Flat mixed list shows board badges on each row
    const badges = Array.from(
      view.container.querySelectorAll('[data-testid="article-row-board-badge"]'),
    ).map((el) => el.textContent?.trim());
    expect(badges).toEqual(['Tech_Job', 'Soft_Job', 'Tech_Job']);

    // Flush debounced localStorage persistence
    act(() => {
      vi.advanceTimersByTime(350);
    });
    const saved = JSON.parse(window.localStorage.getItem('minptt_state_v1') || '{}');
    expect(saved.settings?.hotFeedLayout).toBe('mixed');

    view.unmount();
  });

  it('removes 依看板 and quick board chips so hot-filter-strip is a single non-scrolling bar with only mode pills + 分區 | 混搭', () => {
    seedPersistedState({
      favorites: ['Tech_Job', 'Soft_Job', 'Stock'],
    });

    const view = renderWithStore(
      <ArticleList
        {...makeDefaultListProps({
          hotMode: 'all',
          articles: [
            makeHotArticle('Tech_Job', 1, { hotScore: 300 }),
            makeHotArticle('Soft_Job', 2, { hotScore: 250 }),
            makeHotArticle('Stock', 3, { hotScore: 200 }),
            makeHotArticle('NBA', 4, { hotScore: 180 }),
          ],
        })}
      />,
    );

    const strip = view.container.querySelector('[data-testid="hot-filter-strip"]') as HTMLElement;
    expect(strip).not.toBeNull();
    expect(strip.className).not.toContain('overflow-x-auto');
    expect(strip.className).toContain('justify-between');

    // Zero redundant board filter pills or board picker dialog
    expect(view.container.querySelectorAll('[data-quick-hot-board]').length).toBe(0);
    expect(strip.textContent).not.toContain('依看板');
    expect(view.container.querySelector('[role="dialog"][aria-label="依看板篩選"]')).toBeNull();

    // Exact 4 buttons in strip: 我的最愛, 全站, 分區, 混搭
    const stripButtonLabels = Array.from(strip.querySelectorAll('button')).map((b) =>
      b.textContent?.trim(),
    );
    expect(stripButtonLabels).toEqual(['我的最愛', '全站', '分區', '混搭']);

    view.unmount();
  });

  it('defaults hotGroupSort to "hot" and orders sections by highest hotScore (tie-break article count) in both favorites and all modes', () => {
    seedPersistedState({
      favorites: ['Soft_Job', 'Tech_Job', 'Baseball'],
    });

    const articles: HotArticleItem[] = [
      makeHotArticle('Tech_Job', 1, { hotScore: 300 }),
      makeHotArticle('Stock', 2, { hotScore: 500 }),
      makeHotArticle('Soft_Job', 3, { hotScore: 120 }),
      makeHotArticle('Tech_Job', 4, { hotScore: 200 }),
      makeHotArticle('Baseball', 5, { hotScore: 300 }),
    ];

    let observedSort: string | undefined;
    function SortInspector() {
      const { settings } = useAppStore();
      observedSort = settings.hotGroupSort;
      return null;
    }

    const favView = renderWithStore(
      <>
        <SortInspector />
        <ArticleList
          {...makeDefaultListProps({
            articles,
            hotMode: 'favorites',
          })}
        />
      </>,
    );

    expect(observedSort).toBe('hot');

    const favSections = Array.from(
      favView.container.querySelectorAll('[data-testid^="hot-board-section-"]'),
    ).map((el) => el.getAttribute('data-testid'));
    // Default 'hot' sort: Tech_Job (300, 2 articles) -> Baseball (300, 1 article) -> Soft_Job (120)
    expect(favSections).toEqual([
      'hot-board-section-Tech_Job',
      'hot-board-section-Baseball',
      'hot-board-section-Soft_Job',
    ]);
    // Thumbnail hydrator receives grouped-order articles (Tech_Job first)
    const lastHydrateCall =
      mocks.hydrateHotThumbnails.mock.calls[mocks.hydrateHotThumbnails.mock.calls.length - 1]?.[0];
    expect(lastHydrateCall?.articles.map((a) => a.board)).toEqual([
      'Tech_Job',
      'Tech_Job',
      'Baseball',
      'Soft_Job',
    ]);

    favView.unmount();

    const allView = renderWithStore(
      <ArticleList
        {...makeDefaultListProps({
          articles,
          hotMode: 'all',
        })}
      />,
    );

    const allSections = Array.from(
      allView.container.querySelectorAll('[data-testid^="hot-board-section-"]'),
    ).map((el) => el.getAttribute('data-testid'));
    // In 'all' mode: Stock (500) -> Tech_Job (300, 2 articles) -> Baseball (300, 1 article) -> Soft_Job (120)
    expect(allSections).toEqual([
      'hot-board-section-Stock',
      'hot-board-section-Tech_Job',
      'hot-board-section-Baseball',
      'hot-board-section-Soft_Job',
    ]);

    allView.unmount();
  });

  it('orders sections by favorite order in favorites mode and falls back to maxHotScore in all mode when hotGroupSort is "favorites"', () => {
    seedPersistedState({
      favorites: ['Soft_Job', 'Tech_Job'],
      settings: { hotGroupSort: 'favorites' },
    });

    const articles: HotArticleItem[] = [
      makeHotArticle('Tech_Job', 1, { hotScore: 300 }),
      makeHotArticle('Stock', 2, { hotScore: 500 }),
      makeHotArticle('Soft_Job', 3, { hotScore: 120 }),
      makeHotArticle('Tech_Job', 4, { hotScore: 200 }),
      makeHotArticle('Baseball', 5, { hotScore: 300 }),
    ];

    const favView = renderWithStore(
      <ArticleList
        {...makeDefaultListProps({
          articles,
          hotMode: 'favorites',
        })}
      />,
    );

    const favSections = Array.from(
      favView.container.querySelectorAll('[data-testid^="hot-board-section-"]'),
    ).map((el) => el.getAttribute('data-testid'));
    // Soft_Job comes before Tech_Job because favorites is ['Soft_Job', 'Tech_Job']
    expect(favSections).toEqual([
      'hot-board-section-Soft_Job',
      'hot-board-section-Tech_Job',
    ]);
    // Thumbnail hydrator receives grouped-order articles (Soft_Job first)
    const lastHydrateCall =
      mocks.hydrateHotThumbnails.mock.calls[mocks.hydrateHotThumbnails.mock.calls.length - 1]?.[0];
    expect(lastHydrateCall?.articles.map((a) => a.board)).toEqual([
      'Soft_Job',
      'Tech_Job',
      'Tech_Job',
    ]);
    favView.unmount();

    // In 'all' mode, 'favorites' sort gracefully falls back to maxHotScore / articles.length
    const allView = renderWithStore(
      <ArticleList
        {...makeDefaultListProps({
          articles,
          hotMode: 'all',
        })}
      />,
    );
    const allSections = Array.from(
      allView.container.querySelectorAll('[data-testid^="hot-board-section-"]'),
    ).map((el) => el.getAttribute('data-testid'));
    expect(allSections).toEqual([
      'hot-board-section-Stock',
      'hot-board-section-Tech_Job',
      'hot-board-section-Baseball',
      'hot-board-section-Soft_Job',
    ]);
    allView.unmount();
  });

  it('orders sections by hotBoards nuser descending (case-insensitive, tie-breaking by maxHotScore/count) when hotGroupSort is "popularity"', () => {
    seedPersistedState({
      favorites: ['Soft_Job', 'Tech_Job', 'Stock'],
      settings: { hotGroupSort: 'popularity' },
    });

    const hotBoards: BoardInfo[] = [
      { name: 'tech_job', title: '科技業工作板', className: '工作', nuser: 1200, nuserRaw: '1200' },
      { name: 'SOFT_JOB', title: '軟體工程師板', className: '工作', nuser: 900, nuserRaw: '900' },
      { name: 'stock', title: '股票投資板', className: '理財', nuser: 4500, nuserRaw: '4500' },
      { name: 'Baseball', title: '棒球板', className: '運動', nuser: 1200, nuserRaw: '1200' },
    ];

    const articles: HotArticleItem[] = [
      makeHotArticle('Soft_Job', 1, { hotScore: 900 }),
      makeHotArticle('Tech_Job', 2, { hotScore: 150 }),
      makeHotArticle('Stock', 3, { hotScore: 100 }),
      makeHotArticle('Baseball', 4, { hotScore: 400 }),
      makeHotArticle('UnknownBoard', 5, { hotScore: 999 }),
    ];

    // Favorites mode: Stock (4500) -> Tech_Job (1200) -> Soft_Job (900)
    const favView = renderWithStore(
      <ArticleList
        {...makeDefaultListProps({
          articles,
          hotBoards,
          hotMode: 'favorites',
        })}
      />,
    );
    const favSections = Array.from(
      favView.container.querySelectorAll('[data-testid^="hot-board-section-"]'),
    ).map((el) => el.getAttribute('data-testid'));
    expect(favSections).toEqual([
      'hot-board-section-Stock',
      'hot-board-section-Tech_Job',
      'hot-board-section-Soft_Job',
    ]);
    favView.unmount();

    // All mode: Stock (4500) -> Baseball (1200, hotScore 400) -> Tech_Job (1200, hotScore 150) -> Soft_Job (900) -> UnknownBoard (no nuser)
    const allView = renderWithStore(
      <ArticleList
        {...makeDefaultListProps({
          articles,
          hotBoards,
          hotMode: 'all',
        })}
      />,
    );
    const allSections = Array.from(
      allView.container.querySelectorAll('[data-testid^="hot-board-section-"]'),
    ).map((el) => el.getAttribute('data-testid'));
    expect(allSections).toEqual([
      'hot-board-section-Stock',
      'hot-board-section-Baseball',
      'hot-board-section-Tech_Job',
      'hot-board-section-Soft_Job',
      'hot-board-section-UnknownBoard',
    ]);
    allView.unmount();
  });

  it('caps sections at 4 articles initially, expands/collapses inline, invokes onOpenBoard (or onSearch fallback), and filters by title/author/board', () => {
    seedPersistedState({
      favorites: ['Tech_Job', 'Soft_Job'],
    });

    const sixTechArticles = Array.from({ length: 6 }, (_, i) =>
      makeHotArticle('Tech_Job', i + 1, { hotScore: 200 - i * 10 }),
    );
    const onOpenBoard = vi.fn();

    const view = renderWithStore(
      <ArticleList
        {...makeDefaultListProps({
          articles: [...sixTechArticles, makeHotArticle('Soft_Job', 10, { hotScore: 90 })],
          onOpenBoard,
        })}
      />,
    );

    const techSection = view.container.querySelector('[data-testid="hot-board-section-Tech_Job"]')!;
    expect(techSection.textContent).toContain('Tech_Job 熱門文章 #1');
    expect(techSection.textContent).toContain('Tech_Job 熱門文章 #4');
    expect(techSection.textContent).not.toContain('Tech_Job 熱門文章 #5');
    expect(techSection.textContent).not.toContain('Tech_Job 熱門文章 #6');

    // Expand button shows remaining count (2)
    const expandBtn = Array.from(techSection.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('展開更多（還有 2 篇）'),
    );
    expect(expandBtn).toBeDefined();

    act(() => {
      expandBtn!.click();
    });

    expect(techSection.textContent).toContain('Tech_Job 熱門文章 #5');
    expect(techSection.textContent).toContain('Tech_Job 熱門文章 #6');

    // Initial 4 rows stay in their own container and avoid Tailwind's broad `transition`
    // (which in v4 transitions border-color from white currentColor on :not(:last-child) divide-y)
    const extraWrap = techSection.querySelector<HTMLElement>('[data-testid="hot-board-extra-Tech_Job"]')!;
    expect(extraWrap).not.toBeNull();
    const row4 = techSection.querySelector<HTMLElement>('[data-article-key$=":M.4"]')
      ?? Array.from(techSection.querySelectorAll<HTMLElement>('[data-article-key]'))[3];
    const row5 = extraWrap.querySelector<HTMLElement>('[data-article-key]')!;
    expect(row4.className).toContain('transition-[background-color,opacity]');
    expect(row4.className.split(/\s+/)).not.toContain('transition');
    expect(extraWrap.contains(row4)).toBe(false);
    expect(row5.style.contentVisibility).toBe('');

    // Button toggles to 收合
    const collapseBtn = Array.from(techSection.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '收合',
    );
    expect(collapseBtn).toBeDefined();

    act(() => {
      collapseBtn!.click();
    });
    expect(techSection.textContent).not.toContain('Tech_Job 熱門文章 #5');

    // Clicking 進入 › invokes onOpenBoard('Tech_Job')
    const enterBoardBtn = techSection.querySelector<HTMLButtonElement>(
      'button[aria-label="進入 Tech_Job 看板"]',
    );
    expect(enterBoardBtn).not.toBeNull();
    expect(enterBoardBtn!.textContent?.trim()).toBe('進入 ›');
    act(() => {
      enterBoardBtn!.click();
    });
    expect(onOpenBoard).toHaveBeenCalledTimes(1);
    expect(onOpenBoard).toHaveBeenCalledWith('Tech_Job');

    // Local search matches board name as well as title/author
    const searchToggle = view.container.querySelector(
      'button[aria-label="過濾熱門文章"]',
    ) as HTMLButtonElement;
    act(() => {
      searchToggle.click();
    });
    const searchInput = view.container.querySelector('input[type="text"]') as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    act(() => {
      const setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setVal.call(searchInput, 'soft_job');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(view.container.querySelector('[data-testid="hot-board-section-Soft_Job"]')).not.toBeNull();
    expect(view.container.querySelector('[data-testid="hot-board-section-Tech_Job"]')).toBeNull();

    view.unmount();

    // Fallback to onSearch('', board) when onOpenBoard is omitted
    const onSearch = vi.fn();
    const fallbackView = renderWithStore(
      <ArticleList
        {...makeDefaultListProps({
          articles: sixTechArticles.slice(0, 2),
          onOpenBoard: undefined,
          onSearch,
        })}
      />,
    );
    const fbSection = fallbackView.container.querySelector(
      '[data-testid="hot-board-section-Tech_Job"]',
    )!;
    const fbEnterBtn = fbSection.querySelector<HTMLButtonElement>(
      'button[aria-label="進入 Tech_Job 看板"]',
    )!;
    act(() => {
      fbEnterBtn.click();
    });
    expect(onSearch).toHaveBeenCalledWith('', 'Tech_Job');
    fallbackView.unmount();
  });

  it('SettingsPanel no longer renders the duplicate 熱門文章排版 setting', () => {
    seedPersistedState({
      favorites: ['Tech_Job', 'Soft_Job'],
    });

    const view = renderWithStore(<SettingsPanel />);

    expect(view.container.querySelector('[data-testid="settings-hot-layout-mixed"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="settings-hot-layout-by-board"]')).toBeNull();
    expect(view.container.textContent).not.toContain('熱門文章排版');

    view.unmount();
  });

  it('SettingsPanel renders 熱門分區看板排序 segmented control and toggles + persists hotGroupSort', () => {
    vi.useFakeTimers();
    seedPersistedState({
      favorites: ['Tech_Job', 'Soft_Job'],
    });

    const view = renderWithStore(<SettingsPanel />);

    expect(view.container.textContent).toContain('熱門分區看板排序');
    expect(view.container.textContent).toContain('分區檢視下各看板區塊的排列順序');

    const group = view.container.querySelector('[data-testid="settings-hot-group-sort"]')!;
    expect(group).not.toBeNull();
    const buttons = Array.from(group.querySelectorAll('button'));
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['文章熱度', '最愛順序', '看板人氣']);

    const hotBtn = view.container.querySelector(
      '[data-testid="settings-hot-group-sort-hot"]',
    ) as HTMLButtonElement;
    const favBtn = view.container.querySelector(
      '[data-testid="settings-hot-group-sort-favorites"]',
    ) as HTMLButtonElement;
    const popBtn = view.container.querySelector(
      '[data-testid="settings-hot-group-sort-popularity"]',
    ) as HTMLButtonElement;

    expect(hotBtn.getAttribute('aria-pressed')).toBe('true');
    expect(favBtn.getAttribute('aria-pressed')).toBe('false');
    expect(popBtn.getAttribute('aria-pressed')).toBe('false');

    // Switch to 'favorites'
    act(() => {
      favBtn.click();
    });
    expect(hotBtn.getAttribute('aria-pressed')).toBe('false');
    expect(favBtn.getAttribute('aria-pressed')).toBe('true');
    expect(popBtn.getAttribute('aria-pressed')).toBe('false');

    // Switch to 'popularity'
    act(() => {
      popBtn.click();
    });
    expect(hotBtn.getAttribute('aria-pressed')).toBe('false');
    expect(favBtn.getAttribute('aria-pressed')).toBe('false');
    expect(popBtn.getAttribute('aria-pressed')).toBe('true');

    // Flush debounced localStorage persistence
    act(() => {
      vi.advanceTimersByTime(350);
    });
    const saved = JSON.parse(window.localStorage.getItem('minptt_state_v1') || '{}') as {
      settings?: { hotGroupSort?: string };
    };
    expect(saved.settings?.hotGroupSort).toBe('popularity');

    view.unmount();

    // Hydrates cleanly on fresh mount
    const view2 = renderWithStore(<SettingsPanel />);
    const popBtn2 = view2.container.querySelector(
      '[data-testid="settings-hot-group-sort-popularity"]',
    ) as HTMLButtonElement;
    expect(popBtn2.getAttribute('aria-pressed')).toBe('true');
    view2.unmount();
  });

  it('hides hot article thumbnails and skips hydration when hideHotThumbnails is enabled, and restores full-size thumbnails when disabled', () => {
    const thumbMap = {
      'tech_job:M.1735000001.A.1': 'https://i.imgur.com/sample1.jpg',
    };
    mocks.hydrateHotThumbnails.mockImplementation((opts) => {
      opts.onBatch(thumbMap);
      return () => {};
    });

    const articles = [
      makeHotArticle('Tech_Job', 1, { id: 'M.1735000001.A.1', hotScore: 300 }),
    ];

    let update!: ReturnType<typeof useAppStore>['updateSettings'];
    function Controller() {
      update = useAppStore().updateSettings;
      return null;
    }

    // 1. Default grouped view renders thumbnail with min-h-[4rem] reservation
    seedPersistedState({
      favorites: ['Tech_Job'],
      settings: { hotFeedLayout: 'by-board', autoLoadImages: true },
    });
    const view = renderWithStore(
      <>
        <Controller />
        <ArticleList {...makeDefaultListProps({ articles })} />
      </>,
    );
    expect(view.container.querySelectorAll('img').length).toBe(1);
    const rowBtn = view.container.querySelector<HTMLButtonElement>('[data-article-key]')!;
    expect(rowBtn.className).toContain('min-h-[4rem]');
    expect(rowBtn.querySelector('.h-12.w-16')).not.toBeNull();

    // 2. Enabling hideHotThumbnails removes thumbnail wrapper & drops min-h-[4rem]
    act(() => {
      update({ hideHotThumbnails: true });
    });
    expect(view.container.querySelectorAll('img').length).toBe(0);
    expect(rowBtn.className).not.toContain('min-h-[4rem]');
    expect(rowBtn.className.split(/\s+/)).toContain('py-2.5');
    expect(rowBtn.querySelector('.w-16')).toBeNull();

    // 3. Disabling hideHotThumbnails restores full-size h-12 w-16 thumbnail
    act(() => {
      update({ hideHotThumbnails: false });
    });
    expect(view.container.querySelectorAll('img').length).toBe(1);
    expect(rowBtn.querySelector('.h-12.w-16')).not.toBeNull();

    // 4. Mixed layout with hideHotThumbnails: true also omits thumbnail
    act(() => {
      update({ hotFeedLayout: 'mixed', hideHotThumbnails: true });
    });
    expect(view.container.querySelectorAll('img').length).toBe(0);
    view.unmount();

    // 5. Fresh mount with hideHotThumbnails: true skips hydrateHotThumbnails entirely
    mocks.hydrateHotThumbnails.mockClear();
    seedPersistedState({
      favorites: ['Tech_Job'],
      settings: { hideHotThumbnails: true, autoLoadImages: true },
    });
    const freshHidden = renderWithStore(<ArticleList {...makeDefaultListProps({ articles })} />);
    expect(mocks.hydrateHotThumbnails).not.toHaveBeenCalled();
    expect(freshHidden.container.querySelectorAll('img').length).toBe(0);
    freshHidden.unmount();
  });

  it('SettingsPanel renders continuous font-scale sliders with live preview, pushColorStyle selector, and standalone hideHotThumbnails toggle (without listDensity)', () => {
    seedPersistedState({ favorites: ['Tech_Job'] });
    const view = renderWithStore(<SettingsPanel />);

    // 1. Font scale slider & reset button visibility
    const slider = view.container.querySelector<HTMLInputElement>(
      '[data-testid="settings-font-scale-slider"]',
    )!;
    expect(slider).not.toBeNull();
    expect(slider.min).toBe('75');
    expect(slider.max).toBe('150');
    expect(slider.step).toBe('5');
    expect(slider.value).toBe('100');
    expect(view.container.querySelector('[data-testid="settings-font-scale-reset"]')).toBeNull();

    // Update slider to 120%
    const setRange = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setRange.call(slider, '120');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(view.container.querySelector('[data-testid="settings-font-scale-value"]')?.textContent).toBe('120%');
    expect(document.documentElement.style.getPropertyValue('--list-font-scale')).toBe('1.2');
    expect(document.documentElement.style.getPropertyValue('--article-font-scale')).toBe('1.2');
    expect(view.container.querySelector('[data-testid="settings-font-scale-reset"]')).not.toBeNull();

    // 2. Independent article font scale toggle
    expect(view.container.querySelector('[data-testid="settings-article-font-scale-slider"]')).toBeNull();
    const articleToggle = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="settings-article-font-scale-toggle"]',
    )!;
    act(() => {
      articleToggle.click();
    });
    const articleSlider = view.container.querySelector<HTMLInputElement>(
      '[data-testid="settings-article-font-scale-slider"]',
    )!;
    expect(articleSlider).not.toBeNull();
    expect(articleSlider.value).toBe('120');

    act(() => {
      setRange.call(articleSlider, '140');
      articleSlider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.documentElement.style.getPropertyValue('--article-font-scale')).toBe('1.4');
    expect(document.documentElement.style.getPropertyValue('--list-font-scale')).toBe('1.2');

    // Toggle OFF re-links article font scale to fontScale
    act(() => {
      articleToggle.click();
    });
    expect(view.container.querySelector('[data-testid="settings-article-font-scale-slider"]')).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--article-font-scale')).toBe('1.2');

    // Reset main slider back to 100%
    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="settings-font-scale-reset"]')!.click();
    });
    expect(document.documentElement.style.getPropertyValue('--list-font-scale')).toBe('1');

    // 3. Push color style reflects in both the dedicated card preview and font live preview
    const cardPreviewPush = view.container.querySelector<HTMLElement>(
      '[data-testid="settings-push-color-preview"]',
    )!;
    const previewPush = view.container.querySelector<HTMLElement>(
      '[data-testid="settings-preview-push-line"]',
    )!;
    expect(cardPreviewPush).not.toBeNull();
    expect(cardPreviewPush.getAttribute('data-push-color-style')).toBe('modern');
    expect(cardPreviewPush.innerHTML).toContain('text-emerald-400');
    expect(cardPreviewPush.innerHTML).toContain('text-rose-400');
    expect(cardPreviewPush.innerHTML).toContain('text-[var(--text-push-author)]');
    expect(cardPreviewPush.innerHTML).toContain('text-[var(--accent-strong)]');
    expect(cardPreviewPush.innerHTML).toContain('text-[var(--text-primary)]');
    expect(cardPreviewPush.innerHTML).not.toMatch(/text-\[\d+px\]/);

    expect(previewPush.getAttribute('data-push-color-style')).toBe('modern');
    expect(previewPush.innerHTML).toContain('text-emerald-400');
    expect(previewPush.innerHTML).toContain('text-[var(--text-push-author)]');
    expect(previewPush.innerHTML).toContain('text-[var(--text-primary)]');
    expect(previewPush.innerHTML).not.toContain('text-[var(--text-secondary)]');

    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="settings-push-color-style-classic"]')!
        .click();
    });
    expect(cardPreviewPush.getAttribute('data-push-color-style')).toBe('classic');
    expect(cardPreviewPush.innerHTML).toContain('--ansi-hl');
    expect(cardPreviewPush.innerHTML).toContain('--ansi-f1-hl');
    expect(cardPreviewPush.innerHTML).toContain('--ansi-f3-hl');
    expect(cardPreviewPush.innerHTML).toContain('--ansi-f3');
    expect(previewPush.getAttribute('data-push-color-style')).toBe('classic');
    expect(previewPush.innerHTML).toContain('--ansi-hl');
    expect(previewPush.innerHTML).toContain('--ansi-f3-hl');
    expect(previewPush.innerHTML).toContain('--ansi-f3');

    // 3b. Mobile reader bottom dock handedness selector & strictly non-interactive combined preview
    const combinedPreview = view.container.querySelector<HTMLElement>(
      '[data-testid="settings-reader-appearance-preview"]',
    )!;
    expect(combinedPreview).not.toBeNull();
    expect(combinedPreview.getAttribute('aria-hidden')).toBe('true');
    expect(combinedPreview.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['pointer-events-none', 'select-none']),
    );
    expect(
      combinedPreview.querySelectorAll('button, input, textarea, a, select, [tabindex]').length,
    ).toBe(0);

    const dockPreview = view.container.querySelector<HTMLElement>(
      '[data-testid="settings-reader-dock-preview"]',
    )!;
    const dockActionsPreview = view.container.querySelector<HTMLElement>(
      '[data-testid="settings-reader-dock-actions-preview"]',
    )!;
    expect(dockPreview.getAttribute('data-dock-side')).toBe('right');
    expect(dockActionsPreview.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['order-last', 'flex-row']),
    );

    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="settings-reader-dock-side-left"]')!
        .click();
    });
    expect(dockPreview.getAttribute('data-dock-side')).toBe('left');
    expect(dockActionsPreview.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['order-first', 'flex-row-reverse']),
    );

    // 3c. Merge consecutive pushes toggle (defaults ON, switches cleanly)
    const mergeToggle = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="settings-merge-consecutive-pushes"]',
    )!;
    expect(mergeToggle).not.toBeNull();
    expect(mergeToggle.getAttribute('aria-checked')).toBe('true');
    act(() => {
      mergeToggle.click();
    });
    expect(mergeToggle.getAttribute('aria-checked')).toBe('false');

    // 3d. Highlight same-IP pushes toggle (defaults OFF, switches cleanly & persists) (#66)
    const sameIpToggle = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="settings-highlight-same-ip-pushes"]',
    )!;
    expect(sameIpToggle).not.toBeNull();
    expect(sameIpToggle.getAttribute('aria-checked')).toBe('false');
    act(() => {
      sameIpToggle.click();
    });
    expect(sameIpToggle.getAttribute('aria-checked')).toBe('true');

    // 4. List density selector is removed; standalone hideHotThumbnails toggle is always visible
    expect(view.container.querySelector('[data-testid="settings-list-density"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="settings-hide-hot-thumbs-ultra"]')).toBeNull();

    const thumbToggle = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="settings-hide-hot-thumbs"]',
    )!;
    expect(thumbToggle).not.toBeNull();
    expect(thumbToggle.getAttribute('aria-checked')).toBe('false');

    act(() => {
      thumbToggle.click();
    });
    expect(thumbToggle.getAttribute('aria-checked')).toBe('true');

    // Zero hardcoded px text sizes inside the font preview
    expect(
      view.container.querySelector('[data-testid="settings-font-preview"]')!.innerHTML,
    ).not.toMatch(/text-\[\d+px\]/);

    view.unmount();

    const persisted = JSON.parse(window.localStorage.getItem('minptt_state_v1') || '{}') as {
      settings?: { highlightSameIpPushes?: boolean };
    };
    expect(persisted.settings?.highlightSameIpPushes).toBe(true);
    const rehydrated = renderWithStore(<SettingsPanel />);
    expect(
      rehydrated.container
        .querySelector('[data-testid="settings-highlight-same-ip-pushes"]')
        ?.getAttribute('aria-checked'),
    ).toBe('true');
    const previewMeta = rehydrated.container.querySelector('[data-testid="settings-preview-list-meta"]')!;
    expect(previewMeta).not.toBeNull();
    expect(previewMeta.className).toContain('flex');
    const previewSpans = previewMeta.querySelectorAll('span');
    expect(previewSpans[0]?.textContent).toBe('MinPtt');
    expect(previewSpans[1]?.textContent).toBe('12/28');
    expect(previewSpans[1]?.className).toContain('ml-auto');
    expect(previewSpans[1]?.className).toContain('text-right');
    // Thread tracking toggles (#61) default ON and toggle cleanly
    for (const tid of [
      'settings-auto-track-posts',
      'settings-auto-track-pushes',
      'settings-notify-tracked-updates',
    ]) {
      const btn = rehydrated.container.querySelector<HTMLButtonElement>(`[data-testid="${tid}"]`)!;
      expect(btn).not.toBeNull();
      expect(btn.getAttribute('aria-checked')).toBe('true');
      act(() => {
        btn.click();
      });
      expect(btn.getAttribute('aria-checked')).toBe('false');
    }
    rehydrated.unmount();
  });

  it('areHotGroupedSectionPropsEqual skips re-render when isRead/isBookmarked change only for an unrelated board', () => {
    const group = {
      key: 'nba',
      board: 'NBA',
      maxHotScore: 100,
      articles: [
        { board: 'NBA', id: 'M.1.A.1' },
        { board: 'NBA', id: 'M.2.A.2' },
      ],
    } as unknown as Parameters<typeof areHotGroupedSectionPropsEqual>[0]['group'];
    const shared = {
      group,
      isExpanded: false,
      selectedArticleKey: null,
      fontSize: 'md' as const,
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
    const readA = new Set(['stock:M.999.A.1']);
    const readB = new Set(['stock:M.999.A.1', 'stock:M.998.A.2']);
    const bmA = new Set<string>();
    const bmB = new Set(['gossiping:M.777.A.1']);

    expect(
      areHotGroupedSectionPropsEqual(
        { ...shared, isRead: (b, i) => readA.has(`${b.toLowerCase()}:${i}`), isBookmarked: (b, i) => bmA.has(`${b.toLowerCase()}:${i}`) },
        { ...shared, isRead: (b, i) => readB.has(`${b.toLowerCase()}:${i}`), isBookmarked: (b, i) => bmB.has(`${b.toLowerCase()}:${i}`) },
      ),
    ).toBe(true);

    // Flipping read status inside the same board MUST trigger re-render
    const readC = new Set(['stock:M.999.A.1', 'nba:M.2.A.2']);
    expect(
      areHotGroupedSectionPropsEqual(
        { ...shared, isRead: (b, i) => readB.has(`${b.toLowerCase()}:${i}`), isBookmarked: () => false },
        { ...shared, isRead: (b, i) => readC.has(`${b.toLowerCase()}:${i}`), isBookmarked: () => false },
      ),
    ).toBe(false);

    // Flipping bookmark status inside the same board MUST trigger re-render
    const bmC = new Set(['nba:M.1.A.1']);
    expect(
      areHotGroupedSectionPropsEqual(
        { ...shared, isRead: () => false, isBookmarked: (b, i) => bmB.has(`${b.toLowerCase()}:${i}`) },
        { ...shared, isRead: () => false, isBookmarked: (b, i) => bmC.has(`${b.toLowerCase()}:${i}`) },
      ),
    ).toBe(false);
  });

  it('scopes skipped 18+ boards banner to favorite boards in favorites mode and hides it when favorites contain no 18+ boards', () => {
    const articles = [makeHotArticle('NBA', 1, { hotScore: 400 })];
    const hotMeta = {
      scannedCount: 8,
      scannedBoards: ['NBA', 'iOS'],
      skippedOver18Boards: ['Gossiping', 'C_Chat', 'HatePolitics', 'Sex'],
      updatedAt: Date.now(),
    };

    // 1. Favorites without any 18+ boards -> banner MUST NOT render in favorites mode
    seedPersistedState({ favorites: ['NBA', 'iOS', 'Soft_Job'] });
    const cleanView = renderWithStore(
      <ArticleList {...makeDefaultListProps({ articles, hotMode: 'favorites', hotMeta })} />,
    );
    expect(cleanView.container.textContent).not.toContain('滿 18 歲並納入');
    expect(cleanView.container.textContent).not.toContain('已略過');
    cleanView.unmount();

    // 2. Favorites containing only Gossiping -> banner lists only Gossiping (not unrelated global 18+ boards)
    seedPersistedState({ favorites: ['NBA', 'Gossiping'] });
    const mixedFavView = renderWithStore(
      <ArticleList {...makeDefaultListProps({ articles, hotMode: 'favorites', hotMeta })} />,
    );
    expect(mixedFavView.container.textContent).toContain('已略過 Gossiping');
    expect(mixedFavView.container.textContent).not.toContain('C_Chat');
    expect(mixedFavView.container.textContent).not.toContain('等 4 個');
    expect(mixedFavView.container.textContent).toContain('滿 18 歲並納入');
    mixedFavView.unmount();

    // 3. Global "all" mode -> banner shows full global skipped list
    seedPersistedState({ favorites: ['NBA', 'iOS'] });
    const allView = renderWithStore(
      <ArticleList {...makeDefaultListProps({ articles, hotMode: 'all', hotMeta })} />,
    );
    expect(allView.container.textContent).toContain('已略過 Gossiping、C_Chat 等 4 個 18+ 看板');
    expect(allView.container.textContent).toContain('滿 18 歲並納入');
    allView.unmount();
  });

  it('applies unified tightened row spacing across grouped and mixed hot views without shrinking thumbnails', () => {
    mocks.hydrateHotThumbnails.mockImplementation((opts) => {
      opts.onBatch({
        'tech_job:M.1735000099.A.1': 'https://i.imgur.com/tight-thumb.jpg',
      });
      return () => {};
    });
    const articles = [
      makeHotArticle('Tech_Job', 1, {
        id: 'M.1735000099.A.1',
        title: '[新聞] 測試標題寬度與原尺寸縮圖保留',
        category: '新聞',
        pushRaw: '爆',
        pushScore: 100,
      }),
    ];

    // 1. Grouped view keeps rounded card, 2rem gutter, untouched w-16 thumb, and rounded-xl layout toggle
    seedPersistedState({
      favorites: ['Tech_Job'],
      settings: { hotFeedLayout: 'by-board', autoLoadImages: true },
    });
    const groupedView = renderWithStore(<ArticleList {...makeDefaultListProps({ articles })} />);
    const layoutToggle = groupedView.container.querySelector<HTMLElement>(
      '[data-testid="hot-layout-toggle"]',
    )!;
    expect(layoutToggle.className).toContain('rounded-xl');
    expect(layoutToggle.className).not.toContain('rounded-full');
    const section = groupedView.container.querySelector<HTMLElement>(
      '[data-testid="hot-board-section-Tech_Job"]',
    )!;
    expect(section.parentElement?.className).toContain('px-[6px]');
    expect(section.className).toContain('rounded-[12px]');
    const groupedRow = section.querySelector<HTMLButtonElement>('[data-article-key]')!;
    expect(groupedRow.className).toContain('min-h-[4rem]');
    expect(groupedRow.className).toContain('pl-[5px]');
    expect(groupedRow.className).toContain('pr-[8px]');
    expect(groupedRow.className).toContain('gap-[6px]');
    const groupedGutter = groupedRow.querySelector('[data-testid="article-row-gutter"]')!;
    expect(groupedGutter.className).toContain('2rem');
    expect(groupedRow.querySelector('.h-12.w-16')).not.toBeNull();
    groupedView.unmount();

    // 2. Mixed layout shares the exact same 2rem gutter, horizontal inset, and min-h-[4rem] height
    seedPersistedState({
      favorites: ['Tech_Job'],
      settings: { hotFeedLayout: 'mixed', autoLoadImages: true },
    });
    const mixedView = renderWithStore(<ArticleList {...makeDefaultListProps({ articles })} />);
    const mixedRow = mixedView.container.querySelector<HTMLButtonElement>('[data-article-key]')!;
    expect(mixedRow.className).toContain('min-h-[4rem]');
    expect(mixedRow.className).toContain('pl-[5px]');
    expect(mixedRow.className).toContain('pr-[8px]');
    expect(mixedRow.className).toContain('gap-[6px]');
    expect(mixedRow.querySelector('[data-testid="article-row-gutter"]')?.className).toContain(
      '2rem',
    );
    expect(mixedRow.querySelector('.h-12.w-16')).not.toBeNull();
    mixedView.unmount();
  });
});

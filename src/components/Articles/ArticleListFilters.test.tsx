// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOT_ARTICLES_BOARD,
  type ArticleSummary,
  type HotArticleItem,
} from '../../../shared/types';
import {
  buildCategorySearchQuery,
  categoriesMatch,
  createFilterDockScrollState,
  getArticleThreadKey,
  getHorizontalFadeClass,
  normalizeThreadTitleText,
  stepFilterDockScrollVisibility,
} from './articleListUtils';
import { getBoardCategorySeed } from '../../data/pttBoardCategorySeeds';
import { areHotGroupedSectionPropsEqual, PinnedArticleRow, type HotGroupedSectionProps } from './HotGroupedSection';
import { ArticleRow } from './ArticleRow';
import {
  clearAllSearchHistory,
  getSearchHistorySnapshot,
  recordBoardArticleSearch,
  SEARCH_HISTORY_STORAGE_KEY,
} from '../../lib/searchHistory';
import { articleIdToAid } from '../../../shared/aid';
import { clearAllBackHandlers, dispatchBackButton } from '../../lib/backButton';

const mocks = vi.hoisted(() => ({
  bbsSnapshot: {
    status: 'logged_in' as const,
    statusMessage: '已登入',
    username: 'tester' as string | null,
    savedUsername: 'tester' as string | null,
    effectiveUsername: 'tester' as string | null,
    isAuthenticated: true,
    isReconnecting: false,
    accountState: 'connected' as const,
    hasSavedCredentials: true,
    savedAccounts: ['tester'],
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
    deleteArticle: vi.fn(async () => {}),
  },
}));

vi.mock('../../lib/hotThumbnailHydrator', () => ({
  getThumbCacheKey: (board: string, id: string) => `${board.toLowerCase()}:${id}`,
  hydrateHotThumbnails: vi.fn(() => () => {}),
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

import { AppStoreProvider } from '../../store/useAppStore';
import { ArticleList } from './ArticleList';
import { parseRecommendThreshold, withRecommendQuery } from './articleListUtils';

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

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function makeArticle(overrides: Partial<ArticleSummary> = {}): ArticleSummary {
  const id = overrides.id ?? 'M.1735000001.A.AAA';
  const board = overrides.board ?? 'Gossiping';
  return {
    id,
    board,
    title: '[問卦] 預設測試文章',
    category: '問卦',
    cleanTitle: '預設測試文章',
    isReply: false,
    author: 'user1',
    date: '12/27',
    pushRaw: '15',
    pushScore: 15,
    url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
    aid: articleIdToAid(id) ?? '#1Test0001',
    isPinned: false,
    isDeleted: false,
    ...overrides,
  };
}

function makeDefaultProps(
  overrides: Partial<React.ComponentProps<typeof ArticleList>> = {},
): React.ComponentProps<typeof ArticleList> {
  return {
    board: 'Gossiping',
    boardTitle: '綜合 ◎ 八卦板',
    articles: [
      makeArticle({
        id: 'M.1735000001.A.AAA',
        title: '[問卦] 百推爆文討論',
        category: '問卦',
        pushRaw: '爆',
        pushScore: 100,
        author: 'boomAuthor',
      }),
      makeArticle({
        id: 'M.1735000002.A.BBB',
        title: '[新聞] 三十五推焦點新聞',
        category: '新聞',
        pushRaw: '35',
        pushScore: 35,
        author: 'newsAuthor',
      }),
      makeArticle({
        id: 'M.1735000003.A.CCC',
        title: '[問卦] 一般十推討論',
        category: '問卦',
        pushRaw: '10',
        pushScore: 10,
        author: 'normalAuthor',
      }),
    ],
    pinnedArticles: [
      makeArticle({
        id: 'M.1730000001.A.PIN',
        title: '[公告] 八卦板規',
        category: '公告',
        isPinned: true,
        author: 'modUser',
      }),
    ],
    selectedArticleKey: null,
    loading: false,
    loadingMore: false,
    error: null,
    requiresOver18: false,
    activeQuery: '',
    hasMore: false,
    isHotFeed: false,
    isVisible: true,
    onSelectArticle: vi.fn(),
    onRefresh: vi.fn(),
    onLoadMore: vi.fn(),
    onSearch: vi.fn(),
    onConfirmOver18: vi.fn(),
    onJumpToArticle: vi.fn(),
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

describe('ArticleList filters, search presets, #AID/URL jump, Escape, Over-18 & font scaling', () => {
  beforeEach(() => {
    const mem = createMemoryStorage();
    Object.defineProperty(window, 'localStorage', {
      value: mem,
      configurable: true,
      writable: true,
    });
    clearAllBackHandlers();
  });

  afterEach(() => {
    clearAllBackHandlers();
    document.body.innerHTML = '';
  });

  it('filters board articles via board-category-strip pills (全部, 爆, 30推+, dynamic categories)', () => {
    const view = renderWithStore(<ArticleList {...makeDefaultProps()} />);
    const strip = view.container.querySelector('[data-testid="board-category-strip"]')!;
    expect(strip).not.toBeNull();

    const getRowTexts = () =>
      Array.from(view.container.querySelectorAll('[data-testid="article-list-items"] button')).map(
        (b) => b.textContent || '',
      );

    expect(getRowTexts()).toHaveLength(3);

    // Click 爆 pill -> only pushScore >= 100
    const boomPill = Array.from(strip.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '爆',
    )!;
    act(() => boomPill.click());
    expect(getRowTexts()).toHaveLength(1);
    expect(getRowTexts()[0]).toContain('百推爆文討論');

    // Click 30推+ pill -> pushScore >= 30 (2 articles)
    const hot30Pill = Array.from(strip.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '30推+',
    )!;
    act(() => hot30Pill.click());
    expect(getRowTexts()).toHaveLength(2);

    // Click dynamic category pill 新聞 -> only 新聞
    const newsPill = Array.from(strip.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '新聞',
    )!;
    act(() => newsPill.click());
    expect(getRowTexts()).toHaveLength(1);
    expect(getRowTexts()[0]).toContain('三十五推焦點新聞');

    // Clicking active dynamic category pill again toggles back to 全部
    act(() => newsPill.click());
    expect(getRowTexts()).toHaveLength(3);

    view.unmount();
  });

  it('applies search presets (recommend:100 submits immediately; author: populates input for typing)', () => {
    const onSearch = vi.fn();
    const view = renderWithStore(<ArticleList {...makeDefaultProps({ onSearch })} />);

    const searchToggle = view.container.querySelector(
      'button[aria-label="搜尋看板文章"]',
    ) as HTMLButtonElement;
    act(() => searchToggle.click());

    const input = view.container.querySelector(
      'input[placeholder*="搜尋標題"]',
    ) as HTMLInputElement;
    expect(input).not.toBeNull();

    // Clicking 爆文 (100+) sets input AND invokes onSearch('recommend:100')
    const boomPreset = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('爆文 (100+)'),
    ) as HTMLButtonElement;
    act(() => boomPreset.click());
    expect(input.value).toBe('recommend:100');
    expect(onSearch).toHaveBeenCalledWith('recommend:100');

    // Clicking 依作者搜 populates 'author:' WITHOUT triggering an empty onSearch
    onSearch.mockClear();
    const authorPreset = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('依作者搜'),
    ) as HTMLButtonElement;
    act(() => authorPreset.click());
    expect(input.value).toBe('author:');
    expect(onSearch).not.toHaveBeenCalled();

    // Typing an author ID and submitting calls onSearch('author:alice')
    act(() => setNativeInputValue(input, 'author:alice'));
    act(() => {
      input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onSearch).toHaveBeenCalledWith('author:alice');

    view.unmount();
  });

  it('detects #AID and full PTT URLs in search input and triggers onJumpToArticle instead of board search', () => {
    const onSearch = vi.fn();
    const onJumpToArticle = vi.fn();
    const targetId = 'M.1735000001.A.AAA';
    const targetAid = articleIdToAid(targetId)!;

    const view = renderWithStore(
      <ArticleList {...makeDefaultProps({ onSearch, onJumpToArticle })} />,
    );

    const searchToggle = view.container.querySelector(
      'button[aria-label="搜尋看板文章"]',
    ) as HTMLButtonElement;
    act(() => searchToggle.click());

    // 1. Board-relative #AID jump
    const input = view.container.querySelector(
      'input[placeholder*="搜尋標題"]',
    ) as HTMLInputElement;
    act(() => setNativeInputValue(input, targetAid));
    expect(view.container.textContent).toContain(`直達文章：Gossiping · ${targetAid}`);

    act(() => {
      input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onJumpToArticle).toHaveBeenCalledWith('Gossiping', targetId);
    expect(onSearch).not.toHaveBeenCalled();
    // Search bar closes cleanly after jump
    expect(view.container.querySelector('input[placeholder*="搜尋標題"]')).toBeNull();

    // 2. Full PTT URL jump to another board
    act(() => searchToggle.click());
    const input2 = view.container.querySelector(
      'input[placeholder*="搜尋標題"]',
    ) as HTMLInputElement;
    act(() =>
      setNativeInputValue(input2, 'https://www.ptt.cc/bbs/Stock/M.1735000002.A.BBB.html'),
    );
    expect(view.container.textContent).toContain('直達文章：Stock ·');
    act(() => {
      input2.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onJumpToArticle).toHaveBeenCalledWith('Stock', 'M.1735000002.A.BBB');
    expect(onSearch).not.toHaveBeenCalled();

    view.unmount();
  });

  it('closes search input on Escape key press and clears active query if present', () => {
    const onSearch = vi.fn();
    const view = renderWithStore(
      <ArticleList {...makeDefaultProps({ activeQuery: '關鍵字', onSearch })} />,
    );

    // Search bar starts open when activeQuery is set
    const input = view.container.querySelector(
      'input[placeholder*="搜尋標題"]',
    ) as HTMLInputElement;
    expect(input).not.toBeNull();

    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(view.container.querySelector('input[placeholder*="搜尋標題"]')).toBeNull();
    expect(onSearch).toHaveBeenCalledWith('');

    // Re-open search without activeQuery and press Escape on window -> closes without firing onSearch('')
    onSearch.mockClear();
    view.rerender(<ArticleList {...makeDefaultProps({ activeQuery: '', onSearch })} />);
    const searchToggle = view.container.querySelector(
      'button[aria-label="搜尋看板文章"]',
    ) as HTMLButtonElement;
    act(() => searchToggle.click());
    expect(view.container.querySelector('input[placeholder*="搜尋標題"]')).not.toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(view.container.querySelector('input[placeholder*="搜尋標題"]')).toBeNull();
    expect(onSearch).not.toHaveBeenCalled();

    view.unmount();
  });

  it('renders Over-18 confirmation UI and invokes onConfirmOver18 when confirmed', () => {
    const onConfirmOver18 = vi.fn();
    const view = renderWithStore(
      <ArticleList
        {...makeDefaultProps({
          board: 'Gossiping',
          requiresOver18: true,
          onConfirmOver18,
        })}
      />,
    );

    expect(view.container.textContent).toContain('看板「Gossiping」包含十八歲以上內容');
    expect(view.container.querySelector('[data-testid="board-category-strip"]')).toBeNull();

    const confirmBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('我已年滿 18 歲，進入看板'),
    ) as HTMLButtonElement;
    expect(confirmBtn).toBeTruthy();

    act(() => confirmBtn.click());
    expect(onConfirmOver18).toHaveBeenCalledTimes(1);

    view.unmount();
  });

  it('scales PinnedArticleRow, ArticleRow, and HotGroupedSection via --list-font-scale without double-scaling or px text sizes', () => {
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        favorites: ['Stock'],
        settings: {
          theme: 'dark',
          fontSize: 'xl',
          autoLoadImages: true,
          reverseArticleList: false,
          over18Confirmed: true,
          hotFeedLayout: 'by-board',
        },
      }),
    );

    // 1. Regular board: legacy xl migrates to 1.3 and rows stay anchored at md baseline * var(--list-font-scale,1)
    const boardView = renderWithStore(<ArticleList {...makeDefaultProps()} />);
    expect(document.documentElement.style.getPropertyValue('--list-font-scale')).toBe('1.3');
    expect(document.documentElement.style.getPropertyValue('--article-font-scale')).toBe('1.3');

    const pinnedToggle = boardView.container.querySelector(
      '[data-testid="pinned-articles-section"] button',
    ) as HTMLButtonElement;
    act(() => pinnedToggle.click());

    const pinnedButtons = boardView.container.querySelectorAll(
      '[data-testid="pinned-articles-section"] button',
    );
    const pinnedRow = pinnedButtons[1] as HTMLButtonElement;
    expect(pinnedRow.innerHTML).toContain('text-[length:calc(0.8125rem*var(--list-font-scale,1))]');
    expect(pinnedRow.innerHTML).toContain('text-[length:calc(0.71875rem*var(--list-font-scale,1))]');
    expect(pinnedRow.innerHTML).not.toMatch(/text-\[\d+px\]/);

    const firstRow = boardView.container.querySelector(
      '[data-testid="article-list-items"] button',
    ) as HTMLButtonElement;
    expect(firstRow.innerHTML).toContain('text-[length:calc(0.90625rem*var(--list-font-scale,1))]');
    expect(firstRow.innerHTML).toContain('text-[length:calc(0.71875rem*var(--list-font-scale,1))]');
    expect(firstRow.innerHTML).toContain('text-[length:calc(0.6875rem*var(--list-font-scale,1))]');
    expect(firstRow.innerHTML).not.toMatch(/text-\[\d+px\]/);
    boardView.unmount();

    // 2. Hot Grouped view: HotGroupedSection header scales via --list-font-scale
    const hotItem: HotArticleItem = {
      ...makeArticle({ board: 'Stock', id: 'M.1735000010.A.STK', title: '[標的] 台積電' }),
      hotScore: 250,
      ageHours: 1,
      createdAt: Math.floor(Date.now() / 1000) - 3600,
    };
    const hotView = renderWithStore(
      <ArticleList
        {...makeDefaultProps({
          board: HOT_ARTICLES_BOARD,
          isHotFeed: true,
          hotMode: 'favorites',
          articles: [hotItem],
          pinnedArticles: [],
          hotBoards: [
            {
              name: 'Stock',
              title: '股板 ◎ 股票討論',
              className: '學術',
              nuser: 5000,
              nuserRaw: '爆',
            },
          ],
        })}
      />,
    );

    const stockSection = hotView.container.querySelector(
      '[data-testid="hot-board-section-Stock"]',
    ) as HTMLElement;
    expect(stockSection).not.toBeNull();
    expect(stockSection.querySelector('h2')?.className).toContain(
      'text-[length:calc(0.9375rem*var(--list-font-scale,1))]',
    );
    expect(stockSection.innerHTML).toContain(
      'text-[length:calc(0.78125rem*var(--list-font-scale,1))]',
    );
    expect(stockSection.innerHTML).not.toMatch(/text-\[\d+px\]/);
    hotView.unmount();
  });

  it('renders unified row spacing on board and pinned rows regardless of legacy persisted listDensity', () => {
    const view = renderWithStore(<ArticleList {...makeDefaultProps()} />);
    const row = view.container.querySelector(
      '[data-testid="article-list-items"] button',
    ) as HTMLButtonElement;
    expect(row.getAttribute('data-density')).toBeNull();
    expect(row.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['py-2.5', 'pl-[5px]', 'pr-[8px]', 'gap-[6px]']),
    );
    expect(row.querySelector('[data-testid="article-row-gutter"]')?.className).toContain('2rem');
    view.unmount();

    // Legacy persisted listDensity values are safely ignored without changing row layout
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ settings: { listDensity: 'ultra' } }),
    );
    const legacyView = renderWithStore(<ArticleList {...makeDefaultProps()} />);
    const legacyRow = legacyView.container.querySelector(
      '[data-testid="article-list-items"] button',
    ) as HTMLButtonElement;
    expect(legacyRow.getAttribute('data-density')).toBeNull();
    expect(legacyRow.className.split(/\s+/)).toContain('py-2.5');
    expect(legacyRow.className).not.toContain('min-h-[4rem]');

    const pinnedToggle = legacyView.container.querySelector(
      '[data-testid="pinned-articles-section"] button',
    ) as HTMLButtonElement;
    act(() => pinnedToggle.click());
    const pinnedRow = legacyView.container.querySelectorAll(
      '[data-testid="pinned-articles-section"] button',
    )[1] as HTMLButtonElement;
    expect(pinnedRow.getAttribute('data-density')).toBeNull();
    expect(pinnedRow.className.split(/\s+/)).toContain('py-2');
    legacyView.unmount();
  });

  it('applies --text-read and data-read to read ArticleRow and PinnedArticleRow in both normal and reversed modes (#51)', () => {
    const props = makeDefaultProps();
    const firstArt = props.articles[0];
    const firstPinned = props.pinnedArticles[0];
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        readIds: {
          [`${firstArt.board.toLowerCase()}:${firstArt.id}`]: Date.now(),
          [`${firstPinned.board.toLowerCase()}:${firstPinned.id}`]: Date.now(),
        },
      }),
    );

    const view = renderWithStore(<ArticleList {...props} />);
    const rows = view.container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="article-list-items"] button',
    );
    expect(rows[0].getAttribute('data-read')).toBe('true');
    expect(rows[0].innerHTML).toContain('text-[var(--text-read)]');
    if (rows[1]) {
      expect(rows[1].getAttribute('data-read')).toBe('false');
      expect(rows[1].innerHTML).toContain('text-[var(--text-primary)]');
    }

    const pinnedToggle = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="pinned-articles-section"] button',
    )!;
    act(() => pinnedToggle.click());
    const pinnedRow = view.container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="pinned-articles-section"] button',
    )[1];
    expect(pinnedRow.getAttribute('data-read')).toBe('true');
    expect(pinnedRow.innerHTML).toContain('text-[var(--text-read)]');
    view.unmount();

    // Reversed mode renders PinnedArticleRow at the bottom with the same read state
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        settings: { reverseArticleList: true },
        readIds: {
          [`${firstPinned.board.toLowerCase()}:${firstPinned.id}`]: Date.now(),
        },
      }),
    );
    const revView = renderWithStore(<ArticleList {...props} />);
    const revPinnedToggle = revView.container.querySelector<HTMLButtonElement>(
      '[data-testid="pinned-articles-section"] button',
    )!;
    act(() => revPinnedToggle.click());
    const revPinnedRow = revView.container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="pinned-articles-section"] button',
    )[1];
    expect(revPinnedRow.getAttribute('data-read')).toBe('true');
    expect(revPinnedRow.innerHTML).toContain('text-[var(--text-read)]');
    revView.unmount();
  });

  it('supports per-board customizable push threshold (#56) with presets, custom input, persistence, and reset', () => {
    const articles = [
      { ...makeDefaultProps().articles[0], id: 'M.1.A.1', board: 'C_Chat', title: '[閒聊] 五推文', pushRaw: '5', pushScore: 5 },
      { ...makeDefaultProps().articles[0], id: 'M.1.A.2', board: 'C_Chat', title: '[閒聊] 十二推文', pushRaw: '12', pushScore: 12 },
      { ...makeDefaultProps().articles[0], id: 'M.1.A.3', board: 'C_Chat', title: '[閒聊] 十八推文', pushRaw: '18', pushScore: 18 },
      { ...makeDefaultProps().articles[0], id: 'M.1.A.4', board: 'C_Chat', title: '[閒聊] 三十五推文', pushRaw: '35', pushScore: 35 },
    ];
    const view = renderWithStore(<ArticleList {...makeDefaultProps({ board: 'C_Chat', articles })} />);
    const getRowTexts = () =>
      Array.from(view.container.querySelectorAll('[data-testid="article-list-items"] button')).map(
        (b) => b.textContent || '',
      );

    // Default threshold is 30推+
    const getPill = () =>
      view.container.querySelector<HTMLButtonElement>('[data-testid="board-push-threshold-pill"]')!;
    expect(getPill().textContent?.trim()).toBe('30推+');

    // Open threshold sheet & select 10推+ -> activates filter and shows 3 articles (>= 10)
    const trigger = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="board-push-threshold-trigger"]',
    )!;
    act(() => trigger.click());
    expect(view.container.querySelector('[data-testid="push-threshold-sheet"]')).not.toBeNull();
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="push-threshold-preset-10"]')!
        .click();
    });
    expect(view.container.querySelector('[data-testid="push-threshold-sheet"]')).toBeNull();
    expect(getPill().textContent?.trim()).toBe('10推+');
    expect(getRowTexts()).toHaveLength(3);

    // Clicking active pill toggles back to all
    act(() => getPill().click());
    expect(getRowTexts()).toHaveLength(4);

    // Enter custom value 15 -> shows 2 articles (>= 15)
    act(() => trigger.click());
    const input = view.container.querySelector<HTMLInputElement>('input[aria-label="自訂推數"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(input, '15');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(getPill().textContent?.trim()).toBe('15推+');
    expect(getRowTexts()).toHaveLength(2);

    // Other boards keep independent default (30推+)
    const gossipArticles = articles.map((a) => ({ ...a, board: 'Gossiping' }));
    view.unmount();
    const gossipView = renderWithStore(
      <ArticleList {...makeDefaultProps({ board: 'Gossiping', articles: gossipArticles })} />,
    );
    expect(
      gossipView.container
        .querySelector<HTMLButtonElement>('[data-testid="board-push-threshold-pill"]')!
        .textContent?.trim(),
    ).toBe('30推+');
    gossipView.unmount();

    // Returning to C_Chat preserves 15推+ and reset restores 30推+
    const cchatAgain = renderWithStore(
      <ArticleList {...makeDefaultProps({ board: 'C_Chat', articles })} />,
    );
    expect(
      cchatAgain.container
        .querySelector<HTMLButtonElement>('[data-testid="board-push-threshold-pill"]')!
        .textContent?.trim(),
    ).toBe('15推+');
    act(() => {
      cchatAgain.container
        .querySelector<HTMLButtonElement>('[data-testid="board-push-threshold-trigger"]')!
        .click();
    });
    act(() => {
      cchatAgain.container
        .querySelector<HTMLButtonElement>('[data-testid="push-threshold-reset"]')!
        .click();
    });
    expect(
      cchatAgain.container
        .querySelector<HTMLButtonElement>('[data-testid="board-push-threshold-pill"]')!
        .textContent?.trim(),
    ).toBe('30推+');
    cchatAgain.unmount();
  });

  it('supports mark-read-up-to watermark (#57) with normal/reversed copy, undo, persistence, and pinned/hot/search exclusions', () => {
    const base = makeDefaultProps().articles[0];
    const articles = [
      { ...base, id: 'M.1700000400.A.004', board: 'MobileComm', title: '[閒聊] 最新一', pushScore: 100, pushRaw: '爆' },
      { ...base, id: 'M.1700000300.A.003', board: 'MobileComm', title: '[情報] 最新二', pushScore: 20, pushRaw: '20' },
      { ...base, id: 'M.1700000200.A.002', board: 'MobileComm', title: '[討論] 分界篇', pushScore: 10, pushRaw: '10' },
      { ...base, id: 'M.1700000100.A.001', board: 'MobileComm', title: '[問題] 更舊篇', pushScore: 5, pushRaw: '5' },
    ];
    const pinned = [
      { ...base, id: 'M.1699000001.A.000', board: 'MobileComm', title: '[公告] 板規', category: '公告' },
    ];
    // Pre-mark the newest article as read (should flip back to unread after marking 分界篇!)
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        readIds: { 'mobilecomm:M.1700000400.A.004': Date.now() },
        history: [],
      }),
    );

    const onNotify = vi.fn();
    const view = renderWithStore(
      <ArticleList
        {...makeDefaultProps({ board: 'MobileComm', articles, pinnedArticles: pinned, onNotify })}
      />,
    );
    const getReadMap = () =>
      Object.fromEntries(
        Array.from(
          view.container.querySelectorAll<HTMLButtonElement>('[data-testid="article-list-items"] button'),
        ).map((b) => [b.getAttribute('data-article-key'), b.getAttribute('data-read')]),
      );

    expect(getReadMap()).toEqual({
      'MobileComm:M.1700000400.A.004': 'true',
      'MobileComm:M.1700000300.A.003': 'false',
      'MobileComm:M.1700000200.A.002': 'false',
      'MobileComm:M.1700000100.A.001': 'false',
    });

    // Right-click 分界篇 -> action sheet shows 標記看到這裡 with normal-order subtitle
    const pivotBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-article-key="MobileComm:M.1700000200.A.002"]',
    )!;
    act(() => {
      pivotBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const markBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="article-action-mark-read-up-to"]',
    )!;
    expect(markBtn).not.toBeNull();
    expect(markBtn.textContent).toContain('標記看到這裡');
    expect(markBtn.textContent).toContain('含這篇以下已讀，以上改未讀');

    // Click -> newer flips unread, pivot & older turn read, undo toast shown even when onNotify is passed
    act(() => markBtn.click());
    expect(getReadMap()).toEqual({
      'MobileComm:M.1700000400.A.004': 'false',
      'MobileComm:M.1700000300.A.003': 'false',
      'MobileComm:M.1700000200.A.002': 'true',
      'MobileComm:M.1700000100.A.001': 'true',
    });
    const toast = view.container.querySelector('[role="status"]')!;
    expect(toast.textContent).toContain('已標記看到這裡');

    // Click undo -> exact original read state restored
    const undoBtn = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="article-list-toast-action"]',
    )!;
    act(() => undoBtn.click());
    expect(getReadMap()).toEqual({
      'MobileComm:M.1700000400.A.004': 'true',
      'MobileComm:M.1700000300.A.003': 'false',
      'MobileComm:M.1700000200.A.002': 'false',
      'MobileComm:M.1700000100.A.001': 'false',
    });
    expect(onNotify).toHaveBeenCalledWith('ok', '已復原');

    // Pinned article does NOT show mark-read-up-to action
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="pinned-articles-section"] button')!
        .click();
    });
    const pinnedRow = view.container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="pinned-articles-section"] button',
    )[1];
    act(() => {
      pinnedRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(
      view.container.querySelector('[data-testid="article-action-mark-read-up-to"]'),
    ).toBeNull();
    view.unmount();

    // Reversed mode updates subtitle to 含這篇以上已讀，以下改未讀
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ settings: { reverseArticleList: true } }),
    );
    const revView = renderWithStore(
      <ArticleList {...makeDefaultProps({ board: 'MobileComm', articles })} />,
    );
    act(() => {
      revView.container
        .querySelector<HTMLButtonElement>('[data-article-key="MobileComm:M.1700000200.A.002"]')!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(
      revView.container.querySelector('[data-testid="article-action-mark-read-up-to"]')?.textContent,
    ).toContain('含這篇以上已讀，以下改未讀');
    revView.unmount();

    // Hot feed & active search hide the action
    const hotView = renderWithStore(
      <ArticleList {...makeDefaultProps({ board: '__hot__', isHotFeed: true, articles })} />,
    );
    act(() => {
      hotView.container
        .querySelector<HTMLButtonElement>('[data-article-key="MobileComm:M.1700000200.A.002"]')!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(
      hotView.container.querySelector('[data-testid="article-action-mark-read-up-to"]'),
    ).toBeNull();
    hotView.unmount();

    const searchView = renderWithStore(
      <ArticleList {...makeDefaultProps({ board: 'MobileComm', activeQuery: 'author:foo', articles })} />,
    );
    act(() => {
      searchView.container
        .querySelector<HTMLButtonElement>('[data-article-key="MobileComm:M.1700000200.A.002"]')!
        .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(
      searchView.container.querySelector('[data-testid="article-action-mark-read-up-to"]'),
    ).toBeNull();
    searchView.unmount();
  });

  it('stacks standard categories above push count, centers lone push count for uncategorized rows, and keeps wide categories inline', () => {
    const base = makeDefaultProps().articles[0];
    const articles: ArticleSummary[] = [
      { ...base, id: 'M.1.A.1', board: 'MobileComm', title: '[閒聊] 標準中文分類', category: '閒聊', pushRaw: '17', pushScore: 17 },
      { ...base, id: 'M.1.A.2', board: 'MobileComm', title: '[GKMS] 四碼英文分類', category: 'GKMS', pushRaw: '爆', pushScore: 100 },
      { ...base, id: 'M.1.A.3', board: 'MobileComm', title: '無分類文章標題', category: null, pushRaw: '23', pushScore: 23 },
      { ...base, id: 'M.1.A.4', board: 'MobileComm', title: '空白分類零推文', category: '   ', pushRaw: '', pushScore: 0 },
      { ...base, id: 'M.1.A.5', board: 'MobileComm', title: '(本文已被刪除) [foo]', category: null, pushRaw: '', pushScore: 0, isDeleted: true },
      { ...base, id: 'M.1.A.6', board: 'MobileComm', title: '[賣/台北/皆可] RTX 5090', category: '賣/台北/皆可', pushRaw: '5', pushScore: 5 },
      { ...base, id: 'M.1.A.7', board: 'MobileComm', title: 'Re: [討論] 回覆串', category: '討論', isReply: true, pushRaw: '-5', pushScore: -5 },
      { ...base, id: 'M.1.A.8', board: 'MobileComm', title: 'Re: 無分類回覆', category: null, isReply: true, pushRaw: '3', pushScore: 3 },
    ];
    const view = renderWithStore(<ArticleList {...makeDefaultProps({ board: 'MobileComm', articles })} />);
    const getRow = (id: string) =>
      view.container.querySelector<HTMLButtonElement>(`[data-article-key="MobileComm:${id}"]`)!;

    // 1. 2-CJK category stacks inside gutter above numeric push count
    const r1 = getRow('M.1.A.1');
    const g1 = r1.querySelector('[data-testid="article-row-gutter"]')!;
    expect(g1.querySelector('[data-testid="article-row-category"]')?.textContent).toBe('閒聊');
    expect(g1.querySelector('[data-testid="article-row-push-count"]')?.textContent).toBe('17');
    expect(g1.querySelector('[data-testid="article-row-push-count"]')?.className).toContain('0.875rem');
    expect(r1.querySelector('[data-testid="article-row-category-inline"]')).toBeNull();
    expect(r1.className).toContain('items-center');

    // 2. 4-ASCII category stacks; 爆 uses slightly smaller optical CJK size
    const r2 = getRow('M.1.A.2');
    const g2 = r2.querySelector('[data-testid="article-row-gutter"]')!;
    expect(g2.querySelector('[data-testid="article-row-category"]')?.textContent).toBe('GKMS');
    const push2 = g2.querySelector('[data-testid="article-row-push-count"]')!;
    expect(push2.textContent).toBe('爆');
    expect(push2.className).toContain('0.8125rem');
    expect(push2.className).toContain('text-rose-400');

    // 3. Uncategorized row omits category label and keeps the exact same centered gutter width
    const r3 = getRow('M.1.A.3');
    const g3 = r3.querySelector('[data-testid="article-row-gutter"]')!;
    expect(g3.querySelector('[data-testid="article-row-category"]')).toBeNull();
    expect(r3.querySelector('[data-testid="article-row-category-inline"]')).toBeNull();
    expect(g3.querySelector('[data-testid="article-row-push-count"]')?.textContent).toBe('23');
    expect(g3.className).toBe(g1.className);
    expect(r3.textContent).toContain('無分類文章標題');

    // 4. Whitespace-only category + 0 push & deleted row show muted en-dash without phantom category
    for (const id of ['M.1.A.4', 'M.1.A.5']) {
      const g = getRow(id).querySelector('[data-testid="article-row-gutter"]')!;
      expect(g.querySelector('[data-testid="article-row-category"]')).toBeNull();
      expect(g.querySelector('[data-testid="article-row-push-count"]')?.textContent).toBe('–');
    }

    // 5. Wide custom category (> 4 display columns) stays inline while push count centers in gutter
    const r6 = getRow('M.1.A.6');
    const g6 = r6.querySelector('[data-testid="article-row-gutter"]')!;
    expect(g6.querySelector('[data-testid="article-row-category"]')).toBeNull();
    expect(g6.querySelector('[data-testid="article-row-push-count"]')?.textContent).toBe('5');
    expect(r6.querySelector('[data-testid="article-row-category-inline"]')?.textContent).toBe('賣/台北/皆可');

    // 6. Reply keeps Re inline while stacking category; negative score uses muted slate
    const r7 = getRow('M.1.A.7');
    const g7 = r7.querySelector('[data-testid="article-row-gutter"]')!;
    expect(g7.querySelector('[data-testid="article-row-category"]')?.textContent).toBe('討論');
    expect(g7.querySelector('[data-testid="article-row-push-count"]')?.className).toContain('text-slate-400');
    expect(r7.textContent).toContain('Re');
    expect(r7.textContent).toContain('回覆串');

    // 7. Uncategorized reply strips duplicate leading "Re:" so only the Re badge shows
    const r8 = getRow('M.1.A.8');
    expect(r8.querySelector('[data-testid="article-row-category"]')).toBeNull();
    expect(r8.textContent).toContain('Re');
    expect(r8.textContent).toContain('無分類回覆');
    expect(r8.textContent).not.toContain('Re:');

    view.unmount();
  });

  it('right-aligns dates with AID inside a shared ml-auto wrapper on board rows while keeping hot-feed dates inline (Issue #70)', () => {
    const base = makeDefaultProps().articles[0];
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        bookmarks: [
          {
            id: 'M.1.A.1',
            board: 'MobileComm',
            title: '[情報] 已收藏文章',
            author: 'Kay731',
            date: '12/29',
            savedAt: Date.now(),
          },
        ],
      }),
    );
    const articles: ArticleSummary[] = [
      { ...base, id: 'M.1.A.1', board: 'MobileComm', title: '[情報] 已收藏文章', category: '情報', author: 'Kay731', date: '12/29', aid: '#1hC7IIek', pushRaw: '31', pushScore: 31 },
      { ...base, id: 'M.1.A.2', board: 'MobileComm', title: '(本文已被移除) <mod>', category: null, author: '-', date: '12/29', aid: '', isDeleted: true, pushRaw: '', pushScore: 0 },
      { ...base, id: 'M.1.A.3', board: 'MobileComm', title: '[閒聊] 無日期無AID', category: '閒聊', author: 'alice', date: '', aid: '', pushRaw: '1', pushScore: 1 },
    ];
    const boardView = renderWithStore(
      <ArticleList {...makeDefaultProps({ board: 'MobileComm', articles })} />,
    );

    const r1 = boardView.container.querySelector('[data-article-key="MobileComm:M.1.A.1"]')!;
    const trail1 = r1.querySelector('[data-testid="article-row-meta-trail"]')!;
    expect(trail1).not.toBeNull();
    expect(trail1.className).toContain('ml-auto');
    expect(trail1.className).toContain('shrink-0');
    expect(trail1.textContent).toBe('#1hC7IIek12/29');
    const aidSpan = trail1.querySelector('span')!;
    expect(aidSpan.className).toContain('hidden');
    expect(aidSpan.className).not.toContain('ml-auto');
    const date1 = trail1.querySelector('[data-testid="article-row-date"]')!;
    expect(date1.textContent).toBe('12/29');
    expect(date1.className).toContain('text-right');
    // Bookmark icon stays outside the right-aligned trail next to the author
    const bmIcon = r1.querySelector('[aria-label="已收藏"]')!;
    expect(bmIcon).not.toBeNull();
    expect(trail1.contains(bmIcon)).toBe(false);
    // No middot separator on board rows
    expect(r1.querySelector('span[aria-hidden="true"]')).toBeNull();

    // Deleted row still aligns date flush right without AID
    const r2 = boardView.container.querySelector('[data-article-key="MobileComm:M.1.A.2"]')!;
    const trail2 = r2.querySelector('[data-testid="article-row-meta-trail"]')!;
    expect(trail2.className).toContain('ml-auto');
    expect(trail2.textContent).toBe('12/29');

    // Empty date and empty AID omit the trailing wrapper
    const r3 = boardView.container.querySelector('[data-article-key="MobileComm:M.1.A.3"]')!;
    expect(r3.querySelector('[data-testid="article-row-meta-trail"]')).toBeNull();
    boardView.unmount();

    // Hot feed keeps inline `·` separator and omits the right-aligned trail wrapper
    const hotView = renderWithStore(
      <ArticleList
        {...makeDefaultProps({
          board: '__hot__',
          isHotFeed: true,
          articles: [
            { ...articles[0], id: 'M.1.A.1' },
          ],
        })}
      />,
    );
    const hr1 = hotView.container.querySelector('[data-article-key="MobileComm:M.1.A.1"]')!;
    expect(hr1.querySelector('[data-testid="article-row-meta-trail"]')).toBeNull();
    expect(hr1.querySelector('span[aria-hidden="true"]')?.textContent?.trim()).toBe('·');
    expect(hr1.querySelector('[data-testid="article-row-date"]')?.textContent).toBe('12/29');
    hotView.unmount();
  });

  it('renders high-contrast sky Re badge on reply rows with softer opacity when read', () => {
    const base = makeDefaultProps().articles[0];
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ readIds: { 'gossiping:M.2.A.2': Date.now() } }),
    );
    const view = renderWithStore(
      <ArticleList
        {...makeDefaultProps({
          articles: [
            { ...base, id: 'M.1.A.1', title: 'Re: [問卦] 未讀回覆', isReply: true },
            { ...base, id: 'M.2.A.2', title: 'Re: [問卦] 已讀回覆', isReply: true },
          ],
        })}
      />,
    );
    const unreadBadge = view.container.querySelector(
      '[data-article-key="Gossiping:M.1.A.1"] [data-testid="article-row-re-badge"]',
    )!;
    const readBadge = view.container.querySelector(
      '[data-article-key="Gossiping:M.2.A.2"] [data-testid="article-row-re-badge"]',
    )!;
    expect(unreadBadge.textContent?.trim()).toBe('Re');
    expect(unreadBadge.className).toContain('text-sky-300');
    expect(unreadBadge.className).toContain('bg-sky-500/15');
    expect(unreadBadge.className).toContain('border-sky-500/35');
    expect(unreadBadge.className).not.toContain('opacity-75');
    expect(readBadge.className).toContain('opacity-75');
    view.unmount();
  });

  it('routes 爆 and N推+ strip chips through server-side recommend: search without popping open the search bar', () => {
    expect(withRecommendQuery('', 100)).toBe('recommend:100');
    expect(withRecommendQuery('新聞', 30)).toBe('recommend:30 新聞');
    expect(withRecommendQuery('recommend:30 新聞', 100)).toBe('recommend:100 新聞');
    expect(withRecommendQuery('recommend:100 新聞', null)).toBe('新聞');
    expect(withRecommendQuery('author:foo', 50)).toBe('recommend:50 author:foo');
    expect(withRecommendQuery('thread:[問卦] 標題', 100)).toBeNull();
    expect(parseRecommendThreshold('recommend:100')).toBe(100);
    expect(parseRecommendThreshold('recommend:100 新聞')).toBeNull();

    const onSearch = vi.fn();
    const props = makeDefaultProps({ onSearch, activeQuery: '' });
    const view = renderWithStore(<ArticleList {...props} />);
    const getBoom = () =>
      Array.from(view.container.querySelectorAll('[data-testid="board-category-strip"] button')).find(
        (b) => b.textContent?.trim() === '爆',
      ) as HTMLButtonElement;
    const getThreshold = () =>
      view.container.querySelector<HTMLButtonElement>('[data-testid="board-push-threshold-pill"]')!;

    // 1. Clicking 爆 issues recommend:100 without auto-opening the search input
    act(() => getBoom().click());
    expect(onSearch).toHaveBeenLastCalledWith('recommend:100');
    view.rerender(<ArticleList {...props} activeQuery="recommend:100" articles={[]} />);
    expect(view.container.querySelector('input[placeholder*="搜尋標題"]')).toBeNull();
    // Strip stays visible even when 0 results return, with a 1-tap reset button
    expect(view.container.querySelector('[data-testid="board-category-strip"]')).not.toBeNull();
    expect(view.container.textContent).toContain('找不到符合「爆文 (100+)」的文章');

    // 2. Clicking 爆 again toggles off back to ''
    act(() => getBoom().click());
    expect(onSearch).toHaveBeenLastCalledWith('');

    // 3. Clicking 30推+ issues recommend:30
    act(() => getThreshold().click());
    expect(onSearch).toHaveBeenLastCalledWith('recommend:30');

    // 4. Inside a thread: query, clicking 爆 filters locally without calling onSearch
    onSearch.mockClear();
    view.rerender(<ArticleList {...props} activeQuery="thread:[問卦] 測試" />);
    act(() => getBoom().click());
    expect(onSearch).not.toHaveBeenCalled();

    view.unmount();
  });

  it('resets 爆/N推+ chip on new search or cleared query, strips inline recommend: on re-submitted compound query, and ignores prototype board keys', () => {
    const onSearch = vi.fn();
    const boomArt = makeArticle({ id: 'M.1700000010.A.001', title: '[爆卦] 大事件', pushScore: 100, pushRaw: '爆' });
    const normalArt = makeArticle({ id: 'M.1700000011.A.002', title: '[新聞] 普通文章', pushScore: 25, pushRaw: '25' });
    const props = makeDefaultProps({ articles: [boomArt, normalArt], onSearch });
    const view = renderWithStore(<ArticleList {...props} activeQuery="recommend:100" />);

    const getChip = (label: string) =>
      Array.from(view.container.querySelectorAll<HTMLButtonElement>('[data-testid="board-category-strip"] button')).find(
        (b) => b.textContent?.trim() === label,
      )!;

    // 1. Switching from recommend:100 to recommend:20 must reset __boom__ so 25-push article is visible
    view.rerender(<ArticleList {...props} activeQuery="recommend:20" />);
    expect(view.container.textContent).toContain('普通文章');

    // 2. Switching from recommend:100 to thread: query must reset __boom__
    view.rerender(<ArticleList {...props} activeQuery="recommend:100" />);
    view.rerender(<ArticleList {...props} activeQuery="thread:[新聞] 測試" />);
    expect(view.container.textContent).toContain('普通文章');

    // 3. Clearing a thread: query while 爆 is locally active must clear __boom__
    act(() => getChip('爆').click());
    view.rerender(<ArticleList {...props} activeQuery="" />);
    expect(view.container.textContent).toContain('普通文章');

    // 4. Toggling 全部 on an untracked/re-submitted compound query `recommend:100 新聞` strips recommend:100
    onSearch.mockClear();
    view.rerender(<ArticleList {...props} activeQuery="recommend:100 新聞" />);
    act(() => getChip('全部').click());
    expect(onSearch).toHaveBeenCalledWith('新聞');

    view.unmount();

    // 5. Prototype board name (`constructor`) must not render Object function as pushThreshold
    const protoView = renderWithStore(<ArticleList {...props} board="constructor" />);
    expect(protoView.container.textContent).not.toContain('[native code]');
    protoView.unmount();

    // 6. Compound `新聞 recommend:100` highlights 爆 without firing redundant search when 爆 is clicked after local category
    const onSearch2 = vi.fn();
    const view2 = renderWithStore(
      <ArticleList {...makeDefaultProps({ articles: [boomArt, normalArt], onSearch: onSearch2 })} activeQuery="新聞 recommend:100" />,
    );
    const getChip2 = (label: string) =>
      Array.from(view2.container.querySelectorAll<HTMLButtonElement>('[data-testid="board-category-strip"] button')).find(
        (b) => b.textContent?.trim() === label,
      )!;
    // Clicking 爆 while active toggles off to `新聞`
    act(() => getChip2('爆').click());
    expect(onSearch2).toHaveBeenCalledWith('新聞');
    // Hiding the list closes transient sheets so they don't reopen when isVisible returns true
    const thresholdPill = view2.container.querySelector<HTMLButtonElement>('[data-testid="board-push-threshold-pill"]')!;
    act(() => {
      thresholdPill.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    view2.rerender(
      <ArticleList {...makeDefaultProps({ articles: [boomArt, normalArt], onSearch: onSearch2 })} activeQuery="" isVisible={false} />,
    );
    view2.rerender(
      <ArticleList {...makeDefaultProps({ articles: [boomArt, normalArt], onSearch: onSearch2 })} activeQuery="" isVisible={true} />,
    );
    expect(view2.container.querySelector('[role="dialog"]')).toBeNull();
    view2.unmount();

    // 7. Multi-token / mixed-sign recommend: queries must NOT activate 爆 local filtering
    const multiView = renderWithStore(
      <ArticleList
        {...makeDefaultProps({ articles: [boomArt, normalArt], onSearch: vi.fn() })}
        activeQuery="recommend:100 recommend:30"
      />,
    );
    expect(multiView.container.textContent).toContain('普通文章');
    multiView.rerender(
      <ArticleList
        {...makeDefaultProps({ articles: [boomArt, normalArt], onSearch: vi.fn() })}
        activeQuery="recommend:-10 recommend:100"
      />,
    );
    expect(multiView.container.textContent).toContain('普通文章');
    multiView.unmount();
  });

  it('highlights same-title thread root and replies on selection, mobile return, and thread: search without cross-board or solo leakage', () => {
    expect(normalizeThreadTitleText('Re: [問卦]  航母3艘')).toBe('[問卦] 航母3艘');
    expect(normalizeThreadTitleText('Fw: Re: [問卦] ABC')).toBe('[問卦] abc');
    expect(normalizeThreadTitleText('[公告]')).toBeNull();
    expect(normalizeThreadTitleText('   ')).toBeNull();

    const root = makeArticle({
      id: 'M.1700001045.A.001',
      board: 'Gossiping',
      title: '[問卦] 航母3艘怎麼贏?',
      cleanTitle: '[問卦] 航母3艘怎麼贏?',
      isReply: false,
    });
    const reply1 = makeArticle({
      id: 'M.1700001046.A.002',
      board: 'Gossiping',
      title: 'Re: [問卦]  航母3艘怎麼贏?',
      cleanTitle: '[問卦]  航母3艘怎麼贏?',
      isReply: true,
    });
    const reply2 = makeArticle({
      id: 'M.1700001047.A.003',
      board: 'Gossiping',
      title: 'Re: [問卦] 航母3艘怎麼贏?',
      cleanTitle: '[問卦] 航母3艘怎麼贏?',
      isReply: true,
    });
    const deletedSibling = makeArticle({
      id: 'M.1700001048.A.004',
      board: 'Gossiping',
      title: '(本文已被刪除)',
      cleanTitle: '[問卦] 航母3艘怎麼贏?',
      isReply: true,
      isDeleted: true,
    });
    const unrelated = makeArticle({
      id: 'M.1700001044.A.005',
      board: 'Gossiping',
      title: '[問卦] A流口服藥',
      cleanTitle: '[問卦] A流口服藥',
      isReply: false,
    });
    const bareNotice1 = makeArticle({
      id: 'M.1700001049.A.006',
      board: 'Gossiping',
      title: '[公告]',
      cleanTitle: '[公告]',
      isReply: false,
    });
    const bareNotice2 = makeArticle({
      id: 'M.1700001050.A.007',
      board: 'Gossiping',
      title: '[公告]',
      cleanTitle: '[公告]',
      isReply: false,
    });
    expect(getArticleThreadKey(deletedSibling)).toBeNull();
    expect(getArticleThreadKey(bareNotice1)).toBeNull();

    const articles = [reply2, reply1, root, deletedSibling, unrelated, bareNotice1, bareNotice2];
    const props = makeDefaultProps({ board: 'Gossiping', articles, onSelectArticle: vi.fn() });
    const roleOf = (container: HTMLElement, id: string, board = 'Gossiping') =>
      container.querySelector(`[data-article-key="${board}:${id}"]`)?.getAttribute('data-same-thread') ??
      null;

    // 1. Desktop 2-pane: selecting reply1 highlights root and reply2, not selected/deleted/unrelated
    const view = renderWithStore(
      <ArticleList {...props} selectedArticleKey={`Gossiping:${reply1.id}`} />,
    );
    expect(roleOf(view.container, root.id)).toBe('root');
    expect(roleOf(view.container, reply1.id)).toBeNull();
    expect(roleOf(view.container, reply2.id)).toBe('reply');
    expect(roleOf(view.container, deletedSibling.id)).toBeNull();
    expect(roleOf(view.container, unrelated.id)).toBeNull();

    // 2. Mobile return: clicking reply2 then clearing selectedArticleKey keeps the whole thread highlighted
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>(`[data-article-key="Gossiping:${reply2.id}"]`)!
        .click();
    });
    view.rerender(<ArticleList {...props} selectedArticleKey={null} />);
    expect(roleOf(view.container, root.id)).toBe('root');
    expect(roleOf(view.container, reply1.id)).toBe('reply');
    expect(roleOf(view.container, reply2.id)).toBe('reply');
    expect(roleOf(view.container, unrelated.id)).toBeNull();

    // 3. Selecting a solo article or bare `[公告]` clears thread highlight (no lone highlight)
    view.rerender(<ArticleList {...props} selectedArticleKey={`Gossiping:${unrelated.id}`} />);
    expect(view.container.querySelectorAll('[data-same-thread]')).toHaveLength(0);
    view.rerender(<ArticleList {...props} selectedArticleKey={`Gossiping:${bareNotice1.id}`} />);
    expect(view.container.querySelectorAll('[data-same-thread]')).toHaveLength(0);

    // 4. Switching boards clears stale lastFocusedThread
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>(`[data-article-key="Gossiping:${reply1.id}"]`)!
        .click();
    });
    const nbaArticles = [
      { ...root, board: 'NBA' },
      { ...reply1, board: 'NBA' },
    ];
    view.rerender(
      <ArticleList {...props} board="NBA" articles={nbaArticles} selectedArticleKey={null} />,
    );
    expect(view.container.querySelectorAll('[data-same-thread]')).toHaveLength(0);

    // 5. Direct thread: search highlights root vs reply even with selectedArticleKey=null and stale focus
    view.rerender(
      <ArticleList
        {...props}
        board="NBA"
        articles={nbaArticles}
        selectedArticleKey={null}
        activeQuery="thread:[問卦] 航母3艘怎麼贏?"
      />,
    );
    expect(roleOf(view.container, root.id, 'NBA')).toBe('root');
    expect(roleOf(view.container, reply1.id, 'NBA')).toBe('reply');
    view.unmount();

    // 6. Lowercase board prefix in selectedArticleKey matches canonical article rows (desktop & hot grouped)
    const lowerView = renderWithStore(
      <ArticleList {...props} selectedArticleKey={`gossiping:${reply1.id}`} />,
    );
    expect(roleOf(lowerView.container, root.id)).toBe('root');
    expect(roleOf(lowerView.container, reply1.id)).toBeNull();
    expect(roleOf(lowerView.container, reply2.id)).toBe('reply');
    lowerView.unmount();

    // 7. Hot feed isolates same titles by board and ignores collapsed (> 4) siblings so no lone row tints
    const filler = Array.from({ length: 4 }, (_, i): HotArticleItem => ({
      ...makeArticle({
        id: `M.170000200${i}.A.00${i}`,
        board: 'NBA',
        title: `[新聞] 佔位文章 ${i}`,
        cleanTitle: `[新聞] 佔位文章 ${i}`,
      }),
      hotScore: 95 - i,
      createdAt: Date.now(),
      ageHours: 1,
    }));
    const hotArticles: HotArticleItem[] = [
      { ...root, board: 'NBA', hotScore: 99, createdAt: Date.now(), ageHours: 1 },
      { ...reply1, board: 'Baseball', hotScore: 98, createdAt: Date.now(), ageHours: 1 },
      ...filler,
      { ...reply2, board: 'NBA', hotScore: 50, createdAt: Date.now(), ageHours: 1 },
    ];
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ settings: { hotFeedLayout: 'by-board' } }),
    );
    const hotView = renderWithStore(
      <ArticleList
        {...makeDefaultProps({
          board: HOT_ARTICLES_BOARD,
          isHotFeed: true,
          hotMode: 'all',
          articles: hotArticles,
          selectedArticleKey: `nba:${root.id}`,
        })}
      />,
    );
    // reply2 is at index 4 (collapsed under 展開更多) -> no lone highlight on mobile return
    hotView.rerender(
      <ArticleList
        {...makeDefaultProps({
          board: HOT_ARTICLES_BOARD,
          isHotFeed: true,
          hotMode: 'all',
          articles: hotArticles,
          selectedArticleKey: null,
        })}
      />,
    );
    expect(roleOf(hotView.container, root.id, 'NBA')).toBeNull();
    expect(roleOf(hotView.container, reply1.id, 'Baseball')).toBeNull();

    // Expanding the group reveals reply2 -> NBA thread highlights while Baseball stays isolated
    const expandBtn = Array.from(hotView.container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => (b.textContent || '').includes('展開'),
    )!;
    act(() => {
      expandBtn.click();
    });
    expect(roleOf(hotView.container, root.id, 'NBA')).toBe('root');
    expect(roleOf(hotView.container, reply2.id, 'NBA')).toBe('reply');
    expect(roleOf(hotView.container, reply1.id, 'Baseball')).toBeNull();
    hotView.unmount();
  });

  it('marks the just-visited article on single-pane return without affecting 2-pane selection, other rows, or cross-board navigation (#77)', () => {
    const root = makeArticle({
      id: 'M.1700003001.A.001',
      board: 'Gossiping',
      title: '[問卦] 測試主題',
      cleanTitle: '測試主題',
    });
    const reply = makeArticle({
      id: 'M.1700003002.A.002',
      board: 'Gossiping',
      title: 'Re: [問卦] 測試主題',
      cleanTitle: '測試主題',
      isReply: true,
    });
    const solo = makeArticle({
      id: 'M.1700003003.A.003',
      board: 'Gossiping',
      title: '[新聞] 獨立新聞',
      cleanTitle: '獨立新聞',
    });
    const deleted = makeArticle({
      id: 'M.1700003004.A.004',
      board: 'Gossiping',
      title: '(本文已被刪除)',
      cleanTitle: '(本文已被刪除)',
      isDeleted: true,
    });
    const pinned = makeArticle({
      id: 'M.1700003005.A.005',
      board: 'Gossiping',
      title: '[公告] 置底板規',
      cleanTitle: '置底板規',
    });
    const props = makeDefaultProps({
      board: 'Gossiping',
      articles: [reply, root, solo, deleted],
      pinnedArticles: [pinned],
      onSelectArticle: vi.fn(),
    });
    const visitedKeys = (container: HTMLElement) =>
      Array.from(container.querySelectorAll('[data-last-visited="true"]')).map((el) =>
        el.getAttribute('data-article-key'),
      );

    // 1. Mobile solo article click -> return marks only solo with capsule bar and no same-thread attr
    const view = renderWithStore(<ArticleList {...props} selectedArticleKey={null} />);
    expect(visitedKeys(view.container)).toEqual([]);
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>(`[data-article-key="Gossiping:${solo.id}"]`)!
        .click();
    });
    view.rerender(<ArticleList {...props} selectedArticleKey={null} />);
    expect(visitedKeys(view.container)).toEqual([`Gossiping:${solo.id}`]);
    const soloRow = view.container.querySelector(`[data-article-key="Gossiping:${solo.id}"]`)!;
    expect(soloRow.getAttribute('data-same-thread')).toBeNull();
    expect(soloRow.querySelector('[data-testid="article-row-last-visited-bar"]')).not.toBeNull();

    // 2. Same-title thread click -> return keeps thread highlight on both, marker strictly on reply
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>(`[data-article-key="Gossiping:${reply.id}"]`)!
        .click();
    });
    view.rerender(<ArticleList {...props} selectedArticleKey={null} />);
    expect(visitedKeys(view.container)).toEqual([`Gossiping:${reply.id}`]);
    expect(
      view.container
        .querySelector(`[data-article-key="Gossiping:${root.id}"]`)
        ?.getAttribute('data-same-thread'),
    ).toBe('root');
    const replyRow = view.container.querySelector(`[data-article-key="Gossiping:${reply.id}"]`)!;
    expect(replyRow.getAttribute('data-same-thread')).toBe('reply');
    expect(replyRow.querySelector('[data-testid="article-row-last-visited-bar"]')).not.toBeNull();
    // Same-thread row retains --thread-row-bg instead of switching to --last-visited-row-bg
    expect(replyRow.className).toContain('bg-[var(--thread-row-bg)]');
    expect(replyRow.className).not.toContain('bg-[var(--last-visited-row-bg)]');

    // 3. Desktop 2-pane (both with active selection AND beside an empty reader) hides data-last-visited & bar
    view.rerender(<ArticleList {...props} isTwoPane={true} selectedArticleKey={`Gossiping:${reply.id}`} />);
    expect(visitedKeys(view.container)).toEqual([]);
    expect(view.container.querySelectorAll('[data-testid="article-row-last-visited-bar"]')).toHaveLength(0);
    view.rerender(<ArticleList {...props} isTwoPane={true} selectedArticleKey={null} />);
    expect(visitedKeys(view.container)).toEqual([]);

    // 4. External lowercase #AID jump while mobile reader is open syncs BOTH lastVisitedArticle and lastFocusedThread
    view.rerender(
      <ArticleList
        {...props}
        selectedArticleKey={null}
        activeReaderArticleKey={`gossiping:${solo.id}`}
      />,
    );
    view.rerender(
      <ArticleList {...props} selectedArticleKey={null} activeReaderArticleKey={null} />,
    );
    expect(visitedKeys(view.container)).toEqual([`Gossiping:${solo.id}`]);
    expect(view.container.querySelectorAll('[data-same-thread]')).toHaveLength(0);
    view.rerender(
      <ArticleList
        {...props}
        selectedArticleKey={null}
        activeReaderArticleKey={`gossiping:${root.id}`}
      />,
    );
    view.rerender(
      <ArticleList {...props} selectedArticleKey={null} activeReaderArticleKey={null} />,
    );
    expect(visitedKeys(view.container)).toEqual([`Gossiping:${root.id}`]);
    expect(
      view.container
        .querySelector(`[data-article-key="Gossiping:${reply.id}"]`)
        ?.getAttribute('data-same-thread'),
    ).toBe('reply');

    // 4b. Optimistic unsent post ID is not marked on click
    const optimistic = makeArticle({
      id: 'optimistic-12345',
      board: 'Gossiping',
      title: '[測試] 剛送出',
      cleanTitle: '剛送出',
    });
    view.rerender(
      <ArticleList {...props} articles={[optimistic, reply, root, solo, deleted]} selectedArticleKey={null} />,
    );
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-article-key="Gossiping:optimistic-12345"]')!
        .click();
    });
    expect(visitedKeys(view.container)).toEqual([`Gossiping:${root.id}`]);

    // 5. Deleted row is never marked even if synced
    view.rerender(
      <ArticleList
        {...props}
        selectedArticleKey={null}
        activeReaderArticleKey={`Gossiping:${deleted.id}`}
      />,
    );
    view.rerender(
      <ArticleList {...props} selectedArticleKey={null} activeReaderArticleKey={null} />,
    );
    expect(visitedKeys(view.container)).toEqual([]);

    // 6. Pinned article row receives data-last-visited="true" after returning
    const pinnedToggle = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="pinned-articles-section"] button',
    )!;
    act(() => pinnedToggle.click());
    const pinnedBtn = view.container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="pinned-articles-section"] button',
    )[1]!;
    act(() => pinnedBtn.click());
    view.rerender(<ArticleList {...props} selectedArticleKey={null} />);
    const pinnedBtnAfter = view.container.querySelectorAll<HTMLButtonElement>(
      '[data-testid="pinned-articles-section"] button',
    )[1]!;
    expect(pinnedBtnAfter.getAttribute('data-last-visited')).toBe('true');

    // 6b. Reversed mode bottom PinnedArticleRow also carries data-last-visited="true"
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ settings: { reverseArticleList: true } }),
    );
    const revView = renderWithStore(
      <ArticleList {...props} selectedArticleKey={null} />,
    );
    act(() => {
      revView.container
        .querySelector<HTMLButtonElement>('[data-testid="pinned-articles-section"] button')!
        .click();
    });
    act(() => {
      revView.container
        .querySelectorAll<HTMLButtonElement>('[data-testid="pinned-articles-section"] button')[1]!
        .click();
    });
    expect(
      revView.container
        .querySelectorAll<HTMLButtonElement>('[data-testid="pinned-articles-section"] button')[1]!
        .getAttribute('data-last-visited'),
    ).toBe('true');
    revView.unmount();

    // 7. Switching boards clears marker and ignores stale cross-board selection
    const nbaSolo = { ...solo, board: 'NBA' };
    view.rerender(
      <ArticleList
        {...props}
        board="NBA"
        articles={[nbaSolo]}
        pinnedArticles={[]}
        selectedArticleKey={null}
        activeReaderArticleKey={`gossiping:${solo.id}`}
      />,
    );
    view.rerender(
      <ArticleList
        {...props}
        board="NBA"
        articles={[nbaSolo]}
        pinnedArticles={[]}
        selectedArticleKey={null}
        activeReaderArticleKey={null}
      />,
    );
    expect(view.container.querySelectorAll('[data-last-visited="true"]')).toHaveLength(0);
    view.unmount();

    // 8. HotGroupedSection scopes lastVisitedArticleKey per board & preserves memo equality for unrelated groups
    const hotArticles: HotArticleItem[] = [
      { ...solo, board: 'NBA', hotScore: 90, createdAt: Date.now(), ageHours: 1 },
      { ...solo, board: 'Stock', hotScore: 80, createdAt: Date.now(), ageHours: 1 },
    ];
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ settings: { hotFeedLayout: 'by-board' } }),
    );
    const hotView = renderWithStore(
      <ArticleList
        {...makeDefaultProps({
          board: HOT_ARTICLES_BOARD,
          isHotFeed: true,
          hotMode: 'all',
          articles: hotArticles,
          selectedArticleKey: null,
        })}
      />,
    );
    act(() => {
      hotView.container
        .querySelector<HTMLButtonElement>(`[data-article-key="NBA:${solo.id}"]`)!
        .click();
    });
    hotView.rerender(
      <ArticleList
        {...makeDefaultProps({
          board: HOT_ARTICLES_BOARD,
          isHotFeed: true,
          hotMode: 'all',
          articles: hotArticles,
          selectedArticleKey: null,
        })}
      />,
    );
    expect(visitedKeys(hotView.container)).toEqual([`NBA:${solo.id}`]);
    hotView.unmount();

    const baseGroupProps: HotGroupedSectionProps = {
      group: { key: 'nba', board: 'NBA', articles: [hotArticles[0]], maxHotScore: 90 },
      isExpanded: false,
      selectedArticleKey: null,
      lastVisitedArticleKey: null,
      activeThreadKey: null,
      isRead: () => false,
      isBookmarked: () => false,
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
    expect(areHotGroupedSectionPropsEqual(baseGroupProps, { ...baseGroupProps })).toBe(true);
    expect(
      areHotGroupedSectionPropsEqual(baseGroupProps, {
        ...baseGroupProps,
        lastVisitedArticleKey: `nba:${solo.id}`,
      }),
    ).toBe(false);
  });

  it('stepFilterDockScrollVisibility applies hysteresis, edge-pin, bounce guard, and reversed direction', () => {
    // Short list never hides
    let s = createFilterDockScrollState();
    s = stepFilterDockScrollVisibility(s, { scrollTop: 40, scrollHeight: 540, clientHeight: 500, reversed: false });
    expect(s.hidden).toBe(false);

    // Normal mode: stays visible near top, hides after >= 36px cumulative scroll down
    s = createFilterDockScrollState();
    s = stepFilterDockScrollVisibility(s, { scrollTop: 30, scrollHeight: 1500, clientHeight: 600, reversed: false });
    expect(s.hidden).toBe(false);
    s = stepFilterDockScrollVisibility(s, { scrollTop: 55, scrollHeight: 1500, clientHeight: 600, reversed: false });
    expect(s.hidden).toBe(false); // +25 < 36
    s = stepFilterDockScrollVisibility(s, { scrollTop: 68, scrollHeight: 1500, clientHeight: 600, reversed: false });
    expect(s.hidden).toBe(true); // +38 >= 36

    // Tiny jitter upward (< 20px) stays hidden; >= 20px reveals
    s = stepFilterDockScrollVisibility(s, { scrollTop: 56, scrollHeight: 1500, clientHeight: 600, reversed: false });
    expect(s.hidden).toBe(true);
    s = stepFilterDockScrollVisibility(s, { scrollTop: 44, scrollHeight: 1500, clientHeight: 600, reversed: false });
    expect(s.hidden).toBe(false);

    // iOS rubber-band overscroll past bottom (maxScroll = 900) does not flap visibility
    s = { lastScrollTop: 880, accum: 0, hidden: true };
    s = stepFilterDockScrollVisibility(s, { scrollTop: 940, scrollHeight: 1500, clientHeight: 600, reversed: false });
    expect(s.hidden).toBe(true);
    expect(s.lastScrollTop).toBe(900);
    s = stepFilterDockScrollVisibility(s, { scrollTop: 890, scrollHeight: 1500, clientHeight: 600, reversed: false });
    expect(s.hidden).toBe(true); // rebound of -10px < 20px

    // Reversed mode: pinned within 24px of bottom (maxScroll = 900); scrolling UP hides; nudging DOWN shows
    s = createFilterDockScrollState();
    s = stepFilterDockScrollVisibility(s, { scrollTop: 890, scrollHeight: 1500, clientHeight: 600, reversed: true });
    expect(s.hidden).toBe(false);
    s = stepFilterDockScrollVisibility(s, { scrollTop: 840, scrollHeight: 1500, clientHeight: 600, reversed: true });
    expect(s.hidden).toBe(true); // -50 upward away from bottom >= 36
    s = stepFilterDockScrollVisibility(s, { scrollTop: 862, scrollHeight: 1500, clientHeight: 600, reversed: true });
    expect(s.hidden).toBe(false); // +22 downward toward newest >= 20

    // Horizontal fade helper
    expect(getHorizontalFadeClass(0, 300, 320)).toBe('');
    expect(getHorizontalFadeClass(0, 500, 320)).toBe('chip-strip-fade-right');
    expect(getHorizontalFadeClass(40, 500, 320)).toBe('chip-strip-fade-both');
    expect(getHorizontalFadeClass(180, 500, 320)).toBe('chip-strip-fade-left');
  });

  it('renders a single mobile floating board-category-dock that auto-hides on scroll and shows a header reminder pill', () => {
    const view = renderWithStore(<ArticleList {...makeDefaultProps()} />);
    expect(view.container.querySelectorAll('[data-testid="board-category-strip"]')).toHaveLength(1);
    const dock = view.container.querySelector<HTMLElement>('[data-testid="board-category-dock"]')!;
    expect(dock).not.toBeNull();
    expect(dock.className).toContain('absolute');
    expect(dock.className).toContain('bottom-0');
    expect(dock.className).toContain('md:static');
    expect(dock.getAttribute('data-dock-hidden')).toBe('false');

    // Select 爆 filter so header reminder pill can appear when scrolled down
    const boomPill = Array.from(dock.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '爆',
    )!;
    act(() => boomPill.click());
    expect(view.container.querySelector('[data-testid="board-active-filter-pill"]')).toBeNull();

    // Simulate scrollable feed scrolling down
    const scroller = view.container.querySelector<HTMLElement>('[data-testid="article-list-scroll"]')!;
    Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true });
    Object.defineProperty(scroller, 'scrollHeight', { value: 1600, configurable: true });
    const fireScroll = (top: number) => {
      Object.defineProperty(scroller, 'scrollTop', { value: top, configurable: true });
      act(() => {
        scroller.dispatchEvent(new Event('scroll'));
      });
    };
    fireScroll(30);
    fireScroll(80);
    expect(dock.getAttribute('data-dock-hidden')).toBe('true');

    // Header reminder pill appears while hidden & filtered; tapping it reveals the dock
    const reminder = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="board-active-filter-pill"]',
    )!;
    expect(reminder).not.toBeNull();
    expect(reminder.textContent).toContain('爆');
    act(() => reminder.click());
    expect(dock.getAttribute('data-dock-hidden')).toBe('false');
    expect(view.container.querySelector('[data-testid="board-active-filter-pill"]')).toBeNull();

    // Opening search hides the floating dock on mobile
    const searchBtn = view.container.querySelector<HTMLButtonElement>(
      'button[aria-label="搜尋看板文章"]',
    )!;
    act(() => searchBtn.click());
    expect(dock.getAttribute('data-dock-hidden')).toBe('true');
    // While search is open, reminder pill stays suppressed
    expect(view.container.querySelector('[data-testid="board-active-filter-pill"]')).toBeNull();

    view.unmount();
  });

  it('keeps mobile floating dock hidden during empty/cold loading and reveals it only after articles settle', () => {
    vi.useFakeTimers();
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb: FrameRequestCallback) =>
      window.setTimeout(() => cb(performance.now()), 16);
    window.cancelAnimationFrame = (id: number) => window.clearTimeout(id);
    try {
      // 1. Entering an uncached board with an active query shows skeleton & keeps dock hidden
      const base = makeDefaultProps({
        board: 'iOS',
        articles: [],
        loading: true,
        activeQuery: 'recommend:100',
      });
      const view = renderWithStore(<ArticleList {...base} />);
      const dock = view.container.querySelector<HTMLElement>('[data-testid="board-category-dock"]')!;
      expect(dock).not.toBeNull();
      expect(dock.getAttribute('data-dock-hidden')).toBe('true');
      // Header reminder pill must not flash while loading
      expect(view.container.querySelector('[data-testid="board-active-filter-pill"]')).toBeNull();

      // 2. When articles finish loading, dock starts hidden on the first painted frame so rows render first
      const loadedArticles = [
        makeArticle({ id: 'M.1798000010.A.001', board: 'iOS', title: '[情報] iOS 更新', category: '情報', pushScore: 100 }),
      ];
      view.rerender(<ArticleList {...base} articles={loadedArticles} loading={false} />);
      expect(dock.getAttribute('data-dock-hidden')).toBe('true');

      // After 2 rAFs + brief settle delay (60ms), dock glides into view
      act(() => {
        vi.advanceTimersByTime(120);
      });
      expect(dock.getAttribute('data-dock-hidden')).toBe('false');

      // 3. Stale articles from a previous board during a loading switch keep the mobile dock hidden
      view.rerender(
        <ArticleList
          {...base}
          board="Stock"
          activeQuery=""
          articles={loadedArticles}
          loading={true}
        />,
      );
      expect(
        view.container.querySelector('[data-testid="board-category-dock"]')?.getAttribute('data-dock-hidden'),
      ).toBe('true');

      view.unmount();
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
      vi.useRealTimers();
    }
  });

  it('uses static hot-board category lists only (hides categories on unlisted boards) and silently searches absent seeded chips', () => {
    const getChipLabels = (container: HTMLElement) =>
      Array.from(
        container.querySelectorAll<HTMLButtonElement>('[data-testid="board-category-strip"] button'),
      )
        .filter((b) => b.dataset.testid !== 'board-mobile-search-trigger' && b.dataset.testid !== 'board-mobile-search-clear')
        .map((b) => b.textContent?.trim() || '')
        .filter((t) => t && t !== '全部' && t !== '爆' && !t.endsWith('推+'));

    // 1. Unlisted board hides category chips completely (even across refreshes/pagination)
    const unlistedArticles = Array.from({ length: 12 }, (_, i) =>
      makeArticle({
        id: `M.${1798761100 - i}.A.001`,
        board: 'UnlistedSmallBoard',
        category: i < 8 ? '閒聊' : '情報',
        title: `[${i < 8 ? '閒聊' : '情報'}] 第 ${i} 篇`,
      }),
    );
    const unlistedView = renderWithStore(
      <ArticleList {...makeDefaultProps({ board: 'UnlistedSmallBoard', articles: unlistedArticles })} />,
    );
    expect(getChipLabels(unlistedView.container)).toEqual([]);
    expect(window.localStorage.getItem('minptt_board_categories_v1')).toBeNull();
    unlistedView.unmount();

    // 2. Seeded board shows its static curated chips; tapping a present chip filters locally,
    //    while tapping an absent chip silently searches without opening the search bar.
    const onSearch = vi.fn();
    const gossipArticles = Array.from({ length: 12 }, (_, i) =>
      makeArticle({
        id: `M.${1798761800 - i}.A.001`,
        board: 'Gossiping',
        category: '問卦',
        title: `[問卦] #${i}`,
      }),
    );
    const gView = renderWithStore(
      <ArticleList {...makeDefaultProps({ board: 'Gossiping', articles: gossipArticles, onSearch })} />,
    );
    const gossipSeed = getBoardCategorySeed('Gossiping');
    expect(gossipSeed).toContain('問卦');
    expect(gossipSeed.length).toBeGreaterThanOrEqual(2);
    expect(getChipLabels(gView.container)).toEqual(gossipSeed);
    const absentCat = gossipSeed.find((c) => c !== '問卦')!;

    const findBtn = (label: string) =>
      Array.from(
        gView.container.querySelectorAll<HTMLButtonElement>('[data-testid="board-category-strip"] button'),
      ).find((b) => b.textContent?.trim() === label)!;
    act(() => findBtn('問卦').click());
    expect(onSearch).not.toHaveBeenCalled();

    // Tapping an absent seeded category silently issues [cat] without opening search bar
    act(() => findBtn(absentCat).click());
    expect(onSearch).toHaveBeenLastCalledWith(`[${absentCat}]`);
    gView.rerender(
      <ArticleList
        {...makeDefaultProps({
          board: 'Gossiping',
          articles: [],
          loading: false,
          activeQuery: `[${absentCat}]`,
          onSearch,
        })}
      />,
    );
    expect(gView.container.querySelector('input[placeholder*="搜尋標題"]')).toBeNull();
    expect(gView.container.querySelector('h1')?.textContent).not.toContain('搜:');
    expect(gView.container.querySelector('[data-testid="article-list-empty-reset"]')?.textContent).toBe(
      '切回全部',
    );

    // Tapping 爆 while on silent [cat] replaces it with recommend:100 (not compound)
    act(() => findBtn('爆').click());
    expect(onSearch).toHaveBeenLastCalledWith('recommend:100');
    gView.unmount();
  });

  it('renders mobile bottom search trigger pill & BoardSearchSheet (Option A) with static categories and non-destructive dismiss', () => {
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
    try {
      const onSearch = vi.fn();
      const stockArticles = [
        makeArticle({ id: 'M.1798761800.A.001', board: 'Stock', category: '新聞', title: '[新聞] 測試' }),
      ];
      // 1. Seeded board trigger says 搜尋或分類… and header search icon is md-only
      const view = renderWithStore(
        <ArticleList {...makeDefaultProps({ board: 'Stock', articles: stockArticles, onSearch })} />,
      );
      const headerSearch = view.container.querySelector<HTMLButtonElement>(
        'button[aria-label="搜尋看板文章"]',
      )!;
      expect(headerSearch.className).toContain('hidden');
      expect(headerSearch.className).toContain('md:flex');

      const trigger = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="board-mobile-search-trigger"]',
      )!;
      expect(trigger).not.toBeNull();
      expect(trigger.textContent).toContain('搜尋或分類…');
      expect(document.querySelector('[data-testid="board-search-sheet"]')).toBeNull();

      // 2. Tapping trigger opens portaled BoardSearchSheet with static Stock categories and focuses input
      act(() => trigger.click());
      const sheet = document.querySelector<HTMLElement>('[data-testid="board-search-sheet"]')!;
      expect(sheet).not.toBeNull();
      expect(sheet.parentElement).toBe(document.body);
      const stockSeed = getBoardCategorySeed('Stock');
      expect(stockSeed.length).toBeGreaterThanOrEqual(2);
      const stockTargetCat = stockSeed.find((c) => c !== '新聞') ?? stockSeed[0];
      expect(sheet.querySelector('[data-testid="board-search-sheet-categories"]')?.textContent).toContain(
        stockTargetCat,
      );
      const sheetInput = sheet.querySelector<HTMLInputElement>('input')!;
      expect(document.activeElement).toBe(sheetInput);

      // 3. Clicking author: populates prefix, prevents blur on mousedown, and keeps sheet open
      const authorBtn = Array.from(sheet.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'author:',
      )!;
      const authorMouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      act(() => {
        authorBtn.dispatchEvent(authorMouseDown);
      });
      expect(authorMouseDown.defaultPrevented).toBe(true);
      act(() => authorBtn.click());
      expect(sheetInput.value).toBe('author:');
      expect(document.querySelector('[data-testid="board-search-sheet"]')).not.toBeNull();

      // 4. Submitting a query calls onSearch and closes the modal sheet
      act(() => setNativeInputValue(sheetInput, '台積電'));
      act(() => {
        sheetInput.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(onSearch).toHaveBeenLastCalledWith('台積電');
      expect(document.querySelector('[data-testid="board-search-sheet"]')).toBeNull();

      // 5. Active query renders on the bottom pill with a clear button (no duplicate header 搜: badge)
      view.rerender(
        <ArticleList
          {...makeDefaultProps({ board: 'Stock', articles: stockArticles, activeQuery: '台積電', onSearch })}
        />,
      );
      expect(view.container.querySelector('[data-testid="board-mobile-search-trigger"]')?.textContent).toContain('台積電');
      expect(view.container.querySelector('h1')?.textContent).not.toContain('搜:');

      // 6. Re-opening & dismissing via Android back preserves the active filter
      onSearch.mockClear();
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      expect(document.querySelector('[data-testid="board-search-sheet"]')).not.toBeNull();
      act(() => {
        dispatchBackButton();
      });
      expect(document.querySelector('[data-testid="board-search-sheet"]')).toBeNull();
      expect(onSearch).not.toHaveBeenCalled();

      // 7. Tapping the clear × button clears the active query
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-clear"]')!.click();
      });
      expect(onSearch).toHaveBeenLastCalledWith('');

      // 8. Selecting a category inside the sheet triggers silent search & closes sheet
      view.rerender(
        <ArticleList
          {...makeDefaultProps({ board: 'Stock', articles: stockArticles, activeQuery: '', onSearch })}
        />,
      );
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      const targetCatBtn = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[data-testid="board-search-sheet-categories"] button'),
      ).find((b) => b.textContent?.trim() === stockTargetCat)!;
      act(() => targetCatBtn.click());
      expect(onSearch).toHaveBeenLastCalledWith(`[${stockTargetCat}]`);
      expect(document.querySelector('[data-testid="board-search-sheet"]')).toBeNull();

      // 9. Selecting 50推+ inside sheet calls recommend:50 & shows amber tag on pill
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      const p50Btn = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[data-testid="board-search-sheet"] button'),
      ).find((b) => b.textContent?.trim() === '50推+')!;
      act(() => p50Btn.click());
      expect(onSearch).toHaveBeenLastCalledWith('recommend:50');
      view.rerender(
        <ArticleList
          {...makeDefaultProps({ board: 'Stock', articles: stockArticles, activeQuery: 'recommend:50', onSearch })}
        />,
      );
      expect(view.container.querySelector('[data-testid="board-mobile-search-trigger"]')?.textContent).toContain('50推+');
      view.unmount();

      // 10. Unlisted board hides categories section in sheet & shows 搜尋文章… placeholder
      const unlistedView = renderWithStore(
        <ArticleList {...makeDefaultProps({ board: 'UnlistedSmallBoard', articles: stockArticles, onSearch })} />,
      );
      const unlistedTrigger = unlistedView.container.querySelector<HTMLButtonElement>(
        '[data-testid="board-mobile-search-trigger"]',
      )!;
      expect(unlistedTrigger.textContent).toContain('搜尋文章…');
      act(() => unlistedTrigger.click());
      expect(document.querySelector('[data-testid="board-search-sheet-categories"]')).toBeNull();
      unlistedView.unmount();

      // 11. External activeQuery (e.g. thread:) does NOT auto-open modal sheet on mobile
      const threadView = renderWithStore(
        <ArticleList
          {...makeDefaultProps({
            board: 'Stock',
            articles: stockArticles,
            activeQuery: 'thread:某測試串',
            onSearch,
          })}
        />,
      );
      expect(document.querySelector('[data-testid="board-search-sheet"]')).toBeNull();
      expect(threadView.container.querySelector('[data-testid="board-mobile-search-trigger"]')?.textContent).toContain('同標題：某測試串');
      threadView.unmount();
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it('keeps floating capsule anchored across same-board chip reloads, cached board switches, reversed prepend compensation, and SWR head rollovers', () => {
    const iosArticles = Array.from({ length: 12 }, (_, i) =>
      makeArticle({
        id: `M.${1798761100 - i}.A.001`,
        board: 'iOS',
        category: i < 8 ? '討論' : '情報',
        title: `[${i < 8 ? '討論' : '情報'}] #${i}`,
      }),
    );
    const onSearch = vi.fn();
    const view = renderWithStore(
      <ArticleList {...makeDefaultProps({ board: 'iOS', articles: iosArticles, onSearch })} />,
    );
    const dock = view.container.querySelector<HTMLElement>('[data-testid="board-category-dock"]')!;
    const capsule = dock.querySelector<HTMLElement>('.board-filter-capsule')!;
    expect(dock.getAttribute('data-dock-hidden')).toBe('false');
    expect(capsule.getAttribute('data-no-swipe')).toBe('true');

    // 1. Background SWR head rollover (1 new post without manual refresh) does NOT reshuffle locked chips
    const getChipLabels = () =>
      Array.from(
        view.container.querySelectorAll<HTMLButtonElement>('[data-testid="board-category-strip"] button'),
      )
        .filter((b) => b.dataset.testid !== 'board-mobile-search-trigger' && b.dataset.testid !== 'board-mobile-search-clear')
        .map((b) => b.textContent?.trim() || '')
        .filter((t) => t && t !== '全部' && t !== '爆' && !t.endsWith('推+'));
    const initialLabels = getChipLabels();
    const swrRolled = [
      ...Array.from({ length: 12 }, (_, i) =>
        makeArticle({
          id: `M.${1798762000 - i}.A.001`,
          board: 'iOS',
          category: '新爆量',
          title: `[新爆量] #${i}`,
        }),
      ),
    ];
    view.rerender(
      <ArticleList {...makeDefaultProps({ board: 'iOS', articles: swrRolled, onSearch })} />,
    );
    expect(getChipLabels()).toEqual(initialLabels);

    // 2. Tapping 爆 while board dock is ready keeps the dock mounted and visible during the empty loading frame
    const boomBtn = Array.from(dock.querySelectorAll('button')).find((b) => b.textContent?.trim() === '爆')!;
    act(() => boomBtn.click());
    view.rerender(
      <ArticleList
        {...makeDefaultProps({
          board: 'iOS',
          articles: [],
          loading: true,
          activeQuery: 'recommend:100',
          onSearch,
        })}
      />,
    );
    expect(dock.getAttribute('data-dock-hidden')).toBe('false');

    // 3. Cached board switch (iOS -> NBA with articles already loaded) stays visible on frame 0
    const nbaArticles = Array.from({ length: 6 }, (_, i) =>
      makeArticle({
        id: `M.${1798761500 - i}.A.001`,
        board: 'NBA',
        category: i === 0 ? 'Live' : '情報',
        title: i === 0 ? '[LIVE] 勇士 @ 火箭' : `[情報] #${i}`,
      }),
    );
    view.rerender(
      <ArticleList {...makeDefaultProps({ board: 'NBA', articles: nbaArticles, loading: false, onSearch })} />,
    );
    const nbaDock = view.container.querySelector<HTMLElement>('[data-testid="board-category-dock"]')!;
    expect(nbaDock.getAttribute('data-dock-hidden')).toBe('false');

    // 4. Tapping NBA BOX sends prefix query `[BOX` (matching padded `[BOX ]`), and Live/LIVE matches case-insensitively
    const liveBtn = Array.from(nbaDock.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Live')!;
    const callsBeforeLive = onSearch.mock.calls.length;
    act(() => liveBtn.click());
    expect(onSearch.mock.calls.length).toBe(callsBeforeLive);
    expect(view.container.querySelectorAll('[data-article-key]')).toHaveLength(1);
    const boxBtn = Array.from(nbaDock.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'BOX')!;
    act(() => boxBtn.click());
    expect(onSearch).toHaveBeenLastCalledWith('[BOX');
    view.unmount();

    // 5. Reversed-mode prepend scrollTop compensation does NOT pop a hidden dock back into view
    const revInitial = Array.from({ length: 12 }, (_, i) =>
      makeArticle({
        id: `M.${1798761100 - i}.A.001`,
        board: 'RevBoard',
        category: '閒聊',
        title: `[閒聊] #${i}`,
      }),
    );
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ settings: { reverseArticleList: true } }),
    );
    const revView = renderWithStore(
      <ArticleList {...makeDefaultProps({ board: 'RevBoard', articles: revInitial })} />,
    );
    const revDock = revView.container.querySelector<HTMLElement>('[data-testid="board-category-dock"]')!;
    const scroller = revView.container.querySelector<HTMLElement>('[data-testid="article-list-scroll"]')!;
    let currentScrollTop = 900;
    let currentScrollHeight = 1500;
    Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true });
    Object.defineProperty(scroller, 'scrollHeight', { get: () => currentScrollHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      get: () => currentScrollTop,
      set: (v: number) => {
        currentScrollTop = v;
      },
      configurable: true,
    });
    const scrollTo = (top: number) => {
      currentScrollTop = top;
      act(() => {
        scroller.dispatchEvent(new Event('scroll'));
      });
    };
    scrollTo(890);
    scrollTo(180); // scroll upward away from newest bottom -> hides dock
    expect(revDock.getAttribute('data-dock-hidden')).toBe('true');

    // Simulate older page prepended at top: scrollHeight grows by 1000px, useLayoutEffect adjusts scrollTop
    currentScrollHeight = 2500;
    const revOlder = Array.from({ length: 8 }, (_, i) =>
      makeArticle({
        id: `M.${1798760900 - i}.A.001`,
        board: 'RevBoard',
        category: '閒聊',
        title: `[閒聊] 舊 #${i}`,
      }),
    );
    revView.rerender(
      <ArticleList {...makeDefaultProps({ board: 'RevBoard', articles: [...revInitial, ...revOlder] })} />,
    );
    // Fire async browser scroll event at the compensated scrollTop
    act(() => {
      scroller.dispatchEvent(new Event('scroll'));
    });
    expect(revDock.getAttribute('data-dock-hidden')).toBe('true');
    revView.unmount();
  });

  it('matches categories case-insensitively and builds safe category search queries (incl. padded ASCII)', () => {
    expect(categoriesMatch('Live', 'LIVE')).toBe(true);
    expect(categoriesMatch(' 討論 ', '討論')).toBe(true);
    expect(categoriesMatch(null, '討論')).toBe(false);
    expect(categoriesMatch('討論', undefined)).toBe(false);

    expect(buildCategorySearchQuery('')).toBe('');
    expect(buildCategorySearchQuery('   ')).toBe('');
    expect(buildCategorySearchQuery('BOX')).toBe('[BOX');
    expect(buildCategorySearchQuery('協尋')).toBe('[協尋]');
    expect(buildCategorySearchQuery('問')).toBe('[問]');
    expect(buildCategorySearchQuery('Live')).toBe('[Live]');
    expect(
      buildCategorySearchQuery('Fw', [
        { title: 'Re: [Fw ] 轉錄標題', isDeleted: false },
      ]),
    ).toBe('[Fw');
    expect(
      buildCategorySearchQuery('Fw', [
        { title: '(本文已被刪除) [Fw ]', isDeleted: true },
        { title: 'Re: [Fw ] 已被刪', isDeleted: true },
      ]),
    ).toBe('[Fw]');
  });

  it('protects BoardSearchSheet placeholder, empty submit, viewport transitions, presets, compound badges, and 220ms keyboard hold', async () => {
    const origMatchMedia = window.matchMedia;
    let isDesktop = false;
    const listeners = new Set<(ev: MediaQueryListEvent) => void>();
    window.matchMedia = ((query: string) => ({
      get matches() {
        return query === '(min-width: 768px)' ? isDesktop : false;
      },
      media: query,
      onchange: null,
      addListener: (fn: (ev: MediaQueryListEvent) => void) => listeners.add(fn),
      removeListener: (fn: (ev: MediaQueryListEvent) => void) => listeners.delete(fn),
      addEventListener: (_: string, fn: (ev: MediaQueryListEvent) => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: (ev: MediaQueryListEvent) => void) => listeners.delete(fn),
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    const setDesktop = (next: boolean) => {
      isDesktop = next;
      act(() => {
        for (const fn of listeners) fn({ matches: next } as MediaQueryListEvent);
      });
    };

    try {
      const onSearch = vi.fn();
      const onJumpToArticle = vi.fn();
      const longBoard = 'NTU_Service';
      const rows = [
        makeArticle({ id: 'M.1798761800.A.001', board: longBoard, category: '新聞', title: '[新聞] 第一篇' }),
      ];

      // 1. Short constant placeholder (never embeds long board name), dynamic right padding, board label shown when unseeded
      const view = renderWithStore(
        <ArticleList
          {...makeDefaultProps({
            board: longBoard,
            articles: rows,
            onSearch,
            onJumpToArticle,
          })}
        />,
      );
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      const sheet = document.querySelector<HTMLElement>('[data-testid="board-search-sheet"]')!;
      const lift = sheet.querySelector<HTMLElement>('.board-search-sheet-lift')!;
      expect(lift.className).toBe('board-search-sheet-lift max-h-[calc(100%-1.5rem)]');
      expect(sheet.textContent).toContain(longBoard);
      const input = sheet.querySelector<HTMLInputElement>('input')!;
      expect(input.placeholder).toBe('搜尋標題或 #AID');
      expect(input.className).toContain('text-ellipsis');
      expect(input.className).toContain('pr-3.5');
      expect(input.className).not.toContain('pr-10');

      // Typing switches to pr-10; clear button prevents blur on mousedown and keeps input focused
      act(() => setNativeInputValue(input, '台大'));
      expect(input.className).toContain('pr-10');
      const clearDraftBtn = sheet.querySelector<HTMLButtonElement>('button[aria-label="清空搜尋輸入"]')!;
      const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      act(() => {
        clearDraftBtn.dispatchEvent(md);
      });
      expect(md.defaultPrevented).toBe(true);
      act(() => clearDraftBtn.click());
      expect(input.value).toBe('');
      expect(document.activeElement).toBe(input);

      // #AID jump banner invokes onJumpToArticle and closes sheet
      const aid = articleIdToAid('M.1798761800.A.001')!;
      act(() => setNativeInputValue(input, aid));
      const jumpBtn = Array.from(sheet.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('直達文章'),
      )!;
      expect(jumpBtn).toBeTruthy();
      act(() => jumpBtn.click());
      expect(onJumpToArticle).toHaveBeenCalledWith(longBoard, 'M.1798761800.A.001');
      expect(document.querySelector('[data-testid="board-search-sheet"]')).toBeNull();

      // Escape ignores already-prevented events, then closes & preserves active filter
      view.rerender(
        <ArticleList
          {...makeDefaultProps({
            board: 'Stock',
            articles: [
              makeArticle({ id: 'M.1798761800.A.001', board: 'Stock', category: '新聞', title: '[新聞] 測試' }),
            ],
            activeQuery: 'recommend:100',
            onSearch,
          })}
        />,
      );
      onSearch.mockClear();
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      const preventedEsc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
      preventedEsc.preventDefault();
      act(() => {
        window.dispatchEvent(preventedEsc);
      });
      expect(document.querySelector('[data-testid="board-search-sheet"]')).not.toBeNull();

      // 2. Empty Enter/submit inside BoardSearchSheet dismisses WITHOUT wiping active recommend:100
      const openInput = document.querySelector<HTMLInputElement>('[data-testid="board-search-sheet"] input')!;
      expect(openInput.value).toBe('');
      act(() => {
        openInput.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(document.querySelector('[data-testid="board-search-sheet"]')).toBeNull();
      expect(onSearch).not.toHaveBeenCalled();

      // Re-open and dismiss with unprevented Escape & backdrop click & isVisible=false
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      const esc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
      act(() => {
        window.dispatchEvent(esc);
      });
      expect(esc.defaultPrevented).toBe(true);
      expect(document.querySelector('[data-testid="board-search-sheet"]')).toBeNull();

      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      act(() => {
        document.querySelector<HTMLElement>('[data-testid="board-search-sheet"]')!.click();
      });
      expect(document.querySelector('[data-testid="board-search-sheet"]')).toBeNull();

      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      view.rerender(
        <ArticleList
          {...makeDefaultProps({
            board: 'Stock',
            articles: [
              makeArticle({ id: 'M.1798761800.A.001', board: 'Stock', category: '新聞', title: '[新聞] 測試' }),
            ],
            activeQuery: 'recommend:100',
            isVisible: false,
            onSearch,
          })}
        />,
      );
      expect(document.querySelector('[data-testid="board-search-sheet"]')).toBeNull();

      // 3. 50推+ preserves author:foo, highlights via inlineRecommendThreshold, and toggles off cleanly
      view.rerender(
        <ArticleList
          {...makeDefaultProps({
            board: 'Stock',
            articles: [
              makeArticle({ id: 'M.1798761800.A.001', board: 'Stock', category: '新聞', title: '[新聞] 測試' }),
            ],
            activeQuery: 'author:alice',
            isVisible: true,
            onSearch,
          })}
        />,
      );
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      const findSheetBtn = (label: string) =>
        Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="board-search-sheet"] button')).find(
          (b) => b.textContent?.trim() === label,
        )!;
      act(() => findSheetBtn('50推+').click());
      expect(onSearch).toHaveBeenLastCalledWith('recommend:50 author:alice');

      view.rerender(
        <ArticleList
          {...makeDefaultProps({
            board: 'Stock',
            articles: [
              makeArticle({ id: 'M.1798761800.A.001', board: 'Stock', category: '新聞', title: '[新聞] 測試' }),
            ],
            activeQuery: 'recommend:50 author:alice',
            onSearch,
          })}
        />,
      );
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      expect(findSheetBtn('50推+').getAttribute('aria-pressed')).toBe('true');
      act(() => findSheetBtn('50推+').click());
      expect(onSearch).toHaveBeenLastCalledWith('author:alice');

      // 3b. Active 爆 100+ with compound query + local category strips recommend:100 while preserving both
      view.rerender(
        <ArticleList
          {...makeDefaultProps({
            board: 'Stock',
            articles: [
              makeArticle({ id: 'M.1798761800.A.001', board: 'Stock', category: '新聞', title: '[新聞] 測試' }),
            ],
            activeQuery: 'recommend:100 author:alice',
            onSearch,
          })}
        />,
      );
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      act(() => findSheetBtn('新聞').click());
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      expect(findSheetBtn('爆 100+').getAttribute('aria-pressed')).toBe('true');
      act(() => findSheetBtn('爆 100+').click());
      expect(onSearch).toHaveBeenLastCalledWith('author:alice');
      // Clear local 新聞 before next sub-step
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-clear"]')!.click();
      });

      // 4. Compound badge displays both category & query; manual [新聞] + chip clears in one tap
      view.rerender(
        <ArticleList
          {...makeDefaultProps({
            board: 'Stock',
            articles: [
              makeArticle({ id: 'M.1798761800.A.001', board: 'Stock', category: '新聞', title: '[新聞] 台積電' }),
            ],
            activeQuery: '台積電',
            onSearch,
          })}
        />,
      );
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      act(() => findSheetBtn('新聞').click());
      expect(view.container.querySelector('[data-testid="board-mobile-search-trigger"]')?.textContent).toContain(
        '[新聞] 台積電',
      );
      // Clear removes local category first, preserving query
      onSearch.mockClear();
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-clear"]')!.click();
      });
      expect(onSearch).not.toHaveBeenCalled();

      // Manual [新聞] + chip clears query in a single tap
      view.rerender(
        <ArticleList
          {...makeDefaultProps({
            board: 'Stock',
            articles: [
              makeArticle({ id: 'M.1798761800.A.001', board: 'Stock', category: '新聞', title: '[新聞] 測試' }),
            ],
            activeQuery: '[新聞]',
            onSearch,
          })}
        />,
      );
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      act(() => findSheetBtn('新聞').click());
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-clear"]')!.click();
      });
      expect(onSearch).toHaveBeenLastCalledWith('');

      // 5. Empty [BOX chip search prints closed [BOX] label instead of raw [BOX
      view.rerender(
        <ArticleList
          {...makeDefaultProps({
            board: 'NBA',
            articles: [makeArticle({ id: 'M.1798761800.A.001', board: 'NBA', category: '情報', title: '[情報] 測試' })],
            activeQuery: '',
            onSearch,
          })}
        />,
      );
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      act(() => findSheetBtn('BOX').click());
      expect(onSearch).toHaveBeenLastCalledWith('[BOX');
      view.rerender(
        <ArticleList
          {...makeDefaultProps({
            board: 'NBA',
            articles: [],
            loading: false,
            activeQuery: '[BOX',
            onSearch,
          })}
        />,
      );
      expect(view.container.textContent).toContain('找不到符合「[BOX]」的文章');

      // 6. Crossing >= 768px -> < 768px with thread: query never auto-opens BoardSearchSheet
      setDesktop(true);
      view.rerender(
        <ArticleList
          {...makeDefaultProps({
            board: 'NBA',
            articles: [makeArticle({ id: 'M.1798761800.A.001', board: 'NBA', category: '情報', title: '[情報] 測試' })],
            activeQuery: 'thread:測試串',
            onSearch,
          })}
        />,
      );
      expect(view.container.querySelector('input[placeholder*="搜尋標題"]')).not.toBeNull();
      setDesktop(false);
      expect(document.querySelector('[data-testid="board-search-sheet"]')).toBeNull();

      // Crossing < 768px -> >= 768px with empty sheet draft closes instead of leaving an empty inline bar open
      view.rerender(
        <ArticleList
          {...makeDefaultProps({
            board: 'NBA',
            articles: [makeArticle({ id: 'M.1798761800.A.001', board: 'NBA', category: '情報', title: '[情報] 測試' })],
            activeQuery: 'recommend:100',
            onSearch,
          })}
        />,
      );
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="board-mobile-search-trigger"]')!.click();
      });
      expect(document.querySelector('[data-testid="board-search-sheet"]')).not.toBeNull();
      setDesktop(true);
      expect(view.container.querySelector('input[placeholder*="搜尋標題"]')).toBeNull();
      setDesktop(false);

      // 6b. Hot Feed inline filter stays open across 768px resize in both directions
      const hotView = renderWithStore(
        <ArticleList
          {...makeDefaultProps({
            board: HOT_ARTICLES_BOARD,
            isHotFeed: true,
            articles: [makeArticle({ id: 'M.1798761800.A.001', board: 'NBA', category: '情報', title: '[情報] 熱' })],
            onSearch,
          })}
        />,
      );
      act(() => {
        hotView.container.querySelector<HTMLButtonElement>('button[aria-label="過濾熱門文章"]')!.click();
      });
      const hotInput = hotView.container.querySelector<HTMLInputElement>('input[placeholder*="篩選熱門"]')!;
      act(() => setNativeInputValue(hotInput, 'NBA'));
      setDesktop(true);
      expect(hotView.container.querySelector('input[placeholder*="篩選熱門"]')).not.toBeNull();
      setDesktop(false);
      expect(hotView.container.querySelector('input[placeholder*="篩選熱門"]')).not.toBeNull();
      hotView.unmount();

      // 7. 220ms keyboard-dismiss hold keeps dock hidden until 220ms, cancels on reopen, and clears on desktop switch
      vi.useFakeTimers();
      try {
        const dock = view.container.querySelector<HTMLElement>('[data-testid="board-category-dock"]')!;
        expect(dock.getAttribute('data-dock-hidden')).toBe('false');
        await act(async () => {
          document.documentElement.setAttribute('data-keyboard-open', 'true');
          await Promise.resolve();
        });
        expect(dock.getAttribute('data-dock-hidden')).toBe('true');

        await act(async () => {
          document.documentElement.setAttribute('data-keyboard-open', 'false');
          await Promise.resolve();
        });
        act(() => vi.advanceTimersByTime(150));
        expect(dock.getAttribute('data-dock-hidden')).toBe('true');

        // Re-opening keyboard within 220ms cancels the hold timer
        await act(async () => {
          document.documentElement.setAttribute('data-keyboard-open', 'true');
          await Promise.resolve();
        });
        act(() => vi.advanceTimersByTime(300));
        expect(dock.getAttribute('data-dock-hidden')).toBe('true');

        // Closing again restores at exactly 220ms
        await act(async () => {
          document.documentElement.setAttribute('data-keyboard-open', 'false');
          await Promise.resolve();
        });
        act(() => vi.advanceTimersByTime(219));
        expect(dock.getAttribute('data-dock-hidden')).toBe('true');
        act(() => vi.advanceTimersByTime(1));
        expect(dock.getAttribute('data-dock-hidden')).toBe('false');

        // Switching to desktop mid-hold cancels the hold immediately
        await act(async () => {
          document.documentElement.setAttribute('data-keyboard-open', 'true');
          await Promise.resolve();
        });
        await act(async () => {
          document.documentElement.setAttribute('data-keyboard-open', 'false');
          await Promise.resolve();
        });
        expect(dock.getAttribute('data-dock-hidden')).toBe('true');
        setDesktop(true);
        expect(dock.getAttribute('data-dock-hidden')).toBe('false');
      } finally {
        document.documentElement.removeAttribute('data-keyboard-open');
        vi.useRealTimers();
      }

      view.unmount();
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });

  it('announces read/unread via sr-only on ArticleRow & PinnedArticleRow and omits deleted rows (#88)', () => {
    const baseArt = makeArticle({
      id: 'M.1735000099.A.A88',
      title: '[情報] 無障礙已讀測試',
      category: '情報',
      cleanTitle: '無障礙已讀測試',
      author: 'a11yUser',
      pushRaw: '爆',
      pushScore: 100,
      date: '01/01',
      isReply: true,
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <div>
          <ArticleRow
            article={baseArt}
            selected={false}
            read={false}
            bookmarked={true}
            isHotFeed={true}
            showBoardBadge={true}
            fontSize="md"
            thumbKey="k1"
            onSelect={vi.fn()}
            onOpenActions={vi.fn()}
            onLongPressTouchEnd={vi.fn()}
            onThumbError={vi.fn()}
          />
          <ArticleRow
            article={{ ...baseArt, id: 'M.1735000099.A.A89' }}
            selected={false}
            read={true}
            isHotFeed={false}
            fontSize="md"
            thumbKey="k2"
            onSelect={vi.fn()}
            onOpenActions={vi.fn()}
            onLongPressTouchEnd={vi.fn()}
            onThumbError={vi.fn()}
          />
          <ArticleRow
            article={{ ...baseArt, id: 'M.1735000099.A.DEL', isDeleted: true }}
            selected={false}
            read={true}
            isHotFeed={false}
            fontSize="md"
            thumbKey="k3"
            onSelect={vi.fn()}
            onOpenActions={vi.fn()}
            onLongPressTouchEnd={vi.fn()}
            onThumbError={vi.fn()}
          />
          <PinnedArticleRow
            article={{ ...baseArt, id: 'M.1735000099.A.P01', isPinned: true }}
            selected={false}
            read={false}
            fontSize="md"
            onSelect={vi.fn()}
            onOpenActions={vi.fn()}
            onLongPressTouchEnd={vi.fn()}
          />
          <PinnedArticleRow
            article={{ ...baseArt, id: 'M.1735000099.A.P02', isPinned: true }}
            selected={false}
            read={true}
            fontSize="md"
            onSelect={vi.fn()}
            onOpenActions={vi.fn()}
            onLongPressTouchEnd={vi.fn()}
          />
          <PinnedArticleRow
            article={{ ...baseArt, id: 'M.1735000099.A.P03', isPinned: true, isDeleted: true }}
            selected={false}
            read={false}
            fontSize="md"
            onSelect={vi.fn()}
            onOpenActions={vi.fn()}
            onLongPressTouchEnd={vi.fn()}
          />
        </div>,
      );
    });

    const badges = Array.from(
      container.querySelectorAll('[data-testid="article-row-read-status"]'),
    );
    expect(badges.map((b) => b.textContent)).toEqual(['未讀，', '已讀，', '未讀，', '已讀，']);
    for (const b of badges) {
      expect(b.className).toContain('sr-only');
    }
    const buttons = Array.from(container.querySelectorAll('button'));
    expect(buttons).toHaveLength(6);
    expect(buttons[0].textContent?.startsWith('未讀，')).toBe(true);
    expect(buttons[0].textContent).toContain('無障礙已讀測試');
    expect(buttons[0].textContent).toContain('a11yUser');
    expect(buttons[0].textContent).toContain('Gossiping');
    expect(buttons[0].textContent).toContain('01/01');
    expect(buttons[1].textContent?.startsWith('已讀，')).toBe(true);
    expect(buttons[2].querySelector('[data-testid="article-row-read-status"]')).toBeNull();
    expect(buttons[5].querySelector('[data-testid="article-row-read-status"]')).toBeNull();

    act(() => root.unmount());
    container.remove();
  });

  it('records, deduplicates, selects, removes, and clears board & global search history in BoardSearchSheet (#94)', () => {
    clearAllSearchHistory();
    recordBoardArticleSearch('NBA', 'Nuggets', { now: 1000 });
    recordBoardArticleSearch('Gossiping', '共用詞', { now: 2000 });
    recordBoardArticleSearch('NBA', '共用詞', { now: 2500 });
    const onSearch = vi.fn();
    const origMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: !query.includes('min-width'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;

    try {
      const view = renderWithStore(<ArticleList {...makeDefaultProps({ onSearch })} />);
      const openSheet = () => {
        const trigger = view.container.querySelector<HTMLButtonElement>(
          '[data-testid="board-mobile-search-trigger"]',
        )!;
        act(() => trigger.click());
      };

      openSheet();
      const localChips = () =>
        Array.from(
          document.querySelectorAll<HTMLButtonElement>('[data-testid="board-search-history-local-chip"]'),
        ).map((b) => b.textContent?.trim());
      const globalChips = () =>
        Array.from(
          document.querySelectorAll<HTMLButtonElement>('[data-testid="board-search-history-global-chip"]'),
        ).map((b) => b.textContent?.trim());

      expect(localChips()).toEqual(['共用詞']);
      // Global deduplicates against current board's `共用詞`.
      expect(globalChips()).toEqual(['Nuggets']);

      // Submit a new keyword -> recorded & calls onSearch; bare preset `recommend:100` skipped.
      const input = document.querySelector<HTMLInputElement>('[data-testid="board-search-sheet"] input')!;
      const form = input.closest('form')!;
      act(() => setNativeInputValue(input, '台積電'));
      expect(document.querySelector('[data-testid="board-search-history-local"]')).toBeNull();
      act(() => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(onSearch).toHaveBeenLastCalledWith('台積電');

      openSheet();
      expect(localChips()).toEqual(['台積電', '共用詞']);
      const input2 = document.querySelector<HTMLInputElement>('[data-testid="board-search-sheet"] input')!;
      act(() => setNativeInputValue(input2, 'recommend:100'));
      act(() => {
        input2.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      openSheet();
      expect(localChips()).toEqual(['台積電', '共用詞']);

      // Remove one local chip, clear global strip.
      act(() => {
        document
          .querySelector<HTMLButtonElement>('[data-testid="board-search-history-local-remove"]')!
          .click();
      });
      expect(localChips()).toEqual(['共用詞']);
      act(() => {
        document
          .querySelector<HTMLButtonElement>('[data-testid="board-search-history-global-clear"]')!
          .click();
      });
      expect(document.querySelector('[data-testid="board-search-history-global"]')).toBeNull();

      // Incomplete prefix seeded in storage fills input without submitting.
      window.localStorage.setItem(
        SEARCH_HISTORY_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          boards: { gossiping: [{ query: 'author:', updatedAt: 9000 }] },
          global: [],
          directory: [],
          reader: [],
        }),
      );
      getSearchHistorySnapshot();
      // Trigger re-open so component reads fresh external storage snapshot.
      const cancelBtn = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[data-testid="board-search-sheet"] button'),
      ).find((b) => b.textContent?.trim() === '取消')!;
      act(() => cancelBtn.click());
      openSheet();
      const prevCalls = onSearch.mock.calls.length;
      act(() => {
        document
          .querySelector<HTMLButtonElement>('[data-testid="board-search-history-local-chip"]')!
          .click();
      });
      expect(onSearch).toHaveBeenCalledTimes(prevCalls);
      expect(
        document.querySelector<HTMLInputElement>('[data-testid="board-search-sheet"] input')?.value,
      ).toBe('author:');

      view.unmount();
    } finally {
      window.matchMedia = origMatchMedia;
      clearAllSearchHistory();
    }
  });

  it('filters blockedBoards from hot feed and exposes board-header-more + non-blocking banner (#79)', () => {
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ blockedBoards: ['Gossiping'] }),
    );
    const hotArticles: HotArticleItem[] = [
      { ...makeArticle({ id: 'M.1735000010.A.001', board: 'Gossiping' }), hotScore: 99 } as HotArticleItem,
      { ...makeArticle({ id: 'M.1735000010.A.002', board: 'NBA', title: '[情報] NBA 測試' }), hotScore: 80 } as HotArticleItem,
    ];
    const hotView = renderWithStore(
      <ArticleList
        {...makeDefaultProps({
          board: HOT_ARTICLES_BOARD,
          isHotFeed: true,
          hotMode: 'all',
          articles: hotArticles,
          pinnedArticles: [],
          hotMeta: {
            scannedCount: 2,
            scannedBoards: ['Gossiping', 'NBA'],
            skippedOver18Boards: ['Gossiping', 'sex'],
            updatedAt: Date.now(),
          },
        })}
      />,
    );
    expect(hotView.container.textContent).not.toContain('Gossiping');
    expect(hotView.container.textContent).toContain('NBA 測試');
    expect(hotView.container.textContent).toContain('已依黑名單隱藏 1 篇文章');
    // Blocked 18+ board Gossiping is filtered out of skippedOver18Boards banner, while sex stays.
    expect(hotView.container.textContent).toContain('sex');
    hotView.unmount();

    // Two-pane narrow single-board header hides redundant refresh icon below @[22rem].
    const twoPaneView = renderWithStore(
      <ArticleList {...makeDefaultProps({ board: 'Gossiping', isTwoPane: true })} />,
    );
    const twoPaneRefresh = twoPaneView.container.querySelector<HTMLButtonElement>(
      'button[aria-label="重新整理文章列表"]',
    )!;
    expect(twoPaneRefresh.className).toContain('hidden @[22rem]:flex');
    twoPaneView.unmount();

    // Direct single-board view stays readable with non-blocking banner + unblock + More sheet toggle.
    const boardView = renderWithStore(<ArticleList {...makeDefaultProps({ board: 'Gossiping' })} />);
    expect(boardView.container.querySelector('[data-testid="blocked-board-banner"]')).not.toBeNull();
    expect(boardView.container.textContent).toContain('百推爆文討論');

    act(() => {
      boardView.container
        .querySelector<HTMLButtonElement>('[data-testid="blocked-board-banner-unblock"]')!
        .click();
    });
    expect(boardView.container.querySelector('[data-testid="blocked-board-banner"]')).toBeNull();

    // Re-hide via header ⋯ More sheet.
    act(() => {
      boardView.container
        .querySelector<HTMLButtonElement>('[data-testid="board-header-more"]')!
        .click();
    });
    expect(document.querySelector('[data-testid="board-more-sheet"]')).not.toBeNull();
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="board-more-toggle-block"]')!.click();
    });
    expect(boardView.container.querySelector('[data-testid="blocked-board-banner"]')).not.toBeNull();
    boardView.unmount();
  });
});

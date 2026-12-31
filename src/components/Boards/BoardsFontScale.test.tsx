// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardInfo } from '../../../shared/types';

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

vi.mock('../../api/pttApi', async () => {
  const actual = await vi.importActual<typeof import('../../api/pttApi')>('../../api/pttApi');
  return {
    ...actual,
    fetchBoardPage: vi.fn(async () => {
      throw new Error('network disabled in unit test');
    }),
  };
});

import { AppStoreProvider, useAppStore, type FontSizeScale } from '../../store/useAppStore';
import {
  BOARD_FONT_SCALE_CLASSES,
  BoardsPanel,
  getBoardFontScaleClasses,
  type BoardTab,
} from './BoardsPanel';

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

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const SAMPLE_HOT_BOARDS: BoardInfo[] = [
  {
    name: 'Gossiping',
    title: '◎[八卦] 歡迎來到八卦板',
    className: '綜合',
    nuser: 12345,
    nuserRaw: '爆',
  },
  {
    name: 'MobileComm',
    title: '[手機] 買手機問問比較與開箱',
    className: '手機',
    nuser: 1420,
    nuserRaw: '1420',
  },
  {
    name: 'Stock',
    title: '◎[股板] 投資有賺有賠',
    className: '股海',
    nuser: 6200,
    nuserRaw: '6200',
  },
];

const SAMPLE_BOOKMARK = {
  id: 'M.1735000001.A.AAA',
  board: 'MobileComm',
  title: '[心得] 旗艦機續航實測報告',
  author: 'mobilefan',
  date: '12/27',
  savedAt: Date.now() - 60_000,
};

const SAMPLE_HISTORY = {
  id: 'M.1735000002.A.BBB',
  board: 'Gossiping',
  title: '[問卦] 今晚宵夜推薦吃什麼',
  author: 'foodie99',
  date: '12/27',
  visitedAt: Date.now() - 120_000,
};

const FONT_SCALES: readonly FontSizeScale[] = ['sm', 'md', 'lg', 'xl'];

const EXPECTED_SCALED = {
  boardName: ['text-[length:calc(0.9375rem*var(--list-font-scale,1))]', 'leading-snug'],
  subtitle: ['text-[length:calc(0.8125rem*var(--list-font-scale,1))]', 'leading-snug'],
  badge: ['text-[length:calc(0.75rem*var(--list-font-scale,1))]'],
};

const EXPECTED_LEGACY_CSS_SCALE: Record<FontSizeScale, string> = {
  sm: '0.85',
  md: '1',
  lg: '1.15',
  xl: '1.3',
};

function expectHasClasses(el: Element | null, tokens: readonly string[], label: string): void {
  expect(el, `${label} should exist`).not.toBeNull();
  const classList = (el as HTMLElement).className.split(/\s+/);
  for (const token of tokens) {
    expect(classList, `${label} should contain "${token}" (actual: "${(el as HTMLElement).className}")`).toContain(
      token,
    );
  }
}

function seedState(
  fontSize: FontSizeScale,
  extraSettings?: Record<string, unknown>,
) {
  window.localStorage.setItem(
    'minptt_state_v1',
    JSON.stringify({
      favorites: ['Gossiping', 'MobileComm'],
      bookmarks: [SAMPLE_BOOKMARK],
      history: [SAMPLE_HISTORY],
      settings: {
        theme: 'dark',
        fontSize,
        autoLoadImages: true,
        compactList: false,
        over18Confirmed: false,
        pwaBannerDismissed: false,
        appendPostSignature: true,
        hotFeedLayout: 'by-board',
        ...extraSettings,
      },
    }),
  );
}

function renderPanel(options: {
  fontSize: FontSizeScale;
  activeTab?: BoardTab;
  extraSettings?: Record<string, unknown>;
  onSelectBoard?: ReturnType<typeof vi.fn<(board: string) => void>>;
  children?: React.ReactNode;
}) {
  seedState(options.fontSize, options.extraSettings);
  const onSelectBoard = options.onSelectBoard ?? vi.fn<(board: string) => void>();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);

  act(() => {
    root.render(
      <AppStoreProvider>
        <BoardsPanel
          hotBoards={SAMPLE_HOT_BOARDS}
          loadingHot={false}
          hotError={null}
          selectedBoard="Gossiping"
          activeTab={options.activeTab}
          onSelectBoard={onSelectBoard}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
        {options.children}
      </AppStoreProvider>,
    );
  });

  return {
    container,
    onSelectBoard,
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('BoardsPanel font scaling (BOARD_FONT_SCALE_CLASSES)', () => {
  beforeEach(() => {
    const memStorage = createMemoryStorage();
    Object.defineProperty(window, 'localStorage', {
      value: memStorage,
      configurable: true,
      writable: true,
    });
    document.documentElement.style.removeProperty('--list-font-scale');
    document.documentElement.style.removeProperty('--article-font-scale');
    vi.clearAllMocks();
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
  });

  it('defines strictly rem-based calc(..., var(--list-font-scale,1)) classes with zero text-[Npx] tokens and no double-scaling across sm, md, lg, and xl', () => {
    const baseline = BOARD_FONT_SCALE_CLASSES.md;
    for (const scale of FONT_SCALES) {
      const cfg = BOARD_FONT_SCALE_CLASSES[scale];
      expect(getBoardFontScaleClasses(scale)).toBe(cfg);
      expect(cfg).toBe(baseline);

      for (const token of EXPECTED_SCALED.boardName) {
        expect(cfg.boardName).toContain(token);
      }
      for (const token of EXPECTED_SCALED.subtitle) {
        expect(cfg.subtitle).toContain(token);
      }
      for (const token of EXPECTED_SCALED.badge) {
        expect(cfg.badge).toContain(token);
      }

      const allValues = Object.values(cfg).join(' ');
      expect(allValues).not.toMatch(/text-\[\d+px\]/);
      expect(allValues).toContain('min-h-[');
    }
  });

  describe.each(FONT_SCALES)('legacy settings.fontSize = "%s"', (fontSize) => {
    const scaleCfg = BOARD_FONT_SCALE_CLASSES[fontSize];
    const expectedCssScale = EXPECTED_LEGACY_CSS_SCALE[fontSize];

    it('migrates legacy fontSize to --list-font-scale without double-scaling Favorites rows and preserves touch-callout protection', () => {
      const view = renderPanel({ fontSize, activeTab: 'favorites' });

      expect(document.documentElement.style.getPropertyValue('--list-font-scale')).toBe(
        expectedCssScale,
      );
      expect(document.documentElement.style.getPropertyValue('--article-font-scale')).toBe(
        expectedCssScale,
      );

      const mobileRow = view.container.querySelector('[data-favorite-board="MobileComm"]') as HTMLElement;
      expect(mobileRow).not.toBeNull();
      expectHasClasses(mobileRow, ['no-touch-callout', 'select-none', ...scaleCfg.rowPadding.split(' ')], 'favorite row');

      const nameEl = Array.from(mobileRow.querySelectorAll('span')).find(
        (s) => s.textContent?.trim() === 'MobileComm',
      )!;
      const classPill = Array.from(mobileRow.querySelectorAll('span')).find(
        (s) => s.textContent?.trim() === '手機',
      )!;
      const nuserBadge = Array.from(mobileRow.querySelectorAll('span')).find(
        (s) => s.textContent?.trim() === '1420',
      )!;
      const subtitleEl = mobileRow.querySelector('p');

      expectHasClasses(nameEl, EXPECTED_SCALED.boardName, 'favorite board name');
      expectHasClasses(subtitleEl, EXPECTED_SCALED.subtitle, 'favorite board subtitle');
      expectHasClasses(classPill, [...EXPECTED_SCALED.badge, 'shrink-0'], 'favorite class pill');
      expectHasClasses(nuserBadge, [...EXPECTED_SCALED.badge, 'shrink-0'], 'favorite nuser badge');

      view.unmount();
    });

    it('applies CSS-variable rem scale classes to Hot Boards rows without a rank column or subtitle indent', () => {
      const view = renderPanel({ fontSize, activeTab: 'hot' });

      const stockRow = view.container.querySelector('[data-hot-board="Stock"]') as HTMLElement;
      expect(stockRow).not.toBeNull();
      expectHasClasses(stockRow, ['no-touch-callout', 'select-none', ...scaleCfg.rowPadding.split(' ')], 'hot row');

      const rankEl = Array.from(stockRow.querySelectorAll('span')).find(
        (s) => s.textContent?.trim() === '3',
      );
      expect(rankEl).toBeUndefined();
      const nameEl = Array.from(stockRow.querySelectorAll('span')).find(
        (s) => s.textContent?.trim() === 'Stock',
      )!;
      const classPill = Array.from(stockRow.querySelectorAll('span')).find(
        (s) => s.textContent?.trim() === '股海',
      )!;
      const nuserBadge = Array.from(stockRow.querySelectorAll('span')).find(
        (s) => s.textContent?.trim() === '6200',
      )!;
      const subtitleEl = stockRow.querySelector('p');

      expectHasClasses(nameEl, EXPECTED_SCALED.boardName, 'hot board name');
      expectHasClasses(subtitleEl, EXPECTED_SCALED.subtitle, 'hot board subtitle');
      expect(subtitleEl?.className).not.toContain('pl-6');
      expectHasClasses(classPill, [...EXPECTED_SCALED.badge, 'shrink-0'], 'hot class pill');
      expectHasClasses(nuserBadge, [...EXPECTED_SCALED.badge, 'shrink-0'], 'hot nuser badge');

      view.unmount();
    });

    it('applies CSS-variable rem scale classes to Search Results (matched favorites, matched site boards, and quick-go row)', () => {
      const view = renderPanel({ fontSize, activeTab: 'favorites' });

      const searchInput = view.container.querySelector('input[type="text"]') as HTMLInputElement;
      expect(searchInput).not.toBeNull();

      // 1. Search matching favorite + site board
      act(() => setNativeInputValue(searchInput, 'MobileComm'));
      const matchedFavRow = view.container.querySelector('[data-search-board="MobileComm"]') as HTMLElement;
      expect(matchedFavRow).not.toBeNull();
      expectHasClasses(matchedFavRow, scaleCfg.rowPadding.split(' '), 'search favorite row');

      const favName = Array.from(matchedFavRow.querySelectorAll('span')).find(
        (s) => s.textContent?.trim() === 'MobileComm',
      )!;
      const favClass = Array.from(matchedFavRow.querySelectorAll('span')).find(
        (s) => s.textContent?.trim() === '手機',
      )!;
      const favNuser = Array.from(matchedFavRow.querySelectorAll('span')).find(
        (s) => s.textContent?.trim() === '1420',
      )!;
      const favSub = matchedFavRow.querySelector('p');

      expectHasClasses(favName, EXPECTED_SCALED.boardName, 'search matched board name');
      expectHasClasses(favSub, EXPECTED_SCALED.subtitle, 'search matched subtitle');
      expectHasClasses(favClass, [...EXPECTED_SCALED.badge, 'shrink-0'], 'search matched class pill');
      expectHasClasses(favNuser, [...EXPECTED_SCALED.badge, 'shrink-0'], 'search matched nuser badge');

      // 2. Search matching site board (non-favorite)
      act(() => setNativeInputValue(searchInput, 'Stock'));
      const matchedSiteRow = view.container.querySelector('[data-search-board="Stock"]') as HTMLElement;
      expect(matchedSiteRow).not.toBeNull();
      const siteName = Array.from(matchedSiteRow.querySelectorAll('span')).find(
        (s) => s.textContent?.trim() === 'Stock',
      )!;
      const siteSub = matchedSiteRow.querySelector('p');
      expectHasClasses(siteName, EXPECTED_SCALED.boardName, 'search site board name');
      expectHasClasses(siteSub, EXPECTED_SCALED.subtitle, 'search site subtitle');

      // 3. Unlisted valid board name shows quick-go row with matching rem scale
      act(() => setNativeInputValue(searchInput, 'UnlistedBoard99'));
      const quickGoBtn = view.container.querySelector('[data-search-quick-go="true"]') as HTMLElement;
      expect(quickGoBtn).not.toBeNull();
      expectHasClasses(quickGoBtn, scaleCfg.rowPadding.split(' '), 'search quick-go button');
      const quickGoLabel = Array.from(quickGoBtn.querySelectorAll('span')).find(
        (s) => s.children.length === 0 && s.textContent?.includes('直接前往看板「UnlistedBoard99」'),
      )!;
      expectHasClasses(quickGoLabel, EXPECTED_SCALED.boardName, 'search quick-go label');
      const quickGoStatus = Array.from(quickGoBtn.querySelectorAll('span')).find((s) =>
        s.textContent?.includes('查詢全站') || s.textContent?.includes('Enter'),
      )!;
      expectHasClasses(quickGoStatus, [...EXPECTED_SCALED.badge, 'shrink-0'], 'search quick-go status badge');

      view.unmount();
    });

    it('applies CSS-variable rem scale classes to Bookmarks rows (title & metadata)', () => {
      const view = renderPanel({ fontSize, activeTab: 'bookmarks' });

      const bmRow = view.container.querySelector(
        `[data-bookmark-item="${SAMPLE_BOOKMARK.board}:${SAMPLE_BOOKMARK.id}"]`,
      ) as HTMLElement;
      expect(bmRow).not.toBeNull();
      expectHasClasses(bmRow, scaleCfg.itemPadding.split(' '), 'bookmark row');

      const metaRow = bmRow.querySelector('button > div');
      const titleEl = bmRow.querySelector('button > p');

      expectHasClasses(metaRow, EXPECTED_SCALED.subtitle, 'bookmark metadata');
      expectHasClasses(titleEl, EXPECTED_SCALED.boardName, 'bookmark title');
      expect(titleEl?.textContent).toContain(SAMPLE_BOOKMARK.title);

      view.unmount();
    });

    it('applies CSS-variable rem scale classes to History rows (title & metadata)', () => {
      const view = renderPanel({ fontSize, activeTab: 'history' });

      const historyRow = view.container.querySelector(
        `[data-history-item="${SAMPLE_HISTORY.board}:${SAMPLE_HISTORY.id}"]`,
      ) as HTMLElement;
      expect(historyRow).not.toBeNull();
      expectHasClasses(historyRow, scaleCfg.itemPadding.split(' '), 'history row');

      const metaRow = historyRow.querySelector('button > div');
      const titleEl = historyRow.querySelector('button > p');

      expectHasClasses(metaRow, EXPECTED_SCALED.subtitle, 'history metadata');
      expectHasClasses(titleEl, EXPECTED_SCALED.boardName, 'history title');
      expect(titleEl?.textContent).toContain(SAMPLE_HISTORY.title);

      view.unmount();
    });
  });

  it('reactively updates --list-font-scale and --article-font-scale (linked vs unlinked) without double-scaling batch-reorder or action sheet', () => {
    let update: ReturnType<typeof useAppStore>['updateSettings'] | null = null;
    function FontController() {
      const { updateSettings } = useAppStore();
      update = updateSettings;
      return null;
    }

    const view = renderPanel({ fontSize: 'sm', activeTab: 'favorites', children: <FontController /> });

    const getGossipName = () => {
      const row = view.container.querySelector('[data-favorite-board="Gossiping"]')!;
      return Array.from(row.querySelectorAll('span')).find(
        (s) => s.textContent?.trim() === 'Gossiping',
      )!;
    };

    expect(document.documentElement.style.getPropertyValue('--list-font-scale')).toBe('0.85');
    expect(document.documentElement.style.getPropertyValue('--article-font-scale')).toBe('0.85');
    expectHasClasses(getGossipName(), EXPECTED_SCALED.boardName, 'initial sm');

    // Legacy fontSize update updates both linked CSS variables
    act(() => {
      update?.({ fontSize: 'xl' });
    });
    expect(document.documentElement.style.getPropertyValue('--list-font-scale')).toBe('1.3');
    expect(document.documentElement.style.getPropertyValue('--article-font-scale')).toBe('1.3');
    expectHasClasses(getGossipName(), EXPECTED_SCALED.boardName, 'updated xl');

    // Unlink articleFontScale and update continuous fontScale independently
    act(() => {
      update?.({ fontScale: 120, articleFontScale: 95 });
    });
    expect(document.documentElement.style.getPropertyValue('--list-font-scale')).toBe('1.2');
    expect(document.documentElement.style.getPropertyValue('--article-font-scale')).toBe('0.95');

    // Re-link articleFontScale (null) -> tracks fontScale again
    act(() => {
      update?.({ articleFontScale: null });
    });
    expect(document.documentElement.style.getPropertyValue('--article-font-scale')).toBe('1.2');

    // Open long-press / context-menu action sheet and verify CSS-variable scale in header + batch reorder mode
    const favRow = view.container.querySelector('[data-favorite-board="Gossiping"]') as HTMLElement;
    act(() => {
      favRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const dialog = view.container.querySelector('[role="dialog"][aria-label="看板快捷選單"]')!;
    expect(dialog).not.toBeNull();
    expectHasClasses(dialog.querySelector('h2'), EXPECTED_SCALED.boardName, 'action sheet title');
    expectHasClasses(dialog.querySelector('p'), EXPECTED_SCALED.subtitle, 'action sheet subtitle');

    const batchBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('批次拖曳排序'),
    )!;
    act(() => {
      batchBtn.click();
    });

    // In batch reorder mode, board name & subtitle still keep CSS-variable rem scale classes
    expectHasClasses(getGossipName(), EXPECTED_SCALED.boardName, 'batch reorder board name');
    const batchSub = view.container.querySelector('[data-favorite-board="Gossiping"] p');
    expectHasClasses(batchSub, EXPECTED_SCALED.subtitle, 'batch reorder subtitle');

    view.unmount();
  });

  it('applies tighter py-1.5 padding in ultra density for favorite and hot rows while keeping comfortable/compact unchanged', () => {
    const ultraFav = renderPanel({
      fontSize: 'md',
      activeTab: 'favorites',
      extraSettings: { listDensity: 'ultra' },
    });
    const mobileRow = ultraFav.container.querySelector('[data-favorite-board="MobileComm"]')!;
    expectHasClasses(mobileRow, ['py-1.5'], 'ultra favorite row');
    expect(mobileRow.className).not.toContain('min-h-[3.5rem]');
    expect(mobileRow.querySelector('p')?.className).toContain('truncate');
    ultraFav.unmount();

    const ultraHot = renderPanel({
      fontSize: 'md',
      activeTab: 'hot',
      extraSettings: { listDensity: 'ultra' },
    });
    const stockRow = ultraHot.container.querySelector('[data-hot-board="Stock"]')!;
    expectHasClasses(stockRow, ['py-1.5'], 'ultra hot row');
    expect(stockRow.className).not.toContain('min-h-[3.5rem]');
    ultraHot.unmount();
  });

  it('opens a HotBoardRow once from header button or full-width subtitle without triggering navigation when toggling the star', () => {
    const view = renderPanel({ fontSize: 'md', activeTab: 'hot' });
    const stockRow = view.container.querySelector('[data-hot-board="Stock"]') as HTMLElement;
    const headerBtn = stockRow.querySelector('button') as HTMLButtonElement;
    const starBtn = stockRow.querySelector('button[aria-label*="最愛 Stock"]') as HTMLButtonElement;
    const subtitleEl = stockRow.querySelector('p') as HTMLParagraphElement;

    act(() => {
      headerBtn.click();
    });
    expect(view.onSelectBoard).toHaveBeenCalledTimes(1);
    expect(view.onSelectBoard).toHaveBeenLastCalledWith('Stock');

    act(() => {
      subtitleEl.click();
    });
    expect(view.onSelectBoard).toHaveBeenCalledTimes(2);
    expect(view.onSelectBoard).toHaveBeenLastCalledWith('Stock');

    act(() => {
      starBtn.click();
    });
    expect(view.onSelectBoard).toHaveBeenCalledTimes(2);
    expect(stockRow.querySelector('button[aria-label="取消最愛 Stock"]')).not.toBeNull();
    view.unmount();
  });
});

// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardInfo, FavoriteTreeNode } from '../../../shared/types';

const mocks = vi.hoisted(() => ({
  bbsSnapshot: {
    status: 'logged_in' as const,
    statusText: '已登入 PTT（james4141989）',
    username: 'james4141989' as string | null,
    effectiveUsername: 'james4141989' as string | null,
    accountState: 'connected' as const,
    savedAccounts: ['james4141989'],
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

import {
  AppStoreProvider,
  useAppStore,
  type FavoriteSyncDelegate,
  type FontSizeScale,
} from '../../store/useAppStore';
import {
  BOARD_FONT_SCALE_CLASSES,
  BoardsPanel,
  FAV_LONG_PRESS_DELAY_MS,
} from './BoardsPanel';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const STORAGE_KEY = 'minptt_state_v1';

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

const SAMPLE_HOT_BOARDS: BoardInfo[] = [
  {
    name: 'Gossiping',
    title: '◎[八卦] 歡迎來到八卦板',
    className: '綜合',
    nuser: 12000,
    nuserRaw: '爆',
  },
  {
    name: 'Stock',
    title: '◎[股板] 投資理財有賺有賠',
    className: '股海',
    nuser: 6200,
    nuserRaw: '6200',
  },
  {
    name: 'Soft_Job',
    title: '◎[軟體] 軟體工程師工作板',
    className: '工作',
    nuser: 410,
    nuserRaw: '410',
  },
  {
    name: 'iOS',
    title: '◎[iOS] Apple 行動裝置討論板',
    className: '手機',
    nuser: 530,
    nuserRaw: '530',
  },
  {
    name: 'NBA',
    title: '◎[NBA] 美國職籃討論板',
    className: '籃球',
    nuser: 3100,
    nuserRaw: '3100',
  },
];

const SAMPLE_FAVORITE_TREE: FavoriteTreeNode[] = [
  { kind: 'board', board: 'Gossiping', pttIndex: 1 },
  {
    kind: 'folder',
    title: '投資理財',
    pttIndex: 2,
    items: [
      { kind: 'board', board: 'Stock' },
      { kind: 'board', board: 'Option' },
    ],
  },
  { kind: 'board', board: 'NBA', pttIndex: 3 },
  {
    kind: 'folder',
    title: '科技開發',
    pttIndex: 4,
    items: [
      { kind: 'board', board: 'Soft_Job' },
      {
        kind: 'folder',
        title: '行動裝置',
        items: [{ kind: 'board', board: 'iOS' }],
      },
    ],
  },
  {
    kind: 'folder',
    title: '空白目錄',
    pttIndex: 5,
    items: [],
  },
];

function expectHasClasses(el: Element | null, tokens: readonly string[], label: string): void {
  expect(el, `${label} should exist`).not.toBeNull();
  const classList = (el as HTMLElement).className.split(/\s+/);
  for (const token of tokens) {
    expect(
      classList,
      `${label} should contain "${token}" (actual: "${(el as HTMLElement).className}")`,
    ).toContain(token);
  }
}

function renderBoardsPanel(options?: {
  tree?: FavoriteTreeNode[] | null;
  boards?: string[];
  fontSize?: FontSizeScale;
  onSelectBoard?: (board: string) => void;
  favoriteSync?: FavoriteSyncDelegate | null;
  onStoreReady?: (store: ReturnType<typeof useAppStore>) => void;
}) {
  const fontSize = options?.fontSize ?? 'md';
  const tree = options && 'tree' in options ? options.tree : SAMPLE_FAVORITE_TREE;
  const boards =
    options?.boards ?? ['Gossiping', 'Stock', 'Option', 'NBA', 'Soft_Job', 'iOS'];

  window.localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      pttFavoritesOwner: 'james4141989',
      pttFavorites: boards,
      pttFavoriteTree: tree,
      settings: {
        theme: 'dark',
        fontSize,
        autoLoadImages: true,
        compactList: false,
        reverseArticleList: false,
        over18Confirmed: false,
        pwaBannerDismissed: false,
        appendPostSignature: true,
        hotFeedLayout: 'by-board',
      },
    }),
  );

  function StoreProbe() {
    const store = useAppStore();
    options?.onStoreReady?.(store);
    return null;
  }

  const onSelectBoard = options?.onSelectBoard ?? vi.fn();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);

  act(() => {
    root.render(
      <AppStoreProvider favoriteSync={options?.favoriteSync}>
        <StoreProbe />
        <BoardsPanel
          hotBoards={SAMPLE_HOT_BOARDS}
          loadingHot={false}
          hotError={null}
          selectedBoard="Gossiping"
          activeTab="favorites"
          onSelectBoard={onSelectBoard}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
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

describe('BoardsPanel PTT Favorite Folders UI', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    vi.clearAllMocks();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders top-level boards and custom folders in exact PTT order with recursive board counts', () => {
    const view = renderBoardsPanel();
    try {
      const topItems = Array.from(
        view.container.querySelectorAll<HTMLElement>(
          '[data-favorite-board], [data-testid^="fav-folder-"]',
        ),
      ).filter((el) => !el.getAttribute('data-testid')?.startsWith('fav-folder-items-'));

      // Initial collapsed state: exact PTT top-level order
      const renderedOrder = topItems.map(
        (el) => el.getAttribute('data-favorite-board') ?? el.getAttribute('data-folder-title'),
      );
      expect(renderedOrder).toEqual(['Gossiping', '投資理財', 'NBA', '科技開發', '空白目錄']);

      // Verify folder board counts (recursive count for nested subfolder)
      const investFolder = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="fav-folder-1"]',
      )!;
      const techFolder = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="fav-folder-3"]',
      )!;
      const emptyFolder = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="fav-folder-4"]',
      )!;

      expect(investFolder.textContent).toContain('投資理財');
      expect(investFolder.textContent).toContain('2 板');
      expect(investFolder.getAttribute('aria-expanded')).toBe('false');

      expect(techFolder.textContent).toContain('科技開發');
      expect(techFolder.textContent).toContain('2 板');

      expect(emptyFolder.textContent).toContain('空白目錄');
      expect(emptyFolder.textContent).toContain('0 板');

      // Child boards are hidden until folder is expanded
      expect(view.container.querySelector('[data-favorite-board="Stock"]')).toBeNull();
      expect(view.container.querySelector('[data-favorite-board="Soft_Job"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('expands folders & nested subfolders on click, selects child boards, and renders empty folder state', () => {
    const onSelectBoard = vi.fn();
    const view = renderBoardsPanel({ onSelectBoard });
    try {
      // 1. Expand 投資理財 and click Stock (enriched with hotBoards metadata)
      const investFolder = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="fav-folder-1"]',
      )!;
      act(() => {
        investFolder.click();
      });
      expect(investFolder.getAttribute('aria-expanded')).toBe('true');

      const stockRow = view.container.querySelector<HTMLElement>(
        '[data-favorite-board="Stock"][data-favorite-nested="true"]',
      );
      expect(stockRow).not.toBeNull();
      expect(stockRow!.textContent).toContain('◎[股板] 投資理財有賺有賠');
      expect(stockRow!.textContent).toContain('6200');

      const stockBtn = stockRow!.querySelector('button')!;
      act(() => {
        stockBtn.click();
      });
      expect(onSelectBoard).toHaveBeenCalledWith('Stock');

      // Clicking folder again collapses it cleanly
      act(() => {
        investFolder.click();
      });
      expect(investFolder.getAttribute('aria-expanded')).toBe('false');
      expect(view.container.querySelector('[data-favorite-board="Stock"]')).toBeNull();

      // 2. Expand 科技開發 -> nested subfolder 行動裝置 -> click iOS
      const techFolder = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="fav-folder-3"]',
      )!;
      act(() => {
        techFolder.click();
      });
      expect(view.container.querySelector('[data-favorite-board="Soft_Job"]')).not.toBeNull();

      const mobileSubFolder = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="fav-folder-3-1"]',
      )!;
      expect(mobileSubFolder).not.toBeNull();
      expect(mobileSubFolder.textContent).toContain('行動裝置');
      expect(mobileSubFolder.textContent).toContain('1 板');
      expect(view.container.querySelector('[data-favorite-board="iOS"]')).toBeNull();

      act(() => {
        mobileSubFolder.click();
      });
      const iosRow = view.container.querySelector<HTMLElement>('[data-favorite-board="iOS"]')!;
      expect(iosRow).not.toBeNull();
      expect(iosRow.textContent).toContain('530');
      act(() => {
        iosRow.querySelector('button')!.click();
      });
      expect(onSelectBoard).toHaveBeenCalledWith('iOS');

      // 3. Expand empty folder -> displays empty message
      const emptyFolder = view.container.querySelector<HTMLButtonElement>(
        '[data-testid="fav-folder-4"]',
      )!;
      act(() => {
        emptyFolder.click();
      });
      const emptyItems = view.container.querySelector('[data-testid="fav-folder-items-4"]');
      expect(emptyItems?.textContent).toContain('此目錄目前沒有看板');
    } finally {
      view.unmount();
    }
  });

  it.each<FontSizeScale>(['sm', 'xl'])(
    'scales folder rows & child board rows with settings.fontSize = "%s" (strictly rem) and enforces no-touch-callout select-none',
    (fontSize) => {
      const scaleCfg = BOARD_FONT_SCALE_CLASSES[fontSize];
      const view = renderBoardsPanel({ fontSize });
      try {
        const investFolder = view.container.querySelector<HTMLButtonElement>(
          '[data-testid="fav-folder-1"]',
        )!;
        expectHasClasses(
          investFolder,
          ['no-touch-callout', 'select-none', 'min-h-[2.75rem]', 'rounded-xl'],
          'folder button',
        );

        const folderTitleEl = Array.from(investFolder.querySelectorAll('span')).find(
          (s) => s.textContent?.trim() === '投資理財',
        )!;
        const countPillEl = Array.from(investFolder.querySelectorAll('span')).find(
          (s) => s.textContent?.trim() === '2 板',
        )!;
        expectHasClasses(folderTitleEl, scaleCfg.boardName.split(' '), 'folder title');
        expectHasClasses(countPillEl, scaleCfg.badge.split(' '), 'folder count pill');

        // Expand and inspect child row classes
        act(() => {
          investFolder.click();
        });
        const stockRow = view.container.querySelector<HTMLElement>(
          '[data-favorite-board="Stock"][data-favorite-nested="true"]',
        )!;
        expectHasClasses(
          stockRow,
          ['no-touch-callout', 'select-none', ...scaleCfg.rowPadding.split(' ')],
          'nested child board row',
        );
        const childNameEl = Array.from(stockRow.querySelectorAll('span')).find(
          (s) => s.textContent?.trim() === 'Stock',
        )!;
        const childSubtitleEl = stockRow.querySelector('p');
        const childBadgeEl = Array.from(stockRow.querySelectorAll('span')).find(
          (s) => s.textContent?.trim() === '6200',
        )!;
        expectHasClasses(childNameEl, scaleCfg.boardName.split(' '), 'child board name');
        expectHasClasses(childSubtitleEl, scaleCfg.subtitle.split(' '), 'child board subtitle');
        expectHasClasses(childBadgeEl, scaleCfg.badge.split(' '), 'child nuser badge');

        // Zero px-hardcoded text sizes anywhere in folder tree HTML and uses --list-font-scale
        expect(view.container.innerHTML).not.toMatch(/text-\[\d+px\]/);
        expect(folderTitleEl.className).toContain('var(--list-font-scale,1)');
        expect(document.documentElement.style.getPropertyValue('--list-font-scale')).toBe(
          fontSize === 'sm' ? '0.85' : '1.3',
        );
      } finally {
        view.unmount();
      }
    },
  );

  it('keeps flat favorites list 100% unchanged when no folder nodes exist and shows folder-preservation hint in batch reorder mode', () => {
    // 1. Flat tree (no folders)
    const flatView = renderBoardsPanel({
      tree: [
        { kind: 'board', board: 'Gossiping' },
        { kind: 'board', board: 'NBA' },
      ],
      boards: ['Gossiping', 'NBA'],
    });
    try {
      expect(flatView.container.querySelector('[data-testid^="fav-folder-"]')).toBeNull();
      const rows = Array.from(
        flatView.container.querySelectorAll<HTMLElement>('[data-favorite-board]'),
      ).map((el) => el.getAttribute('data-favorite-board'));
      expect(rows).toEqual(['Gossiping', 'NBA']);
    } finally {
      flatView.unmount();
    }

    // 2. Tree with folders -> enter batch-reorder mode via context menu on top-level board
    const folderView = renderBoardsPanel();
    try {
      const gossipRow = folderView.container.querySelector<HTMLElement>(
        '[data-favorite-board="Gossiping"]',
      )!;
      act(() => {
        gossipRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      const batchBtn = Array.from(folderView.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('批次拖曳排序'),
      )!;
      expect(batchBtn).not.toBeUndefined();
      act(() => {
        batchBtn.click();
      });

      expect(folderView.container.textContent).toContain('自訂目錄會保留於 PTT 中');
      const handles = Array.from(
        folderView.container.querySelectorAll<HTMLElement>('[data-drag-handle]'),
      ).map((el) => el.getAttribute('data-drag-handle'));
      expect(handles).toEqual(['Gossiping', 'NBA']);
    } finally {
      folderView.unmount();
    }
  });

  it('keeps expanded folder state stable when earlier top-level board is removed and resets on account switch', () => {
    let latestStore!: ReturnType<typeof useAppStore>;
    const view = renderBoardsPanel({
      onStoreReady: (s) => {
        latestStore = s;
      },
    });
    try {
      // Expand 投資理財 (initially treeIdx 1)
      const investBtn = view.container.querySelector<HTMLButtonElement>(
        '[data-folder-title="投資理財"]',
      )!;
      act(() => {
        investBtn.click();
      });
      expect(investBtn.getAttribute('aria-expanded')).toBe('true');
      expect(view.container.querySelector('[data-favorite-board="Stock"]')).not.toBeNull();

      // Remove top-level Gossiping before 投資理財 (shifts 投資理財 from index 1 -> 0)
      act(() => {
        latestStore.toggleFavorite('Gossiping');
      });
      const investAfter = view.container.querySelector<HTMLButtonElement>(
        '[data-folder-title="投資理財"]',
      )!;
      const techAfter = view.container.querySelector<HTMLButtonElement>(
        '[data-folder-title="科技開發"]',
      )!;
      expect(investAfter.getAttribute('aria-expanded')).toBe('true');
      expect(techAfter.getAttribute('aria-expanded')).toBe('false');
      expect(view.container.querySelector('[data-favorite-board="Stock"]')).not.toBeNull();

      // Switching PTT account resets expandedFolders cleanly
      act(() => {
        latestStore.syncPttFavorites('otheruser', [], [
          {
            kind: 'folder',
            title: '投資理財',
            items: [{ kind: 'board', board: 'Stock' }],
          },
        ]);
      });
      const otherInvest = view.container.querySelector<HTMLButtonElement>(
        '[data-folder-title="投資理財"]',
      )!;
      expect(otherInvest.getAttribute('aria-expanded')).toBe('false');
      expect(view.container.querySelector('[data-favorite-board="Stock"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('uses row height stride (not expanded-folder gap) when dragging top-level boards across an expanded folder and sends 0-based top-level index to PTT', () => {
    vi.useFakeTimers();
    const moveBoard = vi.fn(async () => undefined);
    const view = renderBoardsPanel({
      favoriteSync: {
        getAuthenticatedUser: () => 'james4141989',
        isConnected: () => true,
        moveBoard,
      },
    });
    try {
      // Expand 投資理財 between Gossiping (top 0) and NBA (top 1)
      const investBtn = view.container.querySelector<HTMLButtonElement>(
        '[data-folder-title="投資理財"]',
      )!;
      act(() => {
        investBtn.click();
      });

      const gossipRow = view.container.querySelector<HTMLElement>(
        '[data-favorite-board="Gossiping"]',
      )!;
      const nbaRow = view.container.querySelector<HTMLElement>('[data-favorite-board="NBA"]')!;
      const makeRect = (top: number, height: number): DOMRect =>
        ({
          top,
          bottom: top + height,
          left: 0,
          right: 300,
          width: 300,
          height,
          x: 0,
          y: top,
          toJSON: () => ({}),
        }) as DOMRect;

      // Simulate an expanded folder creating a 320px gap between Gossiping (top 100) and NBA (top 420)
      vi.spyOn(gossipRow, 'getBoundingClientRect').mockReturnValue(makeRect(100, 54));
      vi.spyOn(nbaRow, 'getBoundingClientRect').mockReturnValue(makeRect(420, 54));

      const dispatchPtr = (target: EventTarget, type: string, clientY: number) => {
        const Ev = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
        target.dispatchEvent(
          new Ev(type, {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: 120,
            clientY,
          }),
        );
      };

      // Long-press Gossiping and drag past NBA's midpoint (447)
      act(() => {
        dispatchPtr(gossipRow, 'pointerdown', 120);
        vi.advanceTimersByTime(FAV_LONG_PRESS_DELAY_MS);
        dispatchPtr(window, 'pointermove', 470);
      });

      // NBA's sibling shift MUST be -56px (54 + 2), NOT -320px (expanded folder gap)!
      expect(nbaRow.style.transform).toBe('translate3d(0, -56px, 0)');
      // Intervening folder 投資理財 MUST also displace by -56px so it never overlaps the dragged board!
      const investWrapper = investBtn.parentElement as HTMLElement;
      expect(investWrapper.style.transform).toBe('translate3d(0, -56px, 0)');
      // Trailing folder 科技開發 sits after NBA so it stays at 0px!
      const techWrapper = view.container.querySelector<HTMLElement>(
        '[data-folder-title="科技開發"]',
      )!.parentElement as HTMLElement;
      expect(techWrapper.style.transform).toBe('translate3d(0, 0px, 0)');

      // Release commits top-level move: Gossiping -> top-level index 1 (NOT flattened index 3)
      act(() => {
        dispatchPtr(window, 'pointerup', 470);
      });
      expect(moveBoard).toHaveBeenCalledTimes(1);
      expect(moveBoard).toHaveBeenCalledWith('Gossiping', 1);
    } finally {
      vi.useRealTimers();
      view.unmount();
    }
  });

  it('reorders and moves-to-top a duplicate board (present in an earlier folder and top-level) using top-level index space without flatFavs mis-targeting', async () => {
    vi.useFakeTimers();
    const moveBoard = vi.fn(async () => undefined);
    let latestStore!: ReturnType<typeof useAppStore>;
    const dupTree: FavoriteTreeNode[] = [
      {
        kind: 'folder',
        title: '常用',
        items: [{ kind: 'board', board: 'Stock' }],
      },
      { kind: 'board', board: 'Gossiping' },
      { kind: 'board', board: 'Stock' },
      { kind: 'board', board: 'NBA' },
    ];
    const view = renderBoardsPanel({
      tree: dupTree,
      boards: ['Stock', 'Gossiping', 'NBA'],
      favoriteSync: {
        getAuthenticatedUser: () => 'james4141989',
        isConnected: () => true,
        moveBoard,
      },
      onStoreReady: (s) => {
        latestStore = s;
      },
    });
    try {
      // Expand earlier folder so Stock also exists as a nested row in the DOM
      const folderBtn = view.container.querySelector<HTMLButtonElement>('[data-folder-title="常用"]')!;
      act(() => {
        folderBtn.click();
      });

      const gossipRow = view.container.querySelector<HTMLElement>(
        '[data-favorite-board="Gossiping"]:not([data-favorite-nested])',
      )!;
      const topStockRow = view.container.querySelector<HTMLElement>(
        '[data-favorite-board="Stock"]:not([data-favorite-nested])',
      )!;
      const topNbaRow = view.container.querySelector<HTMLElement>(
        '[data-favorite-board="NBA"]:not([data-favorite-nested])',
      )!;
      const makeRect = (top: number, height: number): DOMRect =>
        ({
          top,
          bottom: top + height,
          left: 0,
          right: 300,
          width: 300,
          height,
          x: 0,
          y: top,
          toJSON: () => ({}),
        }) as DOMRect;
      vi.spyOn(gossipRow, 'getBoundingClientRect').mockReturnValue(makeRect(200, 54));
      vi.spyOn(topStockRow, 'getBoundingClientRect').mockReturnValue(makeRect(256, 54));
      vi.spyOn(topNbaRow, 'getBoundingClientRect').mockReturnValue(makeRect(312, 54));

      const dispatchPtr = (target: EventTarget, type: string, clientY: number) => {
        const Ev = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
        target.dispatchEvent(
          new Ev(type, { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY }),
        );
      };

      // Drag Gossiping (top 0) below top-level Stock (top 1), even though Stock is flat index 0 inside 常用!
      act(() => {
        dispatchPtr(gossipRow, 'pointerdown', 220);
        vi.advanceTimersByTime(FAV_LONG_PRESS_DELAY_MS);
        dispatchPtr(window, 'pointermove', 290);
        dispatchPtr(window, 'pointerup', 290);
      });

      expect(moveBoard).toHaveBeenCalledTimes(1);
      expect(moveBoard).toHaveBeenLastCalledWith('Gossiping', 1);
      expect(
        latestStore.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator')),
      ).toEqual(['常用', 'Stock', 'Gossiping', 'NBA']);
      // Folder copy of Stock remains untouched
      expect(latestStore.favoriteTree?.[0]).toEqual(dupTree[0]);

      // Advance past post-drag ghost-click suppression window (500ms) before next synthetic click
      await act(async () => {
        vi.advanceTimersByTime(550);
        await Promise.resolve();
      });

      // Reset: move Gossiping back to top (top 1 -> 0) and then open context menu on top-level Stock (now top 1) -> click 移至最愛頂端
      await act(async () => {
        latestStore.moveFavoriteToTop('Gossiping');
        await Promise.resolve();
      });
      const stockAfter = view.container.querySelector<HTMLElement>(
        '[data-favorite-board="Stock"]:not([data-favorite-nested])',
      )!;
      act(() => {
        stockAfter.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      const moveTopBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('移至最愛頂端'),
      )!;
      expect(moveTopBtn).toBeDefined();
      await act(async () => {
        moveTopBtn.click();
        await Promise.resolve();
      });
      expect(
        latestStore.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator')),
      ).toEqual(['常用', 'Stock', 'Gossiping', 'NBA']);
      expect(moveBoard).toHaveBeenLastCalledWith('Stock', 0);
    } finally {
      vi.useRealTimers();
      view.unmount();
    }
  });

  it('applies py-1.5 padding to folder and nested child rows when listDensity is "ultra"', () => {
    let latestStore!: ReturnType<typeof useAppStore>;
    const ultraView = renderBoardsPanel({
      onStoreReady: (s) => {
        latestStore = s;
      },
    });
    try {
      act(() => {
        latestStore.updateSettings({ listDensity: 'ultra' });
      });
      const investBtn = ultraView.container.querySelector<HTMLButtonElement>(
        '[data-testid="fav-folder-1"]',
      )!;
      expectHasClasses(investBtn, ['py-1.5'], 'ultra folder button');
      expect(investBtn.className).not.toContain('min-h-[2.75rem]');
      act(() => {
        investBtn.click();
      });
      const stockRow = ultraView.container.querySelector<HTMLElement>(
        '[data-favorite-board="Stock"][data-favorite-nested="true"]',
      )!;
      expectHasClasses(stockRow, ['py-1.5'], 'ultra nested board row');
      expect(stockRow.className).not.toContain('min-h-[3.5rem]');
    } finally {
      ultraView.unmount();
    }
  });
});

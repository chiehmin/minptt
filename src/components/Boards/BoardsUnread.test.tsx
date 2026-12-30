// @vitest-environment happy-dom
import React from 'react';
import { act } from 'react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardPageResponse, FavoriteTreeNode } from '../../../shared/types';
import {
  AppStoreProvider,
  isBoardLatestArticleUnread,
  useAppStore,
  type AppSettings,
} from '../../store/useAppStore';
import {
  clearBoardPageCacheForTests,
  recordBoardPageSnapshot,
} from '../../lib/boardPageCache';
import {
  BOARD_PREFETCH_START_DELAY_MS,
  resetBoardUnreadPrefetchStateForTests,
} from '../../lib/boardUnreadPrefetch';
import { BoardsPanel } from './BoardsPanel';

const mocks = vi.hoisted(() => ({
  fetchBoardPage: vi.fn<
    (params: {
      board: string;
      over18?: boolean;
      refresh?: boolean;
      signal?: AbortSignal;
    }) => Promise<BoardPageResponse>
  >(),
}));

vi.mock('../../api/pttApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/pttApi')>();
  return {
    ...actual,
    fetchBoardPage: (params: {
      board: string;
      over18?: boolean;
      refresh?: boolean;
      signal?: AbortSignal;
    }) => mocks.fetchBoardPage(params),
  };
});

vi.mock('../../hooks/useBbsSession', () => ({
  useBbsSession: () => ({
    status: 'disconnected',
    isAuthenticated: false,
    username: null,
    hasSavedCredentials: false,
    lastError: null,
  }),
  useBbsSessionSelector: (selector: (s: unknown) => unknown) =>
    selector({
      status: 'disconnected',
      isAuthenticated: false,
      username: null,
      hasSavedCredentials: false,
      lastError: null,
    }),
}));

vi.mock('../../lib/demoMode', () => ({
  isDemoMode: () => false,
  shouldUseDemoSnapshot: () => false,
}));

function makeBoardPage(board: string, ids: string[]): BoardPageResponse {
  return {
    board,
    page: 10,
    prevPage: 9,
    nextPage: null,
    query: null,
    articles: ids.map((id, i) => ({
      id,
      board,
      title: `[閒聊] ${board} #${i + 1}`,
      category: '閒聊',
      cleanTitle: `${board} #${i + 1}`,
      isReply: false,
      author: 'tester',
      date: '12/30',
      pushRaw: '12',
      pushScore: 12,
      url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
      aid: '#1abc',
      isPinned: false,
      isDeleted: false,
    })),
    pinnedArticles: [],
  };
}

let activeRoot: Root | null = null;
let activeContainer: HTMLDivElement | null = null;

function mount(element: React.ReactElement) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  activeContainer = container;
  activeRoot = root;
  act(() => {
    root.render(element);
  });
  return {
    container,
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
      activeRoot = null;
      activeContainer = null;
    },
  };
}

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
      return map.get(key) ?? null;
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

describe('BoardsPanel unread indicator & gentle prefetch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    clearBoardPageCacheForTests(true);
    resetBoardUnreadPrefetchStateForTests();
    mocks.fetchBoardPage.mockReset();
  });

  afterEach(() => {
    if (activeRoot) {
      act(() => {
        activeRoot!.unmount();
      });
      activeRoot = null;
    }
    if (activeContainer) {
      activeContainer.remove();
      activeContainer = null;
    }
    clearBoardPageCacheForTests(true);
    resetBoardUnreadPrefetchStateForTests();
    vi.useRealTimers();
  });

  it('waits settle delay, prefetches favorites, renders modern/classic indicators, and clears on reading latest article without marking older articles read', async () => {
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        favorites: ['Gossiping', 'Stock'],
        settings: { over18Confirmed: true, showBoardUnreadIndicator: true, pushColorStyle: 'modern' },
      }),
    );

    mocks.fetchBoardPage.mockImplementation(async ({ board, over18 }) => {
      const ids =
        board === 'Gossiping'
          ? ['M.1798500200.A.222', 'M.1798500100.A.111']
          : ['M.1798500300.A.333'];
      const res = makeBoardPage(board, ids);
      recordBoardPageSnapshot(board, Boolean(over18), res);
      return res;
    });

    let storeApi: ReturnType<typeof useAppStore> | null = null;
    function Harness() {
      storeApi = useAppStore();
      return (
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard=""
          onSelectBoard={vi.fn()}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      );
    }

    const view = mount(
      <AppStoreProvider>
        <Harness />
      </AppStoreProvider>,
    );

    // Before settle delay: zero background requests fired
    expect(mocks.fetchBoardPage).not.toHaveBeenCalled();

    // Advance past settle delay + prefetch pacing
    await act(async () => {
      await vi.advanceTimersByTimeAsync(BOARD_PREFETCH_START_DELAY_MS + 600);
    });

    expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(2);

    // Both boards show modern emerald micro-dot unread indicator
    const gossipDot = view.container.querySelector('[data-testid="board-unread-Gossiping"]');
    const stockDot = view.container.querySelector('[data-testid="board-unread-Stock"]');
    expect(gossipDot?.getAttribute('data-unread-indicator')).toBe('modern');
    expect(stockDot?.getAttribute('data-unread-indicator')).toBe('modern');

    // Switching pushColorStyle to PTT classic changes unread indicator to muted red checkmark
    act(() => {
      storeApi?.updateSettings({ pushColorStyle: 'classic' });
    });
    expect(
      view.container
        .querySelector('[data-testid="board-unread-Gossiping"]')
        ?.getAttribute('data-unread-indicator'),
    ).toBe('classic');

    // Reading the latest article in Gossiping clears Gossiping's unread mark immediately
    // WITHOUT marking the older article M.1798500100.A.111 as read
    act(() => {
      storeApi?.recordArticleVisit({
        board: 'Gossiping',
        id: 'M.1798500200.A.222',
        title: '[閒聊] Gossiping #1',
        author: 'tester',
        date: '12/30',
      });
    });
    expect(view.container.querySelector('[data-testid="board-unread-Gossiping"]')).toBeNull();
    expect(storeApi!.isRead('Gossiping', 'M.1798500200.A.222')).toBe(true);
    expect(storeApi!.isRead('Gossiping', 'M.1798500100.A.111')).toBe(false);

    // Stock still has unread indicator -> long-press/contextmenu offers 標記此板全部已讀
    const stockRow = view.container.querySelector('[data-favorite-board="Stock"]') as HTMLElement;
    act(() => {
      stockRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    const markAllBtn = view.container.querySelector(
      '[data-testid="fav-action-mark-all-read"]',
    ) as HTMLButtonElement;
    expect(markAllBtn).not.toBeNull();
    act(() => {
      markAllBtn.click();
    });
    expect(view.container.querySelector('[data-testid="board-unread-Stock"]')).toBeNull();
    expect(storeApi!.isRead('Stock', 'M.1798500300.A.333')).toBe(true);

    view.unmount();
  });

  it('defaults showBoardUnreadIndicator to false on fresh install (hides indicators and makes zero prefetch calls)', async () => {
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        favorites: ['Gossiping'],
      }),
    );

    recordBoardPageSnapshot('Gossiping', false, makeBoardPage('Gossiping', ['M.1798500200.A.222']));

    let storeApi: ReturnType<typeof useAppStore> | null = null;
    function Harness() {
      storeApi = useAppStore();
      return (
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard=""
          onSelectBoard={vi.fn()}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      );
    }

    const view = mount(
      <AppStoreProvider>
        <Harness />
      </AppStoreProvider>,
    );

    expect(storeApi!.settings.showBoardUnreadIndicator).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BOARD_PREFETCH_START_DELAY_MS + 600);
    });

    expect(mocks.fetchBoardPage).not.toHaveBeenCalled();
    expect(view.container.querySelector('[data-testid="board-unread-Gossiping"]')).toBeNull();
    view.unmount();
  });

  it('respects showBoardUnreadIndicator=false (hides indicators and makes zero background prefetch calls)', async () => {
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        favorites: ['Gossiping'],
        settings: {
          over18Confirmed: true,
          showBoardUnreadIndicator: false,
        } satisfies Partial<AppSettings>,
      }),
    );

    recordBoardPageSnapshot('Gossiping', true, makeBoardPage('Gossiping', ['M.1798500200.A.222']));

    const view = mount(
      <AppStoreProvider>
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard=""
          onSelectBoard={vi.fn()}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      </AppStoreProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(BOARD_PREFETCH_START_DELAY_MS + 600);
    });

    expect(mocks.fetchBoardPage).not.toHaveBeenCalled();
    expect(view.container.querySelector('[data-testid="board-unread-Gossiping"]')).toBeNull();
    view.unmount();
  });

  it('shows unread indicator on collapsed favorite folder when a cached child board has unread articles', () => {
    const tree: FavoriteTreeNode[] = [
      {
        kind: 'folder',
        title: '科技開發',
        items: [{ kind: 'board', board: 'Soft_Job' }],
      },
    ];
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        favorites: ['Soft_Job'],
        pttFavorites: ['Soft_Job'],
        pttFavoritesOwner: 'tester',
        pttFavoriteTree: tree,
        settings: { showBoardUnreadIndicator: true, pushColorStyle: 'modern' },
      }),
    );
    recordBoardPageSnapshot('Soft_Job', false, makeBoardPage('Soft_Job', ['M.1798500500.A.555']));

    const view = mount(
      <AppStoreProvider>
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard=""
          onSelectBoard={vi.fn()}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      </AppStoreProvider>,
    );

    expect(view.container.querySelector('[data-testid="folder-unread-0"]')).not.toBeNull();
    view.unmount();
  });

  it('handles deleted latest fallback and same-second ties cleanly via boardLatestRead', () => {
    // Deleted latest fell back to an older article (ts 100 < maxRead ts 200) -> NOT unread
    expect(
      isBoardLatestArticleUnread(
        'Stock',
        { id: 'M.1798500100.A.111', ts: 1798500100 },
        {},
        {},
        { stock: { id: 'M.1798500200.A.222', ts: 1798500200 } },
      ),
    ).toBe(false);

    // Same-second newer article with different id -> still unread until read
    expect(
      isBoardLatestArticleUnread(
        'Stock',
        { id: 'M.1798500200.A.333', ts: 1798500200 },
        {},
        {},
        { stock: { id: 'M.1798500200.A.222', ts: 1798500200 } },
      ),
    ).toBe(true);

    // Exact match in boardLatestRead even after readIds eviction -> NOT unread
    expect(
      isBoardLatestArticleUnread(
        'Stock',
        { id: 'M.1798500200.A.222', ts: 1798500200 },
        {},
        {},
        { stock: { id: 'M.1798500200.A.222', ts: 1798500200 } },
      ),
    ).toBe(false);
  });

  it('seeds boardLatestRead from legacy readIds/history on upgrade so already-read boards stay quiet', () => {
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({
        favorites: ['iOS', 'Stock'],
        readIds: { 'ios:M.1798500900.A.999': Date.now() },
        history: [
          {
            board: 'Stock',
            id: 'M.1798500800.A.888',
            title: 'prev',
            author: 'op',
            date: '12/30',
            visitedAt: Date.now(),
          },
        ],
        settings: { showBoardUnreadIndicator: true },
      }),
    );

    recordBoardPageSnapshot('iOS', false, makeBoardPage('iOS', ['M.1798500900.A.999']));
    recordBoardPageSnapshot('Stock', false, makeBoardPage('Stock', ['M.1798500950.A.AAA']));

    const view = mount(
      <AppStoreProvider>
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard=""
          onSelectBoard={vi.fn()}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      </AppStoreProvider>,
    );

    // iOS already read latest -> no badge; Stock has newer post (950 > 800) -> badge shown
    expect(view.container.querySelector('[data-testid="board-unread-iOS"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="board-unread-Stock"]')).not.toBeNull();
    view.unmount();
  });

  it('rewinds boardLatestRead on markBoardReadUpTo and preserves the rewind across reload without history re-advancing it', () => {
    const olderId = 'M.1798500100.A.111';
    const newerId = 'M.1798500900.A.999';
    recordBoardPageSnapshot('Stock', false, makeBoardPage('Stock', [newerId, olderId]));

    let storeApi!: ReturnType<typeof useAppStore>;
    function Harness() {
      storeApi = useAppStore();
      return (
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard=""
          onSelectBoard={vi.fn()}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      );
    }

    const view1 = mount(
      <AppStoreProvider>
        <Harness />
      </AppStoreProvider>,
    );
    act(() => {
      storeApi.updateSettings({ showBoardUnreadIndicator: true });
      storeApi.recordArticleVisit({
        board: 'Stock',
        id: newerId,
        title: 'Newest',
        author: 'op',
        date: '12/30',
      });
    });
    expect(view1.container.querySelector('[data-testid="board-unread-Stock"]')).toBeNull();

    // Mark up to older article -> newer article becomes unread again AND board badge returns
    act(() => {
      storeApi.markBoardReadUpTo('Stock', olderId);
    });
    expect(view1.container.querySelector('[data-testid="board-unread-Stock"]')).not.toBeNull();
    view1.unmount();

    // Cold reload: persisted boardLatestRead must NOT be overwritten by older history visit to newerId
    const view2 = mount(
      <AppStoreProvider>
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard=""
          onSelectBoard={vi.fn()}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      </AppStoreProvider>,
    );
    expect(view2.container.querySelector('[data-testid="board-unread-Stock"]')).not.toBeNull();
    view2.unmount();
  });
});

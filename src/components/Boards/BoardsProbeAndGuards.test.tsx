// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardPageResponse } from '../../../shared/types';
import { clearAllBackHandlers, dispatchBackButton } from '../../lib/backButton';

const mocks = vi.hoisted(() => ({
  bbsSnapshot: {
    status: 'logged_in' as const,
    statusText: '已登入',
    username: 'tester' as string | null,
    effectiveUsername: 'tester' as string | null,
    accountState: 'connected' as const,
    savedAccounts: ['tester'],
    isAuthenticated: true,
    hasSavedCredentials: true,
    lastError: null as string | null,
  },
  fetchBoardPage: vi.fn<(params: { board: string; over18?: boolean; signal?: AbortSignal }) => Promise<BoardPageResponse>>(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' },
  registerPlugin: () => ({}),
  SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT', Default: 'DEFAULT' },
  SystemBars: { setStyle: vi.fn(async () => {}) },
}));

vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn(async () => ({ remove: async () => {} })) },
}));

vi.mock('../../hooks/useBbsSession', () => ({
  useBbsSession: () => mocks.bbsSnapshot,
  useBbsSessionSelector: (selector: (snap: unknown) => unknown) => selector(mocks.bbsSnapshot),
}));

vi.mock('../../api/pttApi', async () => {
  const actual = await vi.importActual<typeof import('../../api/pttApi')>('../../api/pttApi');
  return {
    ...actual,
    fetchBoardPage: (params: { board: string; over18?: boolean; signal?: AbortSignal }) =>
      mocks.fetchBoardPage(params),
  };
});

import { AppStoreProvider, useAppStore } from '../../store/useAppStore';
import { BoardsPanel } from './BoardsPanel';
import { clearAllSearchHistory, recordDirectorySearch } from '../../lib/searchHistory';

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

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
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
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('BoardsPanel live probe, Enter guard, and actionSheetBoard cleanup (#26)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearAllBackHandlers();
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    mocks.fetchBoardPage.mockReset();
  });

  afterEach(() => {
    clearAllBackHandlers();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('passes settings.over18Confirmed and AbortSignal in live probe, aborts on change/unmount, and keys cache by over18', async () => {
    let setOver18: ((v: boolean) => void) | null = null;
    function Harness() {
      const { updateSettings } = useAppStore();
      setOver18 = (v: boolean) => updateSettings({ over18Confirmed: v });
      return (
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard="Stock"
          onSelectBoard={vi.fn()}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      );
    }

    const signals: AbortSignal[] = [];
    mocks.fetchBoardPage.mockImplementation(async ({ board, over18, signal }) => {
      if (signal) signals.push(signal);
      if (!over18) {
        return {
          board,
          page: null,
          prevPage: null,
          nextPage: null,
          query: null,
          articles: [],
          pinnedArticles: [],
          requiresOver18: true,
        };
      }
      return {
        board,
        page: 1,
        prevPage: null,
        nextPage: null,
        query: null,
        articles: [
          {
            id: 'M.1.A.001',
            board,
            title: '[心得] 確認後才可見標題',
            category: '心得',
            cleanTitle: '確認後才可見標題',
            isReply: false,
            author: 'u1',
            date: '12/27',
            pushRaw: '5',
            pushScore: 5,
            url: `https://www.ptt.cc/bbs/${board}/M.1.A.001.html`,
            aid: '#1abc',
            isPinned: false,
            isDeleted: false,
          },
        ],
        pinnedArticles: [],
      };
    });

    const view = mount(
      <AppStoreProvider>
        <Harness />
      </AppStoreProvider>,
    );

    const input = view.container.querySelector<HTMLInputElement>('input[type="text"], input[type="search"], input')!;
    act(() => {
      setInputValue(input, 'UnlistedNsfw');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(1);
    expect(mocks.fetchBoardPage.mock.calls[0][0]).toMatchObject({
      board: 'UnlistedNsfw',
      over18: false,
      signal: expect.any(AbortSignal),
    });
    expect(view.container.textContent).toContain('18+ 分級看板');
    expect(view.container.textContent).not.toContain('確認後才可見標題');

    // Enabling over18Confirmed re-probes instead of serving the cached over18=false entry
    act(() => {
      setOver18?.(true);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(2);
    expect(mocks.fetchBoardPage.mock.calls[1][0].over18).toBe(true);
    expect(view.container.textContent).toContain('確認後才可見標題');

    // Start a pending probe, then change input -> previous AbortSignal is aborted
    mocks.fetchBoardPage.mockImplementationOnce(({ signal }) => {
      if (signal) signals.push(signal);
      return new Promise(() => {});
    });
    act(() => {
      setInputValue(input, 'SlowBoardA');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    const slowSignal = signals[signals.length - 1];
    expect(slowSignal.aborted).toBe(false);

    act(() => {
      setInputValue(input, 'SlowBoardB');
    });
    expect(slowSignal.aborted).toBe(true);

    // Unmount aborts any new pending probe
    mocks.fetchBoardPage.mockImplementationOnce(({ signal }) => {
      if (signal) signals.push(signal);
      return new Promise(() => {});
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    const unmountSignal = signals[signals.length - 1];
    expect(unmountSignal.aborted).toBe(false);
    view.unmount();
    expect(unmountSignal.aborted).toBe(true);
  });

  it('does not navigate to a nonexistent board on Enter when filtering bookmarks or history tabs', () => {
    const onSelectBoard = vi.fn();
    for (const activeTab of ['bookmarks', 'history'] as const) {
      const view = mount(
        <AppStoreProvider>
          <BoardsPanel
            hotBoards={[]}
            loadingHot={false}
            hotError={null}
            selectedBoard="Stock"
            activeTab={activeTab}
            onSelectBoard={onSelectBoard}
            onSelectBookmark={vi.fn()}
            onRefreshHot={vi.fn()}
          />
        </AppStoreProvider>,
      );
      const input = view.container.querySelector<HTMLInputElement>('input')!;
      act(() => {
        setInputValue(input, 'ReactBoardName');
      });
      act(() => {
        input.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(onSelectBoard).not.toHaveBeenCalled();
      view.unmount();
    }
  });

  it('clears actionSheetBoard when background sync removes the target favorite while other favorites remain', () => {
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ favorites: ['Stock', 'C_Chat', 'NBA'] }),
    );
    let removeBoard: ((b: string) => void) | null = null;
    function Harness() {
      const { toggleFavorite } = useAppStore();
      removeBoard = toggleFavorite;
      return (
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard="Stock"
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

    const stockBtn = Array.from(view.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Stock'),
    )!;
    act(() => {
      stockBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    expect(view.container.querySelector('[role="dialog"][aria-label="看板快捷選單"]')).not.toBeNull();

    // Remove Stock while C_Chat & NBA remain
    act(() => {
      removeBoard?.('Stock');
    });
    expect(view.container.querySelector('[role="dialog"][aria-label="看板快捷選單"]')).toBeNull();
    // Back handler must no longer be held by the removed actionSheetBoard
    expect(dispatchBackButton()).toBe(false);

    view.unmount();
  });

  it('shows persistent selected-board highlight only in 2-pane mode while keeping press feedback in single-pane', () => {
    window.localStorage.setItem(
      'minptt_state_v1',
      JSON.stringify({ favorites: ['MobileComm', 'Stock'] }),
    );
    const hotBoards = [
      { name: 'MobileComm', className: '資訊', title: '通訊板', nuser: 170, nuserRaw: '170' },
      { name: 'Stock', className: '學術', title: '股票板', nuser: 2802, nuserRaw: '2802' },
    ];

    const singleView = mount(
      <AppStoreProvider>
        <BoardsPanel
          hotBoards={hotBoards}
          loadingHot={false}
          hotError={null}
          selectedBoard="MobileComm"
          isTwoPane={false}
          onSelectBoard={vi.fn()}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      </AppStoreProvider>,
    );
    const singleFavRow = singleView.container.querySelector<HTMLElement>(
      '[data-favorite-board="MobileComm"]',
    )!;
    expect(singleFavRow.className.split(/\s+/)).not.toContain('bg-[var(--bg-active)]');
    expect(singleFavRow.className.split(/\s+/)).toContain('active:bg-[var(--bg-active)]');
    expect(singleFavRow.innerHTML).not.toContain('text-[var(--accent-strong)]');

    // Hot tab also omits persistent active highlight in single-pane mode
    const hotTab = Array.from(singleView.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('熱門'),
    )!;
    act(() => hotTab.click());
    const singleHotRow = singleView.container.querySelector<HTMLElement>(
      '[data-hot-board="MobileComm"]',
    )!;
    expect(singleHotRow.className.split(/\s+/)).not.toContain('bg-[var(--bg-active)]');
    expect(singleHotRow.className.split(/\s+/)).toContain('active:bg-[var(--bg-active)]');
    expect(singleHotRow.innerHTML).not.toContain('text-[var(--accent-strong)]');
    singleView.unmount();

    // 2-pane mode keeps persistent selected-board highlight
    const twoPaneView = mount(
      <AppStoreProvider>
        <BoardsPanel
          hotBoards={hotBoards}
          loadingHot={false}
          hotError={null}
          selectedBoard="MobileComm"
          isTwoPane={true}
          onSelectBoard={vi.fn()}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      </AppStoreProvider>,
    );
    const twoPaneFavRow = twoPaneView.container.querySelector<HTMLElement>(
      '[data-favorite-board="MobileComm"]',
    )!;
    expect(twoPaneFavRow.className.split(/\s+/)).toContain('bg-[var(--bg-active)]');
    expect(twoPaneFavRow.innerHTML).toContain('text-[var(--accent-strong)]');
    twoPaneView.unmount();
  });

  it('shows, selects, removes, and blurs directory search history in BoardsPanel (#94)', () => {
    clearAllSearchHistory();
    recordDirectorySearch('Stock', 1000);
    recordDirectorySearch('NBA', 2000);
    const onSelectBoard = vi.fn();
    const view = mount(
      <AppStoreProvider>
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard="Stock"
          onSelectBoard={onSelectBoard}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      </AppStoreProvider>,
    );

    const input = view.container.querySelector<HTMLInputElement>('form input[type="text"]')!;
    expect(view.container.querySelector('[data-testid="boards-search-history"]')).toBeNull();

    act(() => {
      input.focus();
      input.dispatchEvent(new FocusEvent('focus', { bubbles: false }));
    });
    const chips = () =>
      Array.from(
        view.container.querySelectorAll<HTMLButtonElement>('[data-testid="boards-search-history-chip"]'),
      ).map((b) => b.textContent?.trim());
    expect(chips()).toEqual(['NBA', 'Stock']);

    // Focus moving onto a chip inside the form keeps the strip mounted (keyboard Tab).
    const firstChip = view.container.querySelector<HTMLButtonElement>(
      '[data-testid="boards-search-history-chip"]',
    )!;
    act(() => {
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: firstChip }));
    });
    expect(view.container.querySelector('[data-testid="boards-search-history"]')).not.toBeNull();

    // Remove first item, then click remaining chip to fill input.
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="boards-search-history-remove"]')!
        .click();
    });
    expect(chips()).toEqual(['Stock']);
    act(() => {
      view.container
        .querySelector<HTMLButtonElement>('[data-testid="boards-search-history-chip"]')!
        .click();
    });
    expect(input.value).toBe('Stock');
    expect(view.container.querySelector('[data-testid="boards-search-history"]')).toBeNull();

    // Clear input and blur outside the form -> strip hides.
    act(() => setInputValue(input, ''));
    expect(view.container.querySelector('[data-testid="boards-search-history"]')).not.toBeNull();
    act(() => {
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
    });
    expect(view.container.querySelector('[data-testid="boards-search-history"]')).toBeNull();

    view.unmount();
    clearAllSearchHistory();
  });
});

// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardInfo } from '../../../shared/types';
import { clearAllBackHandlers, dispatchBackButton } from '../../lib/backButton';
import { DEFAULT_LONG_PRESS_DELAY_MS } from '../../hooks/useLongPress';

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

import { AppStoreProvider } from '../../store/useAppStore';
import { BoardsPanel, type BoardTab } from './BoardsPanel';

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

function createTouchEvent(type: string, x: number, y: number, target: EventTarget): TouchEvent {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as TouchEvent;
  const point = { clientX: x, clientY: y, identifier: 1, target };
  Object.defineProperty(ev, 'touches', { value: type === 'touchend' || type === 'touchcancel' ? [] : [point] });
  Object.defineProperty(ev, 'changedTouches', { value: [point] });
  return ev;
}

const HOT_BOARDS: BoardInfo[] = [
  { name: 'NBA', title: '◎[NBA] 籃球板', className: '籃球', nuser: 4500, nuserRaw: '4500' },
  { name: 'C_Chat', title: '◎[希洽] 動漫板', className: '閒談', nuser: 5200, nuserRaw: '5200' },
];

function seedSavedState() {
  const now = Date.now();
  window.localStorage.setItem(
    'minptt_state_v1',
    JSON.stringify({
      favorites: ['NBA', 'C_Chat'],
      bookmarks: [
        { id: 'M.100.A.001', board: 'NBA', title: '[討論] 季後賽分析', author: 'hoops', date: 'Sun Dec 27 20:01:24 2026', savedAt: now },
        { id: 'M.100.A.002', board: 'C_Chat', title: '[閒聊] 新番推薦清單', author: 'anime', date: '12/29', savedAt: now - 1000 },
        { id: 'M.100.A.003', board: 'NBA', title: '[情報] 傷兵名單更新', author: 'news', date: '12/28', savedAt: now - 2000 },
      ],
      history: [
        { id: 'M.200.A.001', board: 'Gossiping', title: '[問卦] 宵夜吃什麼', author: 'food', date: '12/30', visitedAt: now - 60_000 },
        { id: 'M.200.A.002', board: 'Stock', title: '[新聞] 盤後籌碼統計', author: 'bull', date: '12/30', visitedAt: now - 120_000 },
        { id: 'M.200.A.003', board: 'Gossiping', title: '[問卦] 台北下雨了', author: 'rain', date: '12/29', visitedAt: now - 180_000 },
      ],
    }),
  );
}

function mountPanel(initialTab: BoardTab) {
  const onSelectBoard = vi.fn<(board: string) => void>();
  const onSelectBookmark = vi.fn<(board: string, id: string) => void>();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);

  function Harness({ isVisible = true }: { isVisible?: boolean }) {
    const [tab, setTab] = useState<BoardTab>(initialTab);
    return (
      <AppStoreProvider>
        <BoardsPanel
          hotBoards={HOT_BOARDS}
          loadingHot={false}
          hotError={null}
          selectedBoard="NBA"
          activeTab={tab}
          onTabChange={setTab}
          isVisible={isVisible}
          isTwoPane={false}
          onSelectBoard={onSelectBoard}
          onSelectBookmark={onSelectBookmark}
          onRefreshHot={vi.fn()}
        />
      </AppStoreProvider>
    );
  }

  act(() => {
    root.render(<Harness />);
  });

  return {
    container,
    onSelectBoard,
    onSelectBookmark,
    setVisible(isVisible: boolean) {
      act(() => {
        root.render(<Harness isVisible={isVisible} />);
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

describe('BoardsPanel saved articles (bookmarks & history) interactions', () => {
  beforeEach(() => {
    clearAllBackHandlers();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
    seedSavedState();
  });

  afterEach(() => {
    vi.useRealTimers();
    clearAllBackHandlers();
    vi.restoreAllMocks();
  });

  it('renders clean full-width rows with zero inline delete buttons and opens on normal click', () => {
    const view = mountPanel('bookmarks');
    try {
      const rows = view.container.querySelectorAll('[data-bookmark-item]');
      expect(rows.length).toBe(3);
      for (const row of rows) {
        expect(row.querySelectorAll('button').length).toBe(1);
        expect(row.querySelector('[aria-label*="移除"]')).toBeNull();
        expect(row.className).toContain('px-2');
      }
      // Raw PTT ctime string on saved bookmark renders date-only (no weekday or clock time)
      expect(rows[0].textContent).toContain('2026/12/27');
      expect(rows[0].textContent).not.toContain('Sun Dec');
      expect(rows[0].textContent).not.toContain('20:01');

      act(() => {
        (rows[1].querySelector('button') as HTMLButtonElement).click();
      });
      expect(view.onSelectBookmark).toHaveBeenCalledWith('C_Chat', 'M.100.A.002');

      // Switch to history and confirm the same clean row contract
      act(() => {
        (view.container.querySelector('[data-testid="boards-tab-history"]') as HTMLButtonElement).click();
      });
      const historyRows = view.container.querySelectorAll('[data-history-item]');
      expect(historyRows.length).toBe(3);
      for (const row of historyRows) {
        expect(row.querySelectorAll('button').length).toBe(1);
        expect(row.querySelector('[aria-label*="移除"]')).toBeNull();
      }
    } finally {
      view.unmount();
    }
  });

  it('opens action sheet on touch long-press with ghost-click suppression and supports open board & single remove', () => {
    vi.useFakeTimers();
    const view = mountPanel('bookmarks');
    try {
      const row = view.container.querySelector('[data-bookmark-item="C_Chat:M.100.A.002"]') as HTMLElement;
      expect(row).not.toBeNull();

      act(() => {
        row.dispatchEvent(createTouchEvent('touchstart', 120, 200, row));
        vi.advanceTimersByTime(DEFAULT_LONG_PRESS_DELAY_MS + 10);
      });
      expect(view.container.querySelector('[data-testid="saved-article-action-sheet"]')).not.toBeNull();

      // Release touch and fire trailing ghost click -> must NOT open the article
      act(() => {
        row.dispatchEvent(createTouchEvent('touchend', 120, 200, row));
        row.click();
      });
      expect(view.onSelectBookmark).not.toHaveBeenCalled();

      // Open board from action sheet (after deliberate next touchstart disarms ghost guard)
      const openBoardBtn = view.container.querySelector(
        '[data-testid="saved-article-action-open-board"]',
      ) as HTMLButtonElement;
      expect(openBoardBtn.textContent).toContain('前往 C_Chat 看板');
      act(() => {
        window.dispatchEvent(new Event('touchstart', { bubbles: true }));
        openBoardBtn.click();
      });
      expect(view.onSelectBoard).toHaveBeenCalledWith('C_Chat');
      expect(view.container.querySelector('[data-testid="saved-article-action-sheet"]')).toBeNull();

      // Advance past trailing ghost-click/contextmenu suppression window before desktop right-click
      act(() => {
        vi.advanceTimersByTime(DEFAULT_LONG_PRESS_DELAY_MS + 100);
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      const removeBtn = view.container.querySelector(
        '[data-testid="saved-article-action-remove"]',
      ) as HTMLButtonElement;
      expect(removeBtn.textContent).toContain('移除收藏');
      act(() => {
        removeBtn.click();
      });
      expect(view.container.querySelector('[data-bookmark-item="C_Chat:M.100.A.002"]')).toBeNull();
      expect(view.container.querySelectorAll('[data-bookmark-item]').length).toBe(2);
    } finally {
      view.unmount();
    }
  });

  it('enters multi-select from action sheet pre-selected, respects active filter on select-all, and batch-deletes with inline confirmation', () => {
    const view = mountPanel('bookmarks');
    try {
      const chatRow = view.container.querySelector('[data-bookmark-item="C_Chat:M.100.A.002"]') as HTMLElement;
      act(() => {
        chatRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      act(() => {
        (view.container.querySelector('[data-testid="saved-article-action-multi-select"]') as HTMLButtonElement).click();
      });

      expect(view.container.querySelector('[data-testid="saved-article-action-sheet"]')).toBeNull();
      const barEl = view.container.querySelector<HTMLElement>(
        '[data-testid="saved-article-multiselect-bar"]',
      )!;
      expect(barEl).not.toBeNull();
      expect(barEl.className).toContain('absolute');
      expect(barEl.className).toContain('minptt-dock-up');
      expect(barEl.className).not.toContain('shrink-0');
      expect(chatRow.firstElementChild?.className).not.toContain('transition-[width');
      expect(chatRow.getAttribute('data-selected')).toBe('true');
      expect(view.container.querySelector('[data-testid="saved-article-enter-select"]')).toBeNull();

      // Filter down to NBA (2 rows) while C_Chat stays selected in the background
      const input = view.container.querySelector('input[type="text"]') as HTMLInputElement;
      act(() => {
        setNativeInputValue(input, 'NBA');
      });
      const selectAllBtn = view.container.querySelector(
        '[data-testid="saved-article-select-all"]',
      ) as HTMLButtonElement;
      expect(selectAllBtn.textContent?.trim()).toBe('全選');

      // Select all visible NBA rows -> total selected = 3 (1 hidden C_Chat + 2 visible NBA)
      act(() => selectAllBtn.click());
      expect(selectAllBtn.textContent?.trim()).toBe('取消全選');
      const deleteBtn = view.container.querySelector(
        '[data-testid="saved-article-batch-delete"]',
      ) as HTMLButtonElement;
      expect(deleteBtn.textContent).toContain('移除 (3)');

      // Uncheck one visible row -> total selected = 2 (C_Chat + NBA:M.100.A.003)
      const nba1 = view.container.querySelector('[data-bookmark-item="NBA:M.100.A.001"]') as HTMLElement;
      act(() => nba1.click());
      expect(nba1.getAttribute('data-selected')).toBeNull();
      expect(deleteBtn.textContent).toContain('移除 (2)');
      expect(view.onSelectBookmark).not.toHaveBeenCalled();

      // Enter inline confirm state, then verify changing selection resets confirm state
      act(() => deleteBtn.click());
      expect(view.container.querySelector('[data-testid="saved-article-batch-delete-confirm"]')).not.toBeNull();
      act(() => nba1.click());
      expect(view.container.querySelector('[data-testid="saved-article-batch-delete-confirm"]')).toBeNull();

      // Confirm deletion of all 3 bookmarks -> exits multi-select and shows empty state
      act(() => {
        (view.container.querySelector('[data-testid="saved-article-batch-delete"]') as HTMLButtonElement).click();
      });
      act(() => {
        (view.container.querySelector('[data-testid="saved-article-batch-delete-confirm"]') as HTMLButtonElement).click();
      });
      expect(view.container.querySelector('[data-testid="saved-article-multiselect-bar"]')).toBeNull();
      expect(view.container.querySelectorAll('[data-bookmark-item]').length).toBe(0);
    } finally {
      view.unmount();
    }
  });

  it('supports single/batch removal in history and LIFO back / Escape / tab-switch / hide dismissal', () => {
    const view = mountPanel('history');
    try {
      // Single remove via right-click action sheet
      const firstRow = view.container.querySelector('[data-history-item="Gossiping:M.200.A.001"]') as HTMLElement;
      act(() => {
        firstRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      // Android back dismisses action sheet first
      act(() => {
        expect(dispatchBackButton()).toBe(true);
      });
      expect(view.container.querySelector('[data-testid="saved-article-action-sheet"]')).toBeNull();

      act(() => {
        firstRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      const removeBtn = view.container.querySelector(
        '[data-testid="saved-article-action-remove"]',
      ) as HTMLButtonElement;
      expect(removeBtn.textContent).toContain('移除此筆紀錄');
      act(() => removeBtn.click());
      expect(view.container.querySelectorAll('[data-history-item]').length).toBe(2);

      // Enter multi-select via subheader 選取 button; 清除紀錄 hides while selecting
      act(() => {
        (view.container.querySelector('[data-testid="saved-article-enter-select"]') as HTMLButtonElement).click();
      });
      expect(view.container.textContent).not.toContain('清除紀錄');
      expect(
        (view.container.querySelector('[data-testid="saved-article-batch-delete"]') as HTMLButtonElement).disabled,
      ).toBe(true);

      // Select one item, open confirm, verify Escape cancels confirm first, second Escape exits multi-select
      const stockRow = view.container.querySelector('[data-history-item="Stock:M.200.A.002"]') as HTMLElement;
      act(() => stockRow.click());
      act(() => {
        (view.container.querySelector('[data-testid="saved-article-batch-delete"]') as HTMLButtonElement).click();
      });
      expect(view.container.querySelector('[data-testid="saved-article-batch-delete-confirm"]')).not.toBeNull();

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      expect(view.container.querySelector('[data-testid="saved-article-batch-delete-confirm"]')).toBeNull();
      expect(view.container.querySelector('[data-testid="saved-article-multiselect-bar"]')).not.toBeNull();

      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      expect(view.container.querySelector('[data-testid="saved-article-multiselect-bar"]')).toBeNull();

      // Re-enter multi-select and confirm batch removal of remaining 2 history items
      act(() => {
        (view.container.querySelector('[data-testid="saved-article-enter-select"]') as HTMLButtonElement).click();
      });
      // Switching tab exits multi-select cleanly
      act(() => {
        (view.container.querySelector('[data-testid="boards-tab-bookmarks"]') as HTMLButtonElement).click();
      });
      expect(view.container.querySelector('[data-testid="saved-article-multiselect-bar"]')).toBeNull();

      // Back to history, enter via 選取, check Android back dismisses confirm then exits
      act(() => {
        (view.container.querySelector('[data-testid="boards-tab-history"]') as HTMLButtonElement).click();
      });
      act(() => {
        (view.container.querySelector('[data-testid="saved-article-enter-select"]') as HTMLButtonElement).click();
      });
      act(() => {
        (view.container.querySelector('[data-testid="saved-article-select-all"]') as HTMLButtonElement).click();
      });
      act(() => {
        (view.container.querySelector('[data-testid="saved-article-batch-delete"]') as HTMLButtonElement).click();
      });
      act(() => {
        expect(dispatchBackButton()).toBe(true);
      });
      expect(view.container.querySelector('[data-testid="saved-article-batch-delete-confirm"]')).toBeNull();
      act(() => {
        expect(dispatchBackButton()).toBe(true);
      });
      expect(view.container.querySelector('[data-testid="saved-article-multiselect-bar"]')).toBeNull();

      // Re-enter and actually batch-delete one item
      act(() => {
        (view.container.querySelector('[data-testid="saved-article-enter-select"]') as HTMLButtonElement).click();
      });
      act(() => {
        (view.container.querySelector('[data-history-item="Stock:M.200.A.002"]') as HTMLElement).click();
      });
      act(() => {
        (view.container.querySelector('[data-testid="saved-article-batch-delete"]') as HTMLButtonElement).click();
      });
      act(() => {
        (view.container.querySelector('[data-testid="saved-article-batch-delete-confirm"]') as HTMLButtonElement).click();
      });
      expect(view.container.querySelectorAll('[data-history-item]').length).toBe(1);
      expect(view.container.querySelector('[data-history-item="Gossiping:M.200.A.003"]')).not.toBeNull();

      // Hiding panel exits multi-select cleanly
      act(() => {
        (view.container.querySelector('[data-testid="saved-article-enter-select"]') as HTMLButtonElement).click();
      });
      expect(view.container.querySelector('[data-testid="saved-article-multiselect-bar"]')).not.toBeNull();
      view.setVisible(false);
      view.setVisible(true);
      expect(view.container.querySelector('[data-testid="saved-article-multiselect-bar"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });
});

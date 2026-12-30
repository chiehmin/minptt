// @vitest-environment happy-dom
import React from 'react';
import { act } from 'react';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardClassResponse } from '../../../shared/types';
import { dispatchBackButton } from '../../lib/backButton';
import { AppStoreProvider, useAppStore } from '../../store/useAppStore';
import { BoardsPanel } from './BoardsPanel';

const mocks = vi.hoisted(() => ({
  nativePlatform: 'web' as 'ios' | 'android' | 'web',
  fetchBoardClass: vi.fn<
    (classId?: number, refresh?: boolean, signal?: AbortSignal) => Promise<BoardClassResponse>
  >(),
}));

vi.mock('../../native/pttNative', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../native/pttNative')>();
  return {
    ...actual,
    getNativePlatform: () => mocks.nativePlatform,
  };
});

vi.mock('../../api/pttApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/pttApi')>();
  return {
    ...actual,
    fetchBoardClass: (classId?: number, refresh?: boolean, signal?: AbortSignal) =>
      mocks.fetchBoardClass(classId, refresh, signal),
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

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('BoardsPanel full-site board category directory (/cls/1, #74)', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    mocks.fetchBoardClass.mockReset();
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
  });

  it('opens /cls/1 from the standalone 分類 tab, drills into nested categories, selects & favorites boards, and pops with Android back / breadcrumbs without refetching cached levels', async () => {
    const clsTree: Record<number, BoardClassResponse> = {
      1: {
        classId: 1,
        entries: [
          {
            kind: 'class',
            classId: 802,
            name: 'H_Group',
            className: '一一',
            title: '戰略高手     遊戲, 數位, 程設',
          },
          {
            kind: 'board',
            name: 'QuestCenter',
            nuser: 2,
            nuserRaw: '2',
            className: '推廣',
            title: '◎[推廣] 看板資訊公佈欄',
          },
        ],
      },
      802: {
        classId: 802,
        entries: [
          {
            kind: 'class',
            classId: 1186,
            name: 'CompScience',
            className: '程式',
            title: '程設 資科 資工',
          },
        ],
      },
      1186: {
        classId: 1186,
        entries: [
          {
            kind: 'board',
            name: 'CodeJob',
            nuser: 15,
            nuserRaw: '15',
            className: '工作',
            title: '◎Codejob板 新版規v1.2出爐',
          },
        ],
      },
    };

    mocks.fetchBoardClass.mockImplementation(async (classId = 1) => {
      const res = clsTree[classId];
      if (!res) throw new Error(`找不到分類目錄 (#${classId})`);
      return res;
    });

    const onSelectBoard = vi.fn();
    let storeApi: ReturnType<typeof useAppStore> | null = null;

    function Harness() {
      storeApi = useAppStore();
      return (
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard=""
          onSelectBoard={onSelectBoard}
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

    // Zero /cls requests while still on default Favorites tab
    expect(mocks.fetchBoardClass).not.toHaveBeenCalled();

    // Click standalone 分類 segmented tab -> loads /cls/1 directly (no duplicate shortcut or sub-switcher)
    expect(view.container.querySelector('[data-testid="boards-cls-shortcut"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="boards-hot-mode-cls"]')).toBeNull();
    const clsTabBtn = view.container.querySelector(
      '[data-testid="boards-tab-cls"]',
    ) as HTMLButtonElement;
    expect(clsTabBtn).not.toBeNull();
    act(() => {
      clsTabBtn.click();
    });
    await flushMicrotasks();

    expect(mocks.fetchBoardClass).toHaveBeenCalledTimes(1);
    expect(mocks.fetchBoardClass).toHaveBeenLastCalledWith(1, false, expect.any(AbortSignal));
    expect(view.container.querySelector('[data-testid="board-class-item-802"]')?.textContent).toContain(
      '戰略高手',
    );
    // Decorative '一一' tag is hidden
    expect(view.container.querySelector('[data-testid="board-class-item-802"]')?.textContent).not.toContain(
      '一一',
    );
    expect(view.container.querySelector('[data-cls-board="QuestCenter"]')).not.toBeNull();

    // Drill into H_Group (/cls/802) -> CompScience (/cls/1186)
    act(() => {
      (
        view.container.querySelector('[data-testid="board-class-item-802"]') as HTMLButtonElement
      ).click();
    });
    await flushMicrotasks();
    expect(mocks.fetchBoardClass).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector('[data-testid="board-class-crumb-1"]')?.textContent).toContain(
      '戰略高手',
    );

    act(() => {
      (
        view.container.querySelector('[data-testid="board-class-item-1186"]') as HTMLButtonElement
      ).click();
    });
    await flushMicrotasks();
    expect(mocks.fetchBoardClass).toHaveBeenCalledTimes(3);

    // Select leaf board CodeJob and toggle favorite ★
    const codeJobRow = view.container.querySelector('[data-cls-board="CodeJob"]') as HTMLElement;
    expect(codeJobRow).not.toBeNull();
    act(() => {
      (codeJobRow.querySelector('button') as HTMLButtonElement).click();
    });
    expect(onSelectBoard).toHaveBeenCalledWith('CodeJob');

    const favBtn = codeJobRow.querySelector(
      'button[aria-label="加入最愛 CodeJob"]',
    ) as HTMLButtonElement;
    expect(favBtn).not.toBeNull();
    act(() => {
      favBtn.click();
    });
    expect(storeApi!.isFavorite('CodeJob')).toBe(true);

    // Android hardware back pops one level (1186 -> 802) WITHOUT re-fetching cached 802
    let handled = false;
    act(() => {
      handled = dispatchBackButton();
    });
    expect(handled).toBe(true);
    expect(view.container.querySelector('[data-testid="board-class-item-1186"]')).not.toBeNull();
    expect(mocks.fetchBoardClass).toHaveBeenCalledTimes(3);

    // Re-tapping the active 分類 tab while nested pops back to root (/cls/1) without re-fetching
    act(() => {
      clsTabBtn.click();
    });
    expect(view.container.querySelector('[data-testid="board-class-item-802"]')).not.toBeNull();
    expect(mocks.fetchBoardClass).toHaveBeenCalledTimes(3);

    // Re-enter 802 (cached) and click root breadcrumb -> also returns to /cls/1 without re-fetching
    act(() => {
      (
        view.container.querySelector('[data-testid="board-class-item-802"]') as HTMLButtonElement
      ).click();
    });
    act(() => {
      (
        view.container.querySelector('[data-testid="board-class-crumb-0"]') as HTMLButtonElement
      ).click();
    });
    expect(view.container.querySelector('[data-testid="board-class-item-802"]')).not.toBeNull();
    expect(mocks.fetchBoardClass).toHaveBeenCalledTimes(3);

    // At root level, Android back is NOT consumed by category browser
    act(() => {
      handled = dispatchBackButton();
    });
    expect(handled).toBe(false);

    view.unmount();
  });

  it('shows error banner on failure and retries with refresh=true', async () => {
    mocks.fetchBoardClass
      .mockRejectedValueOnce(new Error('PTT 回傳錯誤狀態碼 (503)'))
      .mockResolvedValueOnce({
        classId: 1,
        entries: [
          {
            kind: 'class',
            classId: 2870,
            name: 'A_Group',
            className: '一一',
            title: '市民廣場     報告站長 PTT咬我',
          },
        ],
      });

    const view = mount(
      <AppStoreProvider>
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard=""
          activeTab="cls"
          onSelectBoard={vi.fn()}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      </AppStoreProvider>,
    );

    await flushMicrotasks();

    const errBanner = view.container.querySelector('[data-testid="board-class-error"]');
    expect(errBanner?.textContent).toContain('503');

    const retryBtn = errBanner?.querySelector('button') as HTMLButtonElement;
    act(() => {
      retryBtn.click();
    });
    await flushMicrotasks();

    expect(mocks.fetchBoardClass).toHaveBeenLastCalledWith(1, true, expect.any(AbortSignal));
    expect(view.container.querySelector('[data-testid="board-class-error"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="board-class-item-2870"]')).not.toBeNull();

    view.unmount();
  });

  it('aborts in-flight child fetch and clears loading without leaking errors when navigating back to a cached parent', async () => {
    let childSignal: AbortSignal | undefined;
    let rejectChild!: (err: Error) => void;
    mocks.fetchBoardClass.mockImplementation((classId = 1, _refresh, signal) => {
      if (classId === 1) {
        return Promise.resolve({
          classId: 1,
          entries: [
            {
              kind: 'class',
              classId: 802,
              name: 'H_Group',
              className: '一一',
              title: '戰略高手',
            },
          ],
        });
      }
      childSignal = signal;
      return new Promise((_resolve, reject) => {
        rejectChild = reject;
      });
    });

    const view = mount(
      <AppStoreProvider>
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard=""
          activeTab="cls"
          onSelectBoard={vi.fn()}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      </AppStoreProvider>,
    );
    await flushMicrotasks();

    // Enter uncached child 802 (stays in-flight)
    act(() => {
      (
        view.container.querySelector('[data-testid="board-class-item-802"]') as HTMLButtonElement
      ).click();
    });
    expect(childSignal).toBeDefined();
    expect(childSignal?.aborted).toBe(false);
    expect(view.container.querySelector('[data-testid="board-class-loading"]')).not.toBeNull();

    // Navigate back to cached root before child resolves
    act(() => {
      (
        view.container.querySelector('[data-testid="board-class-back"]') as HTMLButtonElement
      ).click();
    });
    expect(childSignal?.aborted).toBe(true);
    expect(view.container.querySelector('[data-testid="board-class-loading"]')).toBeNull();
    expect(view.container.querySelector('[data-testid="board-class-item-802"]')).not.toBeNull();

    // Late rejection from aborted child must not surface an error banner on root
    rejectChild(new Error('Network failure'));
    await flushMicrotasks();
    expect(view.container.querySelector('[data-testid="board-class-error"]')).toBeNull();

    view.unmount();
  });

  it('pops parent category on right-swipe inside subfolders and switches to 熱門 only at root (with iOS-only left-edge pop)', async () => {
    const dispatchSwipe = (el: HTMLElement, startX: number, endX: number, y = 200) => {
      const makeTouchEvent = (type: string, touches: Array<{ clientX: number; clientY: number }>) => {
        const ev = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(ev, 'touches', { value: touches, configurable: true });
        return ev;
      };
      act(() => {
        el.dispatchEvent(makeTouchEvent('touchstart', [{ clientX: startX, clientY: y }]));
        el.dispatchEvent(
          makeTouchEvent('touchmove', [{ clientX: Math.round((startX + endX) / 2), clientY: y }]),
        );
        el.dispatchEvent(makeTouchEvent('touchmove', [{ clientX: endX, clientY: y }]));
        el.dispatchEvent(makeTouchEvent('touchend', []));
      });
    };

    mocks.fetchBoardClass.mockImplementation(async (classId = 1) => {
      if (classId === 1) {
        return {
          classId: 1,
          entries: [
            { kind: 'class', classId: 802, name: 'H_Group', className: '一一', title: '戰略高手' },
          ],
        };
      }
      if (classId === 802) {
        return {
          classId: 802,
          entries: [
            { kind: 'class', classId: 900, name: 'Sub', className: '一一', title: '數位生活' },
          ],
        };
      }
      return {
        classId: 900,
        entries: [
          {
            kind: 'board',
            name: 'CodeJob',
            nuser: 12,
            nuserRaw: '12',
            className: '工作',
            title: '軟體外包',
          },
        ],
      };
    });

    mocks.nativePlatform = 'android';
    const onTabChange = vi.fn();
    const view = mount(
      <AppStoreProvider>
        <BoardsPanel
          hotBoards={[]}
          loadingHot={false}
          hotError={null}
          selectedBoard=""
          activeTab="cls"
          onTabChange={onTabChange}
          onSelectBoard={vi.fn()}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      </AppStoreProvider>,
    );

    try {
      await flushMicrotasks();
      act(() => {
        (
          view.container.querySelector('[data-testid="board-class-item-802"]') as HTMLButtonElement
        ).click();
      });
      await flushMicrotasks();
      act(() => {
        (
          view.container.querySelector('[data-testid="board-class-item-900"]') as HTMLButtonElement
        ).click();
      });
      await flushMicrotasks();
      expect(
        view.container.querySelector('[data-testid="board-class-crumb-2"]')?.textContent,
      ).toContain('數位生活');
      expect(view.container.textContent).toContain('CodeJob');

      const scroller = view.container.querySelector(
        '[data-testid="boards-list-scroll"]',
      ) as HTMLElement;

      // On Android, left-edge swipe (startX <= 28) is reserved for OS back gesture
      dispatchSwipe(scroller, 10, 140);
      expect(
        view.container.querySelector('[data-testid="board-class-crumb-2"]')?.textContent,
      ).toContain('數位生活');
      expect(view.container.textContent).toContain('CodeJob');
      expect(onTabChange).not.toHaveBeenCalled();

      // Normal right-swipe pops grandchild (900) -> child (802) without switching tab
      dispatchSwipe(scroller, 100, 220);
      expect(view.container.querySelector('[data-testid="board-class-item-900"]')).not.toBeNull();
      expect(onTabChange).not.toHaveBeenCalled();

      // Second right-swipe pops child (802) -> root (1) without switching tab
      dispatchSwipe(scroller, 100, 220);
      expect(view.container.querySelector('[data-testid="board-class-item-802"]')).not.toBeNull();
      expect(onTabChange).not.toHaveBeenCalled();

      // Third right-swipe at root switches to 熱門
      dispatchSwipe(scroller, 100, 220);
      expect(onTabChange).toHaveBeenCalledWith('hot');
      view.unmount();

      // On iOS native, left-edge swipe (startX <= 28) inside a subfolder also pops parent
      // and keeps the post-swipe click guard armed when returning to root (edgeExclusionPx 0 -> 28)
      mocks.nativePlatform = 'ios';
      const iosTabChange = vi.fn();
      const iosView = mount(
        <AppStoreProvider>
          <BoardsPanel
            hotBoards={[]}
            loadingHot={false}
            hotError={null}
            selectedBoard=""
            activeTab="cls"
            onTabChange={iosTabChange}
            onSelectBoard={vi.fn()}
            onSelectBookmark={vi.fn()}
            onRefreshHot={vi.fn()}
          />
        </AppStoreProvider>,
      );
      try {
        await flushMicrotasks();
        act(() => {
          (
            iosView.container.querySelector(
              '[data-testid="board-class-item-802"]',
            ) as HTMLButtonElement
          ).click();
        });
        await flushMicrotasks();
        const iosScroller = iosView.container.querySelector(
          '[data-testid="boards-list-scroll"]',
        ) as HTMLElement;
        dispatchSwipe(iosScroller, 10, 140);
        const rootItem = iosView.container.querySelector(
          '[data-testid="board-class-item-802"]',
        ) as HTMLButtonElement;
        expect(rootItem).not.toBeNull();
        expect(iosTabChange).not.toHaveBeenCalled();
        // Immediate synthetic click right after release must be swallowed by the click guard
        act(() => {
          rootItem.click();
        });
        expect(iosView.container.querySelector('[data-testid="board-class-item-802"]')).not.toBeNull();
        // At root on iOS, left-edge exclusion (28px) is restored
        dispatchSwipe(iosScroller, 10, 140);
        expect(iosTabChange).not.toHaveBeenCalled();
      } finally {
        iosView.unmount();
      }
    } finally {
      mocks.nativePlatform = 'web';
      if (activeRoot) view.unmount();
    }
  });
});

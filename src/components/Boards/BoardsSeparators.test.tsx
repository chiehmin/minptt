// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardInfo, FavoriteTreeNode } from '../../../shared/types';

const mocks = vi.hoisted(() => ({
  bbsSnapshot: {
    status: 'logged_in' as const,
    statusText: '已登入 PTT（demo）',
    username: 'demo' as string | null,
    effectiveUsername: 'demo' as string | null,
    accountState: 'connected' as 'connected' | 'reconnecting' | 'offline_ready' | 'logged_out',
    savedAccounts: ['demo'] as string[],
    isAuthenticated: true,
    hasSavedCredentials: true,
    lastError: null as string | null,
  },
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
    fetchBoardPage: vi.fn(async () => {
      throw new Error('network disabled in unit test');
    }),
  };
});

import { AppStoreProvider, type FavoriteSyncDelegate } from '../../store/useAppStore';
import { BoardsPanel } from './BoardsPanel';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const STORAGE_KEY = 'minptt_state_v1';

const HOT_BOARDS: BoardInfo[] = [
  { name: 'Android', nuser: 420, nuserRaw: '420', className: '系統', title: 'Android 討論板' },
  { name: 'Mobile-game', nuser: 260, nuserRaw: '260', className: '手遊', title: '手機遊戲' },
  { name: 'Windows', nuser: 310, nuserRaw: '310', className: '系統', title: 'Windows 11' },
];

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    key: (i) => Array.from(map.keys())[i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, String(v)),
  };
}

function mountPanel(tree: FavoriteTreeNode[], delegate?: FavoriteSyncDelegate) {
  const storage = createMemoryStorage();
  storage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      pttFavorites: ['Android', 'Mobile-game', 'Windows'],
      pttFavoritesOwner: 'demo',
      pttFavoriteTree: tree,
    }),
  );
  vi.stubGlobal('localStorage', storage);
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => {
    root.render(
      <AppStoreProvider favoriteSync={delegate}>
        <BoardsPanel
          hotBoards={HOT_BOARDS}
          loadingHot={false}
          hotError={null}
          selectedBoard="Android"
          onSelectBoard={vi.fn()}
          onSelectBookmark={vi.fn()}
          onRefreshHot={vi.fn()}
        />
      </AppStoreProvider>,
    );
  });
  return {
    container,
    unmount() {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe('BoardsPanel favorite separators', () => {
  beforeEach(() => {
    mocks.bbsSnapshot = {
      status: 'logged_in',
      statusText: '已登入 PTT（demo）',
      username: 'demo',
      effectiveUsername: 'demo',
      accountState: 'connected',
      savedAccounts: ['demo'],
      isAuthenticated: true,
      hasSavedCredentials: true,
      lastError: null,
    };
  });

  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders top-level and nested separators and supports add/remove with optimistic update and rollback', async () => {
    const initialTree: FavoriteTreeNode[] = [
      { kind: 'board', board: 'Android', pttIndex: 1 },
      { kind: 'board', board: 'Mobile-game', pttIndex: 2 },
      { kind: 'separator', pttIndex: 3 },
      { kind: 'board', board: 'Windows', pttIndex: 4 },
      {
        kind: 'folder',
        title: '遊戲',
        pttIndex: 5,
        items: [{ kind: 'board', board: 'KOF', pttIndex: 1 }, { kind: 'separator', pttIndex: 2 }],
      },
    ];

    const addFavoriteSeparator = vi.fn<NonNullable<FavoriteSyncDelegate['addFavoriteSeparator']>>();
    const removeFavoriteSeparator = vi.fn<
      NonNullable<FavoriteSyncDelegate['removeFavoriteSeparator']>
    >();
    const onError = vi.fn();

    let resolveAdd!: (val: { boards: string[]; tree: FavoriteTreeNode[] }) => void;
    addFavoriteSeparator.mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolveAdd = res;
        }),
    );

    const view = mountPanel(initialTree, {
      getSignedInUser: () => 'demo',
      isConnected: () => true,
      addFavoriteSeparator,
      removeFavoriteSeparator,
      onError,
    });

    try {
      // Top-level separator renders in exact order even without expanding folders
      const sep0 = view.container.querySelector('[data-testid="fav-separator-0"]')!;
      expect(sep0).toBeTruthy();
      expect(sep0.getAttribute('role')).toBe('separator');
      expect(sep0.textContent).toContain('分隔線');

      // Expand folder -> nested separator renders as read-only dot divider (no remove button)
      act(() => {
        view.container.querySelector<HTMLButtonElement>('[data-testid="fav-folder-4"]')!.click();
      });
      const nestedSep = view.container.querySelector('[data-favorite-separator][data-favorite-nested]');
      expect(nestedSep).toBeTruthy();
      expect(nestedSep?.querySelector('button')).toBeNull();
      // Folder board count counts only boards (1), not the separator
      expect(view.container.querySelector('[data-testid="fav-folder-4"]')?.textContent).toContain('1 板');

      // Right-click Android -> click 在下方 -> optimistic separator inserted + delegate called
      act(() => {
        view.container
          .querySelector<HTMLElement>('[data-favorite-board="Android"]')!
          .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      act(() => {
        view.container
          .querySelector<HTMLButtonElement>('[data-testid="fav-action-add-sep-after"]')!
          .click();
      });
      expect(addFavoriteSeparator).toHaveBeenCalledWith('Android', 'after');
      expect(
        view.container.querySelectorAll('[data-favorite-separator]:not([data-favorite-nested])'),
      ).toHaveLength(2);

      await act(async () => {
        resolveAdd({
          boards: ['Android', 'Mobile-game', 'Windows', 'KOF'],
          tree: [
            { kind: 'board', board: 'Android', pttIndex: 1 },
            { kind: 'separator', pttIndex: 2 },
            { kind: 'board', board: 'Mobile-game', pttIndex: 3 },
            { kind: 'separator', pttIndex: 4 },
            { kind: 'board', board: 'Windows', pttIndex: 5 },
          ],
        });
        await Promise.resolve();
      });

      // Right-click first separator -> remove -> fails -> rolls back to 2 separators and reports error
      removeFavoriteSeparator.mockRejectedValueOnce(new Error('刪除失敗'));
      act(() => {
        view.container
          .querySelector<HTMLElement>('[data-testid="fav-separator-0"]')!
          .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      await act(async () => {
        view.container
          .querySelector<HTMLButtonElement>('[data-testid="fav-separator-sheet-remove"]')!
          .click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(removeFavoriteSeparator).toHaveBeenCalledWith(0, {
        prevBoard: 'Android',
        nextBoard: 'Mobile-game',
      });
      expect(onError).toHaveBeenCalledWith('刪除失敗', '', 'remove');
      expect(
        view.container.querySelectorAll('[data-favorite-separator]:not([data-favorite-nested])'),
      ).toHaveLength(2);
      // Sync status banner must NOT overwrite the error state with saved/idle
      expect(view.container.textContent).toContain('刪除失敗');

      // Enter batch reorder mode -> separators stay visible with inline remove button & bottom add button
      act(() => {
        view.container
          .querySelector<HTMLElement>('[data-favorite-board="Android"]')!
          .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
      act(() => {
        Array.from(view.container.querySelectorAll('button'))
          .find((b) => b.textContent?.includes('批次拖曳排序'))!
          .click();
      });
      expect(view.container.querySelector('[data-testid="fav-separator-remove-0"]')).toBeTruthy();
      expect(view.container.querySelector('[data-testid="fav-batch-add-separator"]')).toBeTruthy();
    } finally {
      view.unmount();
    }
  });
});

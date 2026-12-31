// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  isNative: false,
  platform: 'web',
  setStyle: vi.fn<(opts: { style: string }) => Promise<void>>(async () => {}),
  bbsSnapshot: {
    status: 'disconnected' as 'disconnected' | 'logged_in',
    isAuthenticated: false,
    isBusy: false,
    username: null as string | null,
    savedUsername: null as string | null,
    effectiveUsername: null as string | null,
    isReconnecting: false,
    accountState: 'logged_out' as 'logged_out' | 'reconnecting' | 'offline_ready' | 'connected',
    statusMessage: '尚未連線至 PTT',
    lastError: null as string | null,
    hasSavedCredentials: false,
    version: 0,
  },
}));

vi.mock('../hooks/useBbsSession', () => ({
  useBbsSession: () => mockState.bbsSnapshot,
  useBbsSessionSelector: (selector: (snap: unknown) => unknown) => selector(mockState.bbsSnapshot),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => mockState.isNative,
    getPlatform: () => mockState.platform,
  },
  registerPlugin: vi.fn(() => ({})),
  SystemBarsStyle: {
    Dark: 'DARK',
    Light: 'LIGHT',
    Default: 'DEFAULT',
  },
  SystemBars: {
    setStyle: (opts: { style: string }) => mockState.setStyle(opts),
  },
}));

import {
  AppStoreProvider,
  clampFontScale,
  DEFAULT_FAVORITES,
  DEFAULT_FONT_SCALE,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_STEP,
  legacyFontSizeToScale,
  readLastVisitedBoard,
  scaleToLegacyFontSize,
  useAppStore,
  useFavoriteSyncState,
  writeLastVisitedBoard,
  type FavoriteSyncDelegate,
  type FavoriteSyncState,
} from './useAppStore';
import {
  BoardsPanel,
  FAV_LONG_PRESS_DELAY_MS,
  type BoardTab,
} from '../components/Boards/BoardsPanel';
import { clearAllBackHandlers, dispatchBackButton } from '../lib/backButton';
import type { FavoriteTreeNode } from '../../shared/types';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const STORAGE_KEY = 'minptt_state_v1';

type StoreApi = ReturnType<typeof useAppStore>;

function mountStore(favoriteSync?: FavoriteSyncDelegate | null) {
  let latest!: StoreApi;
  let latestSync!: FavoriteSyncState;
  let renderCount = 0;
  let syncRenderCount = 0;

  function Probe() {
    latest = useAppStore();
    renderCount++;
    return null;
  }

  function SyncProbe() {
    latestSync = useFavoriteSyncState();
    syncRenderCount++;
    return null;
  }

  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);

  act(() => {
    root.render(
      <AppStoreProvider favoriteSync={favoriteSync}>
        <Probe />
        <SyncProbe />
      </AppStoreProvider>,
    );
  });

  return {
    get store() {
      return latest;
    },
    get favoriteSyncState() {
      return latestSync;
    },
    get renders() {
      return renderCount;
    },
    get syncRenders() {
      return syncRenderCount;
    },
    unmount() {
      act(() => {
        root.unmount();
      });
      container.remove();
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

describe('useAppStore', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
    mockState.isNative = false;
    mockState.platform = 'web';
    mockState.setStyle.mockClear();
    mockState.bbsSnapshot = {
      status: 'disconnected',
      isAuthenticated: false,
      isBusy: false,
      username: null,
      savedUsername: null,
      effectiveUsername: null,
      isReconnecting: false,
      accountState: 'logged_out',
      statusMessage: '尚未連線至 PTT',
      lastError: null,
      hasSavedCredentials: false,
      version: 0,
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes legacy mixed-case readIds and lastReadFloors keys on load', () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        readIds: {
          'Gossiping:M.100.A.1': 1000,
          'gossiping:M.100.A.1': 2500,
          'Stock:M.200.A.2': 1500,
        },
        lastReadFloors: {
          'C_Chat:M.300.A.3': 42,
        },
      }),
    );

    const mounted = mountStore();
    try {
      expect(mounted.store.readIds['gossiping:M.100.A.1']).toBe(2500);
      expect(mounted.store.readIds['Gossiping:M.100.A.1']).toBeUndefined();
      expect(mounted.store.isRead('GOSSIPING', 'M.100.A.1')).toBe(true);
      expect(mounted.store.isRead('stock', 'M.200.A.2')).toBe(true);
      expect(mounted.store.getLastReadFloor('c_chat', 'M.300.A.3')).toBe(42);
    } finally {
      mounted.unmount();
    }
  });

  it('recovers cleanly from corrupted or malformed localStorage data', () => {
    window.localStorage.setItem(STORAGE_KEY, '{corrupted json!!!');
    const mounted1 = mountStore();
    try {
      expect(mounted1.store.favorites.length).toBeGreaterThan(0);
      expect(mounted1.store.settings.theme).toBe('dark');
      expect(mounted1.store.blockedAuthors).toEqual([]);
    } finally {
      mounted1.unmount();
    }

    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        favorites: 'not-an-array',
        readIds: null,
        blockedAuthors: ['Alice', 'alice', 42, '   '],
        blockedKeywords: ['Spam', 'SPAM'],
      }),
    );
    const mounted2 = mountStore();
    try {
      expect(Array.isArray(mounted2.store.favorites)).toBe(true);
      expect(mounted2.store.blockedAuthors).toEqual(['Alice']);
      expect(mounted2.store.blockedKeywords).toEqual(['Spam']);
    } finally {
      mounted2.unmount();
    }
  });

  it('deduplicates blocked authors and keywords case-insensitively', () => {
    const mounted = mountStore();
    try {
      act(() => {
        mounted.store.addBlockedAuthor('Alice');
        mounted.store.addBlockedAuthor('alice');
        mounted.store.addBlockedAuthor('  ALICE  ');
        mounted.store.addBlockedKeyword('ClickBait');
        mounted.store.addBlockedKeyword('clickbait');
        mounted.store.addBlockedKeyword('CLICKBAIT');
      });

      expect(mounted.store.blockedAuthors).toEqual(['Alice']);
      expect(mounted.store.blockedKeywords).toEqual(['ClickBait']);
      expect(mounted.store.isBlockedAuthor('ALICE')).toBe(true);

      act(() => {
        mounted.store.removeBlockedKeyword('CLICKBAIT');
      });
      expect(mounted.store.blockedKeywords).toEqual([]);
    } finally {
      mounted.unmount();
    }
  });

  it('trims bookmarks, history, readIds, and lastReadFloors to configured caps', () => {
    const seedReadIds: Record<string, number> = {};
    for (let i = 0; i < 601; i++) {
      seedReadIds[`stock:M.${i}.A.1`] = i + 1;
    }
    const seedFloors: Record<string, number> = {};
    for (let i = 0; i < 351; i++) {
      seedFloors[`stock:M.${i}.A.1`] = i + 1;
    }
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        readIds: seedReadIds,
        lastReadFloors: seedFloors,
      }),
    );

    const mounted = mountStore();
    try {
      // Seeded >600 readIds and >350 lastReadFloors are capped immediately on load
      expect(Object.keys(mounted.store.readIds)).toHaveLength(400);
      expect(Object.keys(mounted.store.lastReadFloors)).toHaveLength(240);

      act(() => {
        for (let i = 0; i < 205; i++) {
          mounted.store.toggleBookmark({
            id: `M.${i}.A.1`,
            board: 'Stock',
            title: `Bookmark ${i}`,
            author: 'user',
            date: '12/26',
          });
        }
        mounted.store.recordArticleVisit({
          id: 'M.9999.A.1',
          board: 'Stock',
          title: 'Visit 9999',
          author: 'user',
          date: '12/26',
        });
        mounted.store.setLastReadFloor('Stock', 'M.9999.A.1', 88);
      });

      expect(mounted.store.bookmarks).toHaveLength(200);
      expect(Object.keys(mounted.store.readIds)).toHaveLength(401);
      expect(mounted.store.isRead('Stock', 'M.9999.A.1')).toBe(true);
      expect(Object.keys(mounted.store.lastReadFloors)).toHaveLength(241);
      expect(mounted.store.getLastReadFloor('Stock', 'M.9999.A.1')).toBe(88);

      act(() => {
        for (let i = 0; i < 105; i++) {
          mounted.store.recordArticleVisit({
            id: `M.${i}.A.2`,
            board: 'Stock',
            title: `History ${i}`,
            author: 'user',
            date: '12/26',
          });
        }
      });
      expect(mounted.store.history).toHaveLength(100);
    } finally {
      mounted.unmount();
    }
  });

  it('batches markRead + recordHistory in recordArticleVisit and keeps getLastReadFloor identity stable', () => {
    const mounted = mountStore();
    try {
      const initialGetFloor = mounted.store.getLastReadFloor;
      const rendersBeforeVisit = mounted.renders;

      act(() => {
        mounted.store.recordArticleVisit({
          id: 'M.500.A.1',
          board: 'Gossiping',
          title: '[問卦] 測試文章',
          author: 'tester',
          date: '12/26',
        });
      });

      expect(mounted.renders).toBe(rendersBeforeVisit + 1);
      expect(mounted.store.isRead('Gossiping', 'M.500.A.1')).toBe(true);
      expect(mounted.store.history[0]?.id).toBe('M.500.A.1');

      const rendersBeforeFloor = mounted.renders;
      act(() => {
        mounted.store.setLastReadFloor('Gossiping', 'M.500.A.1', 35);
      });

      // Zero-jitter guarantee: setLastReadFloor MUST trigger 0 React re-renders
      expect(mounted.renders).toBe(rendersBeforeFloor);
      expect(mounted.store.getLastReadFloor).toBe(initialGetFloor);
      expect(mounted.store.getLastReadFloor('Gossiping', 'M.500.A.1')).toBe(35);
    } finally {
      mounted.unmount();
    }

    // Flush on unmount persisted the ref-backed lastReadFloor to localStorage
    const persisted = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}') as {
      lastReadFloors?: Record<string, number>;
    };
    expect(persisted.lastReadFloors?.['gossiping:M.500.A.1']).toBe(35);
  });

  it('syncs Capacitor SystemBars style on native theme changes and flushes on visibilitychange hidden', () => {
    mockState.isNative = true;
    mockState.platform = 'ios';

    const mounted = mountStore();
    try {
      expect(mockState.setStyle).toHaveBeenCalledWith({ style: 'DARK' });

      act(() => {
        mounted.store.updateSettings({ theme: 'light' });
      });
      expect(mockState.setStyle).toHaveBeenLastCalledWith({ style: 'LIGHT' });

      act(() => {
        mounted.store.updateSettings({ theme: 'oled' });
      });
      expect(mockState.setStyle).toHaveBeenLastCalledWith({ style: 'DARK' });

      // Immediately flush before debounce when document becomes hidden
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));

      const persisted = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
      expect(persisted.settings?.theme).toBe('oled');
    } finally {
      mounted.unmount();
    }
  });

  it('defaults appendPostSignature to true (including legacy storage) and persists false across reloads', () => {
    // 1. Fresh install defaults to true
    const fresh = mountStore();
    try {
      expect(fresh.store.settings.appendPostSignature).toBe(true);
    } finally {
      fresh.unmount();
    }

    // 2. Existing saved localStorage without appendPostSignature cleanly inherits true
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        settings: {
          theme: 'light',
          over18Confirmed: true,
        },
      }),
    );
    const legacy = mountStore();
    try {
      expect(legacy.store.settings.theme).toBe('light');
      expect(legacy.store.settings.over18Confirmed).toBe(true);
      expect(legacy.store.settings.appendPostSignature).toBe(true);

      // 3. Explicitly turning off persists false across reloads
      act(() => {
        legacy.store.updateSettings({ appendPostSignature: false });
      });
      expect(legacy.store.settings.appendPostSignature).toBe(false);

      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    } finally {
      legacy.unmount();
    }

    const reloaded = mountStore();
    try {
      expect(reloaded.store.settings.appendPostSignature).toBe(false);
    } finally {
      reloaded.unmount();
    }
  });

  describe('PTT favorites source-of-truth & two-way sync', () => {
    function flushStorage() {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    }

    it('uses guest DEFAULT_FAVORITES while logged out and keeps toggles local-only', () => {
      const addFavoriteBoard = vi.fn(async () => {});
      const removeFavoriteBoard = vi.fn(async () => {});
      const mounted = mountStore({
        getAuthenticatedUser: () => null,
        addFavoriteBoard,
        removeFavoriteBoard,
      });

      try {
        expect(mounted.store.favorites).toEqual(DEFAULT_FAVORITES);
        expect(mounted.store.isPttFavorites).toBe(false);
        expect(mounted.store.pttFavoritesOwner).toBeNull();

        act(() => {
          mounted.store.toggleFavorite('TaiwanDrama');
        });
        expect(mounted.store.favorites[0]).toBe('TaiwanDrama');
        expect(mounted.store.isFavorite('taiwandrama')).toBe(true);
        expect(addFavoriteBoard).not.toHaveBeenCalled();

        act(() => {
          mounted.store.toggleFavorite('Gossiping');
        });
        expect(mounted.store.isFavorite('Gossiping')).toBe(false);
        expect(removeFavoriteBoard).not.toHaveBeenCalled();
      } finally {
        mounted.unmount();
      }
    });

    it('faithfully replaces defaults with synced PTT favorites in exact order and persists for zero-flash cold launch', () => {
      const mounted1 = mountStore();
      try {
        // Customize guest favorites first to verify they are never corrupted by PTT sync
        act(() => {
          mounted1.store.toggleFavorite('CustomGuestBoard');
        });
        const savedGuest = [...mounted1.store.guestFavorites];
        expect(savedGuest[0]).toBe('CustomGuestBoard');

        // Sync real PTT favorites (including duplicate casing to verify case-insensitive dedupe)
        act(() => {
          mounted1.store.syncPttFavorites('alice', [
            'Stock',
            'C_Chat',
            'stock',
            'MacShop',
            '  ',
          ]);
        });

        expect(mounted1.store.isPttFavorites).toBe(true);
        expect(mounted1.store.pttFavoritesOwner).toBe('alice');
        expect(mounted1.store.favorites).toEqual(['Stock', 'C_Chat', 'MacShop']);
        // Hardcoded defaults NOT present unless actually in PTT list
        expect(mounted1.store.isFavorite('Gossiping')).toBe(false);
        expect(mounted1.store.guestFavorites).toEqual(savedGuest);

        flushStorage();
      } finally {
        mounted1.unmount();
      }

      // Cold launch: remounting immediately renders cached PTT favorites with zero flash of defaults
      const mounted2 = mountStore();
      try {
        expect(mounted2.store.isPttFavorites).toBe(true);
        expect(mounted2.store.pttFavoritesOwner).toBe('alice');
        expect(mounted2.store.favorites).toEqual(['Stock', 'C_Chat', 'MacShop']);
        expect(mounted2.store.isFavorite('Gossiping')).toBe(false);
      } finally {
        mounted2.unmount();
      }
    });

    it('supports genuine empty PTT favorites without falling back to fake defaults', () => {
      const mounted1 = mountStore();
      try {
        act(() => {
          mounted1.store.syncPttFavorites('minimalist', []);
        });
        expect(mounted1.store.isPttFavorites).toBe(true);
        expect(mounted1.store.pttFavoritesOwner).toBe('minimalist');
        expect(mounted1.store.favorites).toEqual([]);

        flushStorage();
      } finally {
        mounted1.unmount();
      }

      const mounted2 = mountStore();
      try {
        expect(mounted2.store.isPttFavorites).toBe(true);
        expect(mounted2.store.pttFavoritesOwner).toBe('minimalist');
        expect(mounted2.store.favorites).toEqual([]);
      } finally {
        mounted2.unmount();
      }
    });

    it('falls back cleanly to untouched guest favorites on logout (clearPttFavorites)', () => {
      const mounted = mountStore();
      try {
        act(() => {
          mounted.store.toggleFavorite('MyGuestOnlyBoard');
        });
        const expectedGuest = [...mounted.store.favorites];

        act(() => {
          mounted.store.syncPttFavorites('alice', ['NBA', 'Baseball']);
        });
        expect(mounted.store.favorites).toEqual(['NBA', 'Baseball']);

        act(() => {
          mounted.store.clearPttFavorites();
        });
        expect(mounted.store.isPttFavorites).toBe(false);
        expect(mounted.store.pttFavoritesOwner).toBeNull();
        expect(mounted.store.favorites).toEqual(expectedGuest);
        expect(mounted.store.isFavorite('MyGuestOnlyBoard')).toBe(true);
      } finally {
        mounted.unmount();
      }
    });

    it('flushes cleared PTT favorites synchronously to localStorage on clearPttFavorites without waiting 300ms or double-writing', () => {
      vi.useFakeTimers();
      try {
        const mounted = mountStore();
        try {
          act(() => {
            mounted.store.syncPttFavorites('alice', ['NBA', 'Baseball'], [
              { kind: 'board', board: 'NBA' },
              { kind: 'board', board: 'Baseball' },
            ]);
            mounted.store.toggleBookmark({
              id: 'M.1700000000.A.001',
              board: 'NBA',
              title: '共享收藏文章',
              author: 'writer',
              date: '12/27',
            });
          });
          // Let initial synced favorites flush to localStorage
          act(() => {
            vi.advanceTimersByTime(350);
          });
          const beforeLogout = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}') as {
            pttFavorites: string[] | null;
            pttFavoritesOwner: string | null;
            pttFavoriteTree: unknown;
            bookmarks: Array<{ id: string }>;
          };
          expect(beforeLogout.pttFavorites).toEqual(['NBA', 'Baseball']);
          expect(beforeLogout.pttFavoritesOwner).toBe('alice');
          expect(beforeLogout.pttFavoriteTree).not.toBeNull();
          expect(beforeLogout.bookmarks).toHaveLength(1);

          // Queue a debounced PTT favorites update within the 300ms window, then clearPttFavorites
          act(() => {
            mounted.store.syncPttFavorites('alice', ['NBA', 'Baseball', 'Gossiping']);
          });
          const setItemSpy = vi.spyOn(window.localStorage, 'setItem');
          act(() => {
            mounted.store.clearPttFavorites();
          });

          // Must be flushed synchronously at 0ms (no timer advance!)
          expect(setItemSpy).toHaveBeenCalledTimes(1);
          const afterLogout = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}') as {
            pttFavorites: string[] | null;
            pttFavoritesOwner: string | null;
            pttFavoriteTree: unknown;
            bookmarks: Array<{ id: string }>;
          };
          expect(afterLogout.pttFavorites).toBeNull();
          expect(afterLogout.pttFavoritesOwner).toBeNull();
          expect(afterLogout.pttFavoriteTree).toBeNull();
          // Shared device-level state stays intact across logout
          expect(afterLogout.bookmarks).toHaveLength(1);

          // Advancing past the 300ms debounce window must not emit a duplicate write
          act(() => {
            vi.advanceTimersByTime(400);
          });
          expect(setItemSpy).toHaveBeenCalledTimes(1);
          setItemSpy.mockRestore();
        } finally {
          mounted.unmount();
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it('optimistically adds & removes PTT favorites and rolls back cleanly with toast callback on rejection', async () => {
      let rejectAdd!: (err: Error) => void;
      let rejectRemove!: (err: Error) => void;
      const onError = vi.fn();

      const addFavoriteBoard = vi.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectAdd = reject;
          }),
      );
      const removeFavoriteBoard = vi.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectRemove = reject;
          }),
      );

      const mounted = mountStore({
        getAuthenticatedUser: () => 'alice',
        addFavoriteBoard,
        removeFavoriteBoard,
        onError,
      });

      try {
        const originalGuest = [...mounted.store.guestFavorites];
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping', 'Stock', 'NBA']);
        });

        // 1) Optimistic add -> failure rolls back cleanly
        act(() => {
          mounted.store.toggleFavorite('Test');
        });
        expect(mounted.store.favorites).toEqual(['Gossiping', 'Stock', 'NBA', 'Test']);
        expect(mounted.store.guestFavorites).toEqual(originalGuest);
        expect(addFavoriteBoard).toHaveBeenCalledWith('Test');

        await act(async () => {
          rejectAdd(new Error('PTT 拒絕加入'));
          await Promise.resolve();
        });

        expect(mounted.store.favorites).toEqual(['Gossiping', 'Stock', 'NBA']);
        expect(onError).toHaveBeenCalledTimes(1);
        expect(onError.mock.calls[0]?.[0]).toContain('Test');
        expect(onError.mock.calls[0]?.[2]).toBe('add');

        // 2) Optimistic remove -> failure restores board at original index (index 1)
        act(() => {
          mounted.store.toggleFavorite('stock');
        });
        expect(mounted.store.favorites).toEqual(['Gossiping', 'NBA']);
        expect(removeFavoriteBoard).toHaveBeenCalledWith('Stock');

        await act(async () => {
          rejectRemove(new Error('網路逾時'));
          await Promise.resolve();
        });

        expect(mounted.store.favorites).toEqual(['Gossiping', 'Stock', 'NBA']);
        expect(onError).toHaveBeenCalledTimes(2);
        expect(onError.mock.calls[1]?.[0]).toContain('Stock');
        expect(onError.mock.calls[1]?.[2]).toBe('remove');
      } finally {
        mounted.unmount();
      }
    });

    it('preserves in-flight optimistic star toggles when background syncPttFavorites resolves mid-flight', async () => {
      let resolveAdd!: () => void;
      const addFavoriteBoard = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveAdd = resolve;
          }),
      );

      const mounted = mountStore({
        getAuthenticatedUser: () => 'alice',
        addFavoriteBoard,
      });

      try {
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping', 'C_Chat']);
        });

        // User stars 'Stock' while an earlier fetchFavorites is still returning stale data
        act(() => {
          mounted.store.toggleFavorite('Stock');
        });
        expect(mounted.store.favorites).toEqual(['Gossiping', 'C_Chat', 'Stock']);

        // Earlier fetchFavorites returns without 'Stock'
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping', 'C_Chat']);
        });
        expect(mounted.store.favorites).toEqual(['Gossiping', 'C_Chat', 'Stock']);

        await act(async () => {
          resolveAdd();
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['Gossiping', 'C_Chat', 'Stock']);
      } finally {
        mounted.unmount();
      }
    });

    it('ignores stale rollback if user toggles the same board again before earlier failure settles', async () => {
      let rejectFirstAdd!: (err: Error) => void;
      const addFavoriteBoard = vi.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectFirstAdd = reject;
          }),
      );
      const removeFavoriteBoard = vi.fn(async () => {});
      const onError = vi.fn();

      const mounted = mountStore({
        getAuthenticatedUser: () => 'alice',
        addFavoriteBoard,
        removeFavoriteBoard,
        onError,
      });

      try {
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping']);
        });

        // Rapid toggle on then off before first add rejects
        act(() => {
          mounted.store.toggleFavorite('Stock');
        });
        expect(mounted.store.favorites).toEqual(['Gossiping', 'Stock']);

        act(() => {
          mounted.store.toggleFavorite('Stock');
        });
        expect(mounted.store.favorites).toEqual(['Gossiping']);

        await act(async () => {
          rejectFirstAdd(new Error('stale error'));
          await Promise.resolve();
        });

        // Stale rejection should not corrupt state or spam toast
        expect(mounted.store.favorites).toEqual(['Gossiping']);
        expect(onError).not.toHaveBeenCalled();
      } finally {
        mounted.unmount();
      }
    });

    it('recovers cleanly if persisted pttFavorites metadata is malformed', () => {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          pttFavoritesOwner: 'alice',
          pttFavorites: 'corrupted',
        }),
      );
      const mounted = mountStore();
      try {
        expect(mounted.store.isPttFavorites).toBe(false);
        expect(mounted.store.pttFavoritesOwner).toBeNull();
        expect(mounted.store.favorites).toEqual(DEFAULT_FAVORITES);
      } finally {
        mounted.unmount();
      }
    });

    it('reorders guest and PTT favorites instantaneously with reorderFavorite and moveFavoriteToTop', () => {
      const mounted = mountStore();
      try {
        // 1. Guest mode reordering
        const guestInit = [...mounted.store.favorites];
        act(() => {
          mounted.store.reorderFavorite(0, 3);
        });
        expect(mounted.store.favorites[3]).toBe(guestInit[0]);
        expect(mounted.store.favorites[0]).toBe(guestInit[1]);

        // Upward drag reorder
        act(() => {
          mounted.store.reorderFavorite(3, 1);
        });
        expect(mounted.store.favorites[1]).toBe(guestInit[0]);

        // Out-of-bounds / no-op indices leave state untouched
        const beforeNoOp = [...mounted.store.favorites];
        act(() => {
          mounted.store.reorderFavorite(2, 2);
          mounted.store.reorderFavorite(-1, 2);
          mounted.store.reorderFavorite(0, 999);
          mounted.store.reorderFavorite(1.5, 2);
        });
        expect(mounted.store.favorites).toEqual(beforeNoOp);

        // moveFavoriteToTop (case-insensitive)
        const targetGuest = mounted.store.favorites[4];
        act(() => {
          mounted.store.moveFavoriteToTop(targetGuest.toLowerCase());
        });
        expect(mounted.store.favorites[0]).toBe(targetGuest);

        const savedGuestOrder = [...mounted.store.guestFavorites];

        // 2. Logged-in PTT favorites reorder must update pttFavorites without mutating guestFavorites
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping', 'C_Chat', 'Stock', 'NBA']);
        });
        act(() => {
          mounted.store.reorderFavorite(0, 2);
        });
        expect(mounted.store.favorites).toEqual(['C_Chat', 'Stock', 'Gossiping', 'NBA']);
        expect(mounted.store.guestFavorites).toEqual(savedGuestOrder);

        act(() => {
          mounted.store.moveFavoriteToTop('nba');
        });
        expect(mounted.store.favorites).toEqual(['NBA', 'C_Chat', 'Stock', 'Gossiping']);
        expect(mounted.store.guestFavorites).toEqual(savedGuestOrder);

        flushStorage();
        const persisted = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
        expect(persisted.pttFavorites).toEqual(['NBA', 'C_Chat', 'Stock', 'Gossiping']);
      } finally {
        mounted.unmount();
      }
    });

    it('syncs authenticated reorderFavorite(from, to) via delegate.moveBoard and persists reconciled order', async () => {
      let resolveMove!: (boards: string[]) => void;
      const moveBoard = vi.fn(
        () =>
          new Promise<string[]>((resolve) => {
            resolveMove = resolve;
          }),
      );
      const onError = vi.fn();

      const mounted = mountStore({
        getAuthenticatedUser: () => 'alice',
        moveBoard,
        onError,
      });

      try {
        const originalGuest = [...mounted.store.guestFavorites];
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping', 'C_Chat', 'Stock', 'NBA']);
        });

        // Optimistic 0ms reorder immediately updates state before PTT resolves
        act(() => {
          mounted.store.reorderFavorite(0, 2);
        });
        expect(mounted.store.favorites).toEqual(['C_Chat', 'Stock', 'Gossiping', 'NBA']);
        expect(mounted.store.guestFavorites).toEqual(originalGuest);
        expect(moveBoard).toHaveBeenCalledTimes(1);
        expect(moveBoard).toHaveBeenCalledWith('Gossiping', 2);

        // Reconciles cleanly with canonical array returned by PTT
        await act(async () => {
          resolveMove(['C_Chat', 'Stock', 'Gossiping', 'NBA']);
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['C_Chat', 'Stock', 'Gossiping', 'NBA']);
        expect(onError).not.toHaveBeenCalled();

        // Out-of-bounds / no-op indices do not call delegate.moveBoard
        act(() => {
          mounted.store.reorderFavorite(1, 1);
          mounted.store.reorderFavorite(-1, 2);
          mounted.store.reorderFavorite(0, 99);
        });
        expect(moveBoard).toHaveBeenCalledTimes(1);

        flushStorage();
        const persisted = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
        expect(persisted.pttFavorites).toEqual(['C_Chat', 'Stock', 'Gossiping', 'NBA']);
      } finally {
        mounted.unmount();
      }
    });

    it('syncs authenticated moveFavoriteToTop(board) via delegate.moveBoard(board, 0)', async () => {
      const moveBoard = vi.fn(async () => undefined);
      const mounted = mountStore({
        getAuthenticatedUser: () => 'alice',
        moveBoard,
      });

      try {
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping', 'C_Chat', 'Stock', 'NBA']);
        });

        // Case-insensitive lookup preserves canonical board casing and targets index 0
        act(() => {
          mounted.store.moveFavoriteToTop('nba');
        });
        expect(mounted.store.favorites).toEqual(['NBA', 'Gossiping', 'C_Chat', 'Stock']);
        expect(moveBoard).toHaveBeenCalledTimes(1);
        expect(moveBoard).toHaveBeenCalledWith('NBA', 0);

        await act(async () => {
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['NBA', 'Gossiping', 'C_Chat', 'Stock']);

        // Already at index 0 or absent board is a no-op with zero network calls
        act(() => {
          mounted.store.moveFavoriteToTop('NBA');
          mounted.store.moveFavoriteToTop('NotInFavorites');
        });
        expect(moveBoard).toHaveBeenCalledTimes(1);
      } finally {
        mounted.unmount();
      }
    });

    it('rolls back cleanly and invokes onError when delegate.moveBoard rejects', async () => {
      let rejectMove!: (err: Error) => void;
      const moveBoard = vi.fn(
        () =>
          new Promise<string[]>((_resolve, reject) => {
            rejectMove = reject;
          }),
      );
      const onError = vi.fn();

      const mounted = mountStore({
        getAuthenticatedUser: () => 'alice',
        moveBoard,
        onError,
      });

      try {
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping', 'C_Chat', 'Stock', 'NBA']);
        });

        act(() => {
          mounted.store.reorderFavorite(0, 2);
        });
        expect(mounted.store.favorites).toEqual(['C_Chat', 'Stock', 'Gossiping', 'NBA']);
        expect(moveBoard).toHaveBeenCalledWith('Gossiping', 2);

        await act(async () => {
          rejectMove(new Error('PTT 連線逾時'));
          await Promise.resolve();
        });

        expect(mounted.store.favorites).toEqual(['Gossiping', 'C_Chat', 'Stock', 'NBA']);
        expect(onError).toHaveBeenCalledTimes(1);
        expect(onError).toHaveBeenCalledWith(
          '同步最愛排序至 PTT 失敗：PTT 連線逾時',
          'Gossiping',
          'move',
        );
      } finally {
        mounted.unmount();
      }
    });

    it('serializes rapid back-to-back reorders sequentially and shields in-flight reorders from overlapping syncPttFavorites', async () => {
      const resolvers: Array<(boards: string[]) => void> = [];
      const moveBoard = vi.fn(
        () =>
          new Promise<string[]>((resolve) => {
            resolvers.push(resolve);
          }),
      );
      const onError = vi.fn();

      const mounted = mountStore({
        getAuthenticatedUser: () => 'alice',
        moveBoard,
        onError,
      });

      try {
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping', 'C_Chat', 'Stock', 'NBA']);
        });

        // Two rapid back-to-back reorders inside the same batch:
        // 1) Gossiping (0 -> 2): ['C_Chat', 'Stock', 'Gossiping', 'NBA']
        // 2) NBA (3 -> 0 via moveFavoriteToTop): ['NBA', 'C_Chat', 'Stock', 'Gossiping']
        act(() => {
          mounted.store.reorderFavorite(0, 2);
          mounted.store.moveFavoriteToTop('NBA');
        });

        expect(mounted.store.favorites).toEqual(['NBA', 'C_Chat', 'Stock', 'Gossiping']);
        // Strictly serialized: 2nd moveBoard must NOT start until 1st settles
        expect(moveBoard).toHaveBeenCalledTimes(1);
        expect(moveBoard).toHaveBeenNthCalledWith(1, 'Gossiping', 2);

        // Overlapping background syncPttFavorites with stale order must NOT wipe in-flight reorder
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping', 'C_Chat', 'Stock', 'NBA']);
        });
        expect(mounted.store.favorites).toEqual(['NBA', 'C_Chat', 'Stock', 'Gossiping']);

        // Resolve 1st move: its intermediate canonical order must NOT clobber the queued 2nd move,
        // and the queue immediately dispatches the 2nd move next!
        await act(async () => {
          resolvers[0]?.(['C_Chat', 'Stock', 'Gossiping', 'NBA']);
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['NBA', 'C_Chat', 'Stock', 'Gossiping']);
        expect(moveBoard).toHaveBeenCalledTimes(2);
        expect(moveBoard).toHaveBeenNthCalledWith(2, 'NBA', 0);

        // Another mid-flight stale sync while 2nd move is in-flight is also safely ignored
        act(() => {
          mounted.store.syncPttFavorites('alice', ['C_Chat', 'Stock', 'Gossiping', 'NBA']);
        });
        expect(mounted.store.favorites).toEqual(['NBA', 'C_Chat', 'Stock', 'Gossiping']);

        // Resolve 2nd move: queue drains and canonical list reconciles cleanly
        await act(async () => {
          resolvers[1]?.(['NBA', 'C_Chat', 'Stock', 'Gossiping']);
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['NBA', 'C_Chat', 'Stock', 'Gossiping']);
        expect(onError).not.toHaveBeenCalled();

        // Once queue is empty, fresh syncPttFavorites applies normally
        act(() => {
          mounted.store.syncPttFavorites('alice', ['NBA', 'C_Chat', 'Stock', 'Gossiping', 'iOS']);
        });
        expect(mounted.store.favorites).toEqual(['NBA', 'C_Chat', 'Stock', 'Gossiping', 'iOS']);
      } finally {
        mounted.unmount();
      }
    });

    it('handles partial failures in queued reorders and cancels cleanly on logout (clearPttFavorites)', async () => {
      const deferreds: Array<{
        resolve: (v: string[] | void) => void;
        reject: (err: Error) => void;
      }> = [];
      const moveBoard = vi.fn(
        () =>
          new Promise<string[] | void>((resolve, reject) => {
            deferreds.push({ resolve, reject });
          }),
      );
      const onError = vi.fn();

      const mounted = mountStore({
        getAuthenticatedUser: () => 'alice',
        moveBoard,
        onError,
      });

      try {
        // Case 1: Move 1 succeeds, Move 2 fails -> rolls back ONLY Move 2
        act(() => {
          mounted.store.syncPttFavorites('alice', ['A', 'B', 'C', 'D']);
          mounted.store.reorderFavorite(0, 2); // B, C, A, D
          mounted.store.moveFavoriteToTop('D'); // D, B, C, A
        });
        await act(async () => {
          deferreds[0]?.resolve(['B', 'C', 'A', 'D']);
          await Promise.resolve();
          await Promise.resolve();
        });
        await act(async () => {
          deferreds[1]?.reject(new Error('移動失敗'));
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['B', 'C', 'A', 'D']);
        expect(onError).toHaveBeenCalledTimes(1);
        expect(onError).toHaveBeenLastCalledWith('同步最愛排序至 PTT 失敗：移動失敗', 'D', 'move');

        // Case 2: Move 1 fails while Move 2 is queued -> replays Move 2 onto pre-Move-1 order
        act(() => {
          mounted.store.syncPttFavorites('alice', ['A', 'B', 'C', 'D']);
          mounted.store.reorderFavorite(0, 2); // B, C, A, D
          mounted.store.moveFavoriteToTop('D'); // D, B, C, A
        });
        await act(async () => {
          deferreds[2]?.reject(new Error('第一步逾時'));
          await Promise.resolve();
          await Promise.resolve();
        });
        // Move 1 rolled back while Move 2 ('D' -> 0) remains applied on top of ['A', 'B', 'C', 'D']
        expect(mounted.store.favorites).toEqual(['D', 'A', 'B', 'C']);
        expect(onError).toHaveBeenCalledTimes(2);
        await act(async () => {
          deferreds[3]?.resolve(['D', 'A', 'B', 'C']);
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['D', 'A', 'B', 'C']);

        // Case 3: Logout mid-flight cancels remaining queued moves and suppresses stale error toast
        act(() => {
          mounted.store.reorderFavorite(0, 2);
          mounted.store.moveFavoriteToTop('C');
        });
        const callsBeforeLogout = moveBoard.mock.calls.length;
        act(() => {
          mounted.store.clearPttFavorites();
        });
        await act(async () => {
          deferreds[4]?.reject(new Error('連線已關閉'));
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(moveBoard).toHaveBeenCalledTimes(callsBeforeLogout);
        expect(onError).toHaveBeenCalledTimes(2);
        expect(mounted.store.isPttFavorites).toBe(false);
      } finally {
        mounted.unmount();
      }
    });

    it('keeps reorderFavorite and moveFavoriteToTop purely local in logged-out guest mode or before PTT favorites sync', () => {
      let authUser: string | null = null;
      const moveBoard = vi.fn(async () => []);
      const mounted = mountStore({
        getAuthenticatedUser: () => authUser,
        moveBoard,
      });

      try {
        const initial = [...mounted.store.favorites];
        act(() => {
          mounted.store.reorderFavorite(0, 2);
        });
        expect(mounted.store.favorites[2]).toBe(initial[0]);
        expect(moveBoard).not.toHaveBeenCalled();

        act(() => {
          mounted.store.moveFavoriteToTop(initial[3]);
        });
        expect(mounted.store.favorites[0]).toBe(initial[3]);
        expect(moveBoard).not.toHaveBeenCalled();

        // Even after login, if PTT favorites have not synced yet (guest fallback active),
        // local reordering must never call moveBoard against PTT.
        authUser = 'alice';
        act(() => {
          mounted.store.reorderFavorite(0, 1);
          mounted.store.moveFavoriteToTop(mounted.store.favorites[2]);
        });
        expect(mounted.store.isPttFavorites).toBe(false);
        expect(moveBoard).not.toHaveBeenCalled();
      } finally {
        mounted.unmount();
      }
    });

    it('tracks waiting_reconnect -> saving -> saved -> idle for favorite drag-reorder & star toggles during auto-reconnect without clobbering on initial sync', async () => {
      vi.useFakeTimers();
      try {
        // Cold launch: hydrated cached PTT favorites from localStorage before live socket connects
        window.localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            pttFavoritesOwner: 'alice',
            pttFavorites: ['Gossiping', 'C_Chat', 'Stock', 'NBA'],
          }),
        );

        let connected = false;
        const connListeners = new Set<() => void>();
        const notifyConn = () => {
          for (const cb of connListeners) cb();
        };

        let resolveMove!: (boards: string[]) => void;
        let resolveAdd!: () => void;
        const moveBoard = vi.fn(
          () =>
            new Promise<string[]>((resolve) => {
              resolveMove = resolve;
            }),
        );
        const addFavoriteBoard = vi.fn(
          () =>
            new Promise<void>((resolve) => {
              resolveAdd = resolve;
            }),
        );

        const mounted = mountStore({
          getSignedInUser: () => 'alice',
          isConnected: () => connected,
          subscribeConnection: (cb) => {
            connListeners.add(cb);
            return () => connListeners.delete(cb);
          },
          moveBoard,
          addFavoriteBoard,
        });

        try {
          expect(mounted.favoriteSyncState).toEqual({ phase: 'idle', pendingCount: 0 });
          expect(mounted.store.favorites).toEqual(['Gossiping', 'C_Chat', 'Stock', 'NBA']);

          // 1. Drag reorder while reconnecting/offline_ready -> 0ms optimistic + waiting_reconnect
          act(() => {
            mounted.store.reorderFavorite(0, 2);
          });
          expect(mounted.store.favorites).toEqual(['C_Chat', 'Stock', 'Gossiping', 'NBA']);
          expect(mounted.favoriteSyncState).toEqual({
            phase: 'waiting_reconnect',
            action: 'move',
            message: '等待自動重連，連線後自動儲存至 PTT…',
            pendingCount: 1,
          });
          expect(moveBoard).toHaveBeenCalledWith('Gossiping', 2);

          // 2. Star toggle while still reconnecting -> 0ms optimistic + pendingCount=2
          act(() => {
            mounted.store.toggleFavorite('iOS');
          });
          expect(mounted.store.favorites).toEqual(['C_Chat', 'Stock', 'Gossiping', 'NBA', 'iOS']);
          expect(mounted.favoriteSyncState).toMatchObject({
            phase: 'waiting_reconnect',
            pendingCount: 2,
          });
          expect(addFavoriteBoard).toHaveBeenCalledWith('iOS');

          // 3. Initial post-login syncPttFavorites arrives with pre-edit PTT list -> MUST NOT clobber!
          act(() => {
            mounted.store.syncPttFavorites('alice', ['Gossiping', 'C_Chat', 'Stock', 'NBA']);
          });
          expect(mounted.store.favorites).toEqual(['C_Chat', 'Stock', 'Gossiping', 'NBA', 'iOS']);

          // 4. Socket reconnect completes -> immediately transitions to 'saving' with 0 AppStore re-renders!
          const rendersBeforeSyncTransitions = mounted.renders;
          act(() => {
            connected = true;
            notifyConn();
          });
          expect(mounted.favoriteSyncState).toMatchObject({
            phase: 'saving',
            pendingCount: 2,
          });
          expect(mounted.renders).toBe(rendersBeforeSyncTransitions);

          // 5. First op (move) resolves -> pendingCount=1, stays 'saving'
          await act(async () => {
            resolveMove(['C_Chat', 'Stock', 'Gossiping', 'NBA']);
            await Promise.resolve();
          });
          expect(mounted.store.favorites).toEqual(['C_Chat', 'Stock', 'Gossiping', 'NBA', 'iOS']);
          expect(mounted.favoriteSyncState).toMatchObject({
            phase: 'saving',
            pendingCount: 1,
          });

          // 6. Second op (add) resolves -> pendingCount=0, transitions to 'saved'
          await act(async () => {
            resolveAdd();
            await Promise.resolve();
          });
          expect(mounted.favoriteSyncState).toEqual({
            phase: 'saved',
            action: 'add',
            message: '已同步至 PTT',
            pendingCount: 0,
          });
          expect(mounted.renders).toBe(rendersBeforeSyncTransitions);

          // 7. Auto-resets to 'idle' after 2000ms without re-rendering AppStore consumers
          act(() => {
            vi.advanceTimersByTime(2_000);
          });
          expect(mounted.favoriteSyncState).toEqual({ phase: 'idle', pendingCount: 0 });
          expect(mounted.renders).toBe(rendersBeforeSyncTransitions);
        } finally {
          mounted.unmount();
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it('transitions favoriteSyncState to error on failure rollback and auto-resets after 4000ms (and resets immediately on clearPttFavorites)', async () => {
      vi.useFakeTimers();
      try {
        let connected = false;
        let rejectMove!: (err: Error) => void;
        const moveBoard = vi.fn(
          () =>
            new Promise<string[]>((_resolve, reject) => {
              rejectMove = reject;
            }),
        );
        const onError = vi.fn();

        // Delegate WITHOUT subscribeConnection to also verify fallback polling watcher
        const mounted = mountStore({
          getSignedInUser: () => 'alice',
          isConnected: () => connected,
          moveBoard,
          onError,
        });

        try {
          act(() => {
            mounted.store.syncPttFavorites('alice', ['Gossiping', 'C_Chat', 'Stock', 'NBA']);
          });

          act(() => {
            mounted.store.reorderFavorite(0, 2);
          });
          expect(mounted.store.favorites).toEqual(['C_Chat', 'Stock', 'Gossiping', 'NBA']);
          expect(mounted.favoriteSyncState.phase).toBe('waiting_reconnect');

          // Fallback polling transitions waiting_reconnect -> saving once connected becomes true
          connected = true;
          act(() => {
            vi.advanceTimersByTime(150);
          });
          expect(mounted.favoriteSyncState).toEqual({
            phase: 'saving',
            action: 'move',
            message: '正在儲存最愛排序至 PTT…',
            pendingCount: 1,
          });

          // Rejection rolls back previous order, enters 'error', and invokes onError
          await act(async () => {
            rejectMove(new Error('自動重連失敗'));
            await Promise.resolve();
          });
          expect(mounted.store.favorites).toEqual(['Gossiping', 'C_Chat', 'Stock', 'NBA']);
          expect(mounted.favoriteSyncState).toEqual({
            phase: 'error',
            action: 'move',
            message: '同步最愛排序至 PTT 失敗：自動重連失敗',
            pendingCount: 0,
          });
          expect(onError).toHaveBeenCalledTimes(1);

          // Auto-resets after 4000ms
          act(() => {
            vi.advanceTimersByTime(4_000);
          });
          expect(mounted.favoriteSyncState).toEqual({ phase: 'idle', pendingCount: 0 });

          // Logout mid-save resets favoriteSyncState to idle immediately
          act(() => {
            mounted.store.reorderFavorite(1, 0);
          });
          expect(mounted.favoriteSyncState.phase).toBe('saving');
          act(() => {
            mounted.store.clearPttFavorites();
          });
          expect(mounted.favoriteSyncState).toEqual({ phase: 'idle', pendingCount: 0 });
        } finally {
          mounted.unmount();
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it('never promotes guest DEFAULT_FAVORITES into pttFavorites when toggling while signed in pre-sync', () => {
      const addFavoriteBoard = vi.fn(async () => {});
      const removeFavoriteBoard = vi.fn(async () => {});
      const mounted = mountStore({
        getSignedInUser: () => 'alice',
        isConnected: () => true,
        addFavoriteBoard,
        removeFavoriteBoard,
      });

      try {
        expect(mounted.store.isPttFavorites).toBe(false);
        const guestBefore = [...mounted.store.guestFavorites];

        act(() => {
          mounted.store.toggleFavorite('MacShop');
        });

        expect(mounted.store.isPttFavorites).toBe(false);
        expect(mounted.store.pttFavoritesOwner).toBeNull();
        expect(mounted.store.guestFavorites).toEqual(guestBefore);
        expect(addFavoriteBoard).not.toHaveBeenCalled();
        expect(removeFavoriteBoard).not.toHaveBeenCalled();
      } finally {
        mounted.unmount();
      }
    });

    it('keys move pump by epoch so a hung move on previous account never stalls a new account and clears stale sync state on switch', async () => {
      let currentUser = 'alice';
      const pendingByBoard = new Map<string, (boards: string[]) => void>();
      const moveBoard = vi.fn(
        (board: string) =>
          new Promise<string[]>((resolve) => {
            pendingByBoard.set(board, resolve);
          }),
      );

      const mounted = mountStore({
        getSignedInUser: () => currentUser,
        isConnected: () => true,
        moveBoard,
      });

      try {
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping', 'C_Chat', 'Stock']);
        });
        // Start a move for alice that hangs forever (never resolves before account switch)
        act(() => {
          mounted.store.reorderFavorite(0, 2);
        });
        expect(moveBoard).toHaveBeenCalledTimes(1);
        expect(moveBoard).toHaveBeenLastCalledWith('Gossiping', 2);

        // Switch directly to bob via syncPttFavorites
        currentUser = 'bob';
        act(() => {
          mounted.store.syncPttFavorites('bob', ['NBA', 'Baseball', 'iOS']);
        });
        expect(mounted.favoriteSyncState).toEqual({ phase: 'idle', pendingCount: 0 });

        // Bob's reorder MUST pump immediately even though alice's old promise is still pending!
        act(() => {
          mounted.store.reorderFavorite(0, 2);
        });
        expect(moveBoard).toHaveBeenCalledTimes(2);
        expect(moveBoard).toHaveBeenLastCalledWith('NBA', 2);

        // Resolve bob's move cleanly
        await act(async () => {
          pendingByBoard.get('NBA')?.(['Baseball', 'iOS', 'NBA']);
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['Baseball', 'iOS', 'NBA']);
        expect(mounted.favoriteSyncState.phase).toBe('saved');

        // Late resolution of alice's abandoned promise must NOT corrupt bob's state
        await act(async () => {
          pendingByBoard.get('Gossiping')?.(['C_Chat', 'Stock', 'Gossiping']);
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['Baseball', 'iOS', 'NBA']);
        expect(mounted.store.pttFavoritesOwner).toBe('bob');

        // Switching to charlie while sync status is 'saved' (pendingCount === 0) still resets status to idle
        currentUser = 'charlie';
        act(() => {
          mounted.store.syncPttFavorites('charlie', ['Tech_Job']);
        });
        expect(mounted.favoriteSyncState).toEqual({ phase: 'idle', pendingCount: 0 });
      } finally {
        mounted.unmount();
      }
    });

    it('prevents an older superseded toggle resolution from overwriting a newer toggle error state', async () => {
      let resolveAdd!: () => void;
      let rejectRemove!: (err: Error) => void;
      const addFavoriteBoard = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveAdd = resolve;
          }),
      );
      const removeFavoriteBoard = vi.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectRemove = reject;
          }),
      );

      const mounted = mountStore({
        getSignedInUser: () => 'alice',
        isConnected: () => true,
        addFavoriteBoard,
        removeFavoriteBoard,
      });

      try {
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping']);
        });
        // seq 1: add Stock, seq 2: remove Stock
        act(() => {
          mounted.store.toggleFavorite('Stock');
          mounted.store.toggleFavorite('Stock');
        });

        // seq 2 rejects first while seq 1 is still in flight -> error later or in-progress
        await act(async () => {
          rejectRemove(new Error('移除失敗'));
          await Promise.resolve();
        });
        // Now only seq 1 is left; resolve seq 1 -> must NOT flip phase to 'saved' because seq 2 was latest!
        await act(async () => {
          resolveAdd();
          await Promise.resolve();
        });
        expect(mounted.favoriteSyncState.phase).not.toBe('saved');
      } finally {
        mounted.unmount();
      }
    });

    it('updates queued move prevOrder when an earlier move rolls back after a toggle (hadToggleAfter)', async () => {
      const moveDeferreds: Array<{
        resolve: (v: string[] | void) => void;
        reject: (err: Error) => void;
      }> = [];
      const moveBoard = vi.fn(
        () =>
          new Promise<string[] | void>((resolve, reject) => {
            moveDeferreds.push({ resolve, reject });
          }),
      );
      const addFavoriteBoard = vi.fn(async () => {});

      const mounted = mountStore({
        getSignedInUser: () => 'alice',
        isConnected: () => true,
        moveBoard,
        addFavoriteBoard,
      });

      try {
        act(() => {
          mounted.store.syncPttFavorites('alice', ['A', 'B', 'C', 'D']);
        });
        // Move 1: A (0 -> 2) -> ['B', 'C', 'A', 'D']
        // Toggle: add 'E' -> ['B', 'C', 'A', 'D', 'E'] (sets hadToggleAfter on Move 1)
        // Move 2: D (3 -> 0) -> ['D', 'B', 'C', 'A', 'E']
        act(() => {
          mounted.store.reorderFavorite(0, 2);
          mounted.store.toggleFavorite('E');
          mounted.store.moveFavoriteToTop('D');
        });

        // Move 1 fails -> restores A back to index 0 and updates Move 2's prevOrder
        await act(async () => {
          moveDeferreds[0]?.reject(new Error('Move 1 failed'));
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(mounted.store.favorites[0]).toBe('A');
        expect(mounted.store.favorites).toContain('E');

        // Move 2 ALSO fails -> rolls back Move 2 WITHOUT re-applying the failed Move 1!
        await act(async () => {
          moveDeferreds[1]?.reject(new Error('Move 2 failed'));
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['A', 'B', 'C', 'D', 'E']);
      } finally {
        mounted.unmount();
      }
    });

    it('sanitizes malformed bookmarks/history/settings on load, evicts SWR keys on QuotaExceededError, and uses true MRU eviction for lastReadFloors', () => {
      // 1. Malformed entries & invalid settings unions sanitized cleanly on load
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          bookmarks: [
            null,
            { id: 'M.1.A.1' }, // missing board
            { id: 'M.2.A.2', board: 'Stock', title: 123, author: null, savedAt: 'bad' },
          ],
          history: [
            'bad',
            { id: 'M.3.A.3', board: 'NBA', title: 'Valid', author: 'op', date: '12/27', visitedAt: 100 },
          ],
          settings: {
            theme: 'neon-invalid',
            fontSize: 'giant',
            hideHotThumbnails: 'yes',
          },
        }),
      );
      const m1 = mountStore();
      try {
        expect(m1.store.bookmarks).toEqual([
          { id: 'M.2.A.2', board: 'Stock', title: '', author: '', date: '', savedAt: 0 },
        ]);
        expect(m1.store.history).toHaveLength(1);
        expect(m1.store.history[0]?.board).toBe('NBA');
        expect(m1.store.settings.theme).toBe('dark');
        expect(m1.store.settings.fontSize).toBe('md');
        expect(m1.store.settings.hideHotThumbnails).toBe(false);
      } finally {
        m1.unmount();
      }

      // 2. True MRU eviction in setLastReadFloor: revisiting oldest entry keeps it past 350 cap
      const seedFloors: Record<string, number> = {};
      for (let i = 0; i < 350; i++) {
        seedFloors[`stock:M.${i}.A.1`] = 10;
      }
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ lastReadFloors: seedFloors }));
      const m2 = mountStore();
      try {
        // Revisit M.0.A.1 (oldest key) to move it to MRU end
        act(() => {
          m2.store.setLastReadFloor('Stock', 'M.0.A.1', 50);
          // Insert a 351st key to trigger eviction
          m2.store.setLastReadFloor('Stock', 'M.9999.A.1', 20);
        });
        expect(m2.store.getLastReadFloor('Stock', 'M.0.A.1')).toBe(50);
        expect(m2.store.getLastReadFloor('Stock', 'M.9999.A.1')).toBe(20);
        // Untouched M.1.A.1 was evicted
        expect(m2.store.getLastReadFloor('Stock', 'M.1.A.1')).toBe(0);
      } finally {
        m2.unmount();
      }

      // 3. QuotaExceededError recovery evicts minptt_swr_* cache and retries successfully on unmount flush
      const backing = new Map<string, string>([
        ['minptt_swr_hotboards_v1', 'x'.repeat(2000)],
        ['other_key', 'keep'],
      ]);
      let failWhileSwrExists = true;
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: {
          get length() {
            return backing.size;
          },
          clear() {
            backing.clear();
          },
          getItem(k: string) {
            return backing.has(k) ? backing.get(k)! : null;
          },
          key(idx: number) {
            return Array.from(backing.keys())[idx] ?? null;
          },
          removeItem(k: string) {
            backing.delete(k);
          },
          setItem(k: string, v: string) {
            if (failWhileSwrExists && k === STORAGE_KEY && backing.has('minptt_swr_hotboards_v1')) {
              const err = new Error('QuotaExceededError');
              err.name = 'QuotaExceededError';
              throw err;
            }
            backing.set(k, String(v));
          },
        } satisfies Storage,
      });

      const m3 = mountStore();
      act(() => {
        m3.store.updateSettings({ hideHotThumbnails: true });
      });
      // Unmount flushes dirty state immediately without waiting 300ms debounce
      m3.unmount();

      expect(backing.has('minptt_swr_hotboards_v1')).toBe(false);
      expect(backing.get('other_key')).toBe('keep');
      const saved = JSON.parse(backing.get(STORAGE_KEY) || '{}');
      expect(saved.settings?.hideHotThumbnails).toBe(true);
      failWhileSwrExists = false;
    });
  });

  describe('BoardsPanel favorites UX, pull-to-refresh & horizontal swipe', () => {
    afterEach(() => {
      clearAllBackHandlers();
      vi.useRealTimers();
    });

    function dispatchTouch(el: EventTarget, type: string, clientX: number, clientY: number) {
      const touch = { identifier: 1, clientX, clientY } as Touch;
      const ev = new Event(type, { bubbles: true, cancelable: true }) as TouchEvent;
      Object.defineProperty(ev, 'touches', {
        value: type === 'touchend' || type === 'touchcancel' ? [] : [touch],
      });
      Object.defineProperty(ev, 'changedTouches', {
        value: [touch],
      });
      el.dispatchEvent(ev);
      return ev;
    }

    function dispatchPointer(
      el: EventTarget,
      type: string,
      clientX: number,
      clientY: number,
      opts: { button?: number; pointerType?: string; pointerId?: number } = {},
    ) {
      const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
      Object.defineProperty(ev, 'clientX', { value: clientX });
      Object.defineProperty(ev, 'clientY', { value: clientY });
      Object.defineProperty(ev, 'button', { value: opts.button ?? 0 });
      Object.defineProperty(ev, 'pointerType', { value: opts.pointerType ?? 'mouse' });
      Object.defineProperty(ev, 'pointerId', { value: opts.pointerId ?? 1 });
      el.dispatchEvent(ev);
      return ev;
    }

    function getFavoriteBoardOrder(container: HTMLElement): string[] {
      return Array.from(container.querySelectorAll<HTMLElement>('[data-favorite-board]')).map(
        (el) => el.dataset.favoriteBoard || '',
      );
    }

    function mountBoardsPanel(props: {
      activeTab?: BoardTab;
      syncingFavorites?: boolean;
      onSelectBoard?: (board: string) => void;
      onRefreshHot?: () => void | Promise<void>;
      onRefreshFavorites?: (opts?: { force?: boolean }) => void | Promise<void>;
      onTabChange?: (tab: BoardTab) => void;
    } = {}) {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root: Root = createRoot(container);

      const render = (overrideProps = props) => {
        act(() => {
          root.render(
            <AppStoreProvider>
              <BoardsPanel
                hotBoards={[
                  { name: 'Gossiping', className: '綜合', title: '八卦板', nuser: 8000, nuserRaw: '爆' },
                  { name: 'C_Chat', className: '動畫', title: '希洽板', nuser: 4200, nuserRaw: '4200' },
                  { name: 'Stock', className: '學術', title: '股板', nuser: 2500, nuserRaw: '2500' },
                  { name: 'NBA', className: '運動', title: 'NBA 板', nuser: 1800, nuserRaw: '1800' },
                ]}
                loadingHot={false}
                hotError={null}
                syncingFavorites={overrideProps.syncingFavorites ?? false}
                selectedBoard="Gossiping"
                activeTab={overrideProps.activeTab}
                onTabChange={overrideProps.onTabChange}
                onSelectBoard={overrideProps.onSelectBoard ?? (() => {})}
                onSelectBookmark={() => {}}
                onRefreshHot={overrideProps.onRefreshHot ?? (() => {})}
                onRefreshFavorites={overrideProps.onRefreshFavorites}
              />
            </AppStoreProvider>,
          );
        });
      };

      render();

      return {
        container,
        rerender: render,
        unmount() {
          act(() => {
            root.unmount();
          });
          container.remove();
        },
      };
    }

    it('removes manual PTT sync buttons and shows zero-shift hairline progress bar while syncing', () => {
      const mounted = mountBoardsPanel({ syncingFavorites: true });
      try {
        const text = mounted.container.textContent || '';
        expect(text).not.toContain('從 PTT 同步最愛');
        expect(text).not.toContain('登入同步 PTT 最愛');

        const progressBar = mounted.container.querySelector('[aria-label="正在同步 PTT 我的最愛"]');
        expect(progressBar).not.toBeNull();
        expect(progressBar?.className).toContain('h-0.5');

        mounted.rerender({ syncingFavorites: false });
        expect(
          mounted.container.querySelector('[aria-label="正在同步 PTT 我的最愛"]'),
        ).toBeNull();
      } finally {
        mounted.unmount();
      }
    });

    it('shows clean empty state for logged-in account with 0 PTT favorites instead of fake defaults', () => {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          pttFavoritesOwner: 'emptyAccount',
          pttFavorites: [],
        }),
      );
      mockState.bbsSnapshot = {
        ...mockState.bbsSnapshot,
        status: 'logged_in',
        isAuthenticated: true,
        username: 'emptyAccount',
        effectiveUsername: 'emptyAccount',
        accountState: 'connected',
      };

      const mounted = mountBoardsPanel();
      try {
        const text = mounted.container.textContent || '';
        expect(text).toContain('PTT 我的最愛目前沒有看板');
        expect(text).not.toContain('Lifeismoney');
      } finally {
        mounted.unmount();
      }
    });

    it('pulls down on favorites tab to refresh both hotboards and force-refresh PTT favorites via Promise.allSettled', async () => {
      mockState.bbsSnapshot = {
        ...mockState.bbsSnapshot,
        status: 'logged_in',
        isAuthenticated: true,
        username: 'alice',
        effectiveUsername: 'alice',
        accountState: 'connected',
      };
      let resolveHot!: () => void;
      let resolveFav!: () => void;
      const onRefreshHot = vi.fn(() => new Promise<void>((r) => { resolveHot = r; }));
      const onRefreshFavorites = vi.fn(() => new Promise<void>((r) => { resolveFav = r; }));

      const mounted = mountBoardsPanel({
        onRefreshHot,
        onRefreshFavorites,
      });

      try {
        const scrollEl = mounted.container.querySelector('.overflow-y-auto')!;
        expect(scrollEl).not.toBeNull();

        act(() => {
          dispatchTouch(scrollEl, 'touchstart', 180, 40);
          dispatchTouch(scrollEl, 'touchmove', 180, 180);
          dispatchTouch(scrollEl, 'touchend', 180, 180);
        });

        expect(onRefreshHot).toHaveBeenCalledTimes(1);
        expect(onRefreshFavorites).toHaveBeenCalledTimes(1);
        expect(onRefreshFavorites).toHaveBeenCalledWith({ force: true });

        await act(async () => {
          resolveHot();
          resolveFav();
          await Promise.resolve();
        });
      } finally {
        mounted.unmount();
      }
    });

    it('switches 最愛 ⇄ 熱門 ⇄ 收藏 ⇄ 紀錄 via horizontal left/right swipe', () => {
      const onTabChange = vi.fn();
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(JSON.stringify({ classId: 1, entries: [] }), { status: 200 }));
      const mounted = mountBoardsPanel({ onTabChange });
      try {
        const scrollEl = mounted.container.querySelector('.overflow-y-auto')!;
        expect(scrollEl).not.toBeNull();

        // Swipe left: favorites -> hot
        act(() => {
          dispatchTouch(scrollEl, 'touchstart', 260, 200);
          dispatchTouch(scrollEl, 'touchmove', 230, 202);
          dispatchTouch(scrollEl, 'touchmove', 160, 204);
          dispatchTouch(scrollEl, 'touchend', 160, 204);
        });
        expect(onTabChange).toHaveBeenLastCalledWith('hot');

        // Swipe left: hot -> cls
        act(() => {
          dispatchTouch(scrollEl, 'touchstart', 260, 200);
          dispatchTouch(scrollEl, 'touchmove', 230, 202);
          dispatchTouch(scrollEl, 'touchmove', 160, 204);
          dispatchTouch(scrollEl, 'touchend', 160, 204);
        });
        expect(onTabChange).toHaveBeenLastCalledWith('cls');

        // Swipe left: cls -> bookmarks
        act(() => {
          dispatchTouch(scrollEl, 'touchstart', 260, 200);
          dispatchTouch(scrollEl, 'touchmove', 230, 202);
          dispatchTouch(scrollEl, 'touchmove', 160, 204);
          dispatchTouch(scrollEl, 'touchend', 160, 204);
        });
        expect(onTabChange).toHaveBeenLastCalledWith('bookmarks');

        // Swipe right: bookmarks -> cls -> hot
        act(() => {
          dispatchTouch(scrollEl, 'touchstart', 100, 200);
          dispatchTouch(scrollEl, 'touchmove', 130, 202);
          dispatchTouch(scrollEl, 'touchmove', 200, 204);
          dispatchTouch(scrollEl, 'touchend', 200, 204);
        });
        expect(onTabChange).toHaveBeenLastCalledWith('cls');

        act(() => {
          dispatchTouch(scrollEl, 'touchstart', 100, 200);
          dispatchTouch(scrollEl, 'touchmove', 130, 202);
          dispatchTouch(scrollEl, 'touchmove', 200, 204);
          dispatchTouch(scrollEl, 'touchend', 200, 204);
        });
        expect(onTabChange).toHaveBeenLastCalledWith('hot');
      } finally {
        mounted.unmount();
        fetchSpy.mockRestore();
      }
    });

    it('removes the cluttered ↑↓ toggle button and ↑↓🗑 row wall in default view', () => {
      const mounted = mountBoardsPanel();
      try {
        expect(mounted.container.querySelector('[aria-label="排序最愛"]')).toBeNull();
        expect(mounted.container.querySelector('[aria-label="完成排序"]')).toBeNull();
        expect(mounted.container.querySelector('[aria-label^="上移"]')).toBeNull();
        expect(mounted.container.querySelector('[aria-label^="下移"]')).toBeNull();
        expect(mounted.container.querySelector('[aria-label^="移除最愛"]')).toBeNull();
        expect(mounted.container.querySelector('[data-drag-handle]')).toBeNull();
        expect(getFavoriteBoardOrder(mounted.container)).toEqual(DEFAULT_FAVORITES);
      } finally {
        mounted.unmount();
      }
    });

    it('opens Board Action Sheet on 320ms long-press without drag (or right-click), suppresses ghost clicks, and supports top/remove/Back/Escape', () => {
      vi.useFakeTimers();
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          favorites: ['Gossiping', 'C_Chat', 'Stock', 'NBA'],
        }),
      );
      const onSelectBoard = vi.fn();
      const mounted = mountBoardsPanel({ onSelectBoard });

      try {
        const stockRow = mounted.container.querySelector<HTMLElement>('[data-favorite-board="Stock"]')!;
        expect(stockRow).not.toBeNull();

        // 1. Moving > 8px before 320ms cancels hold cleanly (vertical scroll stays unaffected)
        act(() => {
          dispatchTouch(stockRow, 'touchstart', 120, 140);
          dispatchTouch(window, 'touchmove', 120, 152);
          vi.advanceTimersByTime(FAV_LONG_PRESS_DELAY_MS + 40);
          dispatchTouch(window, 'touchend', 120, 152);
        });
        expect(mounted.container.querySelector('[role="dialog"]')).toBeNull();
        expect(mounted.container.querySelector('[data-dragging="true"]')).toBeNull();

        // 2. Holding still for 320ms lifts row into live drag; releasing without drag opens Action Sheet
        act(() => {
          dispatchTouch(stockRow, 'touchstart', 120, 140);
          vi.advanceTimersByTime(FAV_LONG_PRESS_DELAY_MS);
        });
        expect(stockRow.getAttribute('data-dragging')).toBe('true');
        expect(mounted.container.querySelector('[data-drag-target-slot="2"]')).not.toBeNull();

        let endEv!: TouchEvent;
        act(() => {
          endEv = dispatchTouch(window, 'touchend', 120, 143);
        });
        expect(endEv.defaultPrevented).toBe(true);

        const dialog = mounted.container.querySelector<HTMLElement>('[role="dialog"]')!;
        expect(dialog).not.toBeNull();
        expect(dialog.innerHTML).toContain('pb-sheet-safe');
        expect(dialog.textContent).toContain('Stock');
        expect(dialog.textContent).toContain('股板');
        expect(dialog.textContent).toContain('移至最愛頂端');
        expect(dialog.textContent).toContain('批次拖曳排序');
        expect(dialog.textContent).toContain('移出我的最愛');

        // 3. Stray synthetic ghost click hitting the row or sheet backdrop is swallowed cleanly
        act(() => {
          stockRow.querySelector('button')!.click();
        });
        expect(onSelectBoard).not.toHaveBeenCalled();
        expect(mounted.container.querySelector('[role="dialog"]')).not.toBeNull();

        // 4. Deliberate tap on 移至最愛頂端 moves Stock straight to index 0
        const moveTopBtn = Array.from(dialog.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('移至最愛頂端'),
        )!;
        act(() => {
          dispatchTouch(moveTopBtn, 'touchstart', 120, 400);
          moveTopBtn.click();
        });
        expect(mounted.container.querySelector('[role="dialog"]')).toBeNull();
        expect(getFavoriteBoardOrder(mounted.container)).toEqual([
          'Stock',
          'Gossiping',
          'C_Chat',
          'NBA',
        ]);

        // 5. Right-click on index-0 board (Stock) opens Action Sheet WITHOUT 移至最愛頂端
        const topStockRow = mounted.container.querySelector<HTMLElement>(
          '[data-favorite-board="Stock"]',
        )!;
        vi.advanceTimersByTime(1_000); // pass touch suppression window for desktop right-click
        act(() => {
          topStockRow.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
          );
        });
        const topDialog = mounted.container.querySelector<HTMLElement>('[role="dialog"]')!;
        expect(topDialog).not.toBeNull();
        expect(topDialog.textContent).not.toContain('移至最愛頂端');
        expect(topDialog.textContent).toContain('批次拖曳排序');
        expect(topDialog.textContent).toContain('移出我的最愛');

        // Android Back dismisses Action Sheet (LIFO)
        act(() => {
          expect(dispatchBackButton()).toBe(true);
        });
        expect(mounted.container.querySelector('[role="dialog"]')).toBeNull();

        // Right-click again -> Escape dismisses cleanly
        act(() => {
          topStockRow.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
          );
        });
        expect(mounted.container.querySelector('[role="dialog"]')).not.toBeNull();
        act(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });
        expect(mounted.container.querySelector('[role="dialog"]')).toBeNull();

        // Right-click on NBA -> click 移出我的最愛 removes NBA cleanly
        const nbaRow = mounted.container.querySelector<HTMLElement>('[data-favorite-board="NBA"]')!;
        act(() => {
          nbaRow.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
          );
        });
        const removeBtn = Array.from(
          mounted.container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
        ).find((b) => b.textContent?.includes('移出我的最愛'))!;
        act(() => {
          removeBtn.click();
        });
        expect(mounted.container.querySelector('[role="dialog"]')).toBeNull();
        expect(getFavoriteBoardOrder(mounted.container)).toEqual(['Stock', 'Gossiping', 'C_Chat']);
      } finally {
        mounted.unmount();
      }
    });

    it('directly drags to reorder via 320ms long-press (touch & mouse/pointer) with live slot tracking and edge auto-scroll', () => {
      vi.useFakeTimers();
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          favorites: ['Gossiping', 'C_Chat', 'Stock', 'NBA'],
        }),
      );
      const onSelectBoard = vi.fn();
      const mounted = mountBoardsPanel({ onSelectBoard });

      try {
        // 1. Touch long-press on index 0 (Gossiping) + drag down 120px -> commits reorderFavorite(0, 2)
        const gossipRow = mounted.container.querySelector<HTMLElement>(
          '[data-favorite-board="Gossiping"]',
        )!;
        act(() => {
          dispatchTouch(gossipRow, 'touchstart', 100, 20);
          vi.advanceTimersByTime(FAV_LONG_PRESS_DELAY_MS);
        });
        expect(gossipRow.getAttribute('data-dragging')).toBe('true');

        act(() => {
          dispatchTouch(window, 'touchmove', 100, 140); // +120px across rows 1 & 2 (56px stride)
        });
        expect(mounted.container.querySelector('[data-drag-target-slot="2"]')).not.toBeNull();

        act(() => {
          dispatchTouch(window, 'touchend', 100, 140);
        });
        expect(mounted.container.querySelector('[role="dialog"]')).toBeNull();
        expect(mounted.container.querySelector('[data-dragging="true"]')).toBeNull();
        expect(getFavoriteBoardOrder(mounted.container)).toEqual([
          'C_Chat',
          'Stock',
          'Gossiping',
          'NBA',
        ]);

        // Trailing synthetic click must not select the board
        act(() => {
          mounted.container
            .querySelector<HTMLButtonElement>('[data-favorite-board="Gossiping"] button')!
            .click();
        });
        expect(onSelectBoard).not.toHaveBeenCalled();

        // Deliberate early tap (~150ms after drag release, with NO ghost click beforehand) MUST select immediately!
        const cChatDragRow = mounted.container.querySelector<HTMLElement>(
          '[data-favorite-board="C_Chat"]',
        )!;
        act(() => {
          dispatchTouch(cChatDragRow, 'touchstart', 100, 20);
          vi.advanceTimersByTime(FAV_LONG_PRESS_DELAY_MS);
          dispatchTouch(window, 'touchmove', 100, 80);
          dispatchTouch(window, 'touchend', 100, 80);
        });
        expect(getFavoriteBoardOrder(mounted.container)).toEqual([
          'Stock',
          'C_Chat',
          'Gossiping',
          'NBA',
        ]);
        // Only 150ms elapsed (< 500ms guard window): deliberate touch tap on NBA succeeds on first tap
        vi.advanceTimersByTime(150);
        const nbaBtnEarly = mounted.container.querySelector<HTMLButtonElement>(
          '[data-favorite-board="NBA"] button',
        )!;
        act(() => {
          dispatchTouch(nbaBtnEarly, 'touchstart', 120, 200);
          dispatchTouch(window, 'touchend', 120, 200);
          nbaBtnEarly.click();
        });
        expect(onSelectBoard).toHaveBeenCalledTimes(1);
        expect(onSelectBoard).toHaveBeenLastCalledWith('NBA');

        // Also verify early desktop pointer tap (~150ms after pointer drag release) selects immediately
        vi.advanceTimersByTime(600);
        const stockRowEarly = mounted.container.querySelector<HTMLElement>(
          '[data-favorite-board="Stock"]',
        )!;
        act(() => {
          dispatchPointer(stockRowEarly, 'pointerdown', 120, 20, { pointerType: 'mouse' });
          vi.advanceTimersByTime(FAV_LONG_PRESS_DELAY_MS);
          dispatchPointer(window, 'pointermove', 120, 80, { pointerType: 'mouse' });
          dispatchPointer(window, 'pointerup', 120, 80, { pointerType: 'mouse' });
        });
        expect(getFavoriteBoardOrder(mounted.container)).toEqual([
          'C_Chat',
          'Stock',
          'Gossiping',
          'NBA',
        ]);
        vi.advanceTimersByTime(150);
        const gossipBtnEarly = mounted.container.querySelector<HTMLButtonElement>(
          '[data-favorite-board="Gossiping"] button',
        )!;
        act(() => {
          dispatchPointer(gossipBtnEarly, 'pointerdown', 120, 140, { pointerType: 'mouse' });
          dispatchPointer(window, 'pointerup', 120, 140, { pointerType: 'mouse' });
          gossipBtnEarly.click();
        });
        expect(onSelectBoard).toHaveBeenCalledTimes(2);
        expect(onSelectBoard).toHaveBeenLastCalledWith('Gossiping');

        // 2. Desktop pointer long-press on index 3 (NBA) + drag up -170px -> commits reorderFavorite(3, 0)
        vi.advanceTimersByTime(600);
        const nbaRow = mounted.container.querySelector<HTMLElement>('[data-favorite-board="NBA"]')!;
        act(() => {
          dispatchPointer(nbaRow, 'pointerdown', 120, 200, { pointerType: 'mouse' });
          vi.advanceTimersByTime(FAV_LONG_PRESS_DELAY_MS);
        });
        expect(nbaRow.getAttribute('data-dragging')).toBe('true');

        act(() => {
          dispatchPointer(window, 'pointermove', 120, 30, { pointerType: 'mouse' });
        });
        expect(mounted.container.querySelector('[data-drag-target-slot="0"]')).not.toBeNull();

        act(() => {
          dispatchPointer(window, 'pointerup', 120, 30, { pointerType: 'mouse' });
        });
        expect(mounted.container.querySelector('[role="dialog"]')).toBeNull();
        expect(getFavoriteBoardOrder(mounted.container)).toEqual([
          'NBA',
          'C_Chat',
          'Stock',
          'Gossiping',
        ]);

        // 3. Dragging >= 10px then returning to original slot settles cleanly WITHOUT opening Action Sheet
        vi.advanceTimersByTime(600);
        const cChatRow = mounted.container.querySelector<HTMLElement>(
          '[data-favorite-board="C_Chat"]',
        )!;
        act(() => {
          dispatchPointer(cChatRow, 'pointerdown', 120, 80, { pointerType: 'mouse' });
          vi.advanceTimersByTime(FAV_LONG_PRESS_DELAY_MS);
          dispatchPointer(window, 'pointermove', 120, 125, { pointerType: 'mouse' });
          dispatchPointer(window, 'pointermove', 120, 80, { pointerType: 'mouse' });
          dispatchPointer(window, 'pointerup', 120, 80, { pointerType: 'mouse' });
        });
        expect(mounted.container.querySelector('[role="dialog"]')).toBeNull();
        expect(getFavoriteBoardOrder(mounted.container)).toEqual([
          'NBA',
          'C_Chat',
          'Stock',
          'Gossiping',
        ]);
      } finally {
        mounted.unmount();
      }
    });

    it('enters clean Batch-Reorder Mode from Action Sheet with 0ms ≡ drag handles, single × remove, disabled PTR/swipe, and 完成/Back exit', () => {
      vi.useFakeTimers();
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          favorites: ['Gossiping', 'C_Chat', 'Stock', 'NBA'],
        }),
      );
      const onTabChange = vi.fn();
      const onRefreshHot = vi.fn();
      const mounted = mountBoardsPanel({ onTabChange, onRefreshHot });

      try {
        // Open Action Sheet via right-click -> tap 批次拖曳排序
        const firstRow = mounted.container.querySelector<HTMLElement>(
          '[data-favorite-board="Gossiping"]',
        )!;
        act(() => {
          firstRow.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
          );
        });
        const batchBtn = Array.from(
          mounted.container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
        ).find((b) => b.textContent?.includes('批次拖曳排序'))!;
        expect(batchBtn).toBeTruthy();

        act(() => {
          batchBtn.click();
        });

        // Verify clean batch-reorder UI: compact 完成 pill, 4 ≡ handles, 4 × remove icons, ZERO ↑/↓/🗑 row wall!
        expect(mounted.container.querySelector('[role="dialog"]')).toBeNull();
        const donePill = mounted.container.querySelector<HTMLButtonElement>(
          '[aria-label="完成排序"]',
        )!;
        expect(donePill).not.toBeNull();
        expect(donePill.textContent).toContain('完成');
        expect(mounted.container.querySelectorAll('[data-drag-handle]')).toHaveLength(4);
        expect(mounted.container.querySelectorAll('[aria-label^="移出我的最愛"]')).toHaveLength(4);
        expect(mounted.container.querySelector('[aria-label^="上移"]')).toBeNull();
        expect(mounted.container.querySelector('[aria-label^="下移"]')).toBeNull();
        expect(mounted.container.querySelector('[aria-label^="移除最愛"]')).toBeNull();

        // PTR and horizontal swipe are disabled in batch-reorder mode
        const scrollEl = mounted.container.querySelector('.overflow-y-auto')!;
        act(() => {
          dispatchTouch(scrollEl, 'touchstart', 260, 200);
          dispatchTouch(scrollEl, 'touchmove', 230, 202);
          dispatchTouch(scrollEl, 'touchmove', 140, 204);
          dispatchTouch(scrollEl, 'touchend', 140, 204);
        });
        expect(onTabChange).not.toHaveBeenCalled();

        act(() => {
          dispatchTouch(scrollEl, 'touchstart', 180, 40);
          dispatchTouch(scrollEl, 'touchmove', 180, 180);
          dispatchTouch(scrollEl, 'touchend', 180, 180);
        });
        expect(onRefreshHot).not.toHaveBeenCalled();

        // 0ms immediate drag via ≡ handle on Stock (index 2) up to index 0 (NO timer advance!)
        const stockHandle = mounted.container.querySelector<HTMLButtonElement>(
          '[data-drag-handle="Stock"]',
        )!;
        act(() => {
          dispatchTouch(stockHandle, 'touchstart', 24, 140);
        });
        // Live drag starts IMMEDIATELY at 0ms!
        expect(
          mounted.container
            .querySelector('[data-favorite-board="Stock"]')
            ?.getAttribute('data-dragging'),
        ).toBe('true');

        act(() => {
          dispatchTouch(window, 'touchmove', 24, 20); // -120px -> index 0
          dispatchTouch(window, 'touchend', 24, 20);
        });
        expect(mounted.container.querySelector('[role="dialog"]')).toBeNull();
        expect(getFavoriteBoardOrder(mounted.container)).toEqual([
          'Stock',
          'Gossiping',
          'C_Chat',
          'NBA',
        ]);

        // Remove NBA via single right × button
        const removeNbaBtn = mounted.container.querySelector<HTMLButtonElement>(
          '[aria-label="移出我的最愛 NBA"]',
        )!;
        act(() => {
          dispatchTouch(removeNbaBtn, 'touchstart', 280, 200);
          removeNbaBtn.click();
        });
        expect(getFavoriteBoardOrder(mounted.container)).toEqual(['Stock', 'Gossiping', 'C_Chat']);

        // Android Back exits batch-reorder mode cleanly and hides 完成 pill
        act(() => {
          expect(dispatchBackButton()).toBe(true);
        });
        expect(mounted.container.querySelector('[aria-label="完成排序"]')).toBeNull();
        expect(mounted.container.querySelector('[data-drag-handle]')).toBeNull();

        // Re-enter batch mode and exit via 完成 pill
        const rowAfter = mounted.container.querySelector<HTMLElement>(
          '[data-favorite-board="Stock"]',
        )!;
        vi.advanceTimersByTime(1_000);
        act(() => {
          rowAfter.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
          );
        });
        const reenterBatch = Array.from(
          mounted.container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
        ).find((b) => b.textContent?.includes('批次拖曳排序'))!;
        act(() => {
          reenterBatch.click();
        });
        expect(mounted.container.querySelector('[aria-label="完成排序"]')).not.toBeNull();

        act(() => {
          mounted.container.querySelector<HTMLButtonElement>('[aria-label="完成排序"]')!.click();
        });
        expect(mounted.container.querySelector('[aria-label="完成排序"]')).toBeNull();
        expect(mounted.container.querySelector('[data-drag-handle]')).toBeNull();
      } finally {
        mounted.unmount();
      }
    });

    it('hides 移至最愛頂端 and 批次拖曳排序 when only 1 favorite remains and auto-scrolls near container edges while dragging', () => {
      vi.useFakeTimers();

      // 1. Single favorite hides both 移至最愛頂端 and 批次拖曳排序
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          favorites: ['Gossiping'],
        }),
      );
      const singleMounted = mountBoardsPanel();
      try {
        const onlyRow = singleMounted.container.querySelector<HTMLElement>(
          '[data-favorite-board="Gossiping"]',
        )!;
        act(() => {
          onlyRow.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
          );
        });
        const dialog = singleMounted.container.querySelector<HTMLElement>('[role="dialog"]')!;
        expect(dialog).not.toBeNull();
        expect(dialog.textContent).not.toContain('移至最愛頂端');
        expect(dialog.textContent).not.toContain('批次拖曳排序');
        expect(dialog.textContent).toContain('移出我的最愛');
      } finally {
        singleMounted.unmount();
      }

      // 2. Smooth edge auto-scroll when dragging within 56px of scroll container bottom/top
      const rafCallbacks: FrameRequestCallback[] = [];
      const rafSpy = vi
        .spyOn(window, 'requestAnimationFrame')
        .mockImplementation((cb: FrameRequestCallback) => {
          rafCallbacks.push(cb);
          return rafCallbacks.length;
        });
      const cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          favorites: ['Gossiping', 'C_Chat', 'Stock', 'NBA', 'Baseball', 'iOS', 'Soft_Job'],
        }),
      );
      const scrollMounted = mountBoardsPanel();
      try {
        const scrollEl = scrollMounted.container.querySelector<HTMLDivElement>('.overflow-y-auto')!;
        Object.defineProperty(scrollEl, 'clientHeight', { configurable: true, value: 300 });
        Object.defineProperty(scrollEl, 'scrollHeight', { configurable: true, value: 700 });
        scrollEl.scrollTop = 0;
        vi.spyOn(scrollEl, 'getBoundingClientRect').mockReturnValue({
          top: 100,
          bottom: 400,
          left: 0,
          right: 320,
          width: 320,
          height: 300,
          x: 0,
          y: 100,
          toJSON: () => ({}),
        });

        const firstRow = scrollMounted.container.querySelector<HTMLElement>(
          '[data-favorite-board="Gossiping"]',
        )!;
        act(() => {
          dispatchPointer(firstRow, 'pointerdown', 120, 120, { pointerType: 'mouse' });
          vi.advanceTimersByTime(FAV_LONG_PRESS_DELAY_MS);
          // Move pointer to y=380 (20px from bottom edge 400 -> inside 56px auto-scroll zone)
          dispatchPointer(window, 'pointermove', 120, 380, { pointerType: 'mouse' });
        });

        // Drive 3 animation frames and verify scrollTop advances smoothly
        act(() => {
          for (let i = 0; i < 3; i++) {
            const cb = rafCallbacks.shift();
            cb?.(i * 16);
          }
        });
        expect(scrollEl.scrollTop).toBeGreaterThan(0);

        // Move pointer to y=115 (15px from top edge 100 -> inside 56px top auto-scroll zone)
        const scrolledDown = scrollEl.scrollTop;
        act(() => {
          dispatchPointer(window, 'pointermove', 120, 115, { pointerType: 'mouse' });
          for (let i = 0; i < 3; i++) {
            const cb = rafCallbacks.shift();
            cb?.(100 + i * 16);
          }
        });
        expect(scrollEl.scrollTop).toBeLessThan(scrolledDown);

        // Release cleanly cancels RAF loop
        act(() => {
          dispatchPointer(window, 'pointerup', 120, 115, { pointerType: 'mouse' });
        });
        expect(cancelRafSpy).toHaveBeenCalled();
      } finally {
        rafSpy.mockRestore();
        cancelRafSpy.mockRestore();
        scrollMounted.unmount();
      }
    });
  });

  describe('PTT favorite folders (favoriteTree persistence & mutations)', () => {
    const SAMPLE_TREE: FavoriteTreeNode[] = [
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
      { kind: 'board', board: 'C_Chat', pttIndex: 3 },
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
      { kind: 'board', board: 'NBA', pttIndex: 5 },
    ];

    function flushStorage() {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    }

    it('persists favoriteTree via syncPttFavorites, derives flattened boards when empty, and restores on cold launch', () => {
      const mounted1 = mountStore();
      try {
        expect(mounted1.store.favoriteTree).toBeNull();

        act(() => {
          mounted1.store.syncPttFavorites('james4141989', [], SAMPLE_TREE);
        });

        expect(mounted1.store.isPttFavorites).toBe(true);
        expect(mounted1.store.favoriteTree).toEqual(SAMPLE_TREE);
        expect(mounted1.store.favorites).toEqual([
          'Gossiping',
          'Stock',
          'Option',
          'C_Chat',
          'Soft_Job',
          'iOS',
          'NBA',
        ]);
        expect(mounted1.store.isFavorite('Stock')).toBe(true);
        expect(mounted1.store.isFavorite('iOS')).toBe(true);

        flushStorage();
      } finally {
        mounted1.unmount();
      }

      const mounted2 = mountStore();
      try {
        expect(mounted2.store.isPttFavorites).toBe(true);
        expect(mounted2.store.pttFavoritesOwner).toBe('james4141989');
        expect(mounted2.store.favoriteTree).toEqual(SAMPLE_TREE);
      } finally {
        mounted2.unmount();
      }
    });

    it('preserves all folder nodes across add, remove, reorder, and rollback mutations', async () => {
      let rejectAdd!: (err: Error) => void;
      const addFavoriteBoard = vi.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectAdd = reject;
          }),
      );
      const removeFavoriteBoard = vi.fn(async () => {});
      const mounted = mountStore({
        getAuthenticatedUser: () => 'james4141989',
        addFavoriteBoard,
        removeFavoriteBoard,
      });

      try {
        act(() => {
          mounted.store.syncPttFavorites(
            'james4141989',
            ['Gossiping', 'Stock', 'Option', 'C_Chat', 'Soft_Job', 'iOS', 'NBA'],
            SAMPLE_TREE,
          );
        });

        // 1. Add top-level board appends to tree while preserving folders intact
        act(() => {
          mounted.store.toggleFavorite('Baseball');
        });
        expect(mounted.store.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator'))).toEqual([
          'Gossiping',
          '投資理財',
          'C_Chat',
          '科技開發',
          'NBA',
          'Baseball',
        ]);

        // Rollback on add failure removes Baseball and keeps all folders intact
        await act(async () => {
          rejectAdd(new Error('PTT 拒絕'));
          await Promise.resolve();
        });
        expect(mounted.store.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator'))).toEqual([
          'Gossiping',
          '投資理財',
          'C_Chat',
          '科技開發',
          'NBA',
        ]);

        // 2. Remove top-level board removes matching board and keeps all folders intact
        act(() => {
          mounted.store.toggleFavorite('C_Chat');
        });
        expect(mounted.store.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator'))).toEqual([
          'Gossiping',
          '投資理財',
          '科技開發',
          'NBA',
        ]);
        expect(mounted.store.favoriteTree?.filter((n) => n.kind === 'folder')).toHaveLength(2);

        // 3. Reordering top-level boards (moveFavoriteToTop) splices the board node (matching pttbbs M & drag preview) while preserving all folders intact
        act(() => {
          mounted.store.moveFavoriteToTop('NBA');
        });
        expect(mounted.store.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator'))).toEqual([
          'NBA',
          'Gossiping',
          '投資理財',
          '科技開發',
        ]);
        const techFolder = mounted.store.favoriteTree?.find(
          (n) => n.kind === 'folder' && n.title === '科技開發',
        );
        expect(techFolder).toEqual(SAMPLE_TREE[3]);
      } finally {
        mounted.unmount();
      }
    });

    it('derives favorites from favoriteTree even when boards is top-level-only and reconciles same-owner flat sync without dropping folders', () => {
      const mounted = mountStore();
      try {
        // 1. Passing top-level-only boards alongside SAMPLE_TREE still flattens all subfolder boards
        act(() => {
          mounted.store.syncPttFavorites(
            'james4141989',
            ['Gossiping', 'C_Chat', 'NBA'],
            SAMPLE_TREE,
          );
        });
        expect(mounted.store.favorites).toEqual([
          'Gossiping',
          'Stock',
          'Option',
          'C_Chat',
          'Soft_Job',
          'iOS',
          'NBA',
        ]);
        expect(mounted.store.isFavorite('Stock')).toBe(true);
        expect(mounted.store.isFavorite('iOS')).toBe(true);

        // 2. Omitting tree (`undefined`) for same owner reconciles top-level boards & preserves all folders
        act(() => {
          mounted.store.syncPttFavorites('james4141989', ['Gossiping', 'C_Chat', 'NBA', 'Baseball']);
        });
        expect(mounted.store.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator'))).toEqual([
          'Gossiping',
          '投資理財',
          'C_Chat',
          '科技開發',
          'NBA',
          'Baseball',
        ]);
        expect(mounted.store.favorites).toEqual([
          'Gossiping',
          'Stock',
          'Option',
          'C_Chat',
          'Soft_Job',
          'iOS',
          'NBA',
          'Baseball',
        ]);

        // 3. Explicit null clears favoriteTree (flat fallback)
        act(() => {
          mounted.store.syncPttFavorites('james4141989', ['Gossiping', 'NBA'], null);
        });
        expect(mounted.store.favoriteTree).toBeNull();
        expect(mounted.store.favorites).toEqual(['Gossiping', 'NBA']);
      } finally {
        mounted.unmount();
      }
    });

    it('sends 0-based top-level index to moveBoard and preserves subfolder boards across canonical return & chained rollback', async () => {
      const resolvers: Array<(res?: string[]) => void> = [];
      const rejectors: Array<(err: Error) => void> = [];
      const moveBoard = vi.fn(
        () =>
          new Promise<string[] | void>((resolve, reject) => {
            resolvers.push(resolve);
            rejectors.push(reject);
          }),
      );
      const mounted = mountStore({
        getAuthenticatedUser: () => 'james4141989',
        isConnected: () => true,
        moveBoard,
      });

      const tree: FavoriteTreeNode[] = [
        { kind: 'board', board: 'Gossiping' },
        {
          kind: 'folder',
          title: '投資理財',
          items: [
            { kind: 'board', board: 'Stock' },
            { kind: 'board', board: 'Option' },
          ],
        },
        { kind: 'board', board: 'C_Chat' },
        { kind: 'board', board: 'NBA' },
      ];

      try {
        act(() => {
          mounted.store.syncPttFavorites('james4141989', [], tree);
        });
        // Flattened: ['Gossiping'(0), 'Stock'(1), 'Option'(2), 'C_Chat'(3), 'NBA'(4)]
        // Top-level: ['Gossiping'(0), 'C_Chat'(1), 'NBA'(2)]

        // Move 1: NBA (top 2) -> C_Chat (top 1) => must send bbsToIndex = 1!
        act(() => {
          mounted.store.reorderFavorite(2, 1);
        });
        expect(moveBoard).toHaveBeenCalledTimes(1);
        expect(moveBoard).toHaveBeenLastCalledWith('NBA', 1);
        expect(mounted.store.favorites).toEqual(['Gossiping', 'Stock', 'Option', 'NBA', 'C_Chat']);

        // Move 2 (chained while Move 1 in flight): Gossiping (top 0) -> NBA (top 1) => bbsToIndex = 1!
        act(() => {
          mounted.store.reorderFavorite(0, 1);
        });

        // Move 1 succeeds returning TOP-LEVEL-ONLY canonical array ['Gossiping', 'NBA', 'C_Chat']
        await act(async () => {
          resolvers[0]?.(['Gossiping', 'NBA', 'C_Chat']);
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(moveBoard).toHaveBeenCalledTimes(2);
        expect(moveBoard).toHaveBeenLastCalledWith('Gossiping', 1);

        // Move 2 fails -> rolls back cleanly to Move 1's state WITH subfolder boards intact!
        await act(async () => {
          rejectors[1]?.(new Error('PTT 連線中斷'));
          await Promise.resolve();
          await Promise.resolve();
        });

        expect(mounted.store.favorites).toEqual(['Gossiping', 'Stock', 'Option', 'NBA', 'C_Chat']);
        expect(mounted.store.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator'))).toEqual([
          'Gossiping',
          '投資理財',
          'NBA',
          'C_Chat',
        ]);
        expect(mounted.store.isFavorite('Stock')).toBe(true);
        expect(mounted.store.isFavorite('Option')).toBe(true);
      } finally {
        mounted.unmount();
      }
    });

    it('blocks removing folder-only boards with clear error message and handles dual-present boards safely', async () => {
      let rejectRemove!: (err: Error) => void;
      const removeFavoriteBoard = vi.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectRemove = reject;
          }),
      );
      const onError = vi.fn();
      const mounted = mountStore({
        getAuthenticatedUser: () => 'james4141989',
        isConnected: () => true,
        removeFavoriteBoard,
        onError,
      });

      const dualTree: FavoriteTreeNode[] = [
        { kind: 'board', board: 'Gossiping' },
        {
          kind: 'folder',
          title: '投資理財',
          items: [
            { kind: 'board', board: 'Stock' },
            { kind: 'board', board: 'Option' },
          ],
        },
        { kind: 'board', board: 'Stock' }, // dual-present: top-level AND inside folder
      ];

      try {
        act(() => {
          mounted.store.syncPttFavorites('james4141989', [], dualTree);
        });

        // 1. Folder-only board (`Option`): must NOT remove, must NOT call BBS, must show clear error
        act(() => {
          mounted.store.toggleFavorite('Option');
        });
        expect(removeFavoriteBoard).not.toHaveBeenCalled();
        expect(mounted.store.isFavorite('Option')).toBe(true);
        expect(mounted.favoriteSyncState.phase).toBe('error');
        expect(mounted.favoriteSyncState.message).toBe('此看板位於自訂目錄內，請於 PTT 調整目錄');
        expect(onError).toHaveBeenCalledWith(
          '此看板位於自訂目錄內，請於 PTT 調整目錄',
          'Option',
          'remove',
        );

        // 2. Dual-present board (`Stock`): removes top-level node only, keeps folder copy in favorites!
        act(() => {
          mounted.store.toggleFavorite('Stock');
        });
        expect(removeFavoriteBoard).toHaveBeenCalledWith('Stock');
        expect(mounted.store.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator'))).toEqual([
          'Gossiping',
          '投資理財',
        ]);
        expect(mounted.store.isFavorite('Stock')).toBe(true);

        // If PTT delete rejects, top-level Stock is restored in favoriteTree
        await act(async () => {
          rejectRemove(new Error('刪除失敗'));
          await Promise.resolve();
        });
        expect(mounted.store.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator'))).toEqual([
          'Gossiping',
          '投資理財',
          'Stock',
        ]);
      } finally {
        mounted.unmount();
      }
    });

    it('clears favoriteTree on flat sync fallback, account switch without tree, and clearPttFavorites', () => {
      const mounted = mountStore();
      try {
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping', 'Stock'], SAMPLE_TREE);
        });
        expect(mounted.store.favoriteTree).not.toBeNull();

        // Account switch without tree clears previous user's tree
        act(() => {
          mounted.store.syncPttFavorites('bob', ['NBA', 'Baseball']);
        });
        expect(mounted.store.pttFavoritesOwner).toBe('bob');
        expect(mounted.store.favoriteTree).toBeNull();

        // Re-set tree then logout
        act(() => {
          mounted.store.syncPttFavorites('bob', ['Gossiping'], SAMPLE_TREE);
        });
        expect(mounted.store.favoriteTree).not.toBeNull();

        act(() => {
          mounted.store.clearPttFavorites();
        });
        expect(mounted.store.favoriteTree).toBeNull();
        expect(mounted.store.isPttFavorites).toBe(false);
      } finally {
        mounted.unmount();
      }
    });

    it('loads legacy localStorage without pttFavoriteTree and recovers cleanly from malformed pttFavoriteTree', () => {
      // Legacy localStorage with pttFavorites but no pttFavoriteTree field
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          pttFavoritesOwner: 'legacyUser',
          pttFavorites: ['Gossiping', 'Stock'],
        }),
      );
      const legacyMounted = mountStore();
      try {
        expect(legacyMounted.store.isPttFavorites).toBe(true);
        expect(legacyMounted.store.favorites).toEqual(['Gossiping', 'Stock']);
        expect(legacyMounted.store.favoriteTree).toBeNull();
      } finally {
        legacyMounted.unmount();
      }

      // Malformed pttFavoriteTree payload
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          pttFavoritesOwner: 'corruptTreeUser',
          pttFavorites: ['Gossiping', 'Stock'],
          pttFavoriteTree: ['not-a-node', { kind: 'unknown' }],
        }),
      );
      const malformedMounted = mountStore();
      try {
        expect(malformedMounted.store.isPttFavorites).toBe(true);
        expect(malformedMounted.store.favorites).toEqual(['Gossiping', 'Stock']);
        expect(malformedMounted.store.favoriteTree).toBeNull();
      } finally {
        malformedMounted.unmount();
      }
    });
  });

  describe('hotGroupSort setting', () => {
    it('defaults to "hot" for fresh, legacy, and invalid persisted values, and preserves valid values', () => {
      // 1. Fresh state
      const fresh = mountStore();
      try {
        expect(fresh.store.settings.hotGroupSort).toBe('hot');
      } finally {
        fresh.unmount();
      }

      // 2. Legacy state without hotGroupSort
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          settings: { theme: 'dark', hotFeedLayout: 'by-board' },
        }),
      );
      const legacy = mountStore();
      try {
        expect(legacy.store.settings.hotGroupSort).toBe('hot');
      } finally {
        legacy.unmount();
      }

      // 3. Invalid hotGroupSort value falls back to 'hot'
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          settings: { hotGroupSort: 'alphabetical' },
        }),
      );
      const invalid = mountStore();
      try {
        expect(invalid.store.settings.hotGroupSort).toBe('hot');
      } finally {
        invalid.unmount();
      }

      // 4. Valid values ('favorites', 'popularity') hydrate and updateSettings persists
      vi.useFakeTimers();
      try {
        for (const valid of ['favorites', 'popularity', 'hot'] as const) {
          window.localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify({
              settings: { hotGroupSort: valid },
            }),
          );
          const mounted = mountStore();
          try {
            expect(mounted.store.settings.hotGroupSort).toBe(valid);
          } finally {
            mounted.unmount();
          }
        }

        const updater = mountStore();
        try {
          act(() => {
            updater.store.updateSettings({ hotGroupSort: 'popularity' });
          });
          expect(updater.store.settings.hotGroupSort).toBe('popularity');
          act(() => {
            vi.advanceTimersByTime(350);
          });
          const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}') as {
            settings?: { hotGroupSort?: string };
          };
          expect(saved.settings?.hotGroupSort).toBe('popularity');
        } finally {
          updater.unmount();
        }
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('fontScale, articleFontScale, hideHotThumbnails & pushColorStyle settings', () => {
    it('exports expected constants and clamps/maps font scale helpers accurately', () => {
      expect(FONT_SCALE_MIN).toBe(75);
      expect(FONT_SCALE_MAX).toBe(150);
      expect(FONT_SCALE_STEP).toBe(5);
      expect(DEFAULT_FONT_SCALE).toBe(100);

      expect(clampFontScale(50)).toBe(75);
      expect(clampFontScale(75)).toBe(75);
      expect(clampFontScale(77)).toBe(75);
      expect(clampFontScale(78)).toBe(80);
      expect(clampFontScale(103)).toBe(105);
      expect(clampFontScale(199)).toBe(150);
      expect(clampFontScale(Number.NaN)).toBe(100);
      expect(clampFontScale(Number.POSITIVE_INFINITY)).toBe(100);

      expect(legacyFontSizeToScale('sm')).toBe(85);
      expect(legacyFontSizeToScale('md')).toBe(100);
      expect(legacyFontSizeToScale('lg')).toBe(115);
      expect(legacyFontSizeToScale('xl')).toBe(130);

      expect(scaleToLegacyFontSize(75)).toBe('sm');
      expect(scaleToLegacyFontSize(92)).toBe('sm');
      expect(scaleToLegacyFontSize(93)).toBe('md');
      expect(scaleToLegacyFontSize(107)).toBe('md');
      expect(scaleToLegacyFontSize(108)).toBe('lg');
      expect(scaleToLegacyFontSize(122)).toBe('lg');
      expect(scaleToLegacyFontSize(123)).toBe('xl');
      expect(scaleToLegacyFontSize(150)).toBe('xl');
    });

    it('migrates legacy fontSize and ultra thumbnail opt-out, clamps/validates persisted values, syncs CSS vars, and persists updates', () => {
      // 1. Fresh defaults
      const fresh = mountStore();
      try {
        expect(fresh.store.settings.fontScale).toBe(100);
        expect(fresh.store.settings.fontSize).toBe('md');
        expect(fresh.store.settings.articleFontScale).toBeNull();
        expect(fresh.store.settings.pushColorStyle).toBe('modern');
        expect(fresh.store.settings.hideHotThumbnails).toBe(false);
        expect('listDensity' in fresh.store.settings).toBe(false);
        expect('compactList' in fresh.store.settings).toBe(false);
        expect(document.documentElement.style.getPropertyValue('--list-font-scale')).toBe('1');
        expect(document.documentElement.style.getPropertyValue('--article-font-scale')).toBe('1');
      } finally {
        fresh.unmount();
      }

      // 2. Legacy fontSize & comfortable/compact hideHotThumbnailsInUltra (does not hide thumbnails for non-ultra users)
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          settings: { fontSize: 'lg', listDensity: 'comfortable', compactList: true, hideHotThumbnailsInUltra: true },
        }),
      );
      const legacy = mountStore();
      try {
        expect(legacy.store.settings.fontScale).toBe(115);
        expect(legacy.store.settings.fontSize).toBe('lg');
        expect(legacy.store.settings.hideHotThumbnails).toBe(false);
        expect(document.documentElement.style.getPropertyValue('--list-font-scale')).toBe('1.15');
        expect(document.documentElement.style.getPropertyValue('--article-font-scale')).toBe('1.15');
      } finally {
        legacy.unmount();
      }

      // 2b. Legacy ultra density with default/true hideHotThumbnailsInUltra migrates to hideHotThumbnails: true
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ settings: { listDensity: 'ultra' } }),
      );
      const legacyUltra = mountStore();
      try {
        expect(legacyUltra.store.settings.hideHotThumbnails).toBe(true);
      } finally {
        legacyUltra.unmount();
      }

      // 3. Explicit fontScale wins over mismatched legacy fontSize, clamps out-of-range, and explicit hideHotThumbnailsInUltra: false stays false
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          settings: {
            fontScale: 162,
            fontSize: 'sm',
            articleFontScale: 92,
            pushColorStyle: 'classic',
            listDensity: 'ultra',
            hideHotThumbnailsInUltra: false,
          },
        }),
      );
      const explicit = mountStore();
      try {
        expect(explicit.store.settings.fontScale).toBe(150);
        expect(explicit.store.settings.fontSize).toBe('xl');
        expect(explicit.store.settings.articleFontScale).toBe(90);
        expect(explicit.store.settings.pushColorStyle).toBe('classic');
        expect(explicit.store.settings.hideHotThumbnails).toBe(false);
        expect(document.documentElement.style.getPropertyValue('--list-font-scale')).toBe('1.5');
        expect(document.documentElement.style.getPropertyValue('--article-font-scale')).toBe('0.9');

        act(() => {
          explicit.store.updateSettings({ fontScale: 88, articleFontScale: null });
        });
        expect(explicit.store.settings.fontScale).toBe(90);
        expect(explicit.store.settings.fontSize).toBe('sm');
        expect(explicit.store.settings.articleFontScale).toBeNull();
        expect(document.documentElement.style.getPropertyValue('--article-font-scale')).toBe('0.9');

        act(() => {
          explicit.store.updateSettings({ hideHotThumbnails: true, pushColorStyle: 'modern' });
        });
        expect(explicit.store.settings.hideHotThumbnails).toBe(true);
        expect(explicit.store.settings.pushColorStyle).toBe('modern');
      } finally {
        explicit.unmount();
      }

      const persisted = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}') as {
        settings?: Record<string, unknown>;
      };
      expect(persisted.settings?.fontScale).toBe(90);
      expect(persisted.settings?.articleFontScale).toBeNull();
      expect(persisted.settings?.hideHotThumbnails).toBe(true);
      expect(persisted.settings?.pushColorStyle).toBe('modern');
      expect('listDensity' in (persisted.settings ?? {})).toBe(false);
    });
  });

  describe('favorite sync epoch/rollback guards & duplicate-board top-level reorder (#19)', () => {
    it('prevents a stale-epoch toggle settlement (same seq after account switch/logout) from clearing the new epoch pending op', async () => {
      let currentUser = 'alice';
      const resolvers: Array<() => void> = [];
      const rejectors: Array<(err: Error) => void> = [];
      const addFavoriteBoard = vi.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            resolvers.push(resolve);
            rejectors.push(reject);
          }),
      );
      const mounted = mountStore({
        getSignedInUser: () => currentUser,
        isConnected: () => true,
        addFavoriteBoard,
      });

      try {
        // Epoch 0: alice toggles Stock ON (seq 1)
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping']);
        });
        act(() => {
          mounted.store.toggleFavorite('Stock');
        });
        expect(mounted.store.favorites).toEqual(['Gossiping', 'Stock']);

        // Logout & switch to bob (increments moveQueueEpochRef and clears favoriteOpSeqRef)
        act(() => {
          mounted.store.clearPttFavorites();
        });
        currentUser = 'bob';
        act(() => {
          mounted.store.syncPttFavorites('bob', ['NBA']);
        });
        // Epoch 1: bob ALSO toggles Stock ON (gets seq 1 again!)
        act(() => {
          mounted.store.toggleFavorite('Stock');
        });
        expect(mounted.store.favorites).toEqual(['NBA', 'Stock']);
        expect(mounted.favoriteSyncState.phase).toBe('saving');

        // Stale epoch-0 rejection from alice settles with same seq=1 -> MUST NOT clear bob's pending op or rollback bob's Stock!
        await act(async () => {
          rejectors[0]?.(new Error('stale alice failure'));
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['NBA', 'Stock']);
        expect(mounted.favoriteSyncState.phase).toBe('saving');

        // Background sync for bob without Stock MUST still preserve bob's in-flight pending Stock
        act(() => {
          mounted.store.syncPttFavorites('bob', ['NBA']);
        });
        expect(mounted.store.favorites).toEqual(['NBA', 'Stock']);

        // Resolve bob's op cleanly
        await act(async () => {
          resolvers[1]?.();
          await Promise.resolve();
        });
        expect(mounted.favoriteSyncState.phase).toBe('saved');
      } finally {
        mounted.unmount();
      }
    });

    it('increments favoriteMutationVersionRef on toggleFavorite rollback so an older in-flight moveBoard canonical return cannot resurrect the rolled-back board', async () => {
      let rejectAdd!: (err: Error) => void;
      let resolveMove!: (boards: string[]) => void;
      const addFavoriteBoard = vi.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectAdd = reject;
          }),
      );
      const moveBoard = vi.fn(
        () =>
          new Promise<string[]>((resolve) => {
            resolveMove = resolve;
          }),
      );
      const mounted = mountStore({
        getSignedInUser: () => 'alice',
        isConnected: () => true,
        addFavoriteBoard,
        moveBoard,
      });

      try {
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping', 'C_Chat']);
        });
        // Add Stock optimistically (in flight), then reorder Gossiping -> 1 (captures version after add)
        act(() => {
          mounted.store.toggleFavorite('Stock');
          mounted.store.reorderFavorite(0, 1);
        });
        expect(mounted.store.favorites).toEqual(['C_Chat', 'Gossiping', 'Stock']);

        // Add rejects -> rolls back Stock and MUST bump favoriteMutationVersionRef
        await act(async () => {
          rejectAdd(new Error('add rejected'));
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['C_Chat', 'Gossiping']);

        // Move resolves with a stale canonical array still containing Stock -> must NOT overwrite rollback!
        await act(async () => {
          resolveMove(['C_Chat', 'Gossiping', 'Stock']);
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['C_Chat', 'Gossiping']);
      } finally {
        mounted.unmount();
      }
    });

    it('surfaces an informative sync error and never mutates guestFavorites when signed in with pttFavorites === null', () => {
      const addFavoriteBoard = vi.fn(async () => {});
      const moveBoard = vi.fn(async () => []);
      const onError = vi.fn();
      const mounted = mountStore({
        getSignedInUser: () => 'alice',
        isConnected: () => true,
        addFavoriteBoard,
        moveBoard,
        onError,
      });

      try {
        const guestBefore = [...mounted.store.guestFavorites];
        act(() => {
          mounted.store.toggleFavorite('MacShop');
        });
        expect(mounted.store.guestFavorites).toEqual(guestBefore);
        expect(mounted.store.pttFavorites).toBeNull();
        expect(addFavoriteBoard).not.toHaveBeenCalled();
        expect(mounted.favoriteSyncState.phase).toBe('error');
        expect(mounted.favoriteSyncState.message).toBe('尚未同步 PTT 我的最愛，請稍候再試');

        act(() => {
          mounted.store.reorderFavorite(0, 2);
        });
        expect(mounted.store.guestFavorites).toEqual(guestBefore);
        expect(moveBoard).not.toHaveBeenCalled();
        expect(mounted.favoriteSyncState.phase).toBe('error');
        expect(mounted.favoriteSyncState.action).toBe('move');
        expect(mounted.favoriteSyncState.message).toBe('尚未同步 PTT 我的最愛，請稍候再試');

        act(() => {
          mounted.store.moveFavoriteToTop(guestBefore[3]);
        });
        expect(mounted.store.guestFavorites).toEqual(guestBefore);
        expect(moveBoard).not.toHaveBeenCalled();
        expect(onError).toHaveBeenCalledTimes(3);
      } finally {
        mounted.unmount();
      }
    });

    it('moves a duplicate board (in earlier folder and top-level) via moveFavoriteToTop and reorderFavorite strictly in top-level index space', async () => {
      const moveBoard = vi.fn(async () => undefined);
      const mounted = mountStore({
        getSignedInUser: () => 'alice',
        isConnected: () => true,
        moveBoard,
      });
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

      try {
        act(() => {
          mounted.store.syncPttFavorites('alice', [], dupTree);
        });
        // Flattened favorites puts Stock at index 0 because of 常用 folder, while top-level is [Gossiping(0), Stock(1), NBA(2)]
        expect(mounted.store.favorites).toEqual(['Stock', 'Gossiping', 'NBA']);

        act(() => {
          mounted.store.moveFavoriteToTop('Stock');
        });
        expect(
          mounted.store.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator')),
        ).toEqual(['常用', 'Stock', 'Gossiping', 'NBA']);
        expect(mounted.store.favoriteTree?.[0]).toEqual(dupTree[0]);
        expect(moveBoard).toHaveBeenCalledWith('Stock', 0);

        await act(async () => {
          await Promise.resolve();
        });

        // Move top-level Stock (0) below NBA (2)
        act(() => {
          mounted.store.reorderFavorite(0, 2);
        });
        expect(
          mounted.store.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator')),
        ).toEqual(['常用', 'Gossiping', 'NBA', 'Stock']);
        expect(mounted.store.favoriteTree?.[0]).toEqual(dupTree[0]);
        expect(moveBoard).toHaveBeenLastCalledWith('Stock', 2);
      } finally {
        mounted.unmount();
      }
    });

    it('marks queued moves hadToggleAfter on toggleFavorite rollback so failed add + failed move never resurrects the board (APP-3)', async () => {
      vi.useFakeTimers();
      let rejectAdd!: (err: Error) => void;
      let rejectMove!: (err: Error) => void;
      const addFavoriteBoard = vi.fn(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectAdd = reject;
          }),
      );
      const moveBoard = vi.fn(
        () =>
          new Promise<string[]>((_resolve, reject) => {
            rejectMove = reject;
          }),
      );
      const mounted = mountStore({
        getSignedInUser: () => 'alice',
        isConnected: () => true,
        addFavoriteBoard,
        moveBoard,
      });

      try {
        act(() => {
          mounted.store.syncPttFavorites('alice', ['Gossiping', 'C_Chat']);
        });
        act(() => {
          mounted.store.toggleFavorite('Stock');
          mounted.store.reorderFavorite(2, 0);
        });
        expect(mounted.store.favorites).toEqual(['Stock', 'Gossiping', 'C_Chat']);

        // Add rejects -> rolls back Stock and marks queued move hadToggleAfter = true
        await act(async () => {
          rejectAdd(new Error('add failed'));
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['Gossiping', 'C_Chat']);

        // Queued move('Stock', 0) then rejects -> MUST NOT restore prevOrder containing Stock!
        await act(async () => {
          rejectMove(new Error('board not found'));
          await Promise.resolve();
        });
        expect(mounted.store.favorites).toEqual(['Gossiping', 'C_Chat']);
        act(() => {
          vi.advanceTimersByTime(400);
        });
        const persisted = JSON.parse(window.localStorage.getItem('minptt_state_v1') || '{}') as {
          pttFavorites?: string[];
        };
        expect(persisted.pttFavorites).toEqual(['Gossiping', 'C_Chat']);
      } finally {
        mounted.unmount();
        vi.useRealTimers();
      }
    });

    it('splices top-level board across a folder ([A, F, B] -> [F, B, A]) without snapping back after canonical moveBoard return (UI-9)', async () => {
      const folder: FavoriteTreeNode = {
        kind: 'folder',
        title: '我的目錄',
        items: [{ kind: 'board', board: 'Stock' }],
      };
      const initialTree: FavoriteTreeNode[] = [
        { kind: 'board', board: 'Alpha' },
        folder,
        { kind: 'board', board: 'Beta' },
      ];
      let cachedTree: FavoriteTreeNode[] | null = initialTree;
      let resolveMove!: (boards: string[]) => void;
      const moveBoard = vi.fn(
        () =>
          new Promise<string[]>((resolve) => {
            resolveMove = resolve;
          }),
      );
      const mounted = mountStore({
        getSignedInUser: () => 'alice',
        isConnected: () => true,
        moveBoard,
        getCachedFavoriteTree: () => cachedTree,
      });

      try {
        act(() => {
          mounted.store.syncPttFavorites('alice', [], initialTree);
        });

        // Drag Alpha (top 0) past folder to Beta (top 1) -> [我的目錄, Beta, Alpha]
        act(() => {
          mounted.store.reorderFavorite(0, 1);
        });
        expect(
          mounted.store.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator')),
        ).toEqual(['我的目錄', 'Beta', 'Alpha']);

        // Even when moveBoard resolves with top-level-only ['Beta', 'Alpha'] and spliced cached tree, folder stays at index 0
        cachedTree = [folder, { kind: 'board', board: 'Beta' }, { kind: 'board', board: 'Alpha' }];
        await act(async () => {
          resolveMove(['Beta', 'Alpha']);
          await Promise.resolve();
        });
        expect(
          mounted.store.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator')),
        ).toEqual(['我的目錄', 'Beta', 'Alpha']);

        // Also works without getCachedFavoriteTree (null) when dragging backward across a folder
        cachedTree = null;
        act(() => {
          mounted.store.syncPttFavorites('alice', [], initialTree);
        });
        act(() => {
          mounted.store.reorderFavorite(1, 0);
        });
        expect(
          mounted.store.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator')),
        ).toEqual(['Beta', 'Alpha', '我的目錄']);
        await act(async () => {
          resolveMove(['Beta', 'Alpha']);
          await Promise.resolve();
        });
        expect(
          mounted.store.favoriteTree?.map((n) => (n.kind === 'folder' ? n.title : n.kind === 'board' ? n.board : 'separator')),
        ).toEqual(['Beta', 'Alpha', '我的目錄']);
      } finally {
        mounted.unmount();
      }
    });

    it('persists startupPage and readTitleStyle, syncs data-read-style without touching SystemBars, and validates lastVisitedBoard (#50, #51)', () => {
      window.localStorage.setItem(
        'minptt_state_v1',
        JSON.stringify({ settings: { startupPage: 'invalid', readTitleStyle: 'bogus' } }),
      );
      mockState.isNative = true;
      mockState.setStyle.mockClear();
      const mounted = mountStore();
      try {
        expect(mounted.store.settings.startupPage).toBe('hot');
        expect(mounted.store.settings.readTitleStyle).toBe('distinct');
        expect(document.documentElement.getAttribute('data-read-style')).toBe('distinct');
        const callsAfterMount = mockState.setStyle.mock.calls.length;

        act(() => {
          mounted.store.updateSettings({ readTitleStyle: 'subtle', startupPage: 'last_board' });
        });
        expect(mounted.store.settings.readTitleStyle).toBe('subtle');
        expect(mounted.store.settings.startupPage).toBe('last_board');
        expect(document.documentElement.getAttribute('data-read-style')).toBe('subtle');
        expect(mockState.setStyle.mock.calls.length).toBe(callsAfterMount);

        // Invalid values in updateSettings are ignored
        act(() => {
          mounted.store.updateSettings({
            readTitleStyle: 'nope' as unknown as 'distinct',
            startupPage: 'nope' as unknown as 'hot',
          });
        });
        expect(mounted.store.settings.readTitleStyle).toBe('subtle');
        expect(mounted.store.settings.startupPage).toBe('last_board');

        // lastVisitedBoard validation
        writeLastVisitedBoard('_hot');
        writeLastVisitedBoard('..');
        writeLastVisitedBoard('__HOT__');
        expect(readLastVisitedBoard()).toBeNull();
        writeLastVisitedBoard('MobileComm');
        expect(readLastVisitedBoard()).toBe('MobileComm');
      } finally {
        mockState.isNative = false;
        mounted.unmount();
      }
    });

    it('removes multiple bookmarks and history items atomically with case-insensitive board keys', () => {
      const now = Date.now();
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          bookmarks: [
            { id: 'M.100.A.001', board: 'NBA', title: 'BM 1', author: 'a', date: '12/30', savedAt: now },
            { id: 'M.100.A.002', board: 'C_Chat', title: 'BM 2', author: 'b', date: '12/30', savedAt: now - 10 },
            { id: 'M.100.A.003', board: 'Stock', title: 'BM 3', author: 'c', date: '12/30', savedAt: now - 20 },
          ],
          history: [
            { id: 'M.200.A.001', board: 'Gossiping', title: 'H 1', author: 'a', visitedAt: now },
            { id: 'M.200.A.002', board: 'NBA', title: 'H 2', author: 'b', visitedAt: now - 10 },
            { id: 'M.200.A.003', board: 'Baseball', title: 'H 3', author: 'c', visitedAt: now - 20 },
          ],
        }),
      );

      const mounted = mountStore();
      try {
        const prevBookmarks = mounted.store.bookmarks;
        const prevHistory = mounted.store.history;

        // Empty or unknown keys are strict no-ops (preserve array identity)
        act(() => {
          mounted.store.removeBookmarks([]);
          mounted.store.removeBookmarks(['nba:M.999.A.999']);
          mounted.store.removeHistoryItems([]);
          mounted.store.removeHistoryItems(['gossiping:M.999.A.999']);
        });
        expect(mounted.store.bookmarks).toBe(prevBookmarks);
        expect(mounted.store.history).toBe(prevHistory);

        // Mixed-case board prefix removes matching entries while preserving articleId casing
        act(() => {
          mounted.store.removeBookmarks(['nba:M.100.A.001', 'C_CHAT:M.100.A.002']);
          mounted.store.removeHistoryItems(['GOSSIPING:M.200.A.001', 'baseball:M.200.A.003']);
        });
        expect(mounted.store.bookmarks.map((b) => `${b.board}:${b.id}`)).toEqual(['Stock:M.100.A.003']);
        expect(mounted.store.history.map((h) => `${h.board}:${h.id}`)).toEqual(['NBA:M.200.A.002']);
      } finally {
        mounted.unmount();
      }
    });
  });
});

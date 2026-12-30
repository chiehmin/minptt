// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
  bbsSnapshot: {
    status: 'disconnected' as const,
    isAuthenticated: false,
    isBusy: false,
    isReconnecting: false,
    hasSavedCredentials: false,
    accountState: 'logged_out' as const,
    username: null,
    savedUsername: null,
    effectiveUsername: null,
    savedAccounts: [],
    lastError: null,
    autoLoginBlockedUntil: null,
  },
}));

vi.mock('../hooks/useBbsSession', () => ({
  useBbsSession: () => mockState.bbsSnapshot,
  useBbsSessionSelector: (selector: (snap: unknown) => unknown) => selector(mockState.bbsSnapshot),
}));

vi.mock('../backend/bbsSessionProxy', () => ({
  pttBbsSession: {
    subscribe: () => () => {},
    getSnapshot: () => mockState.bbsSnapshot,
    fetchFavorites: vi.fn(),
    fetchFavoriteTree: vi.fn(),
    addFavoriteBoard: vi.fn(),
    removeFavoriteBoard: vi.fn(),
    moveFavoriteBoard: vi.fn(),
    addFavoriteSeparator: vi.fn(),
    removeFavoriteSeparator: vi.fn(),
  },
}));

import {
  AppStoreProvider,
  MAX_BLOCKED_AUTHORS,
  MAX_BLOCKED_KEYWORDS,
  useAppStore,
} from './useAppStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function createMemoryStorage() {
  const map = new Map<string, string>();
  const setItem = vi.fn((k: string, v: string) => {
    map.set(k, v);
  });
  const getItem = vi.fn((k: string) => map.get(k) ?? null);
  const removeItem = vi.fn((k: string) => {
    map.delete(k);
  });
  const storage: Storage = {
    getItem,
    setItem,
    removeItem,
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
  };
  return { map, setItem, getItem, removeItem, storage };
}

function mountStore() {
  let latest!: ReturnType<typeof useAppStore>;
  function Probe() {
    latest = useAppStore();
    return null;
  }
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <AppStoreProvider>
        <Probe />
      </AppStoreProvider>,
    );
  });
  return {
    get store() {
      return latest;
    },
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe('useAppStore Wave 2B persistence & bounds', () => {
  const origStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');
  let mem: ReturnType<typeof createMemoryStorage>;

  beforeEach(() => {
    vi.useFakeTimers();
    mem = createMemoryStorage();
    Object.defineProperty(window, 'localStorage', { value: mem.storage, configurable: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    if (origStorage) {
      Object.defineProperty(window, 'localStorage', origStorage);
    }
  });

  it('debounces setLastReadFloor into minptt_read_floors_v1 without rewriting minptt_state_v1, then folds back on unmount', () => {
    const m = mountStore();
    mem.setItem.mockClear();

    act(() => {
      m.store.setLastReadFloor('NBA', 'M.100.A.1', 12);
      m.store.setLastReadFloor('NBA', 'M.100.A.1', 45);
    });
    expect(mem.setItem).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(mem.setItem).toHaveBeenCalledTimes(1);
    expect(mem.setItem).toHaveBeenCalledWith(
      'minptt_read_floors_v1',
      JSON.stringify({ 'nba:M.100.A.1': 45 }),
    );
    expect(mem.map.has('minptt_state_v1')).toBe(false);

    // Unmount flushes into minptt_state_v1 and removes the sidecar
    m.unmount();
    expect(mem.map.has('minptt_read_floors_v1')).toBe(false);
    const saved = JSON.parse(mem.map.get('minptt_state_v1') || '{}') as {
      lastReadFloors?: Record<string, number>;
    };
    expect(saved.lastReadFloors?.['nba:M.100.A.1']).toBe(45);
  });

  it('recovers newer floors from sidecar on load (Math.max) and survives corrupt sidecar JSON', () => {
    mem.map.set(
      'minptt_state_v1',
      JSON.stringify({
        favorites: ['Stock'],
        lastReadFloors: { 'nba:M.100.A.1': 20, 'nba:M.200.A.2': 99 },
      }),
    );
    mem.map.set(
      'minptt_read_floors_v1',
      JSON.stringify({ 'NBA:M.100.A.1': 77, 'nba:M.200.A.2': 50, 'ios:M.300.A.3': 11 }),
    );
    const m1 = mountStore();
    expect(m1.store.getLastReadFloor('NBA', 'M.100.A.1')).toBe(77);
    expect(m1.store.getLastReadFloor('NBA', 'M.200.A.2')).toBe(99);
    expect(m1.store.getLastReadFloor('iOS', 'M.300.A.3')).toBe(11);
    m1.unmount();

    // Corrupt sidecar must not discard main state favorites
    mem.map.set('minptt_state_v1', JSON.stringify({ favorites: ['Tech_Job'] }));
    mem.map.set('minptt_read_floors_v1', '{not valid json');
    const m2 = mountStore();
    expect(m2.store.favorites).toEqual(['Tech_Job']);
    m2.unmount();

    // clearReadHistory removes sidecar too
    mem.map.set('minptt_read_floors_v1', JSON.stringify({ 'nba:M.1.A.1': 5 }));
    const m3 = mountStore();
    act(() => {
      m3.store.clearReadHistory();
    });
    expect(mem.map.has('minptt_read_floors_v1')).toBe(false);
    expect(m3.store.getLastReadFloor('NBA', 'M.1.A.1')).toBe(0);
    m3.unmount();
  });

  it('caps blockedAuthors & blockedKeywords and keeps revisited readIds as MRU', () => {
    const m = mountStore();
    act(() => {
      for (let i = 0; i < MAX_BLOCKED_AUTHORS + 25; i++) {
        m.store.addBlockedAuthor(`author_${i}`);
      }
      for (let i = 0; i < MAX_BLOCKED_KEYWORDS + 15; i++) {
        m.store.addBlockedKeyword(`kw_${i}`);
      }
    });
    expect(m.store.blockedAuthors).toHaveLength(MAX_BLOCKED_AUTHORS);
    expect(m.store.blockedKeywords).toHaveLength(MAX_BLOCKED_KEYWORDS);
    m.unmount();

    // True MRU for readIds
    const seedRead: Record<string, number> = {};
    for (let i = 0; i < 600; i++) {
      seedRead[`stock:M.${i}.A.1`] = 1000 + i;
    }
    mem.map.set('minptt_state_v1', JSON.stringify({ readIds: seedRead }));
    const m2 = mountStore();
    act(() => {
      // Revisit the oldest entry (M.0.A.1), then add two new entries past the 600 cap
      m2.store.recordArticleVisit({ board: 'Stock', id: 'M.0.A.1', title: 'Oldest revisited', author: 'a', date: '12/29' });
      m2.store.recordArticleVisit({ board: 'Stock', id: 'M.700.A.1', title: 'New 1', author: 'a', date: '12/29' });
      m2.store.recordArticleVisit({ board: 'Stock', id: 'M.701.A.1', title: 'New 2', author: 'a', date: '12/29' });
    });
    expect(m2.store.isRead('Stock', 'M.0.A.1')).toBe(true);
    expect(m2.store.isRead('Stock', 'M.701.A.1')).toBe(true);
    expect(m2.store.isRead('Stock', 'M.1.A.1')).toBe(false);
    m2.unmount();
  });
});

// @vitest-environment happy-dom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardPushAttrs } from '../../shared/types';
import type { BbsSnapshot } from '../bbs/session';

const listeners = new Set<() => void>();
let cachedBoardPushAttrs: BoardPushAttrs | null = null;
let currentSnap: BbsSnapshot = {
  status: 'logged_in',
  statusText: '已連線',
  accountState: 'connected',
  isAuthenticated: true,
  isReconnecting: false,
  hasSavedCredentials: true,
  username: 'alice',
  savedUsername: 'alice',
  effectiveUsername: 'alice',
  savedAccounts: ['alice'],
  lastError: null,
  autoLoginBlockedUntil: null,
  duplicatePromptMessage: null,
  twoFactorPromptMessage: null,
} as unknown as BbsSnapshot;

function emitSnap(patch: Partial<BbsSnapshot>) {
  currentSnap = { ...currentSnap, ...patch };
  for (const fn of listeners) fn();
}

vi.mock('../backend/bbsSessionProxy', () => ({
  pttBbsSession: {
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getSnapshot: () => currentSnap,
    getCachedBoardPushAttrs: () => (cachedBoardPushAttrs ? { ...cachedBoardPushAttrs } : null),
  },
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' },
  registerPlugin: vi.fn(() => ({})),
  SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT', Default: 'DEFAULT' },
  SystemBars: { setStyle: vi.fn(async () => {}) },
}));

import { pttBbsSession } from '../backend';
import { useBbsSessionSelector } from './useBbsSession';
import {
  trackedThreadsStore,
  useTrackedBadge,
  useTrackedThread,
  useTrackedUnreadCount,
} from '../lib/trackedThreadsStore';
import {
  AppStoreProvider,
  useAppFavorites,
  useAppSettings,
  useAppStoreActions,
} from '../store/useAppStore';
import { ToastHost, ToastProvider, toastStore, useScopedToast } from '../components/UI/ToastHost';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function installMemoryStorage() {
  const map = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  };
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
  return storage;
}

installMemoryStorage();

function mount(node: React.ReactNode): { container: HTMLDivElement; unmount: () => void } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  act(() => root.render(node));
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  toastStore.dismissAll();
  trackedThreadsStore.resetForTests();
  listeners.clear();
  cachedBoardPushAttrs = null;
  window.localStorage.clear();
  currentSnap = {
    ...currentSnap,
    status: 'logged_in',
    accountState: 'connected',
    isAuthenticated: true,
    username: 'alice',
    effectiveUsername: 'alice',
  } as BbsSnapshot;
});

describe('Phase 3 performance selectors & ToastHost', () => {
  it('useBbsSessionSelector skips re-renders on busy transitions when selected slice is unchanged', () => {
    let renders = 0;
    let latestUser: string | null = null;
    function Probe() {
      renders++;
      const slice = useBbsSessionSelector((s) => ({
        isAuthenticated: s.isAuthenticated,
        username: s.username,
      }));
      latestUser = slice.username;
      return null;
    }
    const view = mount(<Probe />);
    expect(renders).toBe(1);
    expect(latestUser).toBe('alice');

    act(() => emitSnap({ status: 'busy' }));
    act(() => emitSnap({ status: 'logged_in' }));
    expect(renders).toBe(1);

    act(() => emitSnap({ username: 'bob' }));
    expect(renders).toBe(2);
    expect(latestUser).toBe('bob');
    view.unmount();
  });

  it('useBbsSessionSelector re-renders without parent rerender when cachedBoardPushAttrs changes and emit fires', () => {
    let renders = 0;
    let latest = '';
    function Probe() {
      renders++;
      const slice = useBbsSessionSelector(() => {
        const attrs = pttBbsSession.getCachedBoardPushAttrs('MobileComm');
        return {
          showIp: attrs?.showIp ?? null,
          aligned: attrs?.aligned ?? null,
        };
      });
      latest = `${String(slice.showIp)}:${String(slice.aligned)}`;
      return null;
    }
    const view = mount(<Probe />);
    expect(renders).toBe(1);
    expect(latest).toBe('null:null');

    act(() => emitSnap({ status: 'busy' }));
    expect(renders).toBe(1);

    act(() => {
      cachedBoardPushAttrs = { showIp: false, aligned: false };
      emitSnap({});
    });
    expect(renders).toBe(2);
    expect(latest).toBe('false:false');

    // Unrelated emit while cached attrs are non-null (fresh defensive copy each call) must not re-render.
    act(() => emitSnap({ status: 'busy' }));
    expect(renders).toBe(2);

    act(() => {
      cachedBoardPushAttrs = null;
      emitSnap({ status: 'disconnected' });
    });
    expect(renders).toBe(3);
    expect(latest).toBe('null:null');
    view.unmount();
  });

  it('tracked thread selectors isolate badge/count and single-thread subscribers', () => {
    trackedThreadsStore.resetForTests();
    let countRenders = 0;
    let badgeRenders = 0;
    let threadARenders = 0;
    let latestCount = -1;

    function Probe() {
      const c = useTrackedUnreadCount('alice');
      countRenders++;
      latestCount = c;
      return null;
    }
    function BadgeProbe() {
      useTrackedBadge('alice');
      badgeRenders++;
      return null;
    }
    function ThreadAProbe() {
      useTrackedThread('alice', 'Test', 'M.1700000001.A.001');
      threadARenders++;
      return null;
    }

    const view = mount(
      <>
        <Probe />
        <BadgeProbe />
        <ThreadAProbe />
      </>,
    );
    expect({ countRenders, badgeRenders, threadARenders, latestCount }).toEqual({
      countRenders: 1,
      badgeRenders: 1,
      threadARenders: 1,
      latestCount: 0,
    });

    // Adding an already-read thread A updates ThreadAProbe only; badge & count stay 0 with stable ref.
    act(() => {
      trackedThreadsStore.upsert('alice', {
        board: 'Test',
        articleId: 'M.1700000001.A.001',
        title: 'A',
        author: 'alice',
        source: 'manual',
        lastSeenFloor: 5,
        latestKnownFloor: 5,
      });
    });
    expect(threadARenders).toBe(2);
    expect(countRenders).toBe(1);
    expect(badgeRenders).toBe(1);

    // Adding an unread thread B updates badge & count, NOT ThreadAProbe.
    act(() => {
      trackedThreadsStore.upsert('alice', {
        board: 'Test',
        articleId: 'M.1700000002.A.002',
        title: 'B',
        author: 'bob',
        source: 'manual',
        lastSeenFloor: 1,
        latestKnownFloor: 3,
      });
    });
    expect(threadARenders).toBe(2);
    expect(countRenders).toBe(2);
    expect(badgeRenders).toBe(2);
    expect(latestCount).toBe(1);
    view.unmount();
  });

  it('split AppStore contexts prevent recordArticleVisit from re-rendering settings/favorites/actions callers', () => {
    let settingsRenders = 0;
    let favoritesRenders = 0;
    let actionsRenders = 0;
    let actionsRef!: ReturnType<typeof useAppStoreActions>;

    function SettingsProbe() {
      useAppSettings();
      settingsRenders++;
      return null;
    }
    function FavoritesProbe() {
      useAppFavorites();
      favoritesRenders++;
      return null;
    }
    function ActionsProbe() {
      actionsRef = useAppStoreActions();
      actionsRenders++;
      return null;
    }

    const view = mount(
      <AppStoreProvider>
        <SettingsProbe />
        <FavoritesProbe />
        <ActionsProbe />
      </AppStoreProvider>,
    );
    expect({ settingsRenders, favoritesRenders, actionsRenders }).toEqual({
      settingsRenders: 1,
      favoritesRenders: 1,
      actionsRenders: 1,
    });

    act(() => {
      actionsRef.recordArticleVisit({
        board: 'NBA',
        id: 'M.1700000001.A.001',
        title: 'Test',
        author: 'alice',
        date: '12/30',
      });
    });
    expect(settingsRenders).toBe(1);
    expect(favoritesRenders).toBe(1);
    expect(actionsRenders).toBe(1);
    expect(actionsRef.findSavedArticleMeta('NBA', 'M.1700000001.A.001')?.title).toBe('Test');

    act(() => actionsRef.updateSettings({ theme: 'light' }));
    expect(settingsRenders).toBe(2);
    expect(favoritesRenders).toBe(1);
    expect(actionsRenders).toBe(1);
    view.unmount();
  });

  it('ToastHost shows and auto-dismisses without re-rendering host parent, and falls back standalone', () => {
    vi.useFakeTimers();
    let shellRenders = 0;
    let showScoped!: ReturnType<typeof useScopedToast>['show'];
    const onUndo = vi.fn();

    function Child() {
      const { scope, show } = useScopedToast();
      useEffect(() => {
        showScoped = show;
      }, [show]);
      return <ToastHost standaloneScope={scope} />;
    }
    function Shell() {
      shellRenders++;
      return (
        <ToastProvider>
          <Child />
          <ToastHost hasSideRail />
        </ToastProvider>
      );
    }

    const view = mount(<Shell />);
    expect(shellRenders).toBe(1);

    act(() => {
      showScoped({
        kind: 'ok',
        text: '已標記看到這裡',
        actionLabel: '復原',
        onAction: onUndo,
        actionTestId: 'article-list-toast-action',
        durationMs: 2000,
      });
    });
    expect(shellRenders).toBe(1);
    expect(view.container.querySelectorAll('[role="status"]')).toHaveLength(1);
    const toast = view.container.querySelector<HTMLElement>('[data-testid="global-toast"]')!;
    const container = toast.parentElement!;
    expect(toast.textContent).toContain('已標記看到這裡');
    expect(container.className).toContain('+1.5rem');
    // Guard against CSS `fixed left-1/2 -translate-x-1/2` shrink-to-fit capping toasts at 50vw on phones.
    expect(container.className).toContain('inset-x-0');
    expect(container.className).toContain('justify-center');
    expect(toast.className).not.toContain('left-1/2');

    act(() => {
      view.container.querySelector<HTMLButtonElement>('[data-testid="article-list-toast-action"]')!.click();
    });
    expect(onUndo).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(view.container.querySelector('[data-testid="global-toast"]')).toBeNull();
    view.unmount();
  });
});

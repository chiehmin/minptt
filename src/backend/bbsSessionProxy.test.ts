// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BbsSnapshot } from '../bbs/session';

const nativeMocks = vi.hoisted(() => ({
  isNative: false,
  listSavedAccounts: vi.fn<() => Promise<{ accounts: string[]; activeUsername?: string | null }>>(),
  clearCredentials: vi.fn<(opts?: { deactivateOnly?: boolean }) => Promise<void>>(async () => {}),
}));

const sessionLoadMocks = vi.hoisted(() => {
  const listeners = new Set<(snap: BbsSnapshot) => void>();
  let snapshot: BbsSnapshot = {
    status: 'logged_in',
    isAuthenticated: true,
    isBusy: false,
    username: 'alice',
    savedUsername: 'alice',
    effectiveUsername: 'alice',
    savedAccounts: ['alice'],
    isReconnecting: false,
    accountState: 'connected',
    statusMessage: '已連線至 PTT',
    lastError: null,
    hasSavedCredentials: true,
    autoLoginBlockedUntil: null,
    version: 1,
  };
  const session = {
    getSnapshot: vi.fn(() => snapshot),
    subscribe: vi.fn((fn: (s: BbsSnapshot) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }),
    setAllowOver18: vi.fn(),
    handleAppResume: vi.fn(async () => {}),
    disconnect: vi.fn(),
    reconnectNow: vi.fn(async () => true),
    refreshSavedAccounts: vi.fn(async () => ['alice']),
    getLastUsername: vi.fn(() => 'alice'),
    getCachedFavorites: vi.fn(() => ['NBA']),
    getCachedFavoriteTree: vi.fn(() => []),
    getCachedMailList: vi.fn(() => ({ mails: [], updatedAt: 42 })),
    getCachedMailDetail: vi.fn(() => null),
    markCachedMailRead: vi.fn(),
  };
  return {
    listeners,
    session,
    loadCount: 0,
    shouldFailNextLoad: false,
    setSnapshot(next: BbsSnapshot) {
      snapshot = next;
      for (const fn of listeners) fn(snapshot);
    },
  };
});

vi.mock('../native/pttNative', () => ({
  isNativeApp: () => nativeMocks.isNative,
  PttNative: {
    listSavedAccounts: () => nativeMocks.listSavedAccounts(),
    clearCredentials: (opts?: { deactivateOnly?: boolean }) => nativeMocks.clearCredentials(opts),
  },
}));

vi.mock('../bbs/session', () => {
  sessionLoadMocks.loadCount += 1;
  return { pttBbsSession: sessionLoadMocks.session };
});

import { isAnonymousRequiredError, isEditPartialError } from './bbsErrors';
import {
  __resetBbsSessionProxyForTests,
  getLoadedBbsSession,
  loadBbsSession,
  pttBbsSession,
} from './bbsSessionProxy';

function installMemoryStorage() {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
  return store;
}

describe('src/backend/bbsSessionProxy & bbsErrors (F1)', () => {
  let storageMap: Map<string, string>;

  beforeEach(() => {
    storageMap = installMemoryStorage();
    nativeMocks.isNative = false;
    nativeMocks.listSavedAccounts.mockReset();
    nativeMocks.clearCredentials.mockClear();
    sessionLoadMocks.loadCount = 0;
    sessionLoadMocks.listeners.clear();
    sessionLoadMocks.session.setAllowOver18.mockClear();
    sessionLoadMocks.session.handleAppResume.mockClear();
    sessionLoadMocks.session.disconnect.mockClear();
    sessionLoadMocks.session.reconnectNow.mockClear();
    __resetBbsSessionProxyForTests();
  });

  afterEach(() => {
    __resetBbsSessionProxyForTests();
  });

  it('keeps bbs/session unloaded during passive reads, subscribe, resume, and web cold boot', async () => {
    storageMap.set('minptt_last_username', 'bob');
    const listener = vi.fn();
    const unsub = pttBbsSession.subscribe(listener);

    expect(pttBbsSession.getSnapshot().accountState).toBe('logged_out');
    expect(pttBbsSession.getLastUsername()).toBe('bob');
    expect(pttBbsSession.getCachedFavorites()).toBeNull();
    expect(pttBbsSession.getCachedFavoriteTree()).toBeNull();
    expect(pttBbsSession.getCachedMailList()).toEqual({ mails: [], updatedAt: 0 });
    expect(pttBbsSession.getCachedMailDetail(1)).toBeNull();
    pttBbsSession.markCachedMailRead(1);
    pttBbsSession.setAllowOver18(false);
    await pttBbsSession.handleAppResume();
    await expect(pttBbsSession.refreshSavedAccounts()).resolves.toEqual([]);

    expect(getLoadedBbsSession()).toBeNull();
    expect(sessionLoadMocks.session.handleAppResume).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    unsub();
  });

  it('hydrates native standby state, syncs listSavedAccounts without loading session, and guards disconnect race', async () => {
    nativeMocks.isNative = true;
    storageMap.set('minptt_bbs_saved_user', 'alice');
    storageMap.set('minptt_bbs_saved_accounts', JSON.stringify(['alice', 'bob']));

    const snap = pttBbsSession.getSnapshot();
    expect(snap.accountState).toBe('offline_ready');
    expect(snap.hasSavedCredentials).toBe(true);
    expect(snap.savedUsername).toBe('alice');
    expect(snap.savedAccounts).toEqual(['alice', 'bob']);
    expect(getLoadedBbsSession()).toBeNull();

    // Deferred native vault refresh while user logs out synchronously -> must NOT resurrect alice
    let resolveVault!: (val: { accounts: string[]; activeUsername: string | null }) => void;
    nativeMocks.listSavedAccounts.mockImplementationOnce(
      () => new Promise((r) => (resolveVault = r)),
    );
    const refreshPromise = pttBbsSession.refreshSavedAccounts();

    pttBbsSession.disconnect(false);
    expect(pttBbsSession.getSnapshot().accountState).toBe('logged_out');
    expect(storageMap.get('minptt_bbs_saved_user')).toBeUndefined();
    expect(nativeMocks.clearCredentials).toHaveBeenCalledWith({ deactivateOnly: true });
    expect(getLoadedBbsSession()).toBeNull();

    resolveVault({ accounts: ['alice', 'bob'], activeUsername: 'alice' });
    await refreshPromise;
    expect(pttBbsSession.getSnapshot().accountState).toBe('logged_out');
    expect(getLoadedBbsSession()).toBeNull();
  });

  it('lazily loads bbs/session once on concurrent async calls, replays over18, and forwards updates', async () => {
    const received: BbsSnapshot[] = [];
    pttBbsSession.setAllowOver18(false);
    const unsub = pttBbsSession.subscribe((s) => received.push(s));

    const [a, b, ok] = await Promise.all([
      loadBbsSession(),
      loadBbsSession(),
      pttBbsSession.reconnectNow(),
    ]);
    expect(a).toBe(sessionLoadMocks.session);
    expect(b).toBe(sessionLoadMocks.session);
    expect(ok).toBe(true);
    expect(getLoadedBbsSession()).toBe(sessionLoadMocks.session);
    expect(sessionLoadMocks.session.setAllowOver18).toHaveBeenCalledWith(false);
    expect(sessionLoadMocks.session.subscribe).toHaveBeenCalledTimes(1);
    expect(received.at(-1)?.accountState).toBe('connected');
    expect(pttBbsSession.getCachedMailList()).toEqual({ mails: [], updatedAt: 42 });

    await pttBbsSession.handleAppResume();
    expect(sessionLoadMocks.session.handleAppResume).toHaveBeenCalledTimes(1);

    sessionLoadMocks.setSnapshot({
      ...sessionLoadMocks.session.getSnapshot(),
      status: 'busy',
      isBusy: true,
      version: 2,
    });
    expect(received.at(-1)?.isBusy).toBe(true);
    unsub();
  });

  it('classifies EditPartialError and AnonymousBoardRequiredError without importing session runtime', () => {
    const editErr = Object.assign(new Error('partial'), {
      name: 'EditPartialError',
      bodyUpdated: true,
      titleUpdated: false,
    });
    expect(isEditPartialError(editErr)).toBe(true);
    expect(isEditPartialError(Object.assign(new Error('bad'), { name: 'EditPartialError' }))).toBe(false);
    expect(isEditPartialError(new Error('other'))).toBe(false);

    const anonErr = Object.assign(new Error('anon'), { name: 'AnonymousBoardRequiredError' });
    expect(isAnonymousRequiredError(anonErr)).toBe(true);
    expect(isAnonymousRequiredError(new Error('other'))).toBe(false);
  });
});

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
    tryDailyAutoLogin: vi.fn(async () => true),
    disconnect: vi.fn(),
    login: vi.fn(async () => {}),
    loginSavedAccount: vi.fn(async () => {}),
    switchAccount: vi.fn(async () => {}),
    removeSavedAccount: vi.fn(async () => {}),
    reconnectNow: vi.fn(async () => true),
    refreshSavedAccounts: vi.fn(async () => ['alice']),
    getLastUsername: vi.fn(() => 'alice'),
    getDdosBlockedUntil: vi.fn<(u?: string | null) => number | null>(() => null),
    getCachedFavorites: vi.fn(() => ['NBA']),
    getCachedFavoriteTree: vi.fn(() => []),
    getCachedMailList: vi.fn(() => ({ mails: [], updatedAt: 42 })),
    getCachedMailDetail: vi.fn(() => null),
    getCachedBoardPushAttrs: vi.fn(() => ({ showIp: false, aligned: true })),
    markCachedMailRead: vi.fn(),
    fetchMailList: vi.fn(async () => []),
    fetchFavoriteTree: vi.fn(async () => []),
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
    sessionLoadMocks.session.tryDailyAutoLogin.mockClear();
    sessionLoadMocks.session.disconnect.mockClear();
    sessionLoadMocks.session.login.mockClear();
    sessionLoadMocks.session.loginSavedAccount.mockClear();
    sessionLoadMocks.session.switchAccount.mockClear();
    sessionLoadMocks.session.removeSavedAccount.mockClear();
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
    expect(pttBbsSession.getCachedBoardPushAttrs('MobileComm')).toBeNull();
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

  it('preserves persisted 335h DDoS cooldown up to 14d separately from benign 3m auto-login guard', () => {
    nativeMocks.isNative = true;
    const now = Date.now();
    const hours335 = 335 * 3_600_000;
    const days14 = 14 * 86_400_000;

    storageMap.set('minptt_bbs_saved_user', 'alice');
    storageMap.set(
      'minptt_bbs_login_cooldown_v2',
      JSON.stringify({
        alice: { until: now + hours335, kind: 'ddos_bot', reason: 'PTT 防護系統暫停連線' },
        bob: { until: now + 30 * 86_400_000, kind: 'ddos_bot', reason: 'skewed' },
      }),
    );
    __resetBbsSessionProxyForTests();
    const aliceSnap = pttBbsSession.getSnapshot();
    expect(aliceSnap.ddosBlockedUntil).toBe(now + hours335);
    expect(aliceSnap.autoLoginBlockedUntil).toBe(now + hours335);

    // 30d skewed cooldown clamps to 14d
    storageMap.set('minptt_bbs_saved_user', 'bob');
    __resetBbsSessionProxyForTests();
    const bobSnap = pttBbsSession.getSnapshot();
    expect(bobSnap.ddosBlockedUntil).not.toBeNull();
    expect(bobSnap.ddosBlockedUntil! - Date.now()).toBeLessThanOrEqual(days14 + 1_000);
    expect(bobSnap.ddosBlockedUntil! - Date.now()).toBeGreaterThan(13 * 86_400_000);

    // Benign 3m auto-login guard populates autoLoginBlockedUntil WITHOUT ddosBlockedUntil
    storageMap.set('minptt_bbs_saved_user', 'carol');
    storageMap.set(
      'minptt_bbs_autologin_guard_v1',
      JSON.stringify({
        carol: { lastAutoAttemptAt: now - 10_000, attemptTimestamps: [now - 10_000], backoffUntil: 0 },
      }),
    );
    __resetBbsSessionProxyForTests();
    const carolSnap = pttBbsSession.getSnapshot();
    expect(carolSnap.ddosBlockedUntil).toBeNull();
    expect(carolSnap.autoLoginBlockedUntil).not.toBeNull();
    expect(pttBbsSession.getDdosBlockedUntil('alice')).toBe(now + hours335);
    expect(pttBbsSession.getDdosBlockedUntil('carol')).toBeNull();
    expect(getLoadedBbsSession()).toBeNull();

    // Expired standby cooldown timestamp is invalidated on getSnapshot()
    storageMap.set('minptt_bbs_saved_user', 'dave');
    storageMap.set(
      'minptt_bbs_login_cooldown_v2',
      JSON.stringify({
        dave: { until: now + 50, kind: 'ddos_bot', reason: 'short' },
      }),
    );
    __resetBbsSessionProxyForTests();
    expect(pttBbsSession.getSnapshot().ddosBlockedUntil).toBe(now + 50);
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now + 5_000);
    expect(pttBbsSession.getSnapshot().ddosBlockedUntil).toBeNull();
    nowSpy.mockRestore();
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
    expect(pttBbsSession.getCachedBoardPushAttrs('MobileComm')).toEqual({
      showIp: false,
      aligned: true,
    });
    expect(sessionLoadMocks.session.getCachedBoardPushAttrs).toHaveBeenCalledWith('MobileComm');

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

  it('cancels in-flight auth and removeSavedAccount calls when disconnect() runs during pending session import', async () => {
    const loginPromise = pttBbsSession.login('alice', 'secret', { remember: true });
    const reconnectPromise = pttBbsSession.reconnectNow();
    const removePromise = pttBbsSession.removeSavedAccount('bob');

    // User cancels while dynamic import('../bbs/session') is still resolving
    pttBbsSession.disconnect(false);

    await expect(loginPromise).rejects.toThrow('登入已取消');
    await expect(reconnectPromise).resolves.toBe(false);
    await expect(removePromise).rejects.toThrow('操作已取消');
    expect(sessionLoadMocks.session.disconnect).toHaveBeenCalledWith(false);
    expect(sessionLoadMocks.session.login).not.toHaveBeenCalled();
    expect(sessionLoadMocks.session.reconnectNow).not.toHaveBeenCalled();
    expect(sessionLoadMocks.session.removeSavedAccount).not.toHaveBeenCalled();
  });

  it('deactivates Keychain unconditionally on pre-load disconnect, keeps auto-login suppressed, and replays disconnect on later load', async () => {
    nativeMocks.isNative = true;
    // Empty localStorage (hadIdentity === false) before initial refreshSavedAccounts()
    pttBbsSession.disconnect(false);
    expect(nativeMocks.clearCredentials).toHaveBeenCalledWith({ deactivateOnly: true });

    // Even if a subsequent listSavedAccounts still reports activeUsername (e.g. Keychain write failed),
    // standby must remain logged_out and not re-persist saved user
    nativeMocks.listSavedAccounts.mockResolvedValueOnce({
      accounts: ['alice'],
      activeUsername: 'alice',
    });
    await pttBbsSession.refreshSavedAccounts();
    expect(pttBbsSession.getSnapshot().accountState).toBe('logged_out');
    expect(storageMap.get('minptt_bbs_saved_user')).toBeUndefined();

    // Later lazy load replays disconnect(false) so autoLoginSuppressed carries over
    await loadBbsSession();
    expect(sessionLoadMocks.session.disconnect).toHaveBeenCalledWith(false);
  });

  it('hydrates persisted autoLoginBlockedUntil from cooldown and guard storage in standby snapshot', () => {
    nativeMocks.isNative = true;
    const now = Date.now();
    const cooldownUntil = now + 10 * 60_000;
    const guardBackoffUntil = now + 12 * 60_000;
    storageMap.set('minptt_bbs_saved_user', 'Alice');
    storageMap.set(
      'minptt_bbs_login_cooldown_v2',
      JSON.stringify({ alice: { until: cooldownUntil, hardGuardUntil: now + 30_000, reason: 'rate limit' } }),
    );
    storageMap.set(
      'minptt_bbs_autologin_guard_v1',
      JSON.stringify({ alice: { attemptTimestamps: [], lastAutoAttemptAt: 0, consecutiveFailures: 2, backoffUntil: guardBackoffUntil } }),
    );

    const snap = pttBbsSession.getSnapshot();
    expect(snap.autoLoginBlockedUntil).toBe(guardBackoffUntil);
    expect(getLoadedBbsSession()).toBeNull();

    pttBbsSession.disconnect(false);
    expect(pttBbsSession.getSnapshot().autoLoginBlockedUntil).toBeNull();
  });

  it('cancels pre-load non-auth queued ops on disconnect, supersedes concurrent pre-load auth, and preserves suppression on chunk failure', async () => {
    const mailPromise = pttBbsSession.fetchMailList(1);
    const favPromise = pttBbsSession.fetchFavoriteTree();
    pttBbsSession.disconnect(false);

    await expect(mailPromise).rejects.toThrow('操作已取消');
    await expect(favPromise).rejects.toThrow('操作已取消');
    expect(sessionLoadMocks.session.fetchMailList).not.toHaveBeenCalled();
    expect(sessionLoadMocks.session.fetchFavoriteTree).not.toHaveBeenCalled();

    // Concurrent pre-load auth: newer switchAccount supersedes older one
    __resetBbsSessionProxyForTests();
    const olderSwitch = pttBbsSession.switchAccount('bob');
    const newerSwitch = pttBbsSession.switchAccount('carol');
    await expect(olderSwitch).rejects.toThrow('登入已取消');
    await newerSwitch;
    expect(sessionLoadMocks.session.switchAccount).toHaveBeenCalledTimes(1);
    expect(sessionLoadMocks.session.switchAccount).toHaveBeenCalledWith('carol');
  });

  it('does not let reconnectNow cancel concurrent pre-load queued ops, and lets cancelPendingAuth abort reconnect without logging out', async () => {
    nativeMocks.isNative = true;
    storageMap.set('minptt_bbs_saved_user', 'alice');
    sessionLoadMocks.session.fetchMailList.mockClear();
    sessionLoadMocks.session.removeSavedAccount.mockClear();
    sessionLoadMocks.session.reconnectNow.mockClear();

    const mailP = pttBbsSession.fetchMailList(1);
    const reconnect1 = pttBbsSession.reconnectNow();
    const reconnect2 = pttBbsSession.reconnectNow();
    const removeP = pttBbsSession.removeSavedAccount('bob');

    await expect(mailP).resolves.toEqual([]);
    await expect(reconnect1).resolves.toBe(true);
    await expect(reconnect2).resolves.toBe(true);
    await expect(removeP).resolves.toBeUndefined();
    expect(sessionLoadMocks.session.fetchMailList).toHaveBeenCalledTimes(1);
    expect(sessionLoadMocks.session.reconnectNow).toHaveBeenCalledTimes(2);

    // cancelPendingAuth before load cancels reconnectNow without clearing offline_ready or queued ops
    __resetBbsSessionProxyForTests();
    storageMap.set('minptt_bbs_saved_user', 'alice');
    nativeMocks.clearCredentials.mockClear();
    sessionLoadMocks.session.reconnectNow.mockClear();
    sessionLoadMocks.session.fetchFavoriteTree.mockClear();

    const pendingReconnect = pttBbsSession.reconnectNow();
    const queuedFav = pttBbsSession.fetchFavoriteTree();
    pttBbsSession.cancelPendingAuth();

    expect(nativeMocks.clearCredentials).not.toHaveBeenCalled();
    expect(pttBbsSession.getSnapshot().accountState).toBe('offline_ready');
    await expect(pendingReconnect).resolves.toBe(false);
    await expect(queuedFav).resolves.toEqual([]);
    expect(sessionLoadMocks.session.reconnectNow).not.toHaveBeenCalled();
  });

  it('preserves pending disconnect and auto-login suppression when overlapping auth calls both fail chunk import', async () => {
    vi.resetModules();
    let failImport = true;
    const freshSession = {
      ...sessionLoadMocks.session,
      disconnect: vi.fn(),
      subscribe: vi.fn(() => () => {}),
    };
    vi.doMock('../bbs/session', () => {
      if (failImport) {
        return Promise.reject(new Error('ChunkLoadError'));
      }
      return { pttBbsSession: freshSession };
    });
    try {
      const mod = await import('./bbsSessionProxy');
      nativeMocks.isNative = true;
      mod.pttBbsSession.disconnect(false);
      const [resA, resB] = await Promise.allSettled([
        mod.pttBbsSession.login('alice', 'pw1'),
        mod.pttBbsSession.login('bob', 'pw2'),
      ]);
      expect(resA.status).toBe('rejected');
      expect(resB.status).toBe('rejected');

      // Suppression must still be intact before load
      nativeMocks.listSavedAccounts.mockResolvedValueOnce({
        accounts: ['alice'],
        activeUsername: 'alice',
      });
      await mod.pttBbsSession.refreshSavedAccounts();
      expect(mod.pttBbsSession.getSnapshot().accountState).toBe('logged_out');

      // Subsequent successful load must still replay disconnect(false)
      failImport = false;
      vi.resetModules();
      await expect(mod.loadBbsSession()).resolves.toBeDefined();
      expect(freshSession.disconnect).toHaveBeenCalledWith(false);
    } finally {
      vi.doUnmock('../bbs/session');
      vi.resetModules();
    }
  });

  it('yields pre-load reconnectNow() to a concurrent explicit login() before bbs-core finishes loading', async () => {
    vi.resetModules();
    let resolveImport!: (mod: { pttBbsSession: typeof sessionLoadMocks.session }) => void;
    const importPromise = new Promise<{ pttBbsSession: typeof sessionLoadMocks.session }>(
      (resolve) => {
        resolveImport = resolve;
      },
    );
    const freshSession = {
      ...sessionLoadMocks.session,
      login: vi.fn(async () => {}),
      reconnectNow: vi.fn(async () => true),
      subscribe: vi.fn(() => () => true),
    };
    vi.doMock('../bbs/session', () => importPromise);
    try {
      const mod = await import('./bbsSessionProxy');
      nativeMocks.isNative = true;
      const loginPromise = mod.pttBbsSession.login('bob', 'pw');
      const reconnectPromise = mod.pttBbsSession.reconnectNow();
      resolveImport({ pttBbsSession: freshSession });
      await loginPromise;
      await expect(reconnectPromise).resolves.toBe(false);
      expect(freshSession.login).toHaveBeenCalledTimes(1);
      expect(freshSession.reconnectNow).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('../bbs/session');
      vi.resetModules();
    }
  });

  it('rejects pre-load queued actions while an explicit saved-account login is awaiting bbs-core load', async () => {
    vi.resetModules();
    let resolveImport!: (mod: { pttBbsSession: typeof sessionLoadMocks.session }) => void;
    const importPromise = new Promise<{ pttBbsSession: typeof sessionLoadMocks.session }>(
      (resolve) => {
        resolveImport = resolve;
      },
    );
    const freshSession = {
      ...sessionLoadMocks.session,
      loginSavedAccount: vi.fn(async () => {}),
      fetchMailList: vi.fn(async () => []),
      subscribe: vi.fn(() => () => true),
    };
    vi.doMock('../bbs/session', () => importPromise);
    try {
      const mod = await import('./bbsSessionProxy');
      nativeMocks.isNative = true;
      const loginPromise = mod.pttBbsSession.loginSavedAccount('bob');
      await expect(mod.pttBbsSession.fetchMailList(1)).rejects.toThrow('操作已取消');
      resolveImport({ pttBbsSession: freshSession });
      await loginPromise;
      expect(freshSession.loginSavedAccount).toHaveBeenCalledWith('bob');
      expect(freshSession.fetchMailList).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('../bbs/session');
      vi.resetModules();
    }
  });

  it('anchors standby 14-day DDoS clamp across advancing reads so useCooldownNow cannot spin', async () => {
    const mod = await import('./bbsSessionProxy');
    mod.__resetBbsSessionProxyForTests();
    const t0 = 1_700_000_000_000;
    const fourteenDays = 14 * 24 * 60 * 60_000;
    // Simulate a persisted timestamp beyond now + 14d (e.g., backward NTP clock skew)
    window.localStorage.setItem(
      'minptt_bbs_login_cooldown_v2',
      JSON.stringify({
        alice: {
          until: t0 + fourteenDays + 3 * 24 * 60 * 60_000,
          kind: 'ddos_bot',
          reason: 'PTT 防護系統暫停連線',
        },
      }),
    );
    const first = mod.pttBbsSession.getDdosBlockedUntil('alice', t0);
    const second = mod.pttBbsSession.getDdosBlockedUntil('alice', t0 + 50);
    const third = mod.pttBbsSession.getDdosBlockedUntil('alice', t0 + 5_000);
    expect(first).toBe(t0 + fourteenDays);
    expect(second).toBe(first);
    expect(third).toBe(first);
    // Expires cleanly once now crosses the anchored 14-day ceiling
    expect(mod.pttBbsSession.getDdosBlockedUntil('alice', t0 + fourteenDays + 1)).toBeNull();
    // Updating the persisted payload re-anchors cleanly
    window.localStorage.setItem(
      'minptt_bbs_login_cooldown_v2',
      JSON.stringify({
        alice: {
          until: t0 + fourteenDays + 4 * 24 * 60 * 60_000,
          kind: 'ddos_bot',
          reason: 'PTT 防護系統暫停連線（更新）',
        },
      }),
    );
    expect(mod.pttBbsSession.getDdosBlockedUntil('alice', t0 + 1_000)).toBe(
      t0 + 1_000 + fourteenDays,
    );
    mod.__resetBbsSessionProxyForTests();
  });

  it('invalidates a pre-load login continuation when disconnect() runs synchronously inside the loadBbsSession subscribe notification', async () => {
    vi.resetModules();
    let resolveImport!: (mod: { pttBbsSession: typeof sessionLoadMocks.session }) => void;
    const importPromise = new Promise<{ pttBbsSession: typeof sessionLoadMocks.session }>(
      (resolve) => {
        resolveImport = resolve;
      },
    );
    const freshSession: typeof sessionLoadMocks.session = {
      ...sessionLoadMocks.session,
      login: vi.fn(async () => {}),
      disconnect: vi.fn(),
      subscribe: vi.fn((_fn: (s: BbsSnapshot) => void) => () => true),
    };
    vi.doMock('../bbs/session', () => importPromise);
    try {
      const mod = await import('./bbsSessionProxy');
      nativeMocks.isNative = true;
      const unsub = mod.pttBbsSession.subscribe(() => {
        mod.pttBbsSession.disconnect(false);
      });
      const loginPromise = mod.pttBbsSession.login('alice', 'pw');
      resolveImport({ pttBbsSession: freshSession });
      await expect(loginPromise).rejects.toThrow('登入已取消');
      expect(freshSession.disconnect).toHaveBeenCalledWith(false);
      expect(freshSession.login).not.toHaveBeenCalled();
      unsub();
    } finally {
      vi.doUnmock('../bbs/session');
      vi.resetModules();
    }
  });

  it('skips loading bbs-core on tryDailyAutoLogin when ineligible and honors concurrent disconnect during chunk load (Issue #97)', async () => {
    vi.resetModules();
    const {
      DAILY_LOGIN_STORAGE_KEY,
      recordBbsLoginConnected,
    } = await import('../lib/bbsDailyLogin');
    const now = Date.parse('2027-01-02T10:00:00+08:00');
    const dateSpy = vi.spyOn(Date, 'now').mockReturnValue(now);

    let importCalls = 0;
    let resolveImport!: (mod: { pttBbsSession: typeof sessionLoadMocks.session }) => void;
    const importPromise = new Promise<{ pttBbsSession: typeof sessionLoadMocks.session }>(
      (resolve) => {
        resolveImport = resolve;
      },
    );
    const freshSession: typeof sessionLoadMocks.session = {
      ...sessionLoadMocks.session,
      getSnapshot: vi.fn(() => ({
        status: 'disconnected',
        isAuthenticated: false,
        isBusy: false,
        username: null,
        savedUsername: 'alice',
        effectiveUsername: 'alice',
        savedAccounts: ['alice'],
        isReconnecting: false,
        accountState: 'offline_ready',
        statusMessage: '待命中 · 操作時自動連線',
        lastError: null,
        hasSavedCredentials: true,
        autoLoginBlockedUntil: null,
        ddosBlockedUntil: null,
        lastConnectedAt: null,
        version: 1,
      })),
      tryDailyAutoLogin: vi.fn(async () => true),
      disconnect: vi.fn(),
      subscribe: vi.fn(() => () => true),
    };
    vi.doMock('../bbs/session', () => {
      importCalls += 1;
      return importPromise;
    });
    try {
      nativeMocks.isNative = true;
      window.localStorage.setItem('minptt_bbs_saved_user', 'alice');
      window.localStorage.setItem('minptt_bbs_saved_accounts', JSON.stringify(['alice']));
      const mod = await import('./bbsSessionProxy');

      // 1. Already connected today (UTC+8) -> zero chunk import, standby snapshot exposes lastConnectedAt
      recordBbsLoginConnected('alice', now - 60_000);
      mod.__resetBbsSessionProxyForTests();
      expect(mod.pttBbsSession.getSnapshot().lastConnectedAt).toBe(now - 60_000);
      await expect(mod.pttBbsSession.tryDailyAutoLogin()).resolves.toBe(false);
      expect(importCalls).toBe(0);
      expect(mod.getLoadedBbsSession()).toBeNull();

      // 2. Last connected yesterday, but active DDoS cooldown -> zero chunk import
      window.localStorage.removeItem(DAILY_LOGIN_STORAGE_KEY);
      recordBbsLoginConnected('alice', Date.parse('2027-01-01T10:00:00+08:00'));
      window.localStorage.setItem(
        'minptt_bbs_login_cooldown_v2',
        JSON.stringify({
          alice: { until: now + 3_600_000, kind: 'ddos_bot', reason: 'PTT 防護系統暫停連線' },
        }),
      );
      await expect(mod.pttBbsSession.tryDailyAutoLogin()).resolves.toBe(false);
      expect(importCalls).toBe(0);

      // 3. Offline -> zero chunk import
      window.localStorage.removeItem('minptt_bbs_login_cooldown_v2');
      const onlineDesc = Object.getOwnPropertyDescriptor(window.navigator, 'onLine');
      Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
      try {
        await expect(mod.pttBbsSession.tryDailyAutoLogin()).resolves.toBe(false);
        expect(importCalls).toBe(0);
      } finally {
        if (onlineDesc) {
          Object.defineProperty(window.navigator, 'onLine', onlineDesc);
        } else {
          Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
        }
      }

      // 4. Eligible -> loads bbs-core once; concurrent disconnect(false) MUST replay & abort check-in
      const p1 = mod.pttBbsSession.tryDailyAutoLogin();
      const p2 = mod.pttBbsSession.tryDailyAutoLogin();
      mod.pttBbsSession.disconnect(false);
      resolveImport({ pttBbsSession: freshSession });
      await expect(p1).resolves.toBe(false);
      await expect(p2).resolves.toBe(false);
      expect(importCalls).toBe(1);
      expect(freshSession.disconnect).toHaveBeenCalledWith(false);
      expect(freshSession.tryDailyAutoLogin).not.toHaveBeenCalled();

      // 5. removeSavedAccount during cold chunk load (both after and before tryDailyAutoLogin)
      //    cancels/blocks daily auto-login without throwing on removal
      mod.__resetBbsSessionProxyForTests();
      freshSession.tryDailyAutoLogin.mockClear();
      freshSession.removeSavedAccount.mockClear();
      let resolveImport2!: (m: { pttBbsSession: typeof freshSession }) => void;
      vi.doMock('../bbs/session', () => {
        importCalls += 1;
        return new Promise((r) => {
          resolveImport2 = r;
        });
      });
      // Re-import fresh proxy bound to the new deferred mock
      vi.resetModules();
      const mod2 = await import('./bbsSessionProxy');
      window.localStorage.setItem('minptt_bbs_saved_user', 'alice');
      window.localStorage.removeItem(DAILY_LOGIN_STORAGE_KEY);
      const dailyFirst = mod2.pttBbsSession.tryDailyAutoLogin();
      const removeDuringLoad = mod2.pttBbsSession.removeSavedAccount('alice');
      const dailyAfterRemove = mod2.pttBbsSession.tryDailyAutoLogin();
      await expect(dailyAfterRemove).resolves.toBe(false);
      resolveImport2({ pttBbsSession: freshSession });
      await expect(removeDuringLoad).resolves.toBeUndefined();
      await expect(dailyFirst).resolves.toBe(false);
      expect(freshSession.removeSavedAccount).toHaveBeenCalledWith('alice');
      expect(freshSession.tryDailyAutoLogin).not.toHaveBeenCalled();

      // 6. disconnect(true) in standby clears persisted daily login state
      mod2.__resetBbsSessionProxyForTests();
      window.localStorage.setItem('minptt_bbs_saved_user', 'alice');
      window.localStorage.setItem(DAILY_LOGIN_STORAGE_KEY, JSON.stringify({ version: 1, users: {} }));
      expect(window.localStorage.getItem(DAILY_LOGIN_STORAGE_KEY)).not.toBeNull();
      mod2.pttBbsSession.disconnect(true);
      expect(window.localStorage.getItem(DAILY_LOGIN_STORAGE_KEY)).toBeNull();
    } finally {
      dateSpy.mockRestore();
      vi.doUnmock('../bbs/session');
      vi.resetModules();
    }
  });
});

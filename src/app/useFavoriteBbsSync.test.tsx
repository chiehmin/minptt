// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FavoriteTreeNode } from '../../shared/types';
import type { FavoriteSyncDelegate } from '../store/useAppStore';

type MockSnap = {
  status: string;
  isAuthenticated: boolean;
  username: string | null;
  effectiveUsername?: string | null;
  hasSavedCredentials?: boolean;
  savedUsername?: string | null;
  lastError?: string | null;
};

const listeners = new Set<(snap: MockSnap) => void>();
let currentSnap: MockSnap = {
  status: 'disconnected',
  isAuthenticated: false,
  username: null,
  effectiveUsername: null,
  hasSavedCredentials: false,
  savedUsername: null,
  lastError: null,
};
let cachedFavs: string[] | null = null;
let cachedTree: FavoriteTreeNode[] | null = null;

const sessionMock = vi.hoisted(() => ({
  getSnapshot: vi.fn(() => currentSnap),
  subscribe: vi.fn((fn: (snap: MockSnap) => void) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }),
  getCachedFavorites: vi.fn(() => cachedFavs),
  getCachedFavoriteTree: vi.fn(() => cachedTree),
  fetchFavoriteTree: vi.fn(async () => ({ boards: [] as string[], tree: [] as FavoriteTreeNode[] })),
  addFavoriteBoard: vi.fn(async () => {}),
  removeFavoriteBoard: vi.fn(async () => {}),
  moveFavoriteBoard: vi.fn(async () => {}),
  addFavoriteSeparator: vi.fn(async () => {}),
  removeFavoriteSeparator: vi.fn(async () => {}),
  reconnectNow: vi.fn(async () => true),
}));

vi.mock('../backend', () => ({ pttBbsSession: sessionMock }));

import { useFavoriteBbsSync, type UseFavoriteBbsSyncOptions } from './useFavoriteBbsSync';

function emitSnap(next: Partial<MockSnap>) {
  currentSnap = { ...currentSnap, ...next };
  for (const fn of Array.from(listeners)) fn(currentSnap);
}

describe('useFavoriteBbsSync', () => {
  let container: HTMLDivElement;
  let root: Root;
  let delegate: FavoriteSyncDelegate | null = null;
  let latestRefresh: ((opts?: { force?: boolean; userInitiated?: boolean }) => Promise<boolean>) | null = null;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    listeners.clear();
    delegate = null;
    latestRefresh = null;
    cachedFavs = null;
    cachedTree = null;
    currentSnap = {
      status: 'disconnected',
      isAuthenticated: false,
      username: null,
      effectiveUsername: null,
      hasSavedCredentials: false,
      savedUsername: null,
      lastError: null,
    };
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
  });

  function Harness({ p }: { p: UseFavoriteBbsSyncOptions }) {
    const { refreshFavorites } = useFavoriteBbsSync(p);
    latestRefresh = refreshFavorites;
    return null;
  }

  function renderHook(props: UseFavoriteBbsSyncOptions) {
    return act(async () => {
      root.render(<Harness p={props} />);
    });
  }

  function makeOpts(overrides: Partial<UseFavoriteBbsSyncOptions> = {}): UseFavoriteBbsSyncOptions {
    return {
      bbs: { accountState: 'logged_out', isAuthenticated: false, username: null },
      pttFavoritesOwner: null,
      setFavoriteSyncDelegate: (d) => {
        delegate = d;
      },
      syncPttFavorites: vi.fn(),
      clearPttFavorites: vi.fn(),
      setSyncingFavorites: vi.fn(),
      resetAccountFeedState: vi.fn(),
      showGlobalToast: vi.fn(),
      ...overrides,
    };
  }

  it('wires FavoriteSyncDelegate methods and clears on unmount', async () => {
    const opts = makeOpts();
    await renderHook(opts);
    expect(delegate).not.toBeNull();
    expect(delegate!.getAuthenticatedUser!()).toBeNull();
    expect(delegate!.isConnected!()).toBe(false);

    emitSnap({ status: 'authenticated', isAuthenticated: true, username: 'alice', effectiveUsername: 'alice' });
    expect(delegate!.getAuthenticatedUser!()).toBe('alice');
    expect(delegate!.isConnected!()).toBe(true);
    expect(delegate!.getSignedInUser!()).toBe('alice');

    const connListener = vi.fn();
    const unsub = delegate!.subscribeConnection!(connListener);
    emitSnap({ status: 'busy' });
    expect(connListener).toHaveBeenCalledTimes(1);
    unsub();

    cachedFavs = ['NBA', 'C_Chat'];
    cachedTree = [{ kind: 'board', board: 'NBA' }];
    await delegate!.addFavoriteBoard!('C_Chat');
    expect(sessionMock.addFavoriteBoard).toHaveBeenCalledWith('C_Chat');
    expect(opts.syncPttFavorites).toHaveBeenCalledWith('alice', ['NBA', 'C_Chat'], cachedTree);

    await delegate!.removeFavoriteBoard!('NBA');
    expect(sessionMock.removeFavoriteBoard).toHaveBeenCalledWith('NBA');
    await delegate!.moveBoard!('C_Chat', 0);
    expect(sessionMock.moveFavoriteBoard).toHaveBeenCalledWith('C_Chat', 0);
    await delegate!.addFavoriteSeparator!('C_Chat', 'after');
    expect(sessionMock.addFavoriteSeparator).toHaveBeenCalledWith('C_Chat', 'after');
    await delegate!.removeFavoriteSeparator!(1, { prevBoard: 'C_Chat' });
    expect(sessionMock.removeFavoriteSeparator).toHaveBeenCalledWith(1, { prevBoard: 'C_Chat' });
    expect(delegate!.getCachedFavoriteTree!()).toEqual(cachedTree);
    delegate!.onError!('boom', 'NBA', 'add');
    expect(opts.showGlobalToast).toHaveBeenCalledWith('boom', 'err');

    await act(async () => {
      root.unmount();
    });
    expect(delegate).toBeNull();
  });

  it('auto-syncs once on login, formats folder toast, resets on logout, and isolates account switch', async () => {
    const tree: FavoriteTreeNode[] = [
      { kind: 'board', board: 'NBA' },
      {
        kind: 'folder',
        title: 'Tech',
        items: [{ kind: 'folder', title: 'Sub', items: [{ kind: 'board', board: 'MacShop' }] }],
      },
    ];
    sessionMock.fetchFavoriteTree.mockResolvedValue({ boards: ['NBA', 'MacShop'], tree });
    cachedFavs = ['NBA'];
    cachedTree = null;
    emitSnap({ status: 'authenticated', isAuthenticated: true, username: 'alice', effectiveUsername: 'alice' });

    const opts = makeOpts({
      bbs: { accountState: 'connected', isAuthenticated: true, username: 'alice' },
    });
    await renderHook(opts);
    await act(async () => {
      await Promise.resolve();
    });
    expect(sessionMock.fetchFavoriteTree).toHaveBeenCalledTimes(1);
    expect(opts.syncPttFavorites).toHaveBeenCalledWith('alice', ['NBA', 'MacShop'], tree);

    // Re-rendering for same user must not re-fetch
    await renderHook(opts);
    expect(sessionMock.fetchFavoriteTree).toHaveBeenCalledTimes(1);

    // User-initiated refresh announces board & nested folder counts
    await act(async () => {
      const ok = await latestRefresh!({ force: true, userInitiated: true });
      expect(ok).toBe(true);
    });
    expect(opts.showGlobalToast).toHaveBeenCalledWith('已同步 2 個看板與 2 個目錄', 'ok');

    // Flat tree toast (0 folders)
    sessionMock.fetchFavoriteTree.mockResolvedValueOnce({ boards: ['NBA'], tree: [{ kind: 'board', board: 'NBA' }] });
    await act(async () => {
      await latestRefresh!({ userInitiated: true });
    });
    expect(opts.showGlobalToast).toHaveBeenCalledWith('已同步 1 個最愛看板', 'ok');

    // Account switch clears previous favorites & forces reload
    emitSnap({ username: 'bob', effectiveUsername: 'bob' });
    await renderHook({
      ...opts,
      bbs: { accountState: 'connected', isAuthenticated: true, username: 'bob' },
      pttFavoritesOwner: 'alice',
    });
    expect(opts.clearPttFavorites).toHaveBeenCalledTimes(1);
    expect(opts.resetAccountFeedState).toHaveBeenCalledWith({ reloadHot: true });

    // Transient offline_ready does NOT wipe favorites
    await renderHook({
      ...opts,
      bbs: { accountState: 'offline_ready', isAuthenticated: false, username: 'bob' },
      pttFavoritesOwner: 'bob',
    });
    expect(opts.clearPttFavorites).toHaveBeenCalledTimes(1);

    // Explicit logged_out DOES clear favorites
    await renderHook({
      ...opts,
      bbs: { accountState: 'logged_out', isAuthenticated: false, username: null },
      pttFavoritesOwner: 'bob',
    });
    expect(opts.clearPttFavorites).toHaveBeenCalledTimes(2);
  });

  it('handles reconnecting wait, offline_ready auto-reconnect, account mismatch, and error toast', async () => {
    emitSnap({
      status: 'connecting',
      isAuthenticated: false,
      username: null,
      effectiveUsername: 'alice',
      hasSavedCredentials: true,
      savedUsername: 'alice',
    });
    const opts = makeOpts({
      bbs: { accountState: 'reconnecting', isAuthenticated: false, username: null },
    });
    await renderHook(opts);

    // Background refresh while reconnecting waits until connected, then fetches
    sessionMock.fetchFavoriteTree.mockResolvedValueOnce({ boards: ['Gossiping'], tree: [] });
    let pending!: Promise<boolean>;
    await act(async () => {
      pending = latestRefresh!({ force: true });
      emitSnap({ status: 'authenticated', isAuthenticated: true, username: 'alice', effectiveUsername: 'alice' });
    });
    expect(await pending).toBe(true);
    expect(opts.setSyncingFavorites).toHaveBeenLastCalledWith(false);

    // offline_ready: non-user-initiated returns false without reconnecting; user-initiated reconnects
    emitSnap({
      status: 'disconnected',
      isAuthenticated: false,
      username: null,
      effectiveUsername: 'alice',
      hasSavedCredentials: true,
      savedUsername: 'alice',
      lastError: 'net down',
    });
    expect(await latestRefresh!({ userInitiated: false })).toBe(false);
    expect(sessionMock.reconnectNow).not.toHaveBeenCalled();

    sessionMock.reconnectNow.mockResolvedValueOnce(false);
    expect(await latestRefresh!({ userInitiated: true })).toBe(false);
    expect(opts.showGlobalToast).toHaveBeenCalledWith('net down', 'err');

    // Error during user-initiated fetch surfaces toast & resets syncing flag
    emitSnap({ status: 'authenticated', isAuthenticated: true, username: 'alice', effectiveUsername: 'alice', lastError: null });
    sessionMock.fetchFavoriteTree.mockRejectedValueOnce(new Error('timeout'));
    expect(await latestRefresh!({ userInitiated: true })).toBe(false);
    expect(opts.showGlobalToast).toHaveBeenCalledWith('同步我的最愛失敗：timeout', 'err');
    expect(opts.setSyncingFavorites).toHaveBeenLastCalledWith(false);

    // Account switched mid-fetch discards stale result
    sessionMock.fetchFavoriteTree.mockImplementationOnce(async () => {
      emitSnap({ username: 'charlie', effectiveUsername: 'charlie' });
      return { boards: ['Stale'], tree: [] };
    });
    expect(await latestRefresh!({ force: true })).toBe(false);
  });

  it('cancels pending reconnecting wait cleanly on unmount and handles logged_out', async () => {
    const opts = makeOpts();
    await renderHook(opts);
    expect(await latestRefresh!()).toBe(false);

    emitSnap({
      status: 'connecting',
      isAuthenticated: false,
      username: null,
      effectiveUsername: 'alice',
      hasSavedCredentials: true,
      savedUsername: 'alice',
    });
    let waitPromise!: Promise<boolean>;
    await act(async () => {
      waitPromise = latestRefresh!({ userInitiated: true });
    });
    await act(async () => {
      root.unmount();
    });
    expect(await waitPromise).toBe(false);
  });
});

import { useCallback, useEffect, useRef } from 'react';
import type { FavoriteTreeNode } from '../../shared/types';
import type { BbsAccountState } from '../bbs/session';
import { pttBbsSession } from '../backend';
import { resolveBbsAccountState } from '../lib/bbsAccountState';
import type { FavoriteSyncDelegate } from '../store/useAppStore';
import { resolveAnchoredAccountUsername } from './appOptimistic';

export interface UseFavoriteBbsSyncOptions {
  bbs: {
    accountState: BbsAccountState;
    isAuthenticated: boolean;
    username: string | null;
  };
  pttFavoritesOwner: string | null;
  setFavoriteSyncDelegate: (delegate: FavoriteSyncDelegate | null) => void;
  syncPttFavorites: (
    username: string,
    boards: string[],
    tree?: FavoriteTreeNode[] | null,
  ) => void;
  clearPttFavorites: () => void;
  setSyncingFavorites: (syncing: boolean) => void;
  resetAccountFeedState: (opts?: { reloadHot?: boolean }) => void;
  showGlobalToast: (msg: string, kind?: 'ok' | 'err' | 'info', durationMs?: number) => void;
}

export function useFavoriteBbsSync({
  bbs,
  pttFavoritesOwner,
  setFavoriteSyncDelegate,
  syncPttFavorites,
  clearPttFavorites,
  setSyncingFavorites,
  resetAccountFeedState,
  showGlobalToast,
}: UseFavoriteBbsSyncOptions) {
  const syncedFavUserRef = useRef<string | null>(null);
  const wasSignedInRef = useRef(false);
  const favSyncInFlightRef = useRef(0);
  const mountedRef = useRef(true);
  const reconnectWaitCleanupsRef = useRef<Set<() => void>>(new Set());
  const pttFavoritesOwnerRef = useRef(pttFavoritesOwner);
  pttFavoritesOwnerRef.current = pttFavoritesOwner;

  useEffect(() => {
    mountedRef.current = true;
    const cleanups = reconnectWaitCleanupsRef.current;
    return () => {
      mountedRef.current = false;
      for (const cleanup of Array.from(cleanups)) {
        cleanup();
      }
      cleanups.clear();
    };
  }, []);

  // Wire two-way optimistic PTT favorites sync (add/remove/move) into the app store
  useEffect(() => {
    setFavoriteSyncDelegate({
      getSignedInUser: () => resolveAnchoredAccountUsername(pttBbsSession.getSnapshot()),
      getAuthenticatedUser: () => {
        const snap = pttBbsSession.getSnapshot();
        return snap.isAuthenticated && snap.username ? snap.username : null;
      },
      isConnected: () => pttBbsSession.getSnapshot().isAuthenticated,
      subscribeConnection: (listener) => pttBbsSession.subscribe(() => listener()),
      addFavoriteBoard: async (board: string) => {
        await pttBbsSession.addFavoriteBoard(board);
        const cached = pttBbsSession.getCachedFavorites();
        const cachedTree = pttBbsSession.getCachedFavoriteTree();
        const snap = pttBbsSession.getSnapshot();
        if (cached && snap.isAuthenticated && snap.username) {
          syncPttFavorites(snap.username, cached, cachedTree ?? undefined);
        }
      },
      removeFavoriteBoard: async (board: string) => {
        await pttBbsSession.removeFavoriteBoard(board);
        const cached = pttBbsSession.getCachedFavorites();
        const cachedTree = pttBbsSession.getCachedFavoriteTree();
        const snap = pttBbsSession.getSnapshot();
        if (cached && snap.isAuthenticated && snap.username) {
          syncPttFavorites(snap.username, cached, cachedTree ?? undefined);
        }
      },
      moveBoard: (board: string, toIndex: number) =>
        pttBbsSession.moveFavoriteBoard(board, toIndex),
      addFavoriteSeparator: (anchorBoard: string | null, position: 'before' | 'after') =>
        pttBbsSession.addFavoriteSeparator(anchorBoard, position),
      removeFavoriteSeparator: (
        separatorOrdinal: number,
        expected?: { prevBoard?: string | null; nextBoard?: string | null },
      ) => pttBbsSession.removeFavoriteSeparator(separatorOrdinal, expected),
      getCachedFavoriteTree: () => pttBbsSession.getCachedFavoriteTree(),
      onError: (message: string) => {
        showGlobalToast(message, 'err');
      },
    });
    return () => {
      setFavoriteSyncDelegate(null);
    };
  }, [setFavoriteSyncDelegate, syncPttFavorites, showGlobalToast]);

  const refreshFavorites = useCallback(
    async (opts: { force?: boolean; userInitiated?: boolean } = {}): Promise<boolean> => {
      const snap = pttBbsSession.getSnapshot();
      const snapState = resolveBbsAccountState(snap);
      if (snapState === 'logged_out') return false;
      const expectedLower = (snap.effectiveUsername || snap.username || '').trim().toLowerCase();
      const notify = Boolean(opts.userInitiated);

      favSyncInFlightRef.current++;
      setSyncingFavorites(true);
      try {
        if (snapState === 'reconnecting') {
          const settled = await new Promise<ReturnType<typeof pttBbsSession.getSnapshot> | null>((resolve) => {
            const current = pttBbsSession.getSnapshot();
            if (!mountedRef.current) {
              resolve(null);
              return;
            }
            if (resolveBbsAccountState(current) !== 'reconnecting') {
              resolve(current);
              return;
            }
            let done = false;
            const cleanup = (value: ReturnType<typeof pttBbsSession.getSnapshot> | null) => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              unsub();
              reconnectWaitCleanupsRef.current.delete(cancelOnUnmount);
              resolve(value);
            };
            const cancelOnUnmount = () => cleanup(null);
            const timer = setTimeout(() => {
              cleanup(pttBbsSession.getSnapshot());
            }, 15_000);
            const unsub = pttBbsSession.subscribe((next) => {
              if (resolveBbsAccountState(next) !== 'reconnecting') {
                cleanup(next);
              }
            });
            reconnectWaitCleanupsRef.current.add(cancelOnUnmount);
          });
          if (!settled || !mountedRef.current) return false;
          const settledState = resolveBbsAccountState(settled);
          if (settledState === 'logged_out') return false;
          if (settledState !== 'connected') {
            if (notify) {
              showGlobalToast(settled.lastError || '連線尚未完成，無法同步我的最愛', 'err');
            }
            return false;
          }
        } else if (snapState === 'offline_ready' && notify) {
          const ok = await pttBbsSession.reconnectNow();
          if (!ok) {
            showGlobalToast(
              pttBbsSession.getSnapshot().lastError || '重新連線失敗，無法同步我的最愛',
              'err',
            );
            return false;
          }
        } else if (snapState === 'offline_ready') {
          return false;
        }
        const result = await pttBbsSession.fetchFavoriteTree({ force: Boolean(opts.force) });
        const afterSnap = pttBbsSession.getSnapshot();
        if (!afterSnap.isAuthenticated || !afterSnap.username) {
          return false;
        }
        if (expectedLower && afterSnap.username.trim().toLowerCase() !== expectedLower) {
          return false;
        }
        syncPttFavorites(afterSnap.username, result.boards, result.tree);
        if (notify) {
          const countFolders = (nodes: readonly FavoriteTreeNode[]): number => {
            let total = 0;
            for (const node of nodes) {
              if (node.kind === 'folder') {
                total += 1 + countFolders(node.items);
              }
            }
            return total;
          };
          const folderCount = countFolders(result.tree);
          showGlobalToast(
            folderCount > 0
              ? `已同步 ${result.boards.length} 個看板與 ${folderCount} 個目錄`
              : `已同步 ${result.boards.length} 個最愛看板`,
            'ok',
          );
        }
        return true;
      } catch (err) {
        if (notify) {
          const reason = err instanceof Error && err.message ? err.message : '請稍後再試';
          showGlobalToast(`同步我的最愛失敗：${reason}`, 'err');
        }
        // Keep previous/cached favorites intact; never flash a jarring red banner on background sync
        return false;
      } finally {
        favSyncInFlightRef.current = Math.max(0, favSyncInFlightRef.current - 1);
        if (favSyncInFlightRef.current === 0) {
          setSyncingFavorites(false);
        }
      }
    },
    [syncPttFavorites, showGlobalToast],
  );

  // Auto-sync PTT favorites once per authenticated session (both manual login & silent auto-login),
  // and cleanly reset/fallback strictly on explicit logged_out (NEVER during reconnecting/offline_ready).
  useEffect(() => {
    if (bbs.accountState !== 'logged_out') {
      wasSignedInRef.current = true;
    }

    if (bbs.isAuthenticated && bbs.username) {
      const userLower = bbs.username.trim().toLowerCase();
      const cachedOwner = pttFavoritesOwnerRef.current;
      const switchedAccount = Boolean(
        cachedOwner && cachedOwner.trim().toLowerCase() !== userLower,
      );
      if (switchedAccount) {
        clearPttFavorites();
        resetAccountFeedState({ reloadHot: true });
      }

      const memCached = pttBbsSession.getCachedFavorites();
      const memCachedTree = pttBbsSession.getCachedFavoriteTree();
      if (memCached) {
        syncPttFavorites(
          bbs.username,
          memCached,
          memCachedTree ?? (switchedAccount ? null : undefined),
        );
      }

      if (syncedFavUserRef.current === userLower) {
        return;
      }
      // Mark synchronously before async fetch so React StrictMode double-effects never fire twice
      syncedFavUserRef.current = userLower;
      void refreshFavorites({ force: switchedAccount }).then((ok) => {
        if (!ok && syncedFavUserRef.current === userLower) {
          syncedFavUserRef.current = null;
        }
      });
      return;
    }

    syncedFavUserRef.current = null;
    if (bbs.accountState === 'logged_out' && wasSignedInRef.current) {
      wasSignedInRef.current = false;
      clearPttFavorites();
      resetAccountFeedState({ reloadHot: true });
    }
  }, [
    bbs.isAuthenticated,
    bbs.username,
    bbs.accountState,
    clearPttFavorites,
    resetAccountFeedState,
    syncPttFavorites,
    refreshFavorites,
  ]);

  return { refreshFavorites, pttFavoritesOwnerRef };
}

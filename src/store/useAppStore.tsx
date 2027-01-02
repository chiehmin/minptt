import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Capacitor, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { isValidBoardName } from '../../shared/aid';
import {
  flattenFavoriteBoards,
  type FavoriteBoardItem,
  type FavoriteTreeNode,
} from '../../shared/types';
import { parseArticleTimestamp } from '../../shared/aid';
import { safeStorageSet } from '../lib/safeStorage';
import { PttNative } from '../native/pttNative';
import {
  BOARD_PUSH_THRESHOLD_PRESETS,
  clampFontScale,
  DEFAULT_BOARD_PUSH_THRESHOLD,
  DEFAULT_FONT_SCALE,
  detectPlatformAttr,
  FAVORITE_SYNC_ERROR_RESET_MS,
  FAVORITE_SYNC_SAVED_RESET_MS,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_STEP,
  getSyncInProgressMessage,
  IDLE_FAVORITE_SYNC_STATE,
  legacyFontSizeToScale,
  MAX_BOARD_PUSH_THRESHOLD,
  MIN_BOARD_PUSH_THRESHOLD,
  resolveIsConnected,
  resolveSignedInUser,
  scaleToLegacyFontSize,
  type AppSettings,
  type AppTheme,
  type BoardLatestArticleRef,
  type BoardReadUndoSnapshot,
  type BoardReadWatermark,
  type BookmarkedArticle,
  type FavoriteSyncDelegate,
  type FavoriteSyncPhase,
  type FavoriteSyncState,
  type FavSlice,
  type FontSizeScale,
  type HotFeedLayout,
  type HotGroupSort,
  type LayoutMode,
  type PendingFavoriteOp,
  type PendingMoveOp,
  type PersistedState,
  type PushColorStyle,
  type ReaderDockSide,
  type ReaderWidth,
  type ReadTitleStyle,
  type ReadingHistoryEntry,
  type StartupPage,
} from './appStoreTypes';
import {
  addTopLevelBoardToTree,
  applyBoardMove,
  applyPendingToggleOps,
  applyPendingToggleOpsToTree,
  getTopLevelBoardIndex,
  hasTopLevelBoard,
  markPendingMovesAfterToggle,
  moveTopLevelBoardByIndex,
  moveTopLevelBoardInTree,
  reconcileTopLevelBoardsInTree,
  removeTopLevelBoardFromTree,
  restoreTopLevelBoardInTree,
  sameTopLevelBoardOrder,
  sanitizeFavoriteTree,
  syncTreeTopLevelOrderFromBoards,
} from './favoriteTreeOps';
import {
  advanceBoardLatestReadMap,
  dedupeCaseInsensitive,
  DEFAULT_FAVORITES,
  FORBIDDEN_MAP_KEYS,
  isBoardLatestArticleUnread,
  isCoveredByReadWatermark,
  LAST_READ_FLOORS_STORAGE_KEY,
  loadState,
  makeArticleKey,
  makePushKey,
  normalizeArticleKey,
  MAX_BLOCKED_AUTHORS,
  MAX_BLOCKED_BOARDS,
  MAX_BLOCKED_KEYWORDS,
  MAX_BOARD_READ_WATERMARKS,
  MAX_HIDDEN_CONTENT_KEYS,
  MAX_READ_PUSH_SCORES,
  normalizeArticleId,
  normalizePushScoreBucket,
  persistStateToStorage,
  readLastVisitedBoard,
  sanitizeBoardPushThresholds,
  THEME_STORAGE_KEY,
  TRIMMED_READ_PUSH_SCORES,
  VALID_FONT_SIZES,
  VALID_LAYOUT_MODES,
  VALID_PUSH_COLOR_STYLES,
  VALID_READ_TITLE_STYLES,
  VALID_READER_DOCK_SIDES,
  VALID_READER_WIDTHS,
  VALID_STARTUP_PAGES,
  writeLastVisitedBoard,
} from './appStorePersistence';

export {
  BOARD_PUSH_THRESHOLD_PRESETS,
  clampFontScale,
  DEFAULT_BOARD_PUSH_THRESHOLD,
  DEFAULT_FAVORITES,
  DEFAULT_FONT_SCALE,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_STEP,
  isBoardLatestArticleUnread,
  legacyFontSizeToScale,
  MAX_BLOCKED_AUTHORS,
  MAX_BLOCKED_BOARDS,
  MAX_BLOCKED_KEYWORDS,
  MAX_BOARD_PUSH_THRESHOLD,
  MIN_BOARD_PUSH_THRESHOLD,
  readLastVisitedBoard,
  scaleToLegacyFontSize,
  writeLastVisitedBoard,
};
export type {
  AppSettings,
  AppTheme,
  BoardLatestArticleRef,
  BoardReadUndoSnapshot,
  BoardReadWatermark,
  BookmarkedArticle,
  FavoriteSyncDelegate,
  FavoriteSyncPhase,
  FavoriteSyncState,
  FontSizeScale,
  HotFeedLayout,
  HotGroupSort,
  LayoutMode,
  PushColorStyle,
  ReaderDockSide,
  ReaderWidth,
  ReadTitleStyle,
  ReadingHistoryEntry,
  StartupPage,
};

interface AppStoreValue extends PersistedState {
  guestFavorites: string[];
  isPttFavorites: boolean;
  favoriteTree: FavoriteTreeNode[] | null;
  toggleFavorite: (board: string) => void;
  syncPttFavorites: (
    username: string,
    boards: string[],
    tree?: FavoriteTreeNode[] | null,
  ) => void;
  clearPttFavorites: () => void;
  setFavoriteSyncDelegate: (delegate: FavoriteSyncDelegate | null) => void;
  reorderFavorite: (fromIndex: number, toIndex: number) => void;
  moveFavoriteToTop: (board: string) => void;
  addFavoriteSeparator: (
    anchorBoard: string | null,
    position?: 'before' | 'after',
  ) => Promise<boolean>;
  removeFavoriteSeparator: (separatorOrdinal: number) => Promise<boolean>;
  isFavorite: (board: string) => boolean;
  toggleBookmark: (item: Omit<BookmarkedArticle, 'savedAt'>) => void;
  removeBookmarks: (keys: readonly string[]) => void;
  isBookmarked: (board: string, id: string) => boolean;
  recordArticleVisit: (item: Omit<ReadingHistoryEntry, 'visitedAt'> & { pushScore?: number }) => void;
  removeHistoryItem: (board: string, id: string) => void;
  removeHistoryItems: (keys: readonly string[]) => void;
  clearHistory: () => void;
  isRead: (board: string, id: string) => boolean;
  hasBoardUnread: (board: string, latest: BoardLatestArticleRef | null | undefined) => boolean;
  markBoardReadUpTo: (board: string, id: string) => BoardReadUndoSnapshot | null;
  restoreBoardReadSnapshot: (snapshot: BoardReadUndoSnapshot) => void;
  getLastReadFloor: (board: string, id: string) => number;
  setLastReadFloor: (board: string, id: string, floor: number) => void;
  setLastReadPushScore: (board: string, id: string, pushScore: number) => void;
  addBlockedAuthor: (author: string) => void;
  removeBlockedAuthor: (author: string) => void;
  isBlockedAuthor: (author: string) => boolean;
  addBlockedKeyword: (kw: string) => void;
  removeBlockedKeyword: (kw: string) => void;
  addBlockedBoard: (board: string) => void;
  removeBlockedBoard: (board: string) => void;
  isBlockedBoard: (board: string) => boolean;
  hideArticle: (board: string, id: string) => void;
  unhideArticle: (board: string, id: string) => void;
  isHiddenArticle: (board: string, id: string) => boolean;
  hidePush: (board: string, id: string, floor: number) => void;
  clearHiddenContent: () => void;
  updateSettings: (patch: Partial<AppSettings>) => void;
  clearReadHistory: () => void;
  /** Non-reactive ref-backed lookup for an article's saved bookmark/history metadata. */
  findSavedArticleMeta: (
    board: string,
    id: string,
  ) => { title?: string; author?: string; date?: string } | null;
}

export interface AppFavoritesSlice {
  favorites: string[];
  guestFavorites: string[];
  isPttFavorites: boolean;
  pttFavorites: string[] | null;
  pttFavoritesOwner: string | null;
  pttFavoriteTree: FavoriteTreeNode[] | null;
  favoriteTree: FavoriteTreeNode[] | null;
  isFavorite: (board: string) => boolean;
}

export interface AppReadingStateSlice {
  bookmarks: BookmarkedArticle[];
  history: ReadingHistoryEntry[];
  readIds: Record<string, number>;
  boardReadWatermarks: Record<string, BoardReadWatermark>;
  boardLatestRead: Record<string, BoardReadWatermark>;
  lastReadFloors: Record<string, number>;
  isBookmarked: (board: string, id: string) => boolean;
  isRead: (board: string, id: string) => boolean;
  hasBoardUnread: (board: string, latest: BoardLatestArticleRef | null | undefined) => boolean;
}

export interface AppModerationSlice {
  blockedAuthors: string[];
  blockedKeywords: string[];
  blockedBoards: string[];
  hiddenArticleKeys: string[];
  hiddenPushKeys: string[];
  isBlockedAuthor: (author: string) => boolean;
  isBlockedBoard: (board: string) => boolean;
  isHiddenArticle: (board: string, id: string) => boolean;
}

export type AppStoreActionsSlice = Pick<
  AppStoreValue,
  | 'toggleFavorite'
  | 'syncPttFavorites'
  | 'clearPttFavorites'
  | 'setFavoriteSyncDelegate'
  | 'reorderFavorite'
  | 'moveFavoriteToTop'
  | 'addFavoriteSeparator'
  | 'removeFavoriteSeparator'
  | 'toggleBookmark'
  | 'removeBookmarks'
  | 'recordArticleVisit'
  | 'removeHistoryItem'
  | 'removeHistoryItems'
  | 'clearHistory'
  | 'markBoardReadUpTo'
  | 'restoreBoardReadSnapshot'
  | 'getLastReadFloor'
  | 'setLastReadFloor'
  | 'setLastReadPushScore'
  | 'addBlockedAuthor'
  | 'removeBlockedAuthor'
  | 'addBlockedKeyword'
  | 'removeBlockedKeyword'
  | 'addBlockedBoard'
  | 'removeBlockedBoard'
  | 'hideArticle'
  | 'unhideArticle'
  | 'hidePush'
  | 'clearHiddenContent'
  | 'updateSettings'
  | 'clearReadHistory'
  | 'findSavedArticleMeta'
>;

type StoreReactState = Omit<PersistedState, 'lastReadFloors'>;

function mergeReadPushScore(
  prev: Record<string, number>,
  key: string,
  pushScore: number,
): Record<string, number> {
  if (!key || FORBIDDEN_MAP_KEYS.has(key)) return prev;
  const bucket = normalizePushScoreBucket(pushScore);
  if (Object.hasOwn(prev, key) && bucket <= prev[key]) return prev;
  // Delete before re-inserting so revisited articles move to the end (true MRU)
  const base = { ...prev };
  delete base[key];
  const entries = Object.entries(base);
  const trimmed =
    entries.length >= MAX_READ_PUSH_SCORES
      ? Object.fromEntries(entries.slice(-TRIMMED_READ_PUSH_SCORES))
      : base;
  return { ...trimmed, [key]: bucket };
}

function restoreReadPushScoresMap(
  prev: Record<string, number>,
  removed: Record<string, number> | undefined,
): Record<string, number> {
  if (!removed) return prev;
  const removedEntries = Object.entries(removed);
  if (removedEntries.length === 0) return prev;
  const restoredOnly: Record<string, number> = {};
  const nextPrev: Record<string, number> = { ...prev };
  let changed = false;
  for (const [k, rawVal] of removedEntries) {
    if (!k || FORBIDDEN_MAP_KEYS.has(k) || typeof rawVal !== 'number' || !Number.isFinite(rawVal)) {
      continue;
    }
    const bucket = normalizePushScoreBucket(rawVal);
    if (Object.hasOwn(nextPrev, k)) {
      if (bucket > nextPrev[k]) {
        nextPrev[k] = bucket;
        changed = true;
      }
    } else {
      restoredOnly[k] = bucket;
      changed = true;
    }
  }
  if (!changed) return prev;
  // Place restored older entries before newer `prev` entries so MRU eviction keeps newer visits.
  const merged = { ...restoredOnly, ...nextPrev };
  const entries = Object.entries(merged);
  return entries.length > MAX_READ_PUSH_SCORES
    ? Object.fromEntries(entries.slice(-TRIMMED_READ_PUSH_SCORES))
    : merged;
}

const READ_PUSH_SCORE_PERSIST_DELAY_MS = 1500;

const AppStoreContext = createContext<AppStoreValue | null>(null);
const AppSettingsContext = createContext<AppSettings | null>(null);
const AppFavoritesContext = createContext<AppFavoritesSlice | null>(null);
const AppReadingStateContext = createContext<AppReadingStateSlice | null>(null);
const AppReadPushScoresContext = createContext<Record<string, number> | null>(null);
const AppModerationContext = createContext<AppModerationSlice | null>(null);
const AppStoreActionsContext = createContext<AppStoreActionsSlice | null>(null);
const FavoriteSyncContext = createContext<FavoriteSyncState>(IDLE_FAVORITE_SYNC_STATE);

export function AppStoreProvider({
  children,
  favoriteSync,
}: {
  children: React.ReactNode;
  favoriteSync?: FavoriteSyncDelegate | null;
}) {
  const initialLoadedRef = useRef<PersistedState | null>(null);
  if (initialLoadedRef.current === null) {
    initialLoadedRef.current = loadState();
  }
  const lastReadFloorsRef = useRef<Record<string, number>>(
    initialLoadedRef.current.lastReadFloors,
  );
  const [state, setState] = useState<StoreReactState>(() => {
    const { lastReadFloors: _floors, ...rest } = initialLoadedRef.current!;
    return rest;
  });
  const latestStateRef = useRef(state);
  latestStateRef.current = state;
  const favSliceRef = useRef<FavSlice | null>(null);
  if (favSliceRef.current === null) {
    favSliceRef.current = {
      favorites: state.favorites,
      pttFavorites: state.pttFavorites,
      pttFavoritesOwner: state.pttFavoritesOwner,
      pttFavoriteTree: state.pttFavoriteTree,
    };
  }
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [favoriteSyncState, setFavoriteSyncState] = useState<FavoriteSyncState>(
    IDLE_FAVORITE_SYNC_STATE,
  );
  const favoriteSyncRef = useRef<FavoriteSyncDelegate | null>(favoriteSync ?? null);
  if (favoriteSync !== undefined) {
    favoriteSyncRef.current = favoriteSync;
  }
  const favoriteOpSeqRef = useRef<Map<string, number>>(new Map());
  const pendingFavoriteOpsRef = useRef<Map<string, PendingFavoriteOp>>(new Map());
  const favoriteMutationVersionRef = useRef(0);
  const moveOpIdRef = useRef(0);
  const moveQueueEpochRef = useRef(0);
  const pendingMoveOpsRef = useRef<PendingMoveOp[]>([]);
  const runningMoveEpochRef = useRef<number | null>(null);
  const inFlightToggleCountRef = useRef(0);
  const separatorOpInFlightRef = useRef(false);
  const lastSyncActionRef = useRef<'add' | 'remove' | 'move' | undefined>(undefined);
  const favoriteSyncResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectionUnsubRef = useRef<(() => void) | null>(null);

  const clearFavoriteSyncResetTimer = useCallback(() => {
    if (favoriteSyncResetTimerRef.current) {
      clearTimeout(favoriteSyncResetTimerRef.current);
      favoriteSyncResetTimerRef.current = null;
    }
  }, []);

  const getActivePendingCount = useCallback(
    () => inFlightToggleCountRef.current + pendingMoveOpsRef.current.length,
    [],
  );

  const updateInProgressSyncState = useCallback(
    (action?: 'add' | 'remove' | 'move') => {
      if (!mountedRef.current) return;
      const pendingCount = getActivePendingCount();
      if (pendingCount <= 0) return;
      if (action) {
        lastSyncActionRef.current = action;
      }
      const effectiveAction = action ?? lastSyncActionRef.current;
      clearFavoriteSyncResetTimer();
      const connected = resolveIsConnected(favoriteSyncRef.current);
      const phase: FavoriteSyncPhase = connected ? 'saving' : 'waiting_reconnect';
      const message = getSyncInProgressMessage(connected, effectiveAction);
      setFavoriteSyncState((prev) => {
        if (
          prev.phase === phase &&
          prev.action === effectiveAction &&
          prev.message === message &&
          prev.pendingCount === pendingCount
        ) {
          return prev;
        }
        return {
          phase,
          action: effectiveAction,
          message,
          pendingCount,
        };
      });
    },
    [clearFavoriteSyncResetTimer, getActivePendingCount],
  );

  const markSyncSavedIfIdle = useCallback(
    (action?: 'add' | 'remove' | 'move') => {
      if (!mountedRef.current) return;
      const pendingCount = getActivePendingCount();
      if (pendingCount > 0) {
        updateInProgressSyncState();
        return;
      }
      clearFavoriteSyncResetTimer();
      const effectiveAction = action ?? lastSyncActionRef.current;
      setFavoriteSyncState({
        phase: 'saved',
        action: effectiveAction,
        message: '已同步至 PTT',
        pendingCount: 0,
      });
      favoriteSyncResetTimerRef.current = setTimeout(() => {
        favoriteSyncResetTimerRef.current = null;
        if (!mountedRef.current) return;
        if (getActivePendingCount() === 0) {
          setFavoriteSyncState(IDLE_FAVORITE_SYNC_STATE);
        }
      }, FAVORITE_SYNC_SAVED_RESET_MS);
    },
    [clearFavoriteSyncResetTimer, getActivePendingCount, updateInProgressSyncState],
  );

  const markSyncError = useCallback(
    (action: 'add' | 'remove' | 'move', errorMessage: string) => {
      if (!mountedRef.current) return;
      const pendingCount = getActivePendingCount();
      if (pendingCount > 0) {
        updateInProgressSyncState();
        return;
      }
      clearFavoriteSyncResetTimer();
      setFavoriteSyncState({
        phase: 'error',
        action,
        message: errorMessage,
        pendingCount: 0,
      });
      favoriteSyncResetTimerRef.current = setTimeout(() => {
        favoriteSyncResetTimerRef.current = null;
        if (!mountedRef.current) return;
        if (getActivePendingCount() === 0) {
          setFavoriteSyncState(IDLE_FAVORITE_SYNC_STATE);
        }
      }, FAVORITE_SYNC_ERROR_RESET_MS);
    },
    [clearFavoriteSyncResetTimer, getActivePendingCount, updateInProgressSyncState],
  );

  const attachConnectionSubscription = useCallback(
    (delegate: FavoriteSyncDelegate | null) => {
      connectionUnsubRef.current?.();
      connectionUnsubRef.current = null;
      if (delegate?.subscribeConnection) {
        connectionUnsubRef.current = delegate.subscribeConnection(() => {
          updateInProgressSyncState();
        });
      }
    },
    [updateInProgressSyncState],
  );

  useEffect(() => {
    if (favoriteSync !== undefined) {
      attachConnectionSubscription(favoriteSync);
    }
    return () => {
      connectionUnsubRef.current?.();
      connectionUnsubRef.current = null;
    };
  }, [favoriteSync, attachConnectionSubscription]);

  useEffect(() => {
    return () => {
      clearFavoriteSyncResetTimer();
      connectionUnsubRef.current?.();
      connectionUnsubRef.current = null;
    };
  }, [clearFavoriteSyncResetTimer]);

  // Fallback transition watcher when a delegate provides isConnected() without subscribeConnection()
  useEffect(() => {
    if (favoriteSyncState.phase !== 'waiting_reconnect') return;
    if (favoriteSyncRef.current?.subscribeConnection) return;
    const timer = setInterval(() => {
      updateInProgressSyncState();
    }, 120);
    return () => clearInterval(timer);
  }, [favoriteSyncState.phase, updateInProgressSyncState]);

  const commitFavSlice = useCallback(
    (next: FavSlice, expectedPrev?: StoreReactState, prebuiltNext?: StoreReactState) => {
      favSliceRef.current = next;
      setState((prev) => {
        if (
          prev.favorites === next.favorites &&
          prev.pttFavorites === next.pttFavorites &&
          prev.pttFavoritesOwner === next.pttFavoritesOwner &&
          prev.pttFavoriteTree === next.pttFavoriteTree
        ) {
          return prev;
        }
        if (expectedPrev && prebuiltNext && prev === expectedPrev) {
          return prebuiltNext;
        }
        return {
          ...prev,
          favorites: next.favorites,
          pttFavorites: next.pttFavorites,
          pttFavoritesOwner: next.pttFavoritesOwner,
          pttFavoriteTree: next.pttFavoriteTree,
        };
      });
    },
    [],
  );

  const setFavoriteSyncDelegate = useCallback(
    (delegate: FavoriteSyncDelegate | null) => {
      favoriteSyncRef.current = delegate;
      attachConnectionSubscription(delegate);
    },
    [attachConnectionSubscription],
  );

  const isDirtyRef = useRef(false);
  const floorsDirtyRef = useRef(false);
  const hasMountedPersistRef = useRef(false);
  const prevPersistStateRef = useRef<StoreReactState>(state);
  const lastFlushedStateRef = useRef<StoreReactState | null>(null);
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistDueAtRef = useRef(0);
  const floorPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const buildPersistedSnapshot = useCallback(
    (): PersistedState => ({
      ...latestStateRef.current,
      lastReadFloors: lastReadFloorsRef.current,
    }),
    [],
  );

  const clearSidecarFloors = useCallback(() => {
    try {
      window.localStorage.removeItem(LAST_READ_FLOORS_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }, []);

  const persistFloorsSidecar = useCallback(() => {
    try {
      window.localStorage.setItem(
        LAST_READ_FLOORS_STORAGE_KEY,
        JSON.stringify(lastReadFloorsRef.current),
      );
    } catch {
      // ignore quota/privacy errors; flushPersist will retry into STORAGE_KEY
    }
  }, []);

  const scheduleFloorPersist = useCallback(() => {
    floorsDirtyRef.current = true;
    if (floorPersistTimerRef.current !== null) {
      clearTimeout(floorPersistTimerRef.current);
    }
    floorPersistTimerRef.current = setTimeout(() => {
      floorPersistTimerRef.current = null;
      if (!floorsDirtyRef.current) return;
      // Avoid re-serializing the full minptt_state_v1 blob on every scroll-floor update;
      // flushPersist() folds lastReadFloors back into minptt_state_v1 on hide/unmount.
      persistFloorsSidecar();
    }, 300);
  }, [persistFloorsSidecar]);

  const schedulePersist = useCallback(
    (delayMs = 300) => {
      isDirtyRef.current = true;
      lastFlushedStateRef.current = null;
      const targetAt = Date.now() + delayMs;
      // Coalesce lower-priority live push-score updates without delaying a sooner 300ms flush.
      if (delayMs > 300 && persistTimerRef.current !== null && persistDueAtRef.current <= targetAt) {
        return;
      }
      if (persistTimerRef.current !== null) {
        clearTimeout(persistTimerRef.current);
      }
      persistDueAtRef.current = targetAt;
      persistTimerRef.current = setTimeout(() => {
        persistTimerRef.current = null;
        persistDueAtRef.current = 0;
        if (!isDirtyRef.current && !floorsDirtyRef.current) return;
        if (floorPersistTimerRef.current !== null) {
          clearTimeout(floorPersistTimerRef.current);
          floorPersistTimerRef.current = null;
        }
        if (persistStateToStorage(buildPersistedSnapshot())) {
          isDirtyRef.current = false;
          floorsDirtyRef.current = false;
          clearSidecarFloors();
        }
      }, delayMs);
    },
    [buildPersistedSnapshot, clearSidecarFloors],
  );

  const flushPersist = useCallback(() => {
    if (persistTimerRef.current !== null) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    persistDueAtRef.current = 0;
    if (floorPersistTimerRef.current !== null) {
      clearTimeout(floorPersistTimerRef.current);
      floorPersistTimerRef.current = null;
    }
    if (!isDirtyRef.current && !floorsDirtyRef.current) return;
    if (persistStateToStorage(buildPersistedSnapshot())) {
      isDirtyRef.current = false;
      floorsDirtyRef.current = false;
      clearSidecarFloors();
    } else if (floorsDirtyRef.current) {
      persistFloorsSidecar();
    }
  }, [buildPersistedSnapshot, clearSidecarFloors, persistFloorsSidecar]);

  const flushPersistNow = useCallback((nextState: StoreReactState) => {
    if (persistTimerRef.current !== null) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    persistDueAtRef.current = 0;
    if (floorPersistTimerRef.current !== null) {
      clearTimeout(floorPersistTimerRef.current);
      floorPersistTimerRef.current = null;
    }
    const snapshot: PersistedState = {
      ...nextState,
      lastReadFloors: lastReadFloorsRef.current,
    };
    if (persistStateToStorage(snapshot)) {
      isDirtyRef.current = false;
      floorsDirtyRef.current = false;
      lastFlushedStateRef.current = nextState;
      clearSidecarFloors();
    } else {
      isDirtyRef.current = true;
      lastFlushedStateRef.current = null;
    }
  }, [clearSidecarFloors]);

  // Debounced localStorage persistence (only writes when state actually changes; throttles
  // readPushScores-only live updates to avoid re-serializing minptt_state_v1 every 300ms).
  useEffect(() => {
    if (!hasMountedPersistRef.current) {
      hasMountedPersistRef.current = true;
      prevPersistStateRef.current = state;
      return;
    }
    const prev = prevPersistStateRef.current;
    prevPersistStateRef.current = state;
    if (lastFlushedStateRef.current === state) {
      lastFlushedStateRef.current = null;
      return;
    }
    lastFlushedStateRef.current = null;
    let scoreOnly = prev !== state && prev.readPushScores !== state.readPushScores;
    if (scoreOnly) {
      for (const k of Object.keys(state) as Array<keyof StoreReactState>) {
        if (k !== 'readPushScores' && state[k] !== prev[k]) {
          scoreOnly = false;
          break;
        }
      }
    }
    schedulePersist(scoreOnly ? READ_PUSH_SCORE_PERSIST_DELAY_MS : 300);
  }, [state, schedulePersist]);

  // Flush dirty state immediately if app is backgrounded, closed, or unmounted before debounce completes
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushPersist();
      }
    };
    window.addEventListener('pagehide', flushPersist);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushPersist);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      flushPersist();
    };
  }, [flushPersist]);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-platform', detectPlatformAttr());
    root.setAttribute('data-theme', state.settings.theme);
    safeStorageSet(THEME_STORAGE_KEY, state.settings.theme);
    const barColor =
      state.settings.theme === 'oled'
        ? '#000000'
        : state.settings.theme === 'light'
          ? '#f4f6fa'
          : '#0b0f17';
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', state.settings.theme === 'light' ? '#ffffff' : barColor);
    }
    if (Capacitor.isNativePlatform()) {
      const syncAndroidBarBg = () => {
        if (Capacitor.getPlatform() !== 'android') return;
        try {
          void Promise.resolve(PttNative.setSystemBarBackground?.({ color: barColor })).catch(() => {});
        } catch {
          // Ignore on unsupported web/test environments
        }
      };
      try {
        // Run after SystemBars.setStyle because Capacitor 8 resets decorView to windowBackground
        // on Android WebView < 140 (leaving white status/nav bars behind white icons in Dark mode).
        void Promise.resolve(
          SystemBars.setStyle({
            style:
              state.settings.theme === 'light'
                ? SystemBarsStyle.Light
                : SystemBarsStyle.Dark,
          }),
        )
          .catch(() => {})
          .finally(syncAndroidBarBg);
      } catch {
        syncAndroidBarBg();
      }
    }
  }, [state.settings.theme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-read-style', state.settings.readTitleStyle);
  }, [state.settings.readTitleStyle]);

  useEffect(() => {
    const rootStyle = document.documentElement.style;
    const listScale = String(state.settings.fontScale / 100);
    const articleScale = String(
      (state.settings.articleFontScale ?? state.settings.fontScale) / 100,
    );
    rootStyle.setProperty('--list-font-scale', listScale);
    rootStyle.setProperty('--article-font-scale', articleScale);
  }, [state.settings.fontScale, state.settings.articleFontScale]);

  const isPttFavorites = state.pttFavorites !== null && state.pttFavoritesOwner !== null;
  const activeFavorites = useMemo(
    () => (isPttFavorites ? state.pttFavorites! : state.favorites),
    [isPttFavorites, state.pttFavorites, state.favorites],
  );
  const favoriteTree = useMemo(
    () => (isPttFavorites ? state.pttFavoriteTree : null),
    [isPttFavorites, state.pttFavoriteTree],
  );

  const toggleFavorite = useCallback(
    (board: string) => {
      const cleanBoard = board.trim();
      if (!cleanBoard) return;
      const lower = cleanBoard.toLowerCase();
      const delegate = favoriteSyncRef.current;
      const authUser = resolveSignedInUser(delegate);
      const cur = favSliceRef.current!;

      if (!authUser) {
        const usePtt = cur.pttFavorites !== null && cur.pttFavoritesOwner !== null;
        // When a sync delegate is wired and reports no signed-in user yet, never mutate
        // hydrated cached PTT favorites locally without syncing.
        if (usePtt && delegate !== null) return;
        const list = usePtt ? cur.pttFavorites! : cur.favorites;
        const exists = list.some((b) => b.toLowerCase() === lower);
        if (usePtt && cur.pttFavoriteTree !== null) {
          if (exists) {
            if (!hasTopLevelBoard(cur.pttFavoriteTree, lower)) {
              markSyncError('remove', '此看板位於自訂目錄內，請於 PTT 調整目錄');
              return;
            }
            const nextTree = removeTopLevelBoardFromTree(cur.pttFavoriteTree, cleanBoard)!;
            const nextPtt = dedupeCaseInsensitive(flattenFavoriteBoards(nextTree));
            commitFavSlice({ ...cur, pttFavorites: nextPtt, pttFavoriteTree: nextTree });
          } else {
            const nextTree = addTopLevelBoardToTree(cur.pttFavoriteTree, cleanBoard)!;
            const nextPtt = dedupeCaseInsensitive(flattenFavoriteBoards(nextTree));
            commitFavSlice({ ...cur, pttFavorites: nextPtt, pttFavoriteTree: nextTree });
          }
          return;
        }
        const next = exists
          ? list.filter((b) => b.toLowerCase() !== lower)
          : [cleanBoard, ...list];
        commitFavSlice(usePtt ? { ...cur, pttFavorites: next } : { ...cur, favorites: next });
        return;
      }

      const ownerLower = authUser.toLowerCase();
      // Never promote or mutate guest defaults (cur.favorites) before initial PTT sync completes.
      if (
        cur.pttFavorites === null ||
        !cur.pttFavoritesOwner ||
        cur.pttFavoritesOwner.toLowerCase() !== ownerLower
      ) {
        const inferredAction: 'add' | 'remove' = cur.favorites.some(
          (b) => b.toLowerCase() === lower,
        )
          ? 'remove'
          : 'add';
        const msg = '尚未同步 PTT 我的最愛，請稍候再試';
        markSyncError(inferredAction, msg);
        delegate?.onError?.(msg, cleanBoard, inferredAction);
        return;
      }
      const curBase = cur.pttFavorites;
      const baseIdx = curBase.findIndex((b) => b.toLowerCase() === lower);
      const pending = pendingFavoriteOpsRef.current.get(lower);
      const isCurrentlyFav =
        pending && pending.owner === ownerLower ? pending.action === 'add' : baseIdx >= 0;
      const action: 'add' | 'remove' = isCurrentlyFav ? 'remove' : 'add';
      if (separatorOpInFlightRef.current) {
        const msg = '正在同步分隔線變更，請稍候再調整最愛';
        markSyncError(action, msg);
        delegate?.onError?.(msg, cleanBoard, action);
        return;
      }
      const existingIdx = baseIdx >= 0 ? baseIdx : 0;
      const targetBoard = baseIdx >= 0 ? curBase[baseIdx] : cleanBoard;
      const existingTopTreeIdx = cur.pttFavoriteTree
        ? getTopLevelBoardIndex(cur.pttFavoriteTree, lower)
        : -1;

      // Never strip a folder-only board from favorites or issue a no-op top-level delete to PTT
      if (action === 'remove' && cur.pttFavoriteTree !== null && existingTopTreeIdx < 0) {
        const msg = '此看板位於自訂目錄內，請於 PTT 調整目錄';
        markSyncError('remove', msg);
        delegate?.onError?.(msg, targetBoard, 'remove');
        return;
      }

      const seq = (favoriteOpSeqRef.current.get(lower) ?? 0) + 1;
      favoriteOpSeqRef.current.set(lower, seq);
      favoriteMutationVersionRef.current += 1;
      markPendingMovesAfterToggle(pendingMoveOpsRef.current, ownerLower);

      const opEpoch = moveQueueEpochRef.current;
      const remoteFn =
        action === 'add' ? delegate?.addFavoriteBoard : delegate?.removeFavoriteBoard;
      if (remoteFn) {
        pendingFavoriteOpsRef.current.set(lower, {
          action,
          board: targetBoard,
          owner: ownerLower,
          seq,
          epoch: opEpoch,
        });
      }

      // Optimistically update the logged-in user's PTT favorites without mutating guest favorites
      const nextTree =
        action === 'remove'
          ? removeTopLevelBoardFromTree(cur.pttFavoriteTree, targetBoard)
          : addTopLevelBoardToTree(cur.pttFavoriteTree, targetBoard);
      const nextPtt =
        nextTree !== null
          ? dedupeCaseInsensitive(flattenFavoriteBoards(nextTree))
          : action === 'remove'
            ? curBase.filter((b) => b.toLowerCase() !== lower)
            : curBase.some((b) => b.toLowerCase() === lower)
              ? curBase
              : [...curBase, targetBoard];
      commitFavSlice({
        ...cur,
        pttFavorites: nextPtt,
        pttFavoritesOwner: authUser,
        pttFavoriteTree: nextTree,
      });

      if (!remoteFn) return;

      inFlightToggleCountRef.current += 1;
      updateInProgressSyncState(action);

      void remoteFn(targetBoard).then(
        () => {
          if (opEpoch !== moveQueueEpochRef.current) return;
          inFlightToggleCountRef.current = Math.max(0, inFlightToggleCountRef.current - 1);
          const activePending = pendingFavoriteOpsRef.current.get(lower);
          if (activePending && activePending.seq === seq && activePending.epoch === opEpoch) {
            pendingFavoriteOpsRef.current.delete(lower);
          }
          if (favoriteOpSeqRef.current.get(lower) === seq) {
            markSyncSavedIfIdle(action);
          } else if (getActivePendingCount() > 0) {
            updateInProgressSyncState();
          }
        },
        (err: unknown) => {
          if (opEpoch !== moveQueueEpochRef.current) return;
          inFlightToggleCountRef.current = Math.max(0, inFlightToggleCountRef.current - 1);
          const activePending = pendingFavoriteOpsRef.current.get(lower);
          if (activePending && activePending.seq === seq && activePending.epoch === opEpoch) {
            pendingFavoriteOpsRef.current.delete(lower);
          }
          // Ignore rollback if a newer toggle superseded this op
          if (favoriteOpSeqRef.current.get(lower) !== seq) {
            if (getActivePendingCount() > 0) {
              updateInProgressSyncState();
            }
            return;
          }
          if (!mountedRef.current) return;

          const latest = favSliceRef.current!;
          if (
            latest.pttFavorites !== null &&
            latest.pttFavoritesOwner &&
            latest.pttFavoritesOwner.toLowerCase() === ownerLower
          ) {
            let rolledBack = false;
            if (action === 'add') {
              const rolledTree = removeTopLevelBoardFromTree(latest.pttFavoriteTree, targetBoard);
              const rolledPtt =
                rolledTree !== null
                  ? dedupeCaseInsensitive(flattenFavoriteBoards(rolledTree))
                  : latest.pttFavorites.filter((b) => b.toLowerCase() !== lower);
              commitFavSlice({
                ...latest,
                pttFavorites: rolledPtt,
                pttFavoriteTree: rolledTree,
              });
              rolledBack = true;
            } else if (latest.pttFavoriteTree !== null && existingTopTreeIdx >= 0) {
              if (!hasTopLevelBoard(latest.pttFavoriteTree, lower)) {
                const restoredTree = restoreTopLevelBoardInTree(
                  latest.pttFavoriteTree,
                  targetBoard,
                  existingTopTreeIdx,
                )!;
                commitFavSlice({
                  ...latest,
                  pttFavorites: dedupeCaseInsensitive(flattenFavoriteBoards(restoredTree)),
                  pttFavoriteTree: restoredTree,
                });
                rolledBack = true;
              }
            } else if (!latest.pttFavorites.some((b) => b.toLowerCase() === lower)) {
              const restored = [...latest.pttFavorites];
              const insertAt = Math.min(Math.max(0, existingIdx), restored.length);
              restored.splice(insertAt, 0, targetBoard);
              commitFavSlice({
                ...latest,
                pttFavorites: restored,
              });
              rolledBack = true;
            }
            if (rolledBack) {
              favoriteMutationVersionRef.current += 1;
              markPendingMovesAfterToggle(pendingMoveOpsRef.current, ownerLower);
            }
          }

          const reason = err instanceof Error && err.message ? err.message : '請稍後重試';
          const toastMsg =
            action === 'add'
              ? `無法加入「${targetBoard}」至 PTT 最愛：${reason}`
              : `無法從 PTT 最愛移除「${targetBoard}」：${reason}`;
          markSyncError(action, toastMsg);
          delegate?.onError?.(toastMsg, targetBoard, action);
        },
      );
    },
    [
      commitFavSlice,
      getActivePendingCount,
      markSyncError,
      markSyncSavedIfIdle,
      updateInProgressSyncState,
    ],
  );

  const syncPttFavorites = useCallback(
    (username: string, boards: string[], tree?: FavoriteTreeNode[] | null) => {
      const cleanUser = username.trim();
      if (!cleanUser) return;
      const ownerLower = cleanUser.toLowerCase();
      const dedupedBoards = dedupeCaseInsensitive(boards);
      const cur = favSliceRef.current!;

      const sameOwner =
        cur.pttFavorites !== null &&
        cur.pttFavoritesOwner !== null &&
        cur.pttFavoritesOwner.toLowerCase() === ownerLower;

      // Account switch: unconditionally clear all pending toggle/move state and sync status
      const switchedFromAnotherOwner = cur.pttFavoritesOwner !== null && !sameOwner;
      if (switchedFromAnotherOwner) {
        clearFavoriteSyncResetTimer();
        pendingFavoriteOpsRef.current.clear();
        favoriteOpSeqRef.current.clear();
        moveQueueEpochRef.current += 1;
        favoriteMutationVersionRef.current += 1;
        pendingMoveOpsRef.current = [];
        inFlightToggleCountRef.current = 0;
        separatorOpInFlightRef.current = false;
        lastSyncActionRef.current = undefined;
        if (mountedRef.current) {
          setFavoriteSyncState(IDLE_FAVORITE_SYNC_STATE);
        }
      }

      // Do not clobber an in-flight drag reorder or separator mutation with an overlapping background sync
      const hasInFlightMoveForOwner =
        sameOwner &&
        (separatorOpInFlightRef.current ||
          pendingMoveOpsRef.current.some(
            (op) => op.epoch === moveQueueEpochRef.current && op.owner === ownerLower,
          ));
      if (hasInFlightMoveForOwner) {
        return;
      }

      let baseTree: FavoriteTreeNode[] | null = null;
      if (tree !== undefined) {
        baseTree = tree !== null ? sanitizeFavoriteTree(tree) : null;
      } else if (sameOwner && cur.pttFavoriteTree !== null) {
        baseTree = reconcileTopLevelBoardsInTree(cur.pttFavoriteTree, dedupedBoards);
      }

      const mergedTree = applyPendingToggleOpsToTree(
        baseTree,
        ownerLower,
        pendingFavoriteOpsRef.current,
      );
      const mergedBoards =
        mergedTree !== null
          ? dedupeCaseInsensitive(flattenFavoriteBoards(mergedTree))
          : applyPendingToggleOps(dedupedBoards, ownerLower, pendingFavoriteOpsRef.current);

      commitFavSlice({
        ...cur,
        pttFavorites: mergedBoards,
        pttFavoritesOwner: cleanUser,
        pttFavoriteTree: mergedTree,
      });
    },
    [clearFavoriteSyncResetTimer, commitFavSlice],
  );

  const clearPttFavorites = useCallback(() => {
    clearFavoriteSyncResetTimer();
    pendingFavoriteOpsRef.current.clear();
    separatorOpInFlightRef.current = false;
    favoriteOpSeqRef.current.clear();
    pendingMoveOpsRef.current = [];
    inFlightToggleCountRef.current = 0;
    lastSyncActionRef.current = undefined;
    moveQueueEpochRef.current += 1;
    favoriteMutationVersionRef.current += 1;
    if (mountedRef.current) {
      setFavoriteSyncState(IDLE_FAVORITE_SYNC_STATE);
    }
    const cur = favSliceRef.current!;
    if (
      cur.pttFavorites === null &&
      cur.pttFavoritesOwner === null &&
      cur.pttFavoriteTree === null
    ) {
      return;
    }
    const nextFav: FavSlice = {
      ...cur,
      pttFavorites: null,
      pttFavoritesOwner: null,
      pttFavoriteTree: null,
    };
    const prevBaseline = latestStateRef.current;
    const nextState: StoreReactState = {
      ...prevBaseline,
      favorites: nextFav.favorites,
      pttFavorites: null,
      pttFavoritesOwner: null,
      pttFavoriteTree: null,
    };
    flushPersistNow(nextState);
    commitFavSlice(nextFav, prevBaseline, nextState);
  }, [clearFavoriteSyncResetTimer, commitFavSlice, flushPersistNow]);

  const pumpMoveQueue = useCallback(() => {
    const pumpEpoch = moveQueueEpochRef.current;
    if (runningMoveEpochRef.current === pumpEpoch) return;
    if (pendingMoveOpsRef.current.length === 0) return;

    runningMoveEpochRef.current = pumpEpoch;

    const runLoop = async () => {
      try {
        while (pendingMoveOpsRef.current.length > 0) {
          if (!mountedRef.current || moveQueueEpochRef.current !== pumpEpoch) {
            break;
          }
          const op = pendingMoveOpsRef.current[0];
          if (!op) break;

          if (op.epoch !== pumpEpoch) {
            pendingMoveOpsRef.current.shift();
            continue;
          }

          const delegate = favoriteSyncRef.current;
          const authUser = resolveSignedInUser(delegate);
          const moveBoardFn = delegate?.moveBoard;
          if (!authUser || authUser.toLowerCase() !== op.owner || !moveBoardFn) {
            pendingMoveOpsRef.current.shift();
            if (mountedRef.current && getActivePendingCount() === 0) {
              setFavoriteSyncState(IDLE_FAVORITE_SYNC_STATE);
            }
            continue;
          }

          updateInProgressSyncState('move');

          try {
            const canonical = await moveBoardFn(op.board, op.bbsToIndex);
            if (!mountedRef.current || moveQueueEpochRef.current !== pumpEpoch) {
              break;
            }
            if (pendingMoveOpsRef.current[0]?.id === op.id) {
              pendingMoveOpsRef.current.shift();
            }

            const cur = favSliceRef.current!;
            if (
              cur.pttFavorites === null ||
              !cur.pttFavoritesOwner ||
              cur.pttFavoritesOwner.toLowerCase() !== op.owner
            ) {
              markSyncSavedIfIdle('move');
              continue;
            }

            if (Array.isArray(canonical)) {
              const deduped = dedupeCaseInsensitive(canonical);
              let nextTree: FavoriteTreeNode[] | null = null;
              if (cur.pttFavoriteTree !== null) {
                const rawCachedTree = delegate?.getCachedFavoriteTree?.() ?? null;
                const cachedTree = rawCachedTree ? sanitizeFavoriteTree(rawCachedTree) : null;
                const expectedAfterOp =
                  !op.hadToggleAfter && op.prevTree !== null
                    ? moveTopLevelBoardInTree(op.prevTree, op.board, op.bbsToIndex)
                    : null;
                const baseTree =
                  cachedTree && sameTopLevelBoardOrder(cachedTree, deduped)
                    ? cachedTree
                    : expectedAfterOp && sameTopLevelBoardOrder(expectedAfterOp, deduped)
                      ? expectedAfterOp
                      : sameTopLevelBoardOrder(cur.pttFavoriteTree, deduped)
                        ? cur.pttFavoriteTree
                        : syncTreeTopLevelOrderFromBoards(cur.pttFavoriteTree, deduped)!;
                nextTree = applyPendingToggleOpsToTree(
                  baseTree,
                  op.owner,
                  pendingFavoriteOpsRef.current,
                );
              }
              const merged =
                nextTree !== null
                  ? dedupeCaseInsensitive(flattenFavoriteBoards(nextTree))
                  : applyPendingToggleOps(deduped, op.owner, pendingFavoriteOpsRef.current);
              if (pendingMoveOpsRef.current.length > 0) {
                const nextOp = pendingMoveOpsRef.current[0];
                if (nextOp && nextOp.epoch === op.epoch && !op.hadToggleAfter) {
                  nextOp.prevOrder = merged;
                  nextOp.prevTree = nextTree;
                }
              }
              if (
                favoriteMutationVersionRef.current === op.version &&
                pendingMoveOpsRef.current.length === 0
              ) {
                commitFavSlice({
                  ...cur,
                  pttFavorites: merged,
                  pttFavoriteTree: nextTree,
                });
              }
            }
            markSyncSavedIfIdle('move');
          } catch (err: unknown) {
            if (!mountedRef.current || moveQueueEpochRef.current !== pumpEpoch) {
              break;
            }
            if (pendingMoveOpsRef.current[0]?.id === op.id) {
              pendingMoveOpsRef.current.shift();
            }

            const cur = favSliceRef.current!;
            if (
              cur.pttFavorites !== null &&
              cur.pttFavoritesOwner &&
              cur.pttFavoritesOwner.toLowerCase() === op.owner
            ) {
              const remainingForOwner = pendingMoveOpsRef.current.filter(
                (m) => m.epoch === op.epoch && m.owner === op.owner,
              );

              if (
                favoriteMutationVersionRef.current === op.version &&
                remainingForOwner.length === 0
              ) {
                const restoredOrder = [...op.prevOrder];
                commitFavSlice({
                  ...cur,
                  pttFavorites: restoredOrder,
                  pttFavoriteTree: op.prevTree,
                });
              } else if (!op.hadToggleAfter) {
                let replayed = [...op.prevOrder];
                let replayedTree = op.prevTree;
                for (const nextOp of remainingForOwner) {
                  nextOp.prevOrder = [...replayed];
                  nextOp.prevTree = replayedTree;
                  if (replayedTree !== null) {
                    replayedTree = moveTopLevelBoardInTree(
                      replayedTree,
                      nextOp.board,
                      nextOp.bbsToIndex,
                    );
                    replayed = dedupeCaseInsensitive(flattenFavoriteBoards(replayedTree));
                  } else {
                    replayed = applyBoardMove(replayed, nextOp.board, nextOp.toIndex);
                  }
                }
                commitFavSlice({
                  ...cur,
                  pttFavorites: replayed,
                  pttFavoriteTree: replayedTree,
                });
              } else if (cur.pttFavoriteTree !== null) {
                const restoredTree = moveTopLevelBoardInTree(
                  cur.pttFavoriteTree,
                  op.board,
                  op.bbsFromIndex,
                );
                const restored = dedupeCaseInsensitive(flattenFavoriteBoards(restoredTree));
                for (const nextOp of remainingForOwner) {
                  if (nextOp.prevTree !== null) {
                    nextOp.prevTree = moveTopLevelBoardInTree(
                      nextOp.prevTree,
                      op.board,
                      op.bbsFromIndex,
                    );
                    nextOp.prevOrder = dedupeCaseInsensitive(flattenFavoriteBoards(nextOp.prevTree));
                  } else {
                    nextOp.prevOrder = applyBoardMove(nextOp.prevOrder, op.board, op.fromIndex);
                  }
                }
                commitFavSlice({
                  ...cur,
                  pttFavorites: restored,
                  pttFavoriteTree: restoredTree,
                });
              } else {
                const restored = applyBoardMove(cur.pttFavorites, op.board, op.fromIndex);
                for (const nextOp of remainingForOwner) {
                  nextOp.prevOrder = applyBoardMove(nextOp.prevOrder, op.board, op.fromIndex);
                }
                commitFavSlice({
                  ...cur,
                  pttFavorites: restored,
                });
              }
            }

            const reason = err instanceof Error && err.message ? err.message : '請稍後重試';
            const toastMsg = `同步最愛排序至 PTT 失敗：${reason}`;
            markSyncError('move', toastMsg);
            favoriteSyncRef.current?.onError?.(toastMsg, op.board, 'move');
          }
        }
      } finally {
        if (runningMoveEpochRef.current === pumpEpoch) {
          runningMoveEpochRef.current = null;
        }
        if (
          mountedRef.current &&
          moveQueueEpochRef.current === pumpEpoch &&
          pendingMoveOpsRef.current.length > 0
        ) {
          pumpMoveQueue();
        }
      }
    };

    void runLoop();
  }, [
    commitFavSlice,
    getActivePendingCount,
    markSyncError,
    markSyncSavedIfIdle,
    updateInProgressSyncState,
  ]);

  // Optimistically reorder favorites with 0ms UI lag. When signed in with synced PTT favorites
  // and a moveBoard delegate, serialize background PTT `(M)移動位置` writes in order, protect
  // in-flight reorders from overlapping syncs, and roll back cleanly on failure.
  // When `pttFavoriteTree` is present, `fromIndex` and `toIndex` are strictly 0-based top-level
  // board indices (matching `pttBbsSession.moveFavoriteBoard` and avoiding duplicate folder copies).
  const performReorder = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (
        !Number.isInteger(fromIndex) ||
        !Number.isInteger(toIndex) ||
        fromIndex === toIndex
      ) {
        return;
      }

      const cur = favSliceRef.current!;
      const usePtt = cur.pttFavorites !== null && cur.pttFavoritesOwner !== null;
      const delegate = favoriteSyncRef.current;
      const authUser = resolveSignedInUser(delegate);

      if (!usePtt) {
        if (authUser) {
          const msg = '尚未同步 PTT 我的最愛，請稍候再試';
          markSyncError('move', msg);
          delegate?.onError?.(msg, '', 'move');
          return;
        }
        const list = cur.favorites;
        if (
          fromIndex < 0 ||
          fromIndex >= list.length ||
          toIndex < 0 ||
          toIndex >= list.length
        ) {
          return;
        }
        const next = [...list];
        const [movedBoard] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, movedBoard);
        commitFavSlice({
          ...cur,
          favorites: next,
        });
        return;
      }

      const ownerLower = cur.pttFavoritesOwner!.toLowerCase();
      if (separatorOpInFlightRef.current) {
        const msg = '正在同步分隔線變更，請稍候再調整排序';
        markSyncError('move', msg);
        delegate?.onError?.(msg, '', 'move');
        return;
      }
      // When a sync delegate is wired, never locally mutate cached PTT favorites if no user
      // (or a different user) is currently signed in.
      if (delegate !== null && (!authUser || authUser.toLowerCase() !== ownerLower)) {
        if (authUser) {
          const msg = '尚未同步 PTT 我的最愛，請稍候再試';
          markSyncError('move', msg);
          delegate?.onError?.(msg, '', 'move');
        }
        return;
      }

      const prevOrder = [...cur.pttFavorites!];
      const prevTree = cur.pttFavoriteTree;
      let nextTree = prevTree;
      let nextPtt: string[];
      let movedBoard: string;
      const bbsFromIndex = fromIndex;
      const bbsToIndex = toIndex;

      if (prevTree !== null) {
        const topBoards = prevTree.filter(
          (node): node is FavoriteBoardItem => node.kind === 'board',
        );
        if (
          fromIndex < 0 ||
          fromIndex >= topBoards.length ||
          toIndex < 0 ||
          toIndex >= topBoards.length
        ) {
          return;
        }
        movedBoard = topBoards[fromIndex].board;
        nextTree = moveTopLevelBoardByIndex(prevTree, fromIndex, toIndex);
        if (nextTree === prevTree) {
          return;
        }
        nextPtt = dedupeCaseInsensitive(flattenFavoriteBoards(nextTree));
      } else {
        const list = cur.pttFavorites!;
        if (
          fromIndex < 0 ||
          fromIndex >= list.length ||
          toIndex < 0 ||
          toIndex >= list.length
        ) {
          return;
        }
        const next = [...list];
        [movedBoard] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, movedBoard);
        nextPtt = next;
      }

      commitFavSlice({
        ...cur,
        pttFavorites: nextPtt,
        pttFavoriteTree: nextTree,
      });

      if (!authUser || authUser.toLowerCase() !== ownerLower || !delegate?.moveBoard) {
        return;
      }

      const version = ++favoriteMutationVersionRef.current;
      const id = ++moveOpIdRef.current;
      pendingMoveOpsRef.current.push({
        id,
        epoch: moveQueueEpochRef.current,
        owner: ownerLower,
        board: movedBoard,
        fromIndex,
        toIndex,
        bbsFromIndex,
        bbsToIndex,
        version,
        prevOrder,
        prevTree,
        hadToggleAfter: false,
      });
      updateInProgressSyncState('move');
      pumpMoveQueue();
    },
    [commitFavSlice, markSyncError, pumpMoveQueue, updateInProgressSyncState],
  );

  const reorderFavorite = useCallback(
    (fromIndex: number, toIndex: number) => {
      performReorder(fromIndex, toIndex);
    },
    [performReorder],
  );

  const moveFavoriteToTop = useCallback(
    (board: string) => {
      const cleanBoard = board.trim();
      const lower = cleanBoard.toLowerCase();
      if (!lower) return;
      const cur = favSliceRef.current!;
      const usePtt = cur.pttFavorites !== null && cur.pttFavoritesOwner !== null;
      const delegate = favoriteSyncRef.current;
      const authUser = resolveSignedInUser(delegate);
      if (!usePtt && authUser) {
        const msg = '尚未同步 PTT 我的最愛，請稍候再試';
        markSyncError('move', msg);
        delegate?.onError?.(msg, cleanBoard, 'move');
        return;
      }
      if (usePtt && cur.pttFavoriteTree !== null) {
        const topIdx = getTopLevelBoardIndex(cur.pttFavoriteTree, lower);
        if (topIdx <= 0) return;
        performReorder(topIdx, 0);
        return;
      }
      const list = usePtt ? cur.pttFavorites! : cur.favorites;
      const idx = list.findIndex((b) => b.toLowerCase() === lower);
      if (idx <= 0) return;
      performReorder(idx, 0);
    },
    [markSyncError, performReorder],
  );

  const addFavoriteSeparator = useCallback(
    async (
      anchorBoard: string | null,
      position: 'before' | 'after' = 'after',
    ): Promise<boolean> => {
      const cur = favSliceRef.current!;
      const usePtt = cur.pttFavorites !== null && cur.pttFavoritesOwner !== null;
      const delegate = favoriteSyncRef.current;
      const authUser = resolveSignedInUser(delegate);

      if (!usePtt) {
        const msg = authUser
          ? '尚未同步 PTT 我的最愛，請稍候再試'
          : '請先登入 PTT 帳號以同步我的最愛分隔線';
        markSyncError('add', msg);
        delegate?.onError?.(msg, '', 'add');
        return false;
      }
      const ownerName = cur.pttFavoritesOwner!;
      const ownerLower = ownerName.toLowerCase();
      if (delegate !== null && (!authUser || authUser.toLowerCase() !== ownerLower)) {
        const msg = '尚未同步 PTT 我的最愛，請稍候再試';
        markSyncError('add', msg);
        delegate?.onError?.(msg, '', 'add');
        return false;
      }
      if (
        separatorOpInFlightRef.current ||
        pendingMoveOpsRef.current.length > 0 ||
        pendingFavoriteOpsRef.current.size > 0
      ) {
        const msg = '請稍候目前最愛變更儲存完成再調整分隔線';
        markSyncError('add', msg);
        delegate?.onError?.(msg, '', 'add');
        return false;
      }

      const prevPtt = [...cur.pttFavorites!];
      const prevTree = cur.pttFavoriteTree;
      const baseTree: FavoriteTreeNode[] =
        prevTree !== null
          ? [...prevTree]
          : prevPtt.map((board) => ({ kind: 'board' as const, board }));

      const cleanAnchor = anchorBoard?.trim() || null;
      let insertIdx: number;
      if (cleanAnchor === null) {
        insertIdx = position === 'before' ? 0 : baseTree.length;
      } else {
        const anchorLower = cleanAnchor.toLowerCase();
        const foundIdx = baseTree.findIndex(
          (node) => node.kind === 'board' && node.board.toLowerCase() === anchorLower,
        );
        if (foundIdx < 0) {
          const msg = '找不到目標看板，請重新整理後再試';
          markSyncError('add', msg);
          delegate?.onError?.(msg, cleanAnchor, 'add');
          return false;
        }
        insertIdx = position === 'before' ? foundIdx : foundIdx + 1;
      }

      const nextTree = [...baseTree];
      nextTree.splice(insertIdx, 0, { kind: 'separator' });
      const version = ++favoriteMutationVersionRef.current;
      const opEpoch = moveQueueEpochRef.current;
      commitFavSlice({
        ...cur,
        pttFavorites: prevPtt,
        pttFavoriteTree: nextTree,
      });

      const remoteFn = delegate?.addFavoriteSeparator;
      if (!authUser || !remoteFn) {
        return true;
      }

      separatorOpInFlightRef.current = true;
      inFlightToggleCountRef.current += 1;
      updateInProgressSyncState('add');
      let errorMsg: string | null = null;
      try {
        const result = await remoteFn(cleanAnchor, position);
        if (opEpoch === moveQueueEpochRef.current && mountedRef.current) {
          const latest = favSliceRef.current!;
          if (latest.pttFavoritesOwner?.toLowerCase() === ownerLower) {
            const sanitized = sanitizeFavoriteTree(result.tree);
            const mergedBoards = sanitized
              ? dedupeCaseInsensitive(flattenFavoriteBoards(sanitized))
              : dedupeCaseInsensitive(result.boards);
            commitFavSlice({
              ...latest,
              pttFavorites: mergedBoards,
              pttFavoritesOwner: authUser,
              pttFavoriteTree: sanitized,
            });
          }
        }
        return true;
      } catch (err) {
        errorMsg = err instanceof Error && err.message ? err.message : '新增分隔線失敗';
        if (opEpoch === moveQueueEpochRef.current && mountedRef.current) {
          const latest = favSliceRef.current!;
          if (
            latest.pttFavoritesOwner?.toLowerCase() === ownerLower &&
            favoriteMutationVersionRef.current === version
          ) {
            commitFavSlice({
              ...latest,
              pttFavorites: prevPtt,
              pttFavoriteTree: prevTree,
            });
          }
        }
        return false;
      } finally {
        if (opEpoch === moveQueueEpochRef.current) {
          separatorOpInFlightRef.current = false;
          inFlightToggleCountRef.current = Math.max(0, inFlightToggleCountRef.current - 1);
          if (mountedRef.current) {
            if (errorMsg !== null) {
              markSyncError('add', errorMsg);
              delegate?.onError?.(errorMsg, cleanAnchor ?? '', 'add');
            } else {
              markSyncSavedIfIdle('add');
            }
          }
        }
      }
    },
    [commitFavSlice, markSyncError, markSyncSavedIfIdle, updateInProgressSyncState],
  );

  const removeFavoriteSeparator = useCallback(
    async (separatorOrdinal: number): Promise<boolean> => {
      if (!Number.isInteger(separatorOrdinal) || separatorOrdinal < 0) return false;
      const cur = favSliceRef.current!;
      const usePtt = cur.pttFavorites !== null && cur.pttFavoritesOwner !== null;
      const delegate = favoriteSyncRef.current;
      const authUser = resolveSignedInUser(delegate);

      if (!usePtt || cur.pttFavoriteTree === null) {
        return false;
      }
      const ownerName = cur.pttFavoritesOwner!;
      const ownerLower = ownerName.toLowerCase();
      if (delegate !== null && (!authUser || authUser.toLowerCase() !== ownerLower)) {
        const msg = '尚未同步 PTT 我的最愛，請稍候再試';
        markSyncError('remove', msg);
        delegate?.onError?.(msg, '', 'remove');
        return false;
      }
      if (
        separatorOpInFlightRef.current ||
        pendingMoveOpsRef.current.length > 0 ||
        pendingFavoriteOpsRef.current.size > 0
      ) {
        const msg = '請稍候目前最愛變更儲存完成再調整分隔線';
        markSyncError('remove', msg);
        delegate?.onError?.(msg, '', 'remove');
        return false;
      }

      const prevPtt = [...cur.pttFavorites!];
      const prevTree = cur.pttFavoriteTree;
      let seen = 0;
      let targetTreeIdx = -1;
      for (let i = 0; i < prevTree.length; i++) {
        if (prevTree[i].kind === 'separator') {
          if (seen === separatorOrdinal) {
            targetTreeIdx = i;
            break;
          }
          seen += 1;
        }
      }
      if (targetTreeIdx < 0) return false;

      let prevBoard: string | null = null;
      for (let i = targetTreeIdx - 1; i >= 0; i--) {
        const node = prevTree[i];
        if (node.kind === 'board') {
          prevBoard = node.board;
          break;
        }
      }
      let nextBoard: string | null = null;
      for (let i = targetTreeIdx + 1; i < prevTree.length; i++) {
        const node = prevTree[i];
        if (node.kind === 'board') {
          nextBoard = node.board;
          break;
        }
      }

      const nextTree = [...prevTree];
      nextTree.splice(targetTreeIdx, 1);
      const version = ++favoriteMutationVersionRef.current;
      const opEpoch = moveQueueEpochRef.current;
      commitFavSlice({
        ...cur,
        pttFavorites: prevPtt,
        pttFavoriteTree: nextTree,
      });

      const remoteFn = delegate?.removeFavoriteSeparator;
      if (!authUser || !remoteFn) {
        return true;
      }

      separatorOpInFlightRef.current = true;
      inFlightToggleCountRef.current += 1;
      updateInProgressSyncState('remove');
      let errorMsg: string | null = null;
      try {
        const result = await remoteFn(separatorOrdinal, { prevBoard, nextBoard });
        if (opEpoch === moveQueueEpochRef.current && mountedRef.current) {
          const latest = favSliceRef.current!;
          if (latest.pttFavoritesOwner?.toLowerCase() === ownerLower) {
            const sanitized = sanitizeFavoriteTree(result.tree);
            const mergedBoards = sanitized
              ? dedupeCaseInsensitive(flattenFavoriteBoards(sanitized))
              : dedupeCaseInsensitive(result.boards);
            commitFavSlice({
              ...latest,
              pttFavorites: mergedBoards,
              pttFavoritesOwner: authUser,
              pttFavoriteTree: sanitized,
            });
          }
        }
        return true;
      } catch (err) {
        errorMsg = err instanceof Error && err.message ? err.message : '移除分隔線失敗';
        if (opEpoch === moveQueueEpochRef.current && mountedRef.current) {
          const latest = favSliceRef.current!;
          if (
            latest.pttFavoritesOwner?.toLowerCase() === ownerLower &&
            favoriteMutationVersionRef.current === version
          ) {
            commitFavSlice({
              ...latest,
              pttFavorites: prevPtt,
              pttFavoriteTree: prevTree,
            });
          }
        }
        return false;
      } finally {
        if (opEpoch === moveQueueEpochRef.current) {
          separatorOpInFlightRef.current = false;
          inFlightToggleCountRef.current = Math.max(0, inFlightToggleCountRef.current - 1);
          if (mountedRef.current) {
            if (errorMsg !== null) {
              markSyncError('remove', errorMsg);
              delegate?.onError?.(errorMsg, '', 'remove');
            } else {
              markSyncSavedIfIdle('remove');
            }
          }
        }
      }
    },
    [commitFavSlice, markSyncError, markSyncSavedIfIdle, updateInProgressSyncState],
  );

  const favoriteBoardLowerSet = useMemo(
    () => new Set(activeFavorites.map((b) => b.toLowerCase())),
    [activeFavorites],
  );

  const isFavorite = useCallback(
    (board: string) => favoriteBoardLowerSet.has(board.toLowerCase()),
    [favoriteBoardLowerSet],
  );

  const bookmarkKeySet = useMemo(
    () => new Set(state.bookmarks.map((b) => makeArticleKey(b.board, b.id))),
    [state.bookmarks],
  );

  const toggleBookmark = useCallback((item: Omit<BookmarkedArticle, 'savedAt'>) => {
    setState((prev) => {
      const exists = prev.bookmarks.some(
        (b) => b.board.toLowerCase() === item.board.toLowerCase() && b.id === item.id,
      );
      const bookmarks = exists
        ? prev.bookmarks.filter(
            (b) => !(b.board.toLowerCase() === item.board.toLowerCase() && b.id === item.id),
          )
        : [{ ...item, savedAt: Date.now() }, ...prev.bookmarks].slice(0, 200);
      return { ...prev, bookmarks };
    });
  }, []);

  const removeBookmarks = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    const removeSet = new Set(keys.map(normalizeArticleKey));
    setState((prev) => {
      const next = prev.bookmarks.filter((b) => !removeSet.has(makeArticleKey(b.board, b.id)));
      return next.length === prev.bookmarks.length ? prev : { ...prev, bookmarks: next };
    });
  }, []);

  const isBookmarked = useCallback(
    (board: string, id: string) => bookmarkKeySet.has(makeArticleKey(board, id)),
    [bookmarkKeySet],
  );

  const recordArticleVisit = useCallback(
    (item: Omit<ReadingHistoryEntry, 'visitedAt'> & { pushScore?: number }) => {
      const { pushScore, ...historyMeta } = item;
      const key = makeArticleKey(historyMeta.board, historyMeta.id);
      setState((prev) => {
        const now = Date.now();
        const rest = prev.history.filter((h) => makeArticleKey(h.board, h.id) !== key);
        const nextEntry: ReadingHistoryEntry = {
          ...historyMeta,
          visitedAt: now,
        };
        let nextReadIds = prev.readIds;
        if (!isCoveredByReadWatermark(prev.boardReadWatermarks, historyMeta.board, historyMeta.id)) {
          // Delete before re-inserting so revisited articles move to the end (true MRU)
          const baseReadIds = { ...prev.readIds };
          delete baseReadIds[key];
          const entries = Object.entries(baseReadIds);
          const trimmed = entries.length > 600 ? Object.fromEntries(entries.slice(-400)) : baseReadIds;
          nextReadIds = { ...trimmed, [key]: now };
        }
        const nextReadPushScores =
          typeof pushScore === 'number' && Number.isFinite(pushScore)
            ? mergeReadPushScore(prev.readPushScores, key, pushScore)
            : prev.readPushScores;
        const nextBoardLatestRead = advanceBoardLatestReadMap(
          prev.boardLatestRead,
          historyMeta.board,
          historyMeta.id,
        );
        return {
          ...prev,
          readIds: nextReadIds,
          readPushScores: nextReadPushScores,
          boardLatestRead: nextBoardLatestRead,
          history: [nextEntry, ...rest].slice(0, 100),
        };
      });
    },
    [],
  );

  const removeHistoryItem = useCallback((board: string, id: string) => {
    const key = makeArticleKey(board, id);
    setState((prev) => {
      const next = prev.history.filter((h) => makeArticleKey(h.board, h.id) !== key);
      return next.length === prev.history.length ? prev : { ...prev, history: next };
    });
  }, []);

  const removeHistoryItems = useCallback((keys: readonly string[]) => {
    if (keys.length === 0) return;
    const removeSet = new Set(keys.map(normalizeArticleKey));
    setState((prev) => {
      const next = prev.history.filter((h) => !removeSet.has(makeArticleKey(h.board, h.id)));
      return next.length === prev.history.length ? prev : { ...prev, history: next };
    });
  }, []);

  const clearHistory = useCallback(() => {
    setState((prev) => ({ ...prev, history: [] }));
  }, []);

  const readIdsRef = useRef(state.readIds);
  readIdsRef.current = state.readIds;
  const readPushScoresRef = useRef(state.readPushScores);
  readPushScoresRef.current = state.readPushScores;
  const boardReadWatermarksRef = useRef(state.boardReadWatermarks);
  boardReadWatermarksRef.current = state.boardReadWatermarks;
  const boardLatestReadRef = useRef(state.boardLatestRead);
  boardLatestReadRef.current = state.boardLatestRead;

  const isRead = useCallback(
    (board: string, id: string) =>
      Boolean(state.readIds[makeArticleKey(board, id)]) ||
      isCoveredByReadWatermark(state.boardReadWatermarks, board, id),
    [state.readIds, state.boardReadWatermarks],
  );

  const hasBoardUnread = useCallback(
    (board: string, latest: BoardLatestArticleRef | null | undefined) =>
      isBoardLatestArticleUnread(
        board,
        latest,
        state.readIds,
        state.boardReadWatermarks,
        state.boardLatestRead,
      ),
    [state.readIds, state.boardReadWatermarks, state.boardLatestRead],
  );

  const markBoardReadUpTo = useCallback(
    (board: string, id: string): BoardReadUndoSnapshot | null => {
      const boardLower = board.trim().toLowerCase();
      const cleanId = normalizeArticleId(id);
      const ts = parseArticleTimestamp(cleanId);
      if (!boardLower || FORBIDDEN_MAP_KEYS.has(boardLower) || !cleanId || ts === null) return null;

      const prefix = `${boardLower}:`;
      const nextWatermark: BoardReadWatermark = { ts, id: cleanId };
      const removedReadIds: Record<string, number> = {};
      for (const [k, v] of Object.entries(readIdsRef.current)) {
        if (k.startsWith(prefix)) {
          removedReadIds[k] = v;
        }
      }
      const removedReadPushScores: Record<string, number> = {};
      for (const [k, v] of Object.entries(readPushScoresRef.current)) {
        if (k.startsWith(prefix)) {
          removedReadPushScores[k] = v;
        }
      }
      const snapshot: BoardReadUndoSnapshot = {
        board: boardLower,
        prevWatermark: Object.hasOwn(boardReadWatermarksRef.current, boardLower)
          ? boardReadWatermarksRef.current[boardLower]
          : null,
        prevLatestRead: Object.hasOwn(boardLatestReadRef.current, boardLower)
          ? boardLatestReadRef.current[boardLower]
          : null,
        removedReadIds,
        ...(Object.keys(removedReadPushScores).length > 0 ? { removedReadPushScores } : {}),
      };

      setState((prev) => {
        const nextReadIds: Record<string, number> = {};
        for (const [k, v] of Object.entries(prev.readIds)) {
          if (!k.startsWith(prefix)) {
            nextReadIds[k] = v;
          }
        }
        let nextReadPushScores = prev.readPushScores;
        let hasBoardPushScore = false;
        for (const k of Object.keys(prev.readPushScores)) {
          if (k.startsWith(prefix)) {
            hasBoardPushScore = true;
            break;
          }
        }
        if (hasBoardPushScore) {
          const filtered: Record<string, number> = {};
          for (const [k, v] of Object.entries(prev.readPushScores)) {
            if (!k.startsWith(prefix)) {
              filtered[k] = v;
            }
          }
          nextReadPushScores = filtered;
        }
        const nextWatermarks = { ...prev.boardReadWatermarks };
        delete nextWatermarks[boardLower];
        const entries = Object.entries(nextWatermarks);
        const trimmed =
          entries.length >= MAX_BOARD_READ_WATERMARKS
            ? Object.fromEntries(entries.slice(-(MAX_BOARD_READ_WATERMARKS - 1)))
            : nextWatermarks;
        const finalWatermarks = { ...trimmed, [boardLower]: nextWatermark };
        const nextLatestMap = { ...prev.boardLatestRead };
        delete nextLatestMap[boardLower];
        const latestEntries = Object.entries(nextLatestMap);
        const trimmedLatest =
          latestEntries.length >= MAX_BOARD_READ_WATERMARKS
            ? Object.fromEntries(latestEntries.slice(-(MAX_BOARD_READ_WATERMARKS - 1)))
            : nextLatestMap;
        const nextLatestRead = { ...trimmedLatest, [boardLower]: nextWatermark };
        return {
          ...prev,
          readIds: nextReadIds,
          readPushScores: nextReadPushScores,
          boardReadWatermarks: finalWatermarks,
          boardLatestRead: nextLatestRead,
        };
      });

      return snapshot;
    },
    [],
  );

  const restoreBoardReadSnapshot = useCallback((snapshot: BoardReadUndoSnapshot) => {
    const boardLower = snapshot.board.trim().toLowerCase();
    if (!boardLower || FORBIDDEN_MAP_KEYS.has(boardLower)) return;
    setState((prev) => {
      const nextReadIds = { ...prev.readIds, ...snapshot.removedReadIds };
      let nextWatermarks = { ...prev.boardReadWatermarks };
      if (snapshot.prevWatermark) {
        if (!Object.prototype.hasOwnProperty.call(nextWatermarks, boardLower)) {
          const entries = Object.entries(nextWatermarks);
          if (entries.length >= MAX_BOARD_READ_WATERMARKS) {
            nextWatermarks = Object.fromEntries(entries.slice(-(MAX_BOARD_READ_WATERMARKS - 1)));
          }
        }
        nextWatermarks[boardLower] = snapshot.prevWatermark;
      } else {
        delete nextWatermarks[boardLower];
      }
      let nextLatestRead = prev.boardLatestRead;
      if (snapshot.prevLatestRead !== undefined) {
        nextLatestRead = { ...prev.boardLatestRead };
        if (snapshot.prevLatestRead) {
          if (!Object.prototype.hasOwnProperty.call(nextLatestRead, boardLower)) {
            const latestEntries = Object.entries(nextLatestRead);
            if (latestEntries.length >= MAX_BOARD_READ_WATERMARKS) {
              nextLatestRead = Object.fromEntries(
                latestEntries.slice(-(MAX_BOARD_READ_WATERMARKS - 1)),
              );
            }
          }
          nextLatestRead[boardLower] = snapshot.prevLatestRead;
        } else {
          delete nextLatestRead[boardLower];
        }
      }
      return {
        ...prev,
        readIds: nextReadIds,
        readPushScores: restoreReadPushScoresMap(
          prev.readPushScores,
          snapshot.removedReadPushScores,
        ),
        boardReadWatermarks: nextWatermarks,
        boardLatestRead: nextLatestRead,
      };
    });
  }, []);

  const getLastReadFloor = useCallback(
    (board: string, id: string) => lastReadFloorsRef.current[makeArticleKey(board, id)] ?? 0,
    [],
  );

  const setLastReadFloor = useCallback(
    (board: string, id: string, floor: number) => {
      if (floor <= 0) return;
      const key = makeArticleKey(board, id);
      const prevFloors = lastReadFloorsRef.current;
      const cur = prevFloors[key] ?? 0;
      if (floor <= cur) return;
      // Delete before re-inserting so frequently revisited threads move to the end (true MRU)
      const nextFloors = { ...prevFloors };
      delete nextFloors[key];
      const entries = Object.entries(nextFloors);
      const trimmed =
        entries.length >= 350 ? Object.fromEntries(entries.slice(-240)) : nextFloors;
      lastReadFloorsRef.current = { ...trimmed, [key]: floor };
      scheduleFloorPersist();
    },
    [scheduleFloorPersist],
  );

  const setLastReadPushScore = useCallback((board: string, id: string, pushScore: number) => {
    if (!Number.isFinite(pushScore)) return;
    const key = makeArticleKey(board, id);
    if (!key || FORBIDDEN_MAP_KEYS.has(key)) return;
    setState((prev) => {
      const next = mergeReadPushScore(prev.readPushScores, key, pushScore);
      return next === prev.readPushScores ? prev : { ...prev, readPushScores: next };
    });
  }, []);

  const addBlockedAuthor = useCallback((author: string) => {
    const clean = author.trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    setState((prev) => {
      if (prev.blockedAuthors.some((a) => a.toLowerCase() === lower)) return prev;
      return {
        ...prev,
        blockedAuthors: [clean, ...prev.blockedAuthors].slice(0, MAX_BLOCKED_AUTHORS),
      };
    });
  }, []);

  const removeBlockedAuthor = useCallback((author: string) => {
    const lower = author.trim().toLowerCase();
    setState((prev) => ({
      ...prev,
      blockedAuthors: prev.blockedAuthors.filter((a) => a.toLowerCase() !== lower),
    }));
  }, []);

  const blockedAuthorLowerSet = useMemo(
    () => new Set(state.blockedAuthors.map((a) => a.toLowerCase())),
    [state.blockedAuthors],
  );

  const isBlockedAuthor = useCallback(
    (author: string) => {
      const lower = author.trim().toLowerCase();
      return lower.length > 0 && blockedAuthorLowerSet.has(lower);
    },
    [blockedAuthorLowerSet],
  );

  const addBlockedBoard = useCallback((board: string) => {
    const clean = board.trim();
    if (!clean || !isValidBoardName(clean)) return;
    const lower = clean.toLowerCase();
    setState((prev) => {
      if (prev.blockedBoards.some((b) => b.toLowerCase() === lower)) return prev;
      return {
        ...prev,
        blockedBoards: [clean, ...prev.blockedBoards].slice(0, MAX_BLOCKED_BOARDS),
      };
    });
  }, []);

  const removeBlockedBoard = useCallback((board: string) => {
    const lower = board.trim().toLowerCase();
    setState((prev) => {
      const next = prev.blockedBoards.filter((b) => b.toLowerCase() !== lower);
      return next.length === prev.blockedBoards.length ? prev : { ...prev, blockedBoards: next };
    });
  }, []);

  const blockedBoardLowerSet = useMemo(
    () => new Set(state.blockedBoards.map((b) => b.toLowerCase())),
    [state.blockedBoards],
  );

  const isBlockedBoard = useCallback(
    (board: string) => {
      const lower = board.trim().toLowerCase();
      return lower.length > 0 && blockedBoardLowerSet.has(lower);
    },
    [blockedBoardLowerSet],
  );

  const addBlockedKeyword = useCallback((kw: string) => {
    const clean = kw.trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    setState((prev) => {
      if (prev.blockedKeywords.some((k) => k.toLowerCase() === lower)) return prev;
      return {
        ...prev,
        blockedKeywords: [clean, ...prev.blockedKeywords].slice(0, MAX_BLOCKED_KEYWORDS),
      };
    });
  }, []);

  const removeBlockedKeyword = useCallback((kw: string) => {
    const lower = kw.trim().toLowerCase();
    setState((prev) => ({
      ...prev,
      blockedKeywords: prev.blockedKeywords.filter((k) => k.toLowerCase() !== lower),
    }));
  }, []);

  const hideArticle = useCallback((board: string, id: string) => {
    const cleanBoard = board.trim();
    const cleanId = id.trim();
    if (!cleanBoard || !cleanId) return;
    const key = makeArticleKey(cleanBoard, cleanId);
    setState((prev) => {
      if (prev.hiddenArticleKeys.includes(key)) return prev;
      return {
        ...prev,
        hiddenArticleKeys: [key, ...prev.hiddenArticleKeys].slice(0, MAX_HIDDEN_CONTENT_KEYS),
      };
    });
  }, []);

  const unhideArticle = useCallback((board: string, id: string) => {
    const key = makeArticleKey(board.trim(), id.trim());
    setState((prev) => ({
      ...prev,
      hiddenArticleKeys: prev.hiddenArticleKeys.filter((k) => k !== key),
    }));
  }, []);

  const hiddenArticleKeySet = useMemo(
    () => new Set(state.hiddenArticleKeys),
    [state.hiddenArticleKeys],
  );

  const isHiddenArticle = useCallback(
    (board: string, id: string) => {
      const cleanBoard = board.trim();
      const cleanId = id.trim();
      if (!cleanBoard || !cleanId) return false;
      return hiddenArticleKeySet.has(makeArticleKey(cleanBoard, cleanId));
    },
    [hiddenArticleKeySet],
  );

  const hidePush = useCallback((board: string, id: string, floor: number) => {
    const cleanBoard = board.trim();
    const cleanId = id.trim();
    if (!cleanBoard || !cleanId || !Number.isFinite(floor) || floor <= 0) return;
    const key = makePushKey(cleanBoard, cleanId, Math.trunc(floor));
    setState((prev) => {
      if (prev.hiddenPushKeys.includes(key)) return prev;
      return {
        ...prev,
        hiddenPushKeys: [key, ...prev.hiddenPushKeys].slice(0, MAX_HIDDEN_CONTENT_KEYS),
      };
    });
  }, []);

  const clearHiddenContent = useCallback(() => {
    setState((prev) => ({
      ...prev,
      hiddenArticleKeys: [],
      hiddenPushKeys: [],
    }));
  }, []);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setState((prev) => {
      const next: AppSettings = { ...prev.settings, ...patch };
      if (patch.fontScale !== undefined) {
        const clamped = clampFontScale(patch.fontScale);
        next.fontScale = clamped;
        if (patch.fontSize === undefined) {
          next.fontSize = scaleToLegacyFontSize(clamped);
        }
      } else if (patch.fontSize !== undefined && VALID_FONT_SIZES.has(patch.fontSize)) {
        next.fontScale = legacyFontSizeToScale(patch.fontSize);
      }
      if (patch.articleFontScale !== undefined) {
        next.articleFontScale =
          patch.articleFontScale === null ? null : clampFontScale(patch.articleFontScale);
      }
      if (patch.pushColorStyle !== undefined) {
        next.pushColorStyle = VALID_PUSH_COLOR_STYLES.has(patch.pushColorStyle)
          ? patch.pushColorStyle
          : prev.settings.pushColorStyle;
      }
      if (patch.readerDockSide !== undefined) {
        next.readerDockSide = VALID_READER_DOCK_SIDES.has(patch.readerDockSide)
          ? patch.readerDockSide
          : prev.settings.readerDockSide;
      }
      if (patch.readerWidth !== undefined) {
        next.readerWidth = VALID_READER_WIDTHS.has(patch.readerWidth)
          ? patch.readerWidth
          : prev.settings.readerWidth;
      }
      if (patch.layoutMode !== undefined) {
        next.layoutMode = VALID_LAYOUT_MODES.has(patch.layoutMode)
          ? patch.layoutMode
          : prev.settings.layoutMode;
      }
      if (patch.readTitleStyle !== undefined) {
        next.readTitleStyle = VALID_READ_TITLE_STYLES.has(patch.readTitleStyle)
          ? patch.readTitleStyle
          : prev.settings.readTitleStyle;
      }
      if (patch.startupPage !== undefined) {
        next.startupPage = VALID_STARTUP_PAGES.has(patch.startupPage)
          ? patch.startupPage
          : prev.settings.startupPage;
      }
      if (patch.hideHotThumbnails !== undefined) {
        next.hideHotThumbnails = Boolean(patch.hideHotThumbnails);
      }
      if (patch.showLinkPreviews !== undefined) {
        next.showLinkPreviews = Boolean(patch.showLinkPreviews);
      }
      if (patch.mergeConsecutivePushes !== undefined) {
        next.mergeConsecutivePushes = Boolean(patch.mergeConsecutivePushes);
      }
      if (patch.highlightSameIpPushes !== undefined) {
        next.highlightSameIpPushes = Boolean(patch.highlightSameIpPushes);
      }
      if (patch.autoTrackPosts !== undefined) {
        next.autoTrackPosts = Boolean(patch.autoTrackPosts);
      }
      if (patch.autoTrackPushes !== undefined) {
        next.autoTrackPushes = Boolean(patch.autoTrackPushes);
      }
      if (patch.notifyTrackedUpdates !== undefined) {
        next.notifyTrackedUpdates = Boolean(patch.notifyTrackedUpdates);
      }
      if (patch.dailyAutoLogin !== undefined) {
        next.dailyAutoLogin = Boolean(patch.dailyAutoLogin);
      }
      if (patch.boardPushThresholds !== undefined) {
        next.boardPushThresholds = sanitizeBoardPushThresholds(patch.boardPushThresholds);
      }
      if (patch.showBoardUnreadIndicator !== undefined) {
        next.showBoardUnreadIndicator = Boolean(patch.showBoardUnreadIndicator);
      }
      if (patch.showArticleNewPushIndicator !== undefined) {
        next.showArticleNewPushIndicator = Boolean(patch.showArticleNewPushIndicator);
      }
      return { ...prev, settings: next };
    });
  }, []);

  const clearReadHistory = useCallback(() => {
    lastReadFloorsRef.current = {};
    floorsDirtyRef.current = true;
    if (floorPersistTimerRef.current !== null) {
      clearTimeout(floorPersistTimerRef.current);
      floorPersistTimerRef.current = null;
    }
    clearSidecarFloors();
    setState((prev) => ({
      ...prev,
      readIds: {},
      readPushScores: {},
      boardReadWatermarks: {},
      boardLatestRead: {},
      history: [],
    }));
  }, [clearSidecarFloors]);

  const findSavedArticleMeta = useCallback(
    (board: string, id: string): { title?: string; author?: string; date?: string } | null => {
      const boardLower = board.toLowerCase();
      const cur = latestStateRef.current;
      const fromBookmark = cur.bookmarks.find(
        (b) => b.board.toLowerCase() === boardLower && b.id === id,
      );
      const fromHistory = cur.history.find(
        (h) => h.board.toLowerCase() === boardLower && h.id === id,
      );
      if (!fromBookmark && !fromHistory) return null;
      return {
        title: fromBookmark?.title || fromHistory?.title,
        author: fromBookmark?.author || fromHistory?.author,
        date: fromBookmark?.date || fromHistory?.date,
      };
    },
    [],
  );

  const favoritesSlice = useMemo<AppFavoritesSlice>(
    () => ({
      favorites: activeFavorites,
      guestFavorites: state.favorites,
      isPttFavorites,
      pttFavorites: state.pttFavorites,
      pttFavoritesOwner: state.pttFavoritesOwner,
      pttFavoriteTree: state.pttFavoriteTree,
      favoriteTree,
      isFavorite,
    }),
    [
      activeFavorites,
      state.favorites,
      isPttFavorites,
      state.pttFavorites,
      state.pttFavoritesOwner,
      state.pttFavoriteTree,
      favoriteTree,
      isFavorite,
    ],
  );

  const readingStateSlice = useMemo<AppReadingStateSlice>(
    () => ({
      bookmarks: state.bookmarks,
      history: state.history,
      readIds: state.readIds,
      boardReadWatermarks: state.boardReadWatermarks,
      boardLatestRead: state.boardLatestRead,
      get lastReadFloors() {
        return lastReadFloorsRef.current;
      },
      isBookmarked,
      isRead,
      hasBoardUnread,
    }),
    [
      state.bookmarks,
      state.history,
      state.readIds,
      state.boardReadWatermarks,
      state.boardLatestRead,
      isBookmarked,
      isRead,
      hasBoardUnread,
    ],
  );

  const moderationSlice = useMemo<AppModerationSlice>(
    () => ({
      blockedAuthors: state.blockedAuthors,
      blockedKeywords: state.blockedKeywords,
      blockedBoards: state.blockedBoards,
      hiddenArticleKeys: state.hiddenArticleKeys,
      hiddenPushKeys: state.hiddenPushKeys,
      isBlockedAuthor,
      isBlockedBoard,
      isHiddenArticle,
    }),
    [
      state.blockedAuthors,
      state.blockedKeywords,
      state.blockedBoards,
      state.hiddenArticleKeys,
      state.hiddenPushKeys,
      isBlockedAuthor,
      isBlockedBoard,
      isHiddenArticle,
    ],
  );

  const actionsSlice = useMemo<AppStoreActionsSlice>(
    () => ({
      toggleFavorite,
      syncPttFavorites,
      clearPttFavorites,
      setFavoriteSyncDelegate,
      reorderFavorite,
      moveFavoriteToTop,
      addFavoriteSeparator,
      removeFavoriteSeparator,
      toggleBookmark,
      removeBookmarks,
      recordArticleVisit,
      removeHistoryItem,
      removeHistoryItems,
      clearHistory,
      markBoardReadUpTo,
      restoreBoardReadSnapshot,
      getLastReadFloor,
      setLastReadFloor,
      setLastReadPushScore,
      addBlockedAuthor,
      removeBlockedAuthor,
      addBlockedKeyword,
      removeBlockedKeyword,
      addBlockedBoard,
      removeBlockedBoard,
      hideArticle,
      unhideArticle,
      hidePush,
      clearHiddenContent,
      updateSettings,
      clearReadHistory,
      findSavedArticleMeta,
    }),
    [
      toggleFavorite,
      syncPttFavorites,
      clearPttFavorites,
      setFavoriteSyncDelegate,
      reorderFavorite,
      moveFavoriteToTop,
      addFavoriteSeparator,
      removeFavoriteSeparator,
      toggleBookmark,
      removeBookmarks,
      recordArticleVisit,
      removeHistoryItem,
      removeHistoryItems,
      clearHistory,
      markBoardReadUpTo,
      restoreBoardReadSnapshot,
      getLastReadFloor,
      setLastReadFloor,
      setLastReadPushScore,
      addBlockedAuthor,
      removeBlockedAuthor,
      addBlockedKeyword,
      removeBlockedKeyword,
      addBlockedBoard,
      removeBlockedBoard,
      hideArticle,
      unhideArticle,
      hidePush,
      clearHiddenContent,
      updateSettings,
      clearReadHistory,
      findSavedArticleMeta,
    ],
  );

  const value = useMemo<AppStoreValue>(
    () => ({
      settings: state.settings,
      ...favoritesSlice,
      ...readingStateSlice,
      readPushScores: state.readPushScores,
      get lastReadFloors() {
        return lastReadFloorsRef.current;
      },
      ...moderationSlice,
      ...actionsSlice,
    }),
    [
      state.settings,
      favoritesSlice,
      readingStateSlice,
      state.readPushScores,
      moderationSlice,
      actionsSlice,
    ],
  );

  return (
    <AppStoreActionsContext.Provider value={actionsSlice}>
      <AppSettingsContext.Provider value={state.settings}>
        <AppFavoritesContext.Provider value={favoritesSlice}>
          <AppReadingStateContext.Provider value={readingStateSlice}>
            <AppReadPushScoresContext.Provider value={state.readPushScores}>
              <AppModerationContext.Provider value={moderationSlice}>
                <AppStoreContext.Provider value={value}>
                  <FavoriteSyncContext.Provider value={favoriteSyncState}>
                    {children}
                  </FavoriteSyncContext.Provider>
                </AppStoreContext.Provider>
              </AppModerationContext.Provider>
            </AppReadPushScoresContext.Provider>
          </AppReadingStateContext.Provider>
        </AppFavoritesContext.Provider>
      </AppSettingsContext.Provider>
    </AppStoreActionsContext.Provider>
  );
}

export function useAppStore(): AppStoreValue {
  const ctx = useContext(AppStoreContext);
  if (!ctx) throw new Error('useAppStore must be used inside AppStoreProvider');
  return ctx;
}

export function useAppSettings(): AppSettings {
  const ctx = useContext(AppSettingsContext);
  if (!ctx) throw new Error('useAppSettings must be used inside AppStoreProvider');
  return ctx;
}

export function useAppFavorites(): AppFavoritesSlice {
  const ctx = useContext(AppFavoritesContext);
  if (!ctx) throw new Error('useAppFavorites must be used inside AppStoreProvider');
  return ctx;
}

export function useAppReadingState(): AppReadingStateSlice {
  const ctx = useContext(AppReadingStateContext);
  if (!ctx) throw new Error('useAppReadingState must be used inside AppStoreProvider');
  return ctx;
}

export function useAppReadPushScores(): Record<string, number> {
  const ctx = useContext(AppReadPushScoresContext);
  if (!ctx) throw new Error('useAppReadPushScores must be used inside AppStoreProvider');
  return ctx;
}

export function useAppModeration(): AppModerationSlice {
  const ctx = useContext(AppModerationContext);
  if (!ctx) throw new Error('useAppModeration must be used inside AppStoreProvider');
  return ctx;
}

export function useAppStoreActions(): AppStoreActionsSlice {
  const ctx = useContext(AppStoreActionsContext);
  if (!ctx) throw new Error('useAppStoreActions must be used inside AppStoreProvider');
  return ctx;
}

export function useFavoriteSyncState(): FavoriteSyncState {
  return useContext(FavoriteSyncContext);
}

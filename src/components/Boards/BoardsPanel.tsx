import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AlertCircle,
  Bookmark,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  CornerDownRight,
  EyeOff,
  Flame,
  Folder,
  FolderOpen,
  FolderTree,
  GripVertical,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Star,
  X,
} from 'lucide-react';
import type {
  BoardClassEntry,
  BoardInfo,
  FavoriteBoardItem,
  FavoriteFolderItem,
  FavoriteTreeNode,
} from '../../../shared/types';
import { isValidBoardName, parseArticleJumpTarget } from '../../../shared/aid';
import { formatRelativeAge } from '../../../shared/hotRank';
import { PTT_ROOT_CLASS_ID } from '../../../shared/pttParserCore';
import { isAbortError } from '../../api/http';
import { fetchBoardClass, fetchBoardPage } from '../../api/pttApi';
import { getDirectoryBoard, searchAllBoards } from '../../data/pttBoardDirectory';
import { isDemoMode } from '../../lib/demoMode';
import { formatPttArticleDateOnly } from '../../lib/formatArticleMeta';
import { getNativePlatform } from '../../native/pttNative';
import { BACK_LAYER, useBackHandler } from '../../lib/backButton';
import {
  clearCssAnimation,
  replayCssAnimation,
  triggerIconPop,
  tryVibrate,
} from '../../lib/motion';
import { scheduleScrollRestore } from '../../lib/scrollRestore';
import {
  clearDirectorySearchHistory,
  recordDirectorySearch,
  removeDirectorySearchEntry,
  useSearchHistory,
} from '../../lib/searchHistory';
import { SearchHistoryStrip, type SearchHistoryChipItem } from '../UI/SearchHistoryStrip';
import { makeArticleKey } from '../../store/appStorePersistence';
import {
  useAppFavorites,
  useAppModeration,
  useAppReadingState,
  useAppSettings,
  useAppStoreActions,
  useFavoriteSyncState,
} from '../../store/useAppStore';
import { useBbsSessionSelector } from '../../hooks/useBbsSession';
import { resolveBbsAccountState } from '../../lib/bbsAccountState';
import { clearWindowSelection, useGhostClickGuard } from '../../hooks/useGhostClickGuard';
import { DEFAULT_LONG_PRESS_GHOST_CLICK_MS } from '../../hooks/useLongPress';
import { usePullToRefresh } from '../../hooks/useMobileGestures';
import { useMultiSelect } from '../../hooks/useMultiSelect';
import {
  HORIZONTAL_SWIPE_EDGE_EXCLUSION_PX,
  useHorizontalSwipe,
  useTabSlideAnimation,
} from '../../hooks/useHorizontalSwipe';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { PullToRefreshIndicator } from '../Layout/PullToRefreshIndicator';
import { MultiSelectActionBar } from '../UI/MultiSelectActionBar';
import { BoardClassBrowser, type BoardClassBreadcrumb } from './BoardClassBrowser';
import { BoardUnreadIndicator } from './BoardUnreadIndicator';
import {
  getBoardLatestMetaSnapshot,
  subscribeBoardLatestMeta,
} from '../../lib/boardPageCache';
import {
  BOARD_PREFETCH_INITIAL_VISIBLE_FALLBACK,
  BOARD_PREFETCH_START_DELAY_MS,
  prefetchBoardsUnread,
} from '../../lib/boardUnreadPrefetch';
import {
  BOARD_FONT_SCALE_CLASSES,
  BOARD_TABS,
  collectActiveFavoriteBoards,
  computeTargetIndex,
  computeTargetSlotTop,
  countFavoriteFolderBoards,
  extractCanonicalBoardName,
  extractLiveBoardSubtitle,
  FAV_AUTOSCROLL_EDGE_PX,
  FAV_DRAG_COMMIT_THRESHOLD_PX,
  FAV_HOLD_CANCEL_MOVE_PX,
  FAV_LONG_PRESS_DELAY_MS,
  folderHasUnreadBoard,
  getBoardFontScaleClasses,
  getHotnessColor,
  getTouchPoint,
  LIVE_PROBE_DEBOUNCE_MS,
  measureFavoriteRows,
  type ActiveDragSession,
  type ActiveDragVisualState,
  type BoardFontScaleConfig,
  type BoardTab,
  type LiveBoardProbe,
  type PendingHoldSession,
} from './boardsPanelUtils';
import {
  BoardDirectoryRow,
  BookmarkItemRow,
  HistoryItemRow,
  HotBoardRow,
  type SavedArticleActionSource,
} from './BoardsListRows';
import {
  BoardActionSheet,
  FavoriteSeparatorActionSheet,
  SavedArticleActionSheet,
} from './BoardsActionSheets';

const EMPTY_STRING_KEYS: readonly string[] = [];
const SAVED_ARTICLE_SHEET_GHOST_CLICK_MS = 2_000;

type SavedArticleTabKind = 'bookmarks' | 'history';

export { BOARD_FONT_SCALE_CLASSES, FAV_LONG_PRESS_DELAY_MS, getBoardFontScaleClasses };
export type { BoardFontScaleConfig, BoardTab };

interface BoardsPanelProps {
  hotBoards: BoardInfo[];
  loadingHot: boolean;
  hotError: string | null;
  syncingFavorites?: boolean;
  selectedBoard: string;
  isVisible?: boolean;
  /** True while revealed underneath a sliding board pane during interactive swipe-back. */
  isPeeking?: boolean;
  /** True when rendered in side-by-side 2-pane mode (incl. iPhone Duo Regular-width upright 669×951). */
  isTwoPane?: boolean;
  /** True when rendered alongside the mobile bottom navigation bar (adds safe-area inset when false). */
  hasBottomNav?: boolean;
  activeTab?: BoardTab;
  onTabChange?: (tab: BoardTab) => void;
  /** Optional parent-owned ref storing each tab's last scrollTop across unmounts (e.g. 2-pane drill or tab switches). */
  scrollTopByTabRef?: React.MutableRefObject<Partial<Record<BoardTab, number>>>;
  onSelectBoard: (board: string) => void;
  onSelectBookmark: (board: string, articleId: string) => void;
  onRefreshHot: () => void | Promise<void>;
  onRefreshFavorites?: (opts?: { force?: boolean }) => void | Promise<void>;
}

export const BoardsPanel = React.memo(function BoardsPanel({
  hotBoards,
  loadingHot,
  hotError,
  syncingFavorites = false,
  selectedBoard,
  isVisible = true,
  isPeeking = false,
  isTwoPane,
  hasBottomNav = true,
  activeTab: controlledTab,
  onTabChange,
  scrollTopByTabRef,
  onSelectBoard,
  onSelectBookmark,
  onRefreshHot,
  onRefreshFavorites,
}: BoardsPanelProps) {
  const [internalTab, setInternalTab] = useState<BoardTab>('favorites');
  const tab = controlledTab ?? internalTab;
  const setTab = useCallback(
    (next: BoardTab) => {
      setInternalTab(next);
      onTabChange?.(next);
    },
    [onTabChange],
  );
  const tabIndex = Math.max(0, BOARD_TABS.indexOf(tab));
  const tabsBaseId = useId();
  const tabPanelId = `${tabsBaseId}-panel`;
  const getTabId = (id: BoardTab) => `${tabsBaseId}-tab-${id}`;
  const handleTabListKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const count = BOARD_TABS.length;
      let nextIdx: number | null = null;
      if (e.key === 'ArrowRight') nextIdx = (tabIndex + 1) % count;
      else if (e.key === 'ArrowLeft') nextIdx = (tabIndex - 1 + count) % count;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = count - 1;
      if (nextIdx === null) return;
      e.preventDefault();
      const nextTab = BOARD_TABS[nextIdx];
      setTab(nextTab);
      document.getElementById(`${tabsBaseId}-tab-${nextTab}`)?.focus();
    },
    [tabIndex, setTab, tabsBaseId],
  );

  const [filter, setFilter] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchHistorySnapshot = useSearchHistory();
  const directoryHistoryChips = useMemo<SearchHistoryChipItem[]>(
    () =>
      searchHistorySnapshot.directory.map((entry) => ({
        key: `d:${entry.query.toLowerCase()}`,
        query: entry.query,
      })),
    [searchHistorySnapshot.directory],
  );
  const handleSelectBoardFromSearch = useCallback(
    (boardName: string) => {
      const q = filter.trim();
      if (q) recordDirectorySearch(q);
      onSelectBoard(boardName);
    },
    [filter, onSelectBoard],
  );
  const [clsPath, setClsPath] = useState<BoardClassBreadcrumb[]>([
    { classId: PTT_ROOT_CLASS_ID, label: '全站分類' },
  ]);
  const [clsEntriesById, setClsEntriesById] = useState<Record<number, BoardClassEntry[]>>({});
  const [clsLoading, setClsLoading] = useState(false);
  const [clsError, setClsError] = useState<string | null>(null);
  const clsAbortRef = useRef<AbortController | null>(null);
  const clsFetchSeqRef = useRef(0);
  const clsScrollByIdRef = useRef<Record<number, number>>({});
  const pendingClsScrollRestoreRef = useRef<{ classId: number; top: number } | null>(null);
  const currentClsIdRef = useRef(PTT_ROOT_CLASS_ID);
  const isClsBrowserActiveRef = useRef(false);
  const [batchReorderMode, setBatchReorderMode] = useState(false);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [actionSheetBoard, setActionSheetBoard] = useState<string | null>(null);
  const [directoryActionBoard, setDirectoryActionBoard] = useState<string | null>(null);
  const [actionSheetSeparator, setActionSheetSeparator] = useState<number | null>(null);
  const [savedArticleAction, setSavedArticleAction] = useState<{
    kind: SavedArticleTabKind;
    key: string;
  } | null>(null);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [dragState, setDragState] = useState<ActiveDragVisualState | null>(null);
  const [ptrRefreshing, setPtrRefreshing] = useState(false);
  const [listScrollEl, setListScrollEl] = useState<HTMLDivElement | null>(null);
  const listScrollElRef = useRef<HTMLDivElement | null>(null);
  listScrollElRef.current = listScrollEl;
  const favListRef = useRef<HTMLDivElement | null>(null);
  const favRowElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const pendingHoldRef = useRef<PendingHoldSession | null>(null);
  const manualRefreshAbortRef = useRef<AbortController | null>(null);
  const separatorHoldTimerRef = useRef<{
    timer: ReturnType<typeof setTimeout>;
    x: number;
    y: number;
  } | null>(null);
  const activeDragRef = useRef<ActiveDragSession | null>(null);
  const windowListenersCleanupRef = useRef<(() => void) | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);
  const lastTouchTimeRef = useRef(0);
  const lastPointerDownAtRef = useRef(0);
  const [liveProbe, setLiveProbe] = useState<LiveBoardProbe | null>(null);
  const liveProbeCacheRef = useRef<Map<string, LiveBoardProbe>>(new Map());
  const probeSeqRef = useRef(0);

  const trimmed = filter.trim();
  const lower = trimmed.toLowerCase();
  const activeLiveProbe =
    liveProbe && liveProbe.query.toLowerCase() === lower ? liveProbe : null;

  const settings = useAppSettings();
  const {
    favorites,
    favoriteTree,
    pttFavoritesOwner,
    isPttFavorites,
    isFavorite,
  } = useAppFavorites();
  const { blockedBoards, isBlockedBoard } = useAppModeration();
  const blockedBoardSet = useMemo(
    () => new Set(blockedBoards.map((b) => b.toLowerCase())),
    [blockedBoards],
  );
  const { bookmarks, history, hasBoardUnread } = useAppReadingState();
  const {
    toggleFavorite,
    reorderFavorite,
    moveFavoriteToTop,
    addFavoriteSeparator,
    removeFavoriteSeparator,
    removeBookmarks,
    removeHistoryItems,
    clearHistory,
    markBoardReadUpTo,
    addBlockedBoard,
    removeBlockedBoard,
  } = useAppStoreActions();
  const handleToggleBlockBoard = useCallback(
    (boardName: string) => {
      if (isBlockedBoard(boardName)) removeBlockedBoard(boardName);
      else addBlockedBoard(boardName);
    },
    [isBlockedBoard, addBlockedBoard, removeBlockedBoard],
  );
  const closeDirectoryActionSheet = useCallback(() => setDirectoryActionBoard(null), []);
  const boardLatestMeta = useSyncExternalStore(
    subscribeBoardLatestMeta,
    getBoardLatestMetaSnapshot,
  );
  const showBoardUnread = settings.showBoardUnreadIndicator;
  const isBoardUnread = useCallback(
    (boardName: string): boolean => {
      if (!showBoardUnread) return false;
      const meta = boardLatestMeta[boardName.trim().toLowerCase()];
      if (!meta?.latest) return false;
      return hasBoardUnread(boardName, meta.latest);
    },
    [showBoardUnread, boardLatestMeta, hasBoardUnread],
  );
  const visibleFavBoardsRef = useRef<Set<string>>(new Set());
  const [visibleFavRevision, setVisibleFavRevision] = useState(0);
  const [docVisible, setDocVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden',
  );
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisChange = () => {
      setDocVisible(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => document.removeEventListener('visibilitychange', onVisChange);
  }, []);
  const hasFavoriteFolders = Boolean(favoriteTree?.some((node) => node.kind === 'folder'));
  const favoriteSeparatorCount = useMemo(
    () => (favoriteTree ? favoriteTree.filter((node) => node.kind === 'separator').length : 0),
    [favoriteTree],
  );
  const hasFavoriteSeparators = favoriteSeparatorCount > 0;
  const hasFavoriteStructure = hasFavoriteFolders || hasFavoriteSeparators;
  const reorderableFavorites = useMemo(() => {
    if (!favoriteTree) return favorites;
    return favoriteTree
      .filter((node): node is FavoriteBoardItem => node.kind === 'board')
      .map((node) => node.board);
  }, [favoriteTree, favorites]);
  const toggleFolderExpanded = useCallback((folderKey: string) => {
    setExpandedFolders((prev) => ({ ...prev, [folderKey]: !prev[folderKey] }));
  }, []);
  const prevFavOwnerRef = useRef(pttFavoritesOwner);
  useEffect(() => {
    if (prevFavOwnerRef.current !== pttFavoritesOwner) {
      prevFavOwnerRef.current = pttFavoritesOwner;
      setExpandedFolders({});
    }
  }, [pttFavoritesOwner]);
  const favoriteSyncState = useFavoriteSyncState();
  const fontScale = getBoardFontScaleClasses(settings.fontSize);
  const boardRowPadding = fontScale.rowPadding;
  const boardItemPadding = fontScale.itemPadding;
  const accountState = useBbsSessionSelector((s) => resolveBbsAccountState(s));
  const isSignedIn = accountState !== 'logged_out';
  const canManageSeparators = isSignedIn && isPttFavorites && !isDemoMode();
  const separatorBusy =
    favoriteSyncState.phase === 'saving' || favoriteSyncState.phase === 'waiting_reconnect';
  const reorderableFavoritesRef = useRef(reorderableFavorites);
  reorderableFavoritesRef.current = reorderableFavorites;
  const reorderFavoriteRef = useRef(reorderFavorite);
  reorderFavoriteRef.current = reorderFavorite;

  const isDragging = dragState !== null;

  const {
    arm: armGhostClickGuard,
    disarm: disarmGhostClickGuard,
    isSuppressed: isRowClickSuppressed,
  } = useGhostClickGuard({
    lastTouchTimeRef,
    disarmOnPointerAndMouse: true,
  });

  const {
    arm: armSavedArticleGhostGuard,
    isSuppressed: isSavedArticleClickSuppressed,
  } = useGhostClickGuard();

  const isSavedArticleTab = tab === 'bookmarks' || tab === 'history';
  const activeSavedArticleKeys = useMemo(() => {
    if (tab === 'bookmarks') {
      return bookmarks.map((bm) => makeArticleKey(bm.board, bm.id));
    }
    if (tab === 'history') {
      return history.map((item) => makeArticleKey(item.board, item.id));
    }
    return EMPTY_STRING_KEYS;
  }, [tab, bookmarks, history]);

  const savedArticleMultiSelect = useMultiSelect(activeSavedArticleKeys);
  const {
    active: savedArticleSelectActive,
    selectedCount: savedArticleSelectedCount,
    enter: enterSavedArticleSelect,
    exit: exitSavedArticleSelect,
    toggle: toggleSavedArticleSelect,
  } = savedArticleMultiSelect;

  const stopAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current !== null) {
      cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  }, []);

  const detachWindowListeners = useCallback(() => {
    if (windowListenersCleanupRef.current) {
      windowListenersCleanupRef.current();
      windowListenersCleanupRef.current = null;
    }
  }, []);

  const cancelPendingHold = useCallback(() => {
    const hold = pendingHoldRef.current;
    if (hold) {
      clearTimeout(hold.timer);
      pendingHoldRef.current = null;
    }
  }, []);

  const cancelAllDrag = useCallback(() => {
    cancelPendingHold();
    stopAutoScroll();
    detachWindowListeners();
    if (activeDragRef.current !== null) {
      activeDragRef.current = null;
      setDragState(null);
    }
  }, [cancelPendingHold, stopAutoScroll, detachWindowListeners]);

  const updateActiveDragPosition = useCallback((clientY: number) => {
    const session = activeDragRef.current;
    if (!session) return;
    session.lastClientY = clientY;
    const scrollEl = listScrollElRef.current;
    const scrollDelta = (scrollEl?.scrollTop ?? session.startScrollTop) - session.startScrollTop;
    const contentDy = clientY - session.startClientY + scrollDelta;
    const absDy = Math.abs(contentDy);
    if (absDy > session.maxAbsDragDy) {
      session.maxAbsDragDy = absDy;
    }

    const clampedDy = Math.max(session.minDy, Math.min(session.maxDy, contentDy));
    const nextToIndex = computeTargetIndex(
      session.rows,
      session.fromIndex,
      session.fromMidY,
      contentDy,
    );
    if (nextToIndex !== session.toIndex) {
      session.toIndex = nextToIndex;
      tryVibrate(6);
    }

    const targetSlotTop = computeTargetSlotTop(
      session.rows,
      session.fromIndex,
      session.toIndex,
      session.draggedHeight,
    );

    setDragState({
      board: session.board,
      fromIndex: session.fromIndex,
      toIndex: session.toIndex,
      translateY: clampedDy,
      draggedHeight: session.draggedHeight,
      draggedStride: session.draggedStride,
      targetSlotTop,
      hasMovedForDrag: session.maxAbsDragDy >= FAV_DRAG_COMMIT_THRESHOLD_PX,
    });
  }, []);

  const startAutoScrollLoop = useCallback(() => {
    stopAutoScroll();
    const tick = () => {
      const session = activeDragRef.current;
      const scrollEl = listScrollElRef.current;
      if (!session || !scrollEl) {
        autoScrollRafRef.current = null;
        return;
      }
      const rect = scrollEl.getBoundingClientRect();
      if (rect.height > 0 && scrollEl.scrollHeight > scrollEl.clientHeight + 1) {
        const distTop = session.lastClientY - rect.top;
        const distBottom = rect.bottom - session.lastClientY;
        let step = 0;
        if (distTop < FAV_AUTOSCROLL_EDGE_PX && scrollEl.scrollTop > 0) {
          const intensity = Math.max(
            0.15,
            Math.min(1, (FAV_AUTOSCROLL_EDGE_PX - distTop) / FAV_AUTOSCROLL_EDGE_PX),
          );
          step = -Math.ceil(intensity * 10);
        } else if (
          distBottom < FAV_AUTOSCROLL_EDGE_PX &&
          scrollEl.scrollTop + scrollEl.clientHeight < scrollEl.scrollHeight
        ) {
          const intensity = Math.max(
            0.15,
            Math.min(1, (FAV_AUTOSCROLL_EDGE_PX - distBottom) / FAV_AUTOSCROLL_EDGE_PX),
          );
          step = Math.ceil(intensity * 10);
        }
        if (step !== 0) {
          const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
          const nextScrollTop = Math.max(0, Math.min(maxScroll, scrollEl.scrollTop + step));
          if (nextScrollTop !== scrollEl.scrollTop) {
            scrollEl.scrollTop = nextScrollTop;
            updateActiveDragPosition(session.lastClientY);
          }
        }
      }
      autoScrollRafRef.current = requestAnimationFrame(tick);
    };
    autoScrollRafRef.current = requestAnimationFrame(tick);
  }, [stopAutoScroll, updateActiveDragPosition]);

  const finishActiveDrag = useCallback(
    (commit: boolean) => {
      const session = activeDragRef.current;
      cancelPendingHold();
      stopAutoScroll();
      detachWindowListeners();
      if (!session) return;
      activeDragRef.current = null;
      setDragState(null);

      if (!commit) return;

      clearWindowSelection();
      armGhostClickGuard(500);

      if (session.maxAbsDragDy >= FAV_DRAG_COMMIT_THRESHOLD_PX) {
        if (session.fromIndex !== session.toIndex) {
          reorderFavoriteRef.current(session.fromIndex, session.toIndex);
        }
      } else if (!session.fromBatchHandle) {
        setActionSheetBoard(session.board);
      }
    },
    [armGhostClickGuard, cancelPendingHold, detachWindowListeners, stopAutoScroll],
  );

  const attachChannelListeners = useCallback(
    (channel: 'touch' | 'pointer' | 'mouse') => {
      detachWindowListeners();

      if (channel === 'touch') {
        const onTouchMove = (ev: TouchEvent) => {
          const active = activeDragRef.current;
          if (active) {
            if (ev.touches.length > 1) {
              finishActiveDrag(false);
              return;
            }
            if (ev.cancelable) ev.preventDefault();
            ev.stopPropagation();
            const pt = getTouchPoint(ev, active.touchId);
            if (pt) {
              updateActiveDragPosition(pt.y);
            }
            return;
          }

          const hold = pendingHoldRef.current;
          if (!hold) return;
          if (ev.touches.length !== 1) {
            cancelPendingHold();
            detachWindowListeners();
            return;
          }
          const pt = getTouchPoint(ev, hold.touchId);
          if (!pt) return;
          const dx = pt.x - hold.startClientX;
          const dy = pt.y - hold.startClientY;
          if (dx * dx + dy * dy > FAV_HOLD_CANCEL_MOVE_PX * FAV_HOLD_CANCEL_MOVE_PX) {
            cancelPendingHold();
            detachWindowListeners();
          }
        };

        const onTouchEnd = (ev: TouchEvent) => {
          lastTouchTimeRef.current = Date.now();
          if (activeDragRef.current) {
            if (ev.cancelable) ev.preventDefault();
            ev.stopPropagation();
            const pt = getTouchPoint(ev, activeDragRef.current.touchId);
            if (pt) {
              updateActiveDragPosition(pt.y);
            }
            finishActiveDrag(true);
            return;
          }
          cancelPendingHold();
          detachWindowListeners();
        };

        const onTouchCancel = () => {
          lastTouchTimeRef.current = Date.now();
          if (activeDragRef.current) {
            finishActiveDrag(false);
            return;
          }
          cancelPendingHold();
          detachWindowListeners();
        };

        window.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
        window.addEventListener('touchend', onTouchEnd, { passive: false, capture: true });
        window.addEventListener('touchcancel', onTouchCancel, { passive: true, capture: true });
        windowListenersCleanupRef.current = () => {
          window.removeEventListener('touchmove', onTouchMove, true);
          window.removeEventListener('touchend', onTouchEnd, true);
          window.removeEventListener('touchcancel', onTouchCancel, true);
        };
        return;
      }

      if (channel === 'pointer') {
        const onPointerMove = (ev: PointerEvent) => {
          const active = activeDragRef.current;
          if (active) {
            if (active.pointerId !== null && ev.pointerId !== active.pointerId) return;
            if (ev.cancelable) ev.preventDefault();
            updateActiveDragPosition(ev.clientY);
            return;
          }
          const hold = pendingHoldRef.current;
          if (!hold) return;
          if (hold.pointerId !== null && ev.pointerId !== hold.pointerId) return;
          const dx = ev.clientX - hold.startClientX;
          const dy = ev.clientY - hold.startClientY;
          if (dx * dx + dy * dy > FAV_HOLD_CANCEL_MOVE_PX * FAV_HOLD_CANCEL_MOVE_PX) {
            cancelPendingHold();
            detachWindowListeners();
          }
        };

        const onPointerUp = (ev: PointerEvent) => {
          const active = activeDragRef.current;
          if (active) {
            if (active.pointerId !== null && ev.pointerId !== active.pointerId) return;
            updateActiveDragPosition(ev.clientY);
            finishActiveDrag(true);
            return;
          }
          const hold = pendingHoldRef.current;
          if (hold && hold.pointerId !== null && ev.pointerId !== hold.pointerId) return;
          cancelPendingHold();
          detachWindowListeners();
        };

        const onPointerCancel = (ev: PointerEvent) => {
          const active = activeDragRef.current;
          if (active) {
            if (active.pointerId !== null && ev.pointerId !== active.pointerId) return;
            finishActiveDrag(false);
            return;
          }
          cancelPendingHold();
          detachWindowListeners();
        };

        window.addEventListener('pointermove', onPointerMove, { passive: false, capture: true });
        window.addEventListener('pointerup', onPointerUp, { capture: true });
        window.addEventListener('pointercancel', onPointerCancel, { capture: true });
        windowListenersCleanupRef.current = () => {
          window.removeEventListener('pointermove', onPointerMove, true);
          window.removeEventListener('pointerup', onPointerUp, true);
          window.removeEventListener('pointercancel', onPointerCancel, true);
        };
        return;
      }

      const onMouseMove = (ev: MouseEvent) => {
        const active = activeDragRef.current;
        if (active) {
          if (ev.cancelable) ev.preventDefault();
          updateActiveDragPosition(ev.clientY);
          return;
        }
        const hold = pendingHoldRef.current;
        if (!hold) return;
        const dx = ev.clientX - hold.startClientX;
        const dy = ev.clientY - hold.startClientY;
        if (dx * dx + dy * dy > FAV_HOLD_CANCEL_MOVE_PX * FAV_HOLD_CANCEL_MOVE_PX) {
          cancelPendingHold();
          detachWindowListeners();
        }
      };

      const onMouseUp = (ev: MouseEvent) => {
        if (activeDragRef.current) {
          updateActiveDragPosition(ev.clientY);
          finishActiveDrag(true);
          return;
        }
        cancelPendingHold();
        detachWindowListeners();
      };

      window.addEventListener('mousemove', onMouseMove, { passive: false, capture: true });
      window.addEventListener('mouseup', onMouseUp, { capture: true });
      windowListenersCleanupRef.current = () => {
        window.removeEventListener('mousemove', onMouseMove, true);
        window.removeEventListener('mouseup', onMouseUp, true);
      };
    },
    [cancelPendingHold, detachWindowListeners, finishActiveDrag, updateActiveDragPosition],
  );

  const beginLiveDrag = useCallback(
    (params: {
      board: string;
      fromIndex: number;
      channel: 'touch' | 'pointer' | 'mouse';
      pointerId: number | null;
      touchId: number | null;
      clientX: number;
      clientY: number;
      fromBatchHandle: boolean;
    }) => {
      const currentFavs = reorderableFavoritesRef.current;
      if (
        params.fromIndex < 0 ||
        params.fromIndex >= currentFavs.length ||
        currentFavs[params.fromIndex]?.toLowerCase() !== params.board.toLowerCase()
      ) {
        detachWindowListeners();
        return;
      }

      const scrollEl = listScrollElRef.current;
      const { rows, stride } = measureFavoriteRows(
        currentFavs,
        favRowElsRef.current,
        scrollEl,
        favListRef.current,
      );
      const originSlot = rows[params.fromIndex];
      if (!originSlot) {
        detachWindowListeners();
        return;
      }

      const firstSlot = rows[0];
      const lastSlot = rows[rows.length - 1];
      const session: ActiveDragSession = {
        board: params.board,
        fromIndex: params.fromIndex,
        toIndex: params.fromIndex,
        fromBatchHandle: params.fromBatchHandle,
        channel: params.channel,
        pointerId: params.pointerId,
        touchId: params.touchId,
        startClientX: params.clientX,
        startClientY: params.clientY,
        lastClientY: params.clientY,
        startScrollTop: scrollEl?.scrollTop ?? 0,
        rows,
        draggedHeight: originSlot.height,
        draggedStride: stride,
        fromMidY: originSlot.midY,
        minDy: firstSlot.top - originSlot.top - 12,
        maxDy: lastSlot.top - originSlot.top + 12,
        maxAbsDragDy: 0,
      };

      activeDragRef.current = session;
      clearWindowSelection();
      tryVibrate(12);
      setDragState({
        board: session.board,
        fromIndex: session.fromIndex,
        toIndex: session.toIndex,
        translateY: 0,
        draggedHeight: session.draggedHeight,
        draggedStride: session.draggedStride,
        targetSlotTop: originSlot.localTop,
        hasMovedForDrag: false,
      });
      startAutoScrollLoop();
    },
    [detachWindowListeners, startAutoScrollLoop],
  );

  const startFavoritePress = useCallback(
    (params: {
      board: string;
      index: number;
      channel: 'touch' | 'pointer' | 'mouse';
      pointerId: number | null;
      touchId: number | null;
      clientX: number;
      clientY: number;
      immediate: boolean;
    }) => {
      cancelAllDrag();
      attachChannelListeners(params.channel);

      if (params.immediate) {
        beginLiveDrag({
          board: params.board,
          fromIndex: params.index,
          channel: params.channel,
          pointerId: params.pointerId,
          touchId: params.touchId,
          clientX: params.clientX,
          clientY: params.clientY,
          fromBatchHandle: true,
        });
        return;
      }

      const timer = setTimeout(() => {
        const hold = pendingHoldRef.current;
        if (!hold) return;
        pendingHoldRef.current = null;
        beginLiveDrag({
          board: hold.board,
          fromIndex: hold.index,
          channel: hold.channel,
          pointerId: hold.pointerId,
          touchId: hold.touchId,
          clientX: hold.startClientX,
          clientY: hold.startClientY,
          fromBatchHandle: false,
        });
      }, FAV_LONG_PRESS_DELAY_MS);

      pendingHoldRef.current = {
        board: params.board,
        index: params.index,
        channel: params.channel,
        pointerId: params.pointerId,
        touchId: params.touchId,
        startClientX: params.clientX,
        startClientY: params.clientY,
        timer,
      };
    },
    [attachChannelListeners, beginLiveDrag, cancelAllDrag],
  );

  useEffect(() => {
    const onBlur = () => {
      if (activeDragRef.current || pendingHoldRef.current) {
        cancelAllDrag();
      }
    };
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('blur', onBlur);
      cancelAllDrag();
      disarmGhostClickGuard();
    };
  }, [cancelAllDrag, disarmGhostClickGuard]);

  // Cancel active drag safely if favorites list mutates mid-drag (e.g., background PTT sync)
  useEffect(() => {
    const session = activeDragRef.current;
    if (!session) return;
    if (
      reorderableFavorites.length !== session.rows.length ||
      session.fromIndex >= reorderableFavorites.length ||
      reorderableFavorites[session.fromIndex]?.toLowerCase() !== session.board.toLowerCase()
    ) {
      cancelAllDrag();
    }
  }, [reorderableFavorites, cancelAllDrag]);

  useEffect(() => {
    if (!isVisible) {
      cancelAllDrag();
      setActionSheetBoard(null);
      setDirectoryActionBoard(null);
      setActionSheetSeparator(null);
      setSavedArticleAction(null);
      setConfirmBatchDelete(false);
      setSearchFocused(false);
      exitSavedArticleSelect();
    }
  }, [isVisible, cancelAllDrag, exitSavedArticleSelect]);

  // Defense-in-depth: clear accidental WKWebView/browser text selection during drag or action sheet open
  useEffect(() => {
    if (
      actionSheetBoard !== null ||
      directoryActionBoard !== null ||
      savedArticleAction !== null ||
      isDragging
    ) {
      clearWindowSelection();
    }
  }, [actionSheetBoard, directoryActionBoard, savedArticleAction, isDragging]);

  const clearSeparatorHold = useCallback(() => {
    if (separatorHoldTimerRef.current) {
      clearTimeout(separatorHoldTimerRef.current.timer);
      separatorHoldTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearSeparatorHold, [clearSeparatorHold]);

  useEffect(() => {
    const onBlur = () => clearSeparatorHold();
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [clearSeparatorHold]);

  useEffect(() => {
    if (!isVisible) {
      clearSeparatorHold();
    }
  }, [isVisible, clearSeparatorHold]);

  const closeActionSheet = useCallback(() => {
    setActionSheetBoard(null);
  }, []);

  const closeSeparatorSheet = useCallback(() => {
    setActionSheetSeparator(null);
  }, []);

  const closeSavedArticleSheet = useCallback(() => {
    setSavedArticleAction(null);
  }, []);

  const openSavedArticleActions = useCallback(
    (kind: SavedArticleTabKind, key: string, source: SavedArticleActionSource) => {
      clearWindowSelection();
      if (source === 'touch') {
        armSavedArticleGhostGuard(SAVED_ARTICLE_SHEET_GHOST_CLICK_MS);
      }
      setConfirmClearHistory(false);
      setSavedArticleAction({ kind, key });
    },
    [armSavedArticleGhostGuard],
  );

  const handleOpenBookmarkActions = useCallback(
    (key: string, source: SavedArticleActionSource) => {
      openSavedArticleActions('bookmarks', key, source);
    },
    [openSavedArticleActions],
  );

  const handleOpenHistoryActions = useCallback(
    (key: string, source: SavedArticleActionSource) => {
      openSavedArticleActions('history', key, source);
    },
    [openSavedArticleActions],
  );

  const handleSavedArticleLongPressTouchEnd = useCallback(() => {
    clearWindowSelection();
    armSavedArticleGhostGuard(DEFAULT_LONG_PRESS_GHOST_CLICK_MS);
  }, [armSavedArticleGhostGuard]);

  const handleOpenDirectoryActions = useCallback(
    (board: string, source: SavedArticleActionSource) => {
      clearWindowSelection();
      if (source === 'touch') {
        armSavedArticleGhostGuard(SAVED_ARTICLE_SHEET_GHOST_CLICK_MS);
      }
      setDirectoryActionBoard(board);
    },
    [armSavedArticleGhostGuard],
  );

  const handleEnterSavedArticleMultiSelect = useCallback(
    (initialKey?: string) => {
      setConfirmClearHistory(false);
      setConfirmBatchDelete(false);
      setSavedArticleAction(null);
      enterSavedArticleSelect(initialKey);
    },
    [enterSavedArticleSelect],
  );

  const handleExitSavedArticleMultiSelect = useCallback(() => {
    setConfirmBatchDelete(false);
    exitSavedArticleSelect();
  }, [exitSavedArticleSelect]);

  const boardActionSwipe = useSheetSwipeDismiss({
    enabled: isVisible && actionSheetBoard !== null,
    onClose: closeActionSheet,
  });
  const directoryActionSwipe = useSheetSwipeDismiss({
    enabled: isVisible && directoryActionBoard !== null,
    onClose: closeDirectoryActionSheet,
  });

  const separatorActionSwipe = useSheetSwipeDismiss({
    enabled: isVisible && actionSheetSeparator !== null,
    onClose: closeSeparatorSheet,
  });

  const savedArticleActionSwipe = useSheetSwipeDismiss({
    enabled: isVisible && savedArticleAction !== null,
    onClose: closeSavedArticleSheet,
  });

  // Android hardware / gesture Back button LIFO handlers:
  // Action Sheets dismiss before Batch-Reorder / Multi-Select; those exit before leaving panel.
  useBackHandler(
    isVisible && batchReorderMode,
    () => {
      cancelAllDrag();
      setBatchReorderMode(false);
    },
    BACK_LAYER.MODE,
  );
  useBackHandler(
    isVisible && savedArticleSelectActive,
    () => {
      if (confirmBatchDelete) {
        setConfirmBatchDelete(false);
        return;
      }
      exitSavedArticleSelect();
    },
    BACK_LAYER.MODE,
  );
  useBackHandler(isVisible && actionSheetBoard !== null, () => {
    setActionSheetBoard(null);
  });
  useBackHandler(isVisible && directoryActionBoard !== null, closeDirectoryActionSheet);
  useBackHandler(isVisible && actionSheetSeparator !== null, () => {
    setActionSheetSeparator(null);
  });
  useBackHandler(isVisible && savedArticleAction !== null, () => {
    setSavedArticleAction(null);
  });

  // Escape dismisses active drag, Action Sheet, Multi-Select, or Batch-Reorder Mode
  useEffect(() => {
    if (
      !isVisible ||
      (!isDragging &&
        actionSheetBoard === null &&
        directoryActionBoard === null &&
        actionSheetSeparator === null &&
        savedArticleAction === null &&
        !savedArticleSelectActive &&
        !batchReorderMode)
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      const isTopDialog = (testId: string) => {
        const dialogs = document.querySelectorAll('[role="dialog"]');
        const topDialog = dialogs[dialogs.length - 1];
        return (
          !topDialog ||
          topDialog.matches(`[data-testid="${testId}"]`) ||
          Boolean(topDialog.querySelector(`[data-testid="${testId}"]`))
        );
      };
      if (activeDragRef.current) {
        e.preventDefault();
        cancelAllDrag();
      } else if (actionSheetSeparator !== null) {
        e.preventDefault();
        setActionSheetSeparator(null);
      } else if (actionSheetBoard !== null) {
        if (!isTopDialog('board-action-sheet')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        setActionSheetBoard(null);
      } else if (directoryActionBoard !== null) {
        if (!isTopDialog('board-action-sheet')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        setDirectoryActionBoard(null);
      } else if (savedArticleAction !== null) {
        e.preventDefault();
        setSavedArticleAction(null);
      } else if (savedArticleSelectActive) {
        e.preventDefault();
        if (confirmBatchDelete) {
          setConfirmBatchDelete(false);
        } else {
          exitSavedArticleSelect();
        }
      } else if (batchReorderMode) {
        e.preventDefault();
        setBatchReorderMode(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isVisible,
    isDragging,
    actionSheetBoard,
    directoryActionBoard,
    actionSheetSeparator,
    savedArticleAction,
    savedArticleSelectActive,
    confirmBatchDelete,
    batchReorderMode,
    cancelAllDrag,
    exitSavedArticleSelect,
  ]);

  const activeFavoriteBoards = useMemo(
    () => collectActiveFavoriteBoards(favoriteTree, favorites, expandedFolders),
    [favoriteTree, favorites, expandedFolders],
  );
  const activeFavoriteBoardsKey = useMemo(
    () => activeFavoriteBoards.map((b) => b.toLowerCase()).join(','),
    [activeFavoriteBoards],
  );

  const getPrioritizedPrefetchBoards = useCallback((): string[] => {
    if (activeFavoriteBoards.length === 0) return [];
    const visible = visibleFavBoardsRef.current;
    if (visible.size === 0) {
      return activeFavoriteBoards.slice(0, BOARD_PREFETCH_INITIAL_VISIBLE_FALLBACK);
    }
    const prioritized: string[] = [];
    for (const board of activeFavoriteBoards) {
      if (visible.has(board.toLowerCase())) {
        prioritized.push(board);
      }
    }
    return prioritized.length > 0
      ? prioritized
      : activeFavoriteBoards.slice(0, BOARD_PREFETCH_INITIAL_VISIBLE_FALLBACK);
  }, [activeFavoriteBoards]);

  const currentClsId = clsPath[clsPath.length - 1]?.classId ?? PTT_ROOT_CLASS_ID;
  const currentClsEntries = clsEntriesById[currentClsId] ?? [];
  const hasCurrentClsCached = Object.prototype.hasOwnProperty.call(clsEntriesById, currentClsId);

  const loadBoardClass = useCallback(async (classId: number, refresh = false) => {
    clsAbortRef.current?.abort();
    const controller = new AbortController();
    clsAbortRef.current = controller;
    const seq = ++clsFetchSeqRef.current;
    setClsLoading(true);
    setClsError(null);
    try {
      const res = await fetchBoardClass(classId, refresh, controller.signal);
      if (controller.signal.aborted || seq !== clsFetchSeqRef.current) return;
      setClsEntriesById((prev) => ({ ...prev, [classId]: res.entries }));
    } catch (err) {
      if (controller.signal.aborted || seq !== clsFetchSeqRef.current || isAbortError(err)) {
        return;
      }
      setClsError(err instanceof Error ? err.message : '無法取得分類看板');
    } finally {
      if (seq === clsFetchSeqRef.current) {
        setClsLoading(false);
      }
    }
  }, []);

  const scrollTopByTabRefLatest = useRef(scrollTopByTabRef);
  scrollTopByTabRefLatest.current = scrollTopByTabRef;

  useEffect(() => {
    return () => {
      clsAbortRef.current?.abort();
      pendingClsScrollRestoreRef.current = null;
      // clsPath resets to root on remount, so discard a nested subcategory's scroll offset
      // instead of applying it to the root category list.
      if (currentClsIdRef.current !== PTT_ROOT_CLASS_ID && scrollTopByTabRefLatest.current) {
        scrollTopByTabRefLatest.current.current.cls = 0;
      }
    };
  }, []);

  const handleEnterClass = useCallback(
    (classId: number, label: string) => {
      if (classId === currentClsId) return;
      clsAbortRef.current?.abort();
      clsFetchSeqRef.current++;
      pendingClsScrollRestoreRef.current = null;
      clsScrollByIdRef.current[currentClsId] = listScrollElRef.current?.scrollTop ?? 0;
      setClsLoading(false);
      setClsError(null);
      setClsPath((prev) => {
        const existingIdx = prev.findIndex((c) => c.classId === classId);
        if (existingIdx >= 0) return prev.slice(0, existingIdx + 1);
        return [...prev, { classId, label }];
      });
      if (scrollTopByTabRef) {
        scrollTopByTabRef.current.cls = 0;
      }
      if (listScrollElRef.current) {
        listScrollElRef.current.scrollTop = 0;
      }
    },
    [currentClsId, scrollTopByTabRef],
  );

  const handleNavigateBreadcrumb = useCallback(
    (index: number) => {
      const target = clsPath[index];
      if (!target || index >= clsPath.length - 1) return;
      clsAbortRef.current?.abort();
      clsFetchSeqRef.current++;
      pendingClsScrollRestoreRef.current = null;
      setClsLoading(false);
      setClsError(null);
      setClsPath((prev) => prev.slice(0, index + 1));
      const savedTop = clsScrollByIdRef.current[target.classId] ?? 0;
      if (scrollTopByTabRef) {
        scrollTopByTabRef.current.cls = savedTop;
      }
      pendingClsScrollRestoreRef.current = { classId: target.classId, top: savedTop };
    },
    [clsPath, scrollTopByTabRef],
  );

  const abortManualRefreshPrefetch = useCallback(() => {
    manualRefreshAbortRef.current?.abort();
    manualRefreshAbortRef.current = null;
  }, []);

  useEffect(() => {
    if (!isVisible || tab !== 'favorites' || !showBoardUnread) {
      abortManualRefreshPrefetch();
    }
  }, [isVisible, tab, showBoardUnread, abortManualRefreshPrefetch]);

  useEffect(() => abortManualRefreshPrefetch, [abortManualRefreshPrefetch]);

  const handleCombinedRefresh = useCallback(async () => {
    abortManualRefreshPrefetch();
    if (tab === 'favorites') {
      const tasks: Array<Promise<unknown>> = [Promise.resolve(onRefreshHot())];
      if (isSignedIn && onRefreshFavorites) {
        tasks.push(Promise.resolve(onRefreshFavorites({ force: true })));
      }
      if (showBoardUnread && !isDemoMode()) {
        const targets = getPrioritizedPrefetchBoards();
        if (targets.length > 0) {
          const controller = new AbortController();
          manualRefreshAbortRef.current = controller;
          tasks.push(
            prefetchBoardsUnread({
              boards: targets,
              over18: Boolean(settings.over18Confirmed),
              force: true,
              signal: controller.signal,
            }).finally(() => {
              if (manualRefreshAbortRef.current === controller) {
                manualRefreshAbortRef.current = null;
              }
            }),
          );
        }
      }
      await Promise.allSettled(tasks);
    } else if (tab === 'cls') {
      await loadBoardClass(currentClsId, true);
    } else {
      await Promise.resolve(onRefreshHot());
    }
  }, [
    tab,
    currentClsId,
    loadBoardClass,
    onRefreshHot,
    onRefreshFavorites,
    isSignedIn,
    showBoardUnread,
    abortManualRefreshPrefetch,
    getPrioritizedPrefetchBoards,
    settings.over18Confirmed,
  ]);

  const handlePullRefresh = useCallback(async () => {
    setPtrRefreshing(true);
    try {
      await handleCombinedRefresh();
    } finally {
      setPtrRefreshing(false);
    }
  }, [handleCombinedRefresh]);

  const ptr = usePullToRefresh({
    target: listScrollEl,
    onRefresh: handlePullRefresh,
    refreshing:
      tab === 'favorites'
        ? ptrRefreshing
        : tab === 'cls'
          ? ptrRefreshing || clsLoading
          : ptrRefreshing || loadingHot,
    enabled:
      isVisible &&
      (tab === 'favorites' || tab === 'hot' || tab === 'cls') &&
      !trimmed &&
      !batchReorderMode &&
      !isDragging &&
      actionSheetBoard === null &&
      directoryActionBoard === null &&
      actionSheetSeparator === null,
  });

  const hotMap = useMemo(() => {
    const m = new Map<string, BoardInfo>();
    for (const b of hotBoards) {
      m.set(b.name.toLowerCase(), b);
    }
    return m;
  }, [hotBoards]);

  const parsedJump = useMemo(
    () => parseArticleJumpTarget(trimmed, selectedBoard),
    [trimmed, selectedBoard],
  );

  const isBoardSearchMode =
    (tab === 'favorites' || tab === 'hot' || tab === 'cls') && trimmed.length > 0 && !parsedJump;

  const isClsBrowserActive = isVisible && tab === 'cls' && !isBoardSearchMode;
  currentClsIdRef.current = currentClsId;
  isClsBrowserActiveRef.current = isClsBrowserActive;

  useEffect(() => {
    if (!isClsBrowserActive) {
      clsAbortRef.current?.abort();
      clsFetchSeqRef.current++;
      pendingClsScrollRestoreRef.current = null;
      setClsLoading(false);
      return;
    }
    if (hasCurrentClsCached) return;
    void loadBoardClass(currentClsId, false);
  }, [isClsBrowserActive, hasCurrentClsCached, currentClsId, loadBoardClass]);

  const canPopCls = isClsBrowserActive && clsPath.length > 1;
  useBackHandler(
    canPopCls,
    () => {
      handleNavigateBreadcrumb(clsPath.length - 2);
    },
    BACK_LAYER.VIEW,
  );

  const handleRetryBoardClass = useCallback(() => {
    void loadBoardClass(currentClsId, true);
  }, [currentClsId, loadBoardClass]);

  const canRunFavoriteUnreadPrefetch =
    showBoardUnread &&
    isVisible &&
    !isPeeking &&
    docVisible &&
    tab === 'favorites' &&
    !isBoardSearchMode &&
    !batchReorderMode &&
    !isDragging &&
    !isDemoMode();

  // Observe visible favorite board rows so background prefetch stays viewport-first
  useEffect(() => {
    visibleFavBoardsRef.current.clear();
    if (!canRunFavoriteUnreadPrefetch) return;
    const listEl = favListRef.current;
    if (!listEl || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        let added = false;
        for (const entry of entries) {
          const boardAttr = (entry.target as HTMLElement).getAttribute('data-favorite-board');
          if (!boardAttr) continue;
          const key = boardAttr.toLowerCase();
          if (entry.isIntersecting) {
            if (!visibleFavBoardsRef.current.has(key)) {
              visibleFavBoardsRef.current.add(key);
              added = true;
            }
          } else {
            visibleFavBoardsRef.current.delete(key);
          }
        }
        if (added) {
          setVisibleFavRevision((n) => n + 1);
        }
      },
      {
        root: listScrollEl,
        rootMargin: '120px 0px',
        threshold: 0,
      },
    );

    const nodes = listEl.querySelectorAll<HTMLElement>('[data-favorite-board]');
    nodes.forEach((node) => observer.observe(node));

    return () => {
      observer.disconnect();
    };
  }, [canRunFavoriteUnreadPrefetch, listScrollEl, activeFavoriteBoardsKey]);

  // Politely check visible favorite boards after a brief settle delay (zero work on quick pass-through)
  useEffect(() => {
    if (!canRunFavoriteUnreadPrefetch || activeFavoriteBoards.length === 0) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      if (controller.signal.aborted) return;
      const targets = getPrioritizedPrefetchBoards();
      if (targets.length === 0) return;
      void prefetchBoardsUnread({
        boards: targets,
        over18: Boolean(settings.over18Confirmed),
        signal: controller.signal,
      });
    }, BOARD_PREFETCH_START_DELAY_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    canRunFavoriteUnreadPrefetch,
    activeFavoriteBoardsKey,
    visibleFavRevision,
    settings.over18Confirmed,
    getPrioritizedPrefetchBoards,
  ]);

  const handleSwipeLeft = useCallback(() => {
    if (tabIndex < BOARD_TABS.length - 1) {
      setTab(BOARD_TABS[tabIndex + 1]);
    }
  }, [tabIndex, setTab]);

  const handleSwipeRight = useCallback(() => {
    if (canPopCls) {
      handleNavigateBreadcrumb(clsPath.length - 2);
      return;
    }
    if (tabIndex > 0) {
      setTab(BOARD_TABS[tabIndex - 1]);
    }
  }, [canPopCls, clsPath.length, handleNavigateBreadcrumb, tabIndex, setTab]);

  const swipe = useHorizontalSwipe({
    target: listScrollEl,
    onSwipeLeft: handleSwipeLeft,
    onSwipeRight: handleSwipeRight,
    canSwipeLeft: tabIndex < BOARD_TABS.length - 1,
    canSwipeRight: tabIndex > 0 || canPopCls,
    edgeExclusionPx:
      canPopCls && getNativePlatform() === 'ios' ? 0 : HORIZONTAL_SWIPE_EDGE_EXCLUSION_PX,
    enabled:
      isVisible &&
      !isBoardSearchMode &&
      !batchReorderMode &&
      !savedArticleSelectActive &&
      !isDragging &&
      actionSheetBoard === null &&
      directoryActionBoard === null &&
      actionSheetSeparator === null &&
      savedArticleAction === null,
  });
  const tabSlide = useTabSlideAnimation(tabIndex, !isBoardSearchMode);
  const tabSlideElRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = tabSlideElRef.current;
    if (!el || tabSlide.slideKey === 0 || !tabSlide.className) return;
    clearCssAnimation(el, 'animate-tab-slide-left');
    clearCssAnimation(el, 'animate-tab-slide-right');
    replayCssAnimation(el, tabSlide.className);
  }, [tabSlide.slideKey, tabSlide.className]);

  useLayoutEffect(() => {
    const pending = pendingClsScrollRestoreRef.current;
    if (!pending) return;
    if (!isClsBrowserActiveRef.current) {
      pendingClsScrollRestoreRef.current = null;
      return;
    }
    if (pending.classId !== currentClsId) return;
    pendingClsScrollRestoreRef.current = null;
    if (listScrollElRef.current) {
      listScrollElRef.current.scrollTop = pending.top;
    }
  }, [currentClsId]);

  const prevTabRef = useRef(tab);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const hasFilterRef = useRef(trimmed.length > 0);
  hasFilterRef.current = trimmed.length > 0;
  const savedScrollTopRef = useRef(scrollTopByTabRef?.current[tab] ?? 0);
  const pendingRestoreTopRef = useRef<number | null>(null);
  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;
  // Reset scrollTop synchronously before paint on tab switch (avoiding a 1-frame flash from a
  // previously visited tab's cached offset), and restore scrollTop after returning from
  // `display: none` or remount (WebKit resets scrollTop to 0 when hidden and can emit a stale 0).
  useLayoutEffect(() => {
    if (prevTabRef.current !== tab) {
      prevTabRef.current = tab;
      savedScrollTopRef.current = 0;
      pendingRestoreTopRef.current = null;
      if (scrollTopByTabRef) {
        scrollTopByTabRef.current[tab] = 0;
      }
      if (listScrollEl) {
        listScrollEl.scrollTop = 0;
      }
      return;
    }
    if ((!isVisible && !isPeeking) || !listScrollEl) {
      pendingRestoreTopRef.current = null;
      return;
    }
    const prevSaved = savedScrollTopRef.current;
    const target =
      scrollTopByTabRef && !hasFilterRef.current
        ? (scrollTopByTabRef.current[tab] ?? 0)
        : prevSaved;
    savedScrollTopRef.current = target;
    if (target <= 0) {
      pendingRestoreTopRef.current = null;
      if (prevSaved > 0 && listScrollEl.scrollTop > 0) {
        listScrollEl.scrollTop = 0;
      }
      return;
    }
    return scheduleScrollRestore(listScrollEl, target, pendingRestoreTopRef);
  }, [isVisible, isPeeking, listScrollEl, tab, scrollTopByTabRef]);

  const siteSearch = useMemo(() => {
    if (!isBoardSearchMode) return null;
    const raw = searchAllBoards(trimmed, hotBoards, favorites);
    if (blockedBoardSet.size === 0) {
      return { ...raw, blockedExactBoard: null as string | null };
    }
    const matchedSiteBoards = raw.matchedSiteBoards.filter(
      (b) => !blockedBoardSet.has(b.name.toLowerCase()),
    );
    const hasExactMatch =
      raw.matchedFavorites.some((b) => b.name.toLowerCase() === lower) ||
      matchedSiteBoards.some((b) => b.name.toLowerCase() === lower);
    let blockedExactBoard: string | null = null;
    if (!hasExactMatch && blockedBoardSet.has(lower)) {
      blockedExactBoard =
        raw.matchedSiteBoards.find((b) => b.name.toLowerCase() === lower)?.name ??
        hotMap.get(lower)?.name ??
        getDirectoryBoard(lower)?.name ??
        blockedBoards.find((b) => b.toLowerCase() === lower) ??
        trimmed;
    }
    return {
      ...raw,
      matchedSiteBoards,
      hasExactMatch,
      blockedExactBoard,
    };
  }, [isBoardSearchMode, trimmed, lower, hotBoards, hotMap, favorites, blockedBoardSet, blockedBoards]);
  const visibleHotBoards = useMemo(
    () =>
      blockedBoardSet.size === 0
        ? hotBoards
        : hotBoards.filter((b) => !blockedBoardSet.has(b.name.toLowerCase())),
    [hotBoards, blockedBoardSet],
  );
  const visibleClsEntries = useMemo(
    () =>
      blockedBoardSet.size === 0
        ? currentClsEntries
        : currentClsEntries.filter(
            (entry) => entry.kind !== 'board' || !blockedBoardSet.has(entry.name.toLowerCase()),
          ),
    [currentClsEntries, blockedBoardSet],
  );
  useEffect(() => {
    setDirectoryActionBoard(null);
  }, [tab, isBoardSearchMode]);

  const filteredBookmarks = useMemo(() => {
    if (!lower) return bookmarks;
    return bookmarks.filter(
      (bm) =>
        bm.title.toLowerCase().includes(lower) ||
        bm.board.toLowerCase().includes(lower) ||
        bm.author.toLowerCase().includes(lower),
    );
  }, [bookmarks, lower]);

  const filteredHistory = useMemo(() => {
    if (!lower) return history;
    return history.filter(
      (h) =>
        h.title.toLowerCase().includes(lower) ||
        h.board.toLowerCase().includes(lower) ||
        h.author.toLowerCase().includes(lower),
    );
  }, [history, lower]);

  const visibleSavedArticleKeys = useMemo(() => {
    if (tab === 'bookmarks') {
      return filteredBookmarks.map((bm) => makeArticleKey(bm.board, bm.id));
    }
    if (tab === 'history') {
      return filteredHistory.map((item) => makeArticleKey(item.board, item.id));
    }
    return EMPTY_STRING_KEYS;
  }, [tab, filteredBookmarks, filteredHistory]);

  const allVisibleSavedSelected = savedArticleMultiSelect.areAllSelected(visibleSavedArticleKeys);

  const resolvedSavedArticleAction = useMemo(() => {
    if (!savedArticleAction) return null;
    if (savedArticleAction.kind === 'bookmarks') {
      const bm = bookmarks.find(
        (item) => makeArticleKey(item.board, item.id) === savedArticleAction.key,
      );
      if (!bm) return null;
      return {
        kind: 'bookmarks' as const,
        key: savedArticleAction.key,
        board: bm.board,
        title: bm.title,
        author: bm.author,
        metaRight: formatPttArticleDateOnly(bm.date),
      };
    }
    const entry = history.find(
      (item) => makeArticleKey(item.board, item.id) === savedArticleAction.key,
    );
    if (!entry) return null;
    return {
      kind: 'history' as const,
      key: savedArticleAction.key,
      board: entry.board,
      title: entry.title,
      author: entry.author,
      metaRight: formatRelativeAge(Math.floor(entry.visitedAt / 1000)),
    };
  }, [savedArticleAction, bookmarks, history]);

  useEffect(() => {
    setSavedArticleAction(null);
    setConfirmBatchDelete(false);
    exitSavedArticleSelect();
  }, [tab, exitSavedArticleSelect]);

  useEffect(() => {
    if (savedArticleSelectActive && (!isSavedArticleTab || activeSavedArticleKeys.length === 0)) {
      setConfirmBatchDelete(false);
      exitSavedArticleSelect();
    }
  }, [savedArticleSelectActive, isSavedArticleTab, activeSavedArticleKeys.length, exitSavedArticleSelect]);

  useEffect(() => {
    setConfirmBatchDelete(false);
  }, [savedArticleSelectedCount]);

  useEffect(() => {
    if (savedArticleAction !== null && resolvedSavedArticleAction === null) {
      setSavedArticleAction(null);
    }
  }, [savedArticleAction, resolvedSavedArticleAction]);

  const handleConfirmSavedArticleBatchDelete = useCallback(() => {
    const keys = Array.from(savedArticleMultiSelect.selectedKeys);
    if (keys.length === 0) return;
    if (tab === 'bookmarks') {
      removeBookmarks(keys);
    } else if (tab === 'history') {
      removeHistoryItems(keys);
    }
    setConfirmBatchDelete(false);
    exitSavedArticleSelect();
  }, [
    savedArticleMultiSelect.selectedKeys,
    tab,
    removeBookmarks,
    removeHistoryItems,
    exitSavedArticleSelect,
  ]);

  useEffect(() => {
    if (tab !== 'history' || history.length === 0) {
      setConfirmClearHistory(false);
    }
  }, [tab, history.length]);

  const canDirectJump =
    isBoardSearchMode &&
    trimmed.length >= 2 &&
    isValidBoardName(trimmed) &&
    !siteSearch?.hasExactMatch &&
    !siteSearch?.blockedExactBoard;

  // Lightweight 350ms-debounced live PTT verification for valid unlisted board names
  useEffect(() => {
    if (!isVisible || !canDirectJump) {
      setLiveProbe(null);
      return;
    }

    const over18 = Boolean(settings.over18Confirmed);
    const cacheKey = `${lower}:over18=${over18 ? 1 : 0}`;
    const cached = liveProbeCacheRef.current.get(cacheKey);
    if (cached) {
      setLiveProbe({ ...cached, query: trimmed });
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    const seq = ++probeSeqRef.current;
    setLiveProbe({ status: 'checking', query: trimmed });

    const timer = window.setTimeout(async () => {
      if (cancelled || controller.signal.aborted || seq !== probeSeqRef.current) return;
      try {
        const res = await fetchBoardPage({
          board: trimmed,
          over18,
          signal: controller.signal,
        });
        if (cancelled || controller.signal.aborted || seq !== probeSeqRef.current) return;
        const canonicalBoard = extractCanonicalBoardName(res, trimmed);
        const { subtitle, className } = extractLiveBoardSubtitle(res, canonicalBoard);
        const found: LiveBoardProbe = {
          status: 'found',
          query: trimmed,
          board: canonicalBoard,
          subtitle,
          className,
        };
        if (liveProbeCacheRef.current.size >= 40) {
          const oldest = liveProbeCacheRef.current.keys().next().value;
          if (oldest) liveProbeCacheRef.current.delete(oldest);
        }
        liveProbeCacheRef.current.set(cacheKey, found);
        setLiveProbe(found);
      } catch (err) {
        if (
          cancelled ||
          controller.signal.aborted ||
          seq !== probeSeqRef.current ||
          isAbortError(err)
        ) {
          return;
        }
        const msg = err instanceof Error ? err.message : '';
        if (/找不到看板|404/i.test(msg)) {
          const notFound: LiveBoardProbe = { status: 'not_found', query: trimmed };
          if (liveProbeCacheRef.current.size >= 40) {
            const oldest = liveProbeCacheRef.current.keys().next().value;
            if (oldest) liveProbeCacheRef.current.delete(oldest);
          }
          liveProbeCacheRef.current.set(cacheKey, notFound);
          setLiveProbe(notFound);
        } else {
          setLiveProbe({ status: 'error', query: trimmed });
        }
      }
    }, LIVE_PROBE_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [isVisible, canDirectJump, lower, trimmed, settings.over18Confirmed]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmed) return;
    if (parsedJump) {
      if (parsedJump.board) {
        onSelectBookmark(parsedJump.board, parsedJump.articleId);
        setFilter('');
      }
      return;
    }
    if (tab === 'bookmarks' || tab === 'history') {
      return;
    }
    if (siteSearch) {
      const exactMatch =
        siteSearch.matchedFavorites.find((b) => b.name.toLowerCase() === lower) ??
        siteSearch.matchedSiteBoards.find((b) => b.name.toLowerCase() === lower);
      if (exactMatch) {
        recordDirectorySearch(trimmed);
        onSelectBoard(exactMatch.name);
        return;
      }
      if (siteSearch.blockedExactBoard) {
        recordDirectorySearch(trimmed);
        onSelectBoard(siteSearch.blockedExactBoard);
        return;
      }
      if (activeLiveProbe?.status === 'found') {
        recordDirectorySearch(trimmed);
        onSelectBoard(activeLiveProbe.board);
        return;
      }
      if (activeLiveProbe?.status === 'not_found') {
        return;
      }
      if (isValidBoardName(trimmed)) {
        recordDirectorySearch(trimmed);
        onSelectBoard(trimmed);
        return;
      }
      const firstMatch = siteSearch.matchedFavorites[0] ?? siteSearch.matchedSiteBoards[0];
      if (firstMatch) {
        recordDirectorySearch(trimmed);
        onSelectBoard(firstMatch.name);
      }
      return;
    }
    const exactHot = hotBoards.find((b) => b.name.toLowerCase() === lower);
    if (exactHot) {
      recordDirectorySearch(trimmed);
      onSelectBoard(exactHot.name);
      return;
    }
    if (isValidBoardName(trimmed)) {
      recordDirectorySearch(trimmed);
      onSelectBoard(trimmed);
    }
  };

  useEffect(() => {
    if (
      tab !== 'favorites' ||
      isBoardSearchMode ||
      (reorderableFavorites.length === 0 && !hasFavoriteSeparators)
    ) {
      cancelAllDrag();
      clearSeparatorHold();
      setBatchReorderMode(false);
      setActionSheetBoard(null);
      setActionSheetSeparator(null);
    }
  }, [
    tab,
    isBoardSearchMode,
    reorderableFavorites.length,
    hasFavoriteSeparators,
    cancelAllDrag,
    clearSeparatorHold,
  ]);

  useEffect(() => {
    if (
      actionSheetSeparator !== null &&
      (!canManageSeparators || actionSheetSeparator >= favoriteSeparatorCount)
    ) {
      setActionSheetSeparator(null);
    }
  }, [actionSheetSeparator, canManageSeparators, favoriteSeparatorCount]);

  useEffect(() => {
    if (actionSheetBoard === null) return;
    const targetLower = actionSheetBoard.toLowerCase();
    const stillExists = favoriteTree
      ? reorderableFavorites.some((b) => b.toLowerCase() === targetLower)
      : favorites.some((b) => b.toLowerCase() === targetLower);
    if (!stillExists) {
      setActionSheetBoard(null);
    }
  }, [actionSheetBoard, favoriteTree, reorderableFavorites, favorites]);

  const isFavoriteSyncActive =
    syncingFavorites ||
    favoriteSyncState.phase === 'waiting_reconnect' ||
    favoriteSyncState.phase === 'saving';
  const headerRefreshSpinning =
    (tab === 'cls' ? clsLoading : loadingHot) ||
    (tab === 'favorites' && isFavoriteSyncActive);

  const desktopHeaderVisibilityClass =
    isTwoPane === true ? 'flex' : isTwoPane === false ? 'hidden' : 'hidden md:flex';
  const mobileTopSpacerVisibilityClass =
    isTwoPane === true ? 'hidden' : isTwoPane === false ? 'block' : 'md:hidden';
  // Keep `selectedBoard` intact for #AID quick-jump & board cache, but only render the
  // persistent active-row highlight in 2-pane mode so single-pane back navigation stays clean.
  const activeBoardLower = isTwoPane !== false ? selectedBoard.toLowerCase() : '';
  const isBoardRowActive = useCallback(
    (boardName: string) =>
      activeBoardLower !== '' && activeBoardLower === boardName.toLowerCase(),
    [activeBoardLower],
  );

  return (
    <div className="@container relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-surface)]">
      {/* Desktop / Tablet / Foldable 2-Pane Focused Boards Header (Nav Rail already owns brand logo & Hot Feed) */}
      <div
        className={`${desktopHeaderVisibilityClass} shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5 pt-[calc(max(var(--app-safe-top,env(safe-area-inset-top,0px)),var(--ios-duo-top-clearance,0px))+0.625rem)] pb-2.5`}
      >
        <span className="text-sm font-bold tracking-tight text-[var(--text-primary)]">
          看板
        </span>

        <button
          type="button"
          onClick={() => void handleCombinedRefresh()}
          title={
            tab === 'favorites' && isSignedIn
              ? '重新整理最愛與熱門看板'
              : tab === 'cls'
                ? '重新整理分類目錄'
                : '重新整理熱門看板'
          }
          aria-label={
            tab === 'favorites' && isSignedIn
              ? '重新整理最愛與熱門看板'
              : tab === 'cls'
                ? '重新整理分類目錄'
                : '重新整理熱門看板'
          }
          className="flex h-8 w-8 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
        >
          <RefreshCw className={`h-4 w-4 ${headerRefreshSpinning ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Top Navigation Chrome + Zero-Shift Background Sync Bar */}
      <div className="relative shrink-0">
        {/* Mobile safe-area spacer above segmented tabs */}
        <div className={`pt-safe ${mobileTopSpacerVisibilityClass}`} />

        {/* Segmented Tabs */}
        <div className="px-3 pt-2.5">
          <div
            role="tablist"
            aria-label="看板分頁"
            onKeyDown={handleTabListKeyDown}
            className="relative grid grid-cols-5 rounded-xl bg-[var(--bg-segment-track)] p-1 text-xs font-medium @max-[21rem]:text-[0.6875rem]"
          >
            <span
              aria-hidden="true"
              className="segment-active minptt-segment-indicator pointer-events-none absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/5)] rounded-lg bg-[var(--bg-segment-active)] shadow-xs"
              style={{
                transform: `translate3d(${tabIndex * 100}%, 0, 0)`,
              }}
            />
            <button
              type="button"
              id={getTabId('favorites')}
              role="tab"
              aria-selected={tab === 'favorites'}
              aria-controls={tabPanelId}
              tabIndex={tab === 'favorites' ? 0 : -1}
              onClick={() => setTab('favorites')}
              className={`relative z-10 flex min-h-[2rem] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-0.5 py-1.5 transition-colors @max-[22rem]:gap-0.5 ${
                tab === 'favorites'
                  ? 'font-semibold text-[var(--accent-strong)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Star className="h-3.5 w-3.5 shrink-0 @max-[19.5rem]:hidden" />
              最愛
            </button>
            <button
              type="button"
              id={getTabId('hot')}
              role="tab"
              aria-selected={tab === 'hot'}
              aria-controls={tabPanelId}
              tabIndex={tab === 'hot' ? 0 : -1}
              onClick={() => setTab('hot')}
              className={`relative z-10 flex min-h-[2rem] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-0.5 py-1.5 transition-colors @max-[22rem]:gap-0.5 ${
                tab === 'hot'
                  ? 'font-semibold text-[var(--accent-strong)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Flame className="h-3.5 w-3.5 shrink-0 @max-[19.5rem]:hidden" />
              熱門
            </button>
            <button
              type="button"
              id={getTabId('cls')}
              role="tab"
              aria-selected={tab === 'cls'}
              aria-controls={tabPanelId}
              tabIndex={tab === 'cls' ? 0 : -1}
              data-testid="boards-tab-cls"
              onClick={() => {
                if (tab === 'cls' && clsPath.length > 1) {
                  handleNavigateBreadcrumb(0);
                } else {
                  setTab('cls');
                }
              }}
              className={`relative z-10 flex min-h-[2rem] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-0.5 py-1.5 transition-colors @max-[22rem]:gap-0.5 ${
                tab === 'cls'
                  ? 'font-semibold text-[var(--accent-strong)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <FolderTree className="h-3.5 w-3.5 shrink-0 @max-[19.5rem]:hidden" />
              分類
            </button>
            <button
              type="button"
              id={getTabId('bookmarks')}
              role="tab"
              aria-selected={tab === 'bookmarks'}
              aria-controls={tabPanelId}
              tabIndex={tab === 'bookmarks' ? 0 : -1}
              data-testid="boards-tab-bookmarks"
              onClick={() => setTab('bookmarks')}
              className={`relative z-10 flex min-h-[2rem] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-0.5 py-1.5 transition-colors @max-[22rem]:gap-0.5 ${
                tab === 'bookmarks'
                  ? 'font-semibold text-[var(--accent-strong)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Bookmark className="h-3.5 w-3.5 shrink-0 @max-[19.5rem]:hidden" />
              收藏
            </button>
            <button
              type="button"
              id={getTabId('history')}
              role="tab"
              aria-selected={tab === 'history'}
              aria-controls={tabPanelId}
              tabIndex={tab === 'history' ? 0 : -1}
              data-testid="boards-tab-history"
              onClick={() => setTab('history')}
              className={`relative z-10 flex min-h-[2rem] items-center justify-center gap-1 whitespace-nowrap rounded-lg px-0.5 py-1.5 transition-colors @max-[22rem]:gap-0.5 ${
                tab === 'history'
                  ? 'font-semibold text-[var(--accent-strong)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Clock className="h-3.5 w-3.5 shrink-0 @max-[19.5rem]:hidden" />
              紀錄
            </button>
          </div>
        </div>

        {/* Search / Direct Board & #AID Jump Input (shown across all 5 tabs to prevent tab-switch layout jump) */}
        <form
          onSubmit={handleSearchSubmit}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setSearchFocused(false);
            }
          }}
          className="px-3 pt-2 pb-1.5"
        >
          <div className="flex items-stretch gap-1.5">
            <div className="relative flex min-w-0 flex-1 items-center">
              <Search className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[var(--text-muted)]" />
              <input
                ref={searchInputRef}
                type="text"
                aria-label={
                  tab === 'bookmarks'
                    ? '篩選收藏文章或貼上文章代碼'
                    : tab === 'history'
                      ? '篩選瀏覽紀錄或貼上文章代碼'
                      : '搜尋全站看板或貼上文章代碼'
                }
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onFocus={() => setSearchFocused(true)}
                placeholder={
                  tab === 'bookmarks'
                    ? '篩選收藏文章或貼上 #AID 網址...'
                    : tab === 'history'
                      ? '篩選瀏覽紀錄或貼上 #AID 網址...'
                      : '搜尋全站看板、#AID 代碼或網址...'
                }
                className={`w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] py-1.5 pl-8 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-xs ${
                  filter ? 'pr-9' : 'pr-3'
                }`}
              />
              {filter && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setFilter('');
                    searchInputRef.current?.focus({ preventScroll: true });
                  }}
                  aria-label="清除搜尋"
                  title="清除搜尋"
                  className="absolute right-0.5 flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {tab === 'favorites' &&
              !isBoardSearchMode &&
              batchReorderMode &&
              (reorderableFavorites.length > 0 || hasFavoriteSeparators) && (
                <button
                  type="button"
                  onClick={() => {
                    cancelAllDrag();
                    setBatchReorderMode(false);
                  }}
                  title="完成排序"
                  aria-label="完成排序"
                  className="inline-flex shrink-0 items-center justify-center gap-1 rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 text-xs font-semibold text-[var(--accent-strong)] transition active:scale-95 hover:brightness-110"
                >
                  <Check className="h-3.5 w-3.5 shrink-0" />
                  <span>完成</span>
                </button>
              )}

            {isSavedArticleTab && savedArticleSelectActive && (
              <button
                type="button"
                data-testid="saved-article-multiselect-cancel"
                onClick={handleExitSavedArticleMultiSelect}
                title="取消多選"
                aria-label="取消多選"
                className="minptt-confirm-in inline-flex shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-xs font-semibold text-[var(--text-primary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
              >
                取消
              </button>
            )}
          </div>
          {parsedJump && parsedJump.board && (
            <button
              type="submit"
              className="mt-2 flex w-full items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-[var(--accent-soft)] px-3 py-2 text-left text-xs font-semibold text-[var(--accent-strong)] transition active:scale-[0.99] hover:brightness-110"
            >
              <span className="flex min-w-0 items-center gap-1.5 truncate">
                <CornerDownRight className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  直達文章：{parsedJump.board} · {parsedJump.aid}
                </span>
              </span>
              <span className="font-mono-num shrink-0 text-[0.6875rem]">開啟 ↵</span>
            </button>
          )}
          {parsedJump && !parsedJump.board && (
            <div className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[0.6875rem] text-amber-200">
              已辨識文章代碼 <span className="font-mono-num font-bold">{parsedJump.aid}</span>
              ，請加上看板名稱（例：<span className="font-mono-num">{parsedJump.aid} Baseball</span>）
            </div>
          )}
          {searchFocused &&
            !trimmed &&
            !isSavedArticleTab &&
            !batchReorderMode &&
            !savedArticleSelectActive &&
            directoryHistoryChips.length > 0 && (
              <SearchHistoryStrip
                testId="boards-search-history"
                label="近期搜尋看板"
                items={directoryHistoryChips}
                onSelect={(item) => {
                  setFilter(item.query);
                  recordDirectorySearch(item.query);
                  searchInputRef.current?.focus({ preventScroll: true });
                }}
                onRemove={(item) => {
                  removeDirectorySearchEntry(item.query);
                  searchInputRef.current?.focus({ preventScroll: true });
                }}
                onClear={() => clearDirectorySearchHistory()}
                className="mt-2"
              />
            )}
        </form>

        {/* Compact Favorite Sync / Saving Status Banner (directly under search input) */}
        {tab === 'favorites' &&
          (favoriteSyncState.phase !== 'idle' ||
            (syncingFavorites && accountState === 'reconnecting')) && (() => {
            const phase =
              favoriteSyncState.phase !== 'idle'
                ? favoriteSyncState.phase
                : ('waiting_reconnect' as const);
            const label =
              phase === 'waiting_reconnect'
                ? favoriteSyncState.phase === 'waiting_reconnect'
                  ? '等待自動重連，連線後自動儲存至 PTT…'
                  : '等待自動重連，連線後同步最愛看板…'
                : phase === 'saving'
                  ? favoriteSyncState.action === 'move'
                    ? '正在儲存最愛排序至 PTT…'
                    : '正在同步最愛變更至 PTT…'
                  : phase === 'saved'
                    ? '已同步至 PTT'
                    : favoriteSyncState.message || '最愛同步失敗，已還原變更';
            const toneCls =
              phase === 'waiting_reconnect'
                ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                : phase === 'error'
                  ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                  : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400';

            return (
              <div className="px-3 pb-2">
                <div
                  role="status"
                  data-testid="favorite-sync-status"
                  data-sync-phase={phase}
                  className={`minptt-fade-in flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[0.71875rem] font-medium transition-colors ${toneCls}`}
                >
                  {phase === 'waiting_reconnect' || phase === 'saving' ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  ) : phase === 'saved' ? (
                    <Check className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="min-w-0 truncate">{label}</span>
                </div>
              </div>
            );
          })()}

        {/* Zero-shift hairline indeterminate progress bar while syncing PTT favorites in background */}
        {tab === 'favorites' && isFavoriteSyncActive && (
          <div
            aria-label="正在同步 PTT 我的最愛"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-[var(--accent-soft)]"
          >
            <div className="minptt-indeterminate h-full w-2/5 rounded-full bg-[var(--accent)]" />
          </div>
        )}
      </div>

      {/* List Content */}
      <div
        ref={setListScrollEl}
        id={tabPanelId}
        role="tabpanel"
        aria-labelledby={getTabId(tab)}
        data-testid="boards-list-scroll"
        onScroll={(e) => {
          if (!isVisibleRef.current) return;
          const nextTop = e.currentTarget.scrollTop;
          // Ignore stale scrollTop=0 events emitted by WebKit right as display:none is lifted
          if (pendingRestoreTopRef.current !== null && nextTop === 0) return;
          savedScrollTopRef.current = nextTop;
          if (scrollTopByTabRef && !hasFilterRef.current) {
            scrollTopByTabRef.current[tabRef.current] = nextTop;
          }
        }}
        className={`min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain px-1.5 ${
          isSavedArticleTab && savedArticleSelectActive ? 'pb-24' : 'pb-4'
        }`}
      >
        <PullToRefreshIndicator
          pullDistance={ptr.pullDistance}
          state={ptr.state}
          isDragging={ptr.isDragging}
        />
        <div style={swipe.swipeStyle}>
          <div ref={tabSlideElRef}>
        {/* Unified Full-Site Board Search Results (active on both Favorites & Hot tabs) */}
        {isBoardSearchMode && siteSearch && (
          <div className="space-y-3 pt-0.5">
            {/* Direct Jump & Live PTT Verification for Unlisted Board Names */}
            {canDirectJump && (
              <div className="px-1.5">
                {activeLiveProbe?.status === 'found' ? (
                  <div
                    data-search-probe="found"
                    className={`no-touch-callout flex select-none items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-[var(--accent-soft)] px-2 transition ${fontScale.rowPadding}`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectBoardFromSearch(activeLiveProbe.board)}
                      className="no-touch-callout min-w-0 flex-1 select-none text-left"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`min-w-0 truncate font-semibold text-[var(--accent-strong)] ${fontScale.boardName}`}
                        >
                          {activeLiveProbe.board}
                        </span>
                        {activeLiveProbe.className && (
                          <span
                            className={`shrink-0 whitespace-nowrap rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[var(--text-muted)] ${fontScale.badge}`}
                          >
                            {activeLiveProbe.className}
                          </span>
                        )}
                        <span
                          className={`inline-flex shrink-0 whitespace-nowrap items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-400 ${fontScale.badge}`}
                        >
                          <CheckCircle2 className="h-2.5 w-2.5 shrink-0" />
                          全站看板
                        </span>
                      </div>
                      <p
                        className={`mt-0.5 truncate text-[var(--text-secondary)] ${fontScale.subtitle}`}
                      >
                        {activeLiveProbe.subtitle}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        if (!isFavorite(activeLiveProbe.board)) triggerIconPop(e.currentTarget);
                        toggleFavorite(activeLiveProbe.board);
                      }}
                      title={isFavorite(activeLiveProbe.board) ? '取消最愛' : '加入最愛'}
                      aria-label={isFavorite(activeLiveProbe.board) ? '取消最愛' : '加入最愛'}
                      className={`-mr-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition active:scale-95 md:-mr-1.5 md:h-8 md:w-8 ${
                        isFavorite(activeLiveProbe.board)
                          ? 'text-amber-400 hover:bg-amber-500/10'
                          : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Star
                        className={`h-4 w-4 ${isFavorite(activeLiveProbe.board) ? 'fill-current' : ''}`}
                      />
                    </button>
                  </div>
                ) : activeLiveProbe?.status === 'not_found' ? (
                  <div
                    className={`rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-[var(--text-secondary)] ${fontScale.rowPadding} ${fontScale.subtitle}`}
                  >
                    找不到看板「<span className="font-semibold text-[var(--text-primary)]">{trimmed}</span>」，請確認英文看板名稱是否正確
                  </div>
                ) : (
                  <button
                    type="button"
                    data-search-quick-go="true"
                    onClick={() => handleSelectBoardFromSearch(trimmed)}
                    className={`no-touch-callout flex w-full select-none items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-[var(--accent-soft)] px-3 text-left font-medium text-[var(--accent-strong)] transition active:scale-[0.99] hover:brightness-110 ${fontScale.rowPadding}`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <CornerDownRight className="h-3.5 w-3.5 shrink-0" />
                      <span className={`min-w-0 truncate ${fontScale.boardName}`}>
                        直接前往看板「{trimmed}」
                      </span>
                    </span>
                    <span
                      className={`font-mono-num inline-flex shrink-0 whitespace-nowrap items-center gap-1 opacity-85 ${fontScale.badge}`}
                    >
                      {activeLiveProbe?.status === 'checking' ? (
                        <>
                          <Loader2 className="h-3 w-3 animate-spin" />
                          查詢全站...
                        </>
                      ) : (
                        'Enter ↵'
                      )}
                    </span>
                  </button>
                )}
              </div>
            )}

            {/* Direct Jump notice when searching an exact hidden board (#79; suppresses live probe) */}
            {siteSearch.blockedExactBoard && (
              <div className="px-1.5">
                <button
                  type="button"
                  data-search-blocked-go="true"
                  onClick={() => handleSelectBoardFromSearch(siteSearch.blockedExactBoard!)}
                  className={`no-touch-callout flex w-full select-none items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 text-left font-medium text-amber-300 transition active:scale-[0.99] hover:bg-amber-500/20 ${fontScale.rowPadding}`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className={`min-w-0 truncate ${fontScale.boardName}`}>
                      已隱藏看板「{siteSearch.blockedExactBoard}」
                    </span>
                  </span>
                  <span
                    className={`font-mono-num shrink-0 whitespace-nowrap opacity-85 ${fontScale.badge}`}
                  >
                    仍可前往 ↵
                  </span>
                </button>
              </div>
            )}

            {/* Matched Favorites Group */}
            {siteSearch.matchedFavorites.length > 0 && (
              <div>
                <div
                  className={`flex items-center justify-between px-2 pb-1 font-semibold text-[var(--text-muted)] ${fontScale.badge}`}
                >
                  <span>最愛看板</span>
                  <span className="font-mono-num">{siteSearch.matchedFavorites.length}</span>
                </div>
                <div className="space-y-0.5">
                  {siteSearch.matchedFavorites.map((board) => (
                    <BoardDirectoryRow
                      key={`fav-${board.name}`}
                      boardName={board.name}
                      className={board.className}
                      title={board.title || '自訂最愛看板'}
                      nuser={board.nuser}
                      nuserRaw={board.nuserRaw}
                      showNuserBadge={Boolean(board.nuserRaw)}
                      dataAttr="search"
                      active={isBoardRowActive(board.name)}
                      fav={isFavorite(board.name)}
                      boardRowPadding={boardRowPadding}
                      fontScale={fontScale}
                      onSelectBoard={handleSelectBoardFromSearch}
                      onToggleFavorite={toggleFavorite}
                      onOpenActions={handleOpenDirectoryActions}
                      onLongPressTouchEnd={handleSavedArticleLongPressTouchEnd}
                      isGhostClickSuppressed={isSavedArticleClickSuppressed}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* Matched Site Boards Group (Live HotBoards + Curated Directory) */}
            {siteSearch.matchedSiteBoards.length > 0 && (
              <div>
                <div
                  className={`flex items-center justify-between px-2 pb-1 font-semibold text-[var(--text-muted)] ${fontScale.badge}`}
                >
                  <span>全站看板</span>
                  <span className="font-mono-num">{siteSearch.matchedSiteBoards.length}</span>
                </div>
                <div className="space-y-0.5">
                  {siteSearch.matchedSiteBoards.map((board) => (
                    <BoardDirectoryRow
                      key={`site-${board.name}`}
                      boardName={board.name}
                      className={board.className}
                      title={board.title}
                      nuser={board.nuser}
                      nuserRaw={board.nuserRaw}
                      showNuserBadge={Boolean(board.nuserRaw)}
                      dataAttr="search"
                      active={isBoardRowActive(board.name)}
                      fav={isFavorite(board.name)}
                      boardRowPadding={boardRowPadding}
                      fontScale={fontScale}
                      onSelectBoard={handleSelectBoardFromSearch}
                      onToggleFavorite={toggleFavorite}
                      onOpenActions={handleOpenDirectoryActions}
                      onLongPressTouchEnd={handleSavedArticleLongPressTouchEnd}
                      isGhostClickSuppressed={isSavedArticleClickSuppressed}
                    />
                  ))}
                </div>
              </div>
            )}

            {/* Empty State when no local matches and query isn't a valid direct-jump board name */}
            {siteSearch.matchedFavorites.length === 0 &&
              siteSearch.matchedSiteBoards.length === 0 &&
              !canDirectJump &&
              !siteSearch.blockedExactBoard && (
                <div className="px-4 py-10 text-center">
                  <p className="text-xs font-medium text-[var(--text-secondary)]">
                    找不到符合「{trimmed}」的看板
                  </p>
                  <p className="mt-1 text-[0.6875rem] text-[var(--text-muted)]">
                    可輸入完整英文板名（如 NTUcourse）即時查詢 PTT 全站看板
                  </p>
                </div>
              )}
          </div>
        )}

        {tab === 'favorites' && !isBoardSearchMode && (() => {
          const renderTopLevelFavoriteBoardRow = (name: string, idx: number, rowKey = name) => {
            const info = hotMap.get(name.toLowerCase()) ?? getDirectoryBoard(name);
            const displayName = info?.name || name;
            const active = isBoardRowActive(name);
            const unread = !batchReorderMode && isBoardUnread(name);
            const isDraggedRow = dragState !== null && dragState.fromIndex === idx;

            let siblingShiftY = 0;
            if (dragState !== null && !isDraggedRow) {
              if (
                dragState.fromIndex < dragState.toIndex &&
                idx > dragState.fromIndex &&
                idx <= dragState.toIndex
              ) {
                siblingShiftY = -dragState.draggedStride;
              } else if (
                dragState.fromIndex > dragState.toIndex &&
                idx >= dragState.toIndex &&
                idx < dragState.fromIndex
              ) {
                siblingShiftY = dragState.draggedStride;
              }
            }

            const rowTransformStyle: React.CSSProperties = isDraggedRow
              ? {
                  transform: `translate3d(0, ${dragState.translateY}px, 0) scale(1.015)`,
                  transition: 'none',
                  zIndex: 30,
                  position: 'relative',
                  willChange: 'transform',
                  WebkitTouchCallout: 'none',
                  WebkitUserSelect: 'none',
                  userSelect: 'none',
                }
              : dragState !== null
                ? {
                    transform: `translate3d(0, ${siblingShiftY}px, 0)`,
                    transition: 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
                    zIndex: 1,
                    position: 'relative',
                    WebkitTouchCallout: 'none',
                    WebkitUserSelect: 'none',
                    userSelect: 'none',
                  }
                : {
                    WebkitTouchCallout: 'none',
                    WebkitUserSelect: 'none',
                    userSelect: 'none',
                  };

            const rowPressHandlers = batchReorderMode
              ? {}
              : {
                  onTouchStart: (e: React.TouchEvent) => {
                    if (e.touches.length !== 1) {
                      cancelPendingHold();
                      return;
                    }
                    lastTouchTimeRef.current = Date.now();
                    const touch = e.touches[0];
                    startFavoritePress({
                      board: name,
                      index: idx,
                      channel: 'touch',
                      pointerId: null,
                      touchId: typeof touch.identifier === 'number' ? touch.identifier : null,
                      clientX: touch.clientX,
                      clientY: touch.clientY,
                      immediate: false,
                    });
                  },
                  onPointerDown: (e: React.PointerEvent) => {
                    if (e.pointerType === 'touch' || e.button !== 0) return;
                    lastPointerDownAtRef.current = Date.now();
                    startFavoritePress({
                      board: name,
                      index: idx,
                      channel: 'pointer',
                      pointerId: e.pointerId,
                      touchId: null,
                      clientX: e.clientX,
                      clientY: e.clientY,
                      immediate: false,
                    });
                  },
                  onMouseDown: (e: React.MouseEvent) => {
                    if (
                      e.button !== 0 ||
                      activeDragRef.current !== null ||
                      pendingHoldRef.current !== null ||
                      Date.now() - lastTouchTimeRef.current < 600 ||
                      Date.now() - lastPointerDownAtRef.current < 50
                    ) {
                      return;
                    }
                    startFavoritePress({
                      board: name,
                      index: idx,
                      channel: 'mouse',
                      pointerId: null,
                      touchId: null,
                      clientX: e.clientX,
                      clientY: e.clientY,
                      immediate: false,
                    });
                  },
                  onContextMenu: (e: React.MouseEvent) => {
                    e.preventDefault();
                    // Suppress touch-synthesized Android/iOS contextmenu during or right after touch hold/drag
                    if (
                      activeDragRef.current !== null ||
                      pendingHoldRef.current !== null ||
                      Date.now() - lastTouchTimeRef.current < 800
                    ) {
                      return;
                    }
                    clearWindowSelection();
                    setActionSheetBoard(name);
                  },
                };

            const handleDragStartProps = {
              onTouchStart: (e: React.TouchEvent) => {
                if (e.touches.length !== 1) return;
                e.stopPropagation();
                lastTouchTimeRef.current = Date.now();
                const touch = e.touches[0];
                startFavoritePress({
                  board: name,
                  index: idx,
                  channel: 'touch',
                  pointerId: null,
                  touchId: typeof touch.identifier === 'number' ? touch.identifier : null,
                  clientX: touch.clientX,
                  clientY: touch.clientY,
                  immediate: true,
                });
              },
              onPointerDown: (e: React.PointerEvent) => {
                if (e.pointerType === 'touch' || e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                lastPointerDownAtRef.current = Date.now();
                startFavoritePress({
                  board: name,
                  index: idx,
                  channel: 'pointer',
                  pointerId: e.pointerId,
                  touchId: null,
                  clientX: e.clientX,
                  clientY: e.clientY,
                  immediate: true,
                });
              },
              onMouseDown: (e: React.MouseEvent) => {
                if (
                  e.button !== 0 ||
                  activeDragRef.current !== null ||
                  Date.now() - lastTouchTimeRef.current < 600 ||
                  Date.now() - lastPointerDownAtRef.current < 50
                ) {
                  return;
                }
                e.preventDefault();
                e.stopPropagation();
                startFavoritePress({
                  board: name,
                  index: idx,
                  channel: 'mouse',
                  pointerId: null,
                  touchId: null,
                  clientX: e.clientX,
                  clientY: e.clientY,
                  immediate: true,
                });
              },
            };

            return (
              <div
                key={rowKey}
                ref={(el) => {
                  const k = name.toLowerCase();
                  if (el) {
                    favRowElsRef.current.set(k, el);
                  } else {
                    favRowElsRef.current.delete(k);
                  }
                }}
                data-favorite-board={name}
                data-board-unread={unread ? 'true' : undefined}
                data-dragging={isDraggedRow ? 'true' : undefined}
                style={rowTransformStyle}
                {...rowPressHandlers}
                className={`group no-touch-callout flex select-none items-center justify-between gap-2 rounded-xl border px-2 motion-reduce:transition-none ${boardRowPadding} ${
                  isDraggedRow
                    ? 'border-[var(--accent)] bg-[var(--bg-segment-active)] shadow-lg shadow-black/25 ring-2 ring-[var(--accent)]/25'
                    : active && !batchReorderMode
                      ? 'border-transparent bg-[var(--bg-active)] text-[var(--text-primary)] transition-colors'
                      : 'border-transparent transition-colors active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {batchReorderMode && (
                  <button
                    type="button"
                    data-drag-handle={name}
                    data-no-gesture="true"
                    data-no-swipe="true"
                    style={{ touchAction: 'none' }}
                    title="拖曳調整順序"
                    aria-label={`拖曳排序 ${displayName}`}
                    {...handleDragStartProps}
                    className="no-touch-callout -ml-1 flex h-9 w-8 shrink-0 cursor-grab select-none items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)] active:cursor-grabbing active:text-[var(--accent-strong)]"
                  >
                    <GripVertical className="h-4 w-4" />
                  </button>
                )}

                {batchReorderMode ? (
                  <div className="no-touch-callout min-w-0 flex-1 select-none text-left">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`min-w-0 truncate font-semibold text-[var(--text-primary)] ${fontScale.boardName}`}
                      >
                        {displayName}
                      </span>
                      {info?.className && (
                        <span
                          className={`shrink-0 whitespace-nowrap rounded bg-[var(--bg-elevated)] px-1.5 py-[0.0625rem] text-[var(--text-muted)] ${fontScale.badge}`}
                        >
                          {info.className}
                        </span>
                      )}
                    </div>
                    <p
                      className={`mt-0.5 min-w-0 truncate text-[var(--text-secondary)] ${fontScale.subtitle}`}
                    >
                      {info?.title || '自訂最愛看板'}
                    </p>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={(e) => {
                      if (
                        isRowClickSuppressed() ||
                        activeDragRef.current !== null
                      ) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                      }
                      onSelectBoard(displayName);
                    }}
                    className="no-touch-callout min-w-0 flex-1 select-none text-left"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`min-w-0 truncate font-semibold ${fontScale.boardName} ${
                          active ? 'text-[var(--accent-strong)]' : 'text-[var(--text-primary)]'
                        }`}
                      >
                        {displayName}
                      </span>
                      {unread && (
                        <BoardUnreadIndicator
                          style={settings.pushColorStyle}
                          testId={`board-unread-${name}`}
                        />
                      )}
                      {info?.className && (
                        <span
                          className={`shrink-0 whitespace-nowrap rounded bg-[var(--bg-elevated)] px-1.5 py-[0.0625rem] text-[var(--text-muted)] ${fontScale.badge}`}
                        >
                          {info.className}
                        </span>
                      )}
                      {info?.nuserRaw && (
                        <span
                          className={`font-mono-num ml-auto shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 font-semibold ${fontScale.badge} ${getHotnessColor(
                            info.nuser,
                            info.nuserRaw,
                          )}`}
                        >
                          {info.nuserRaw}
                        </span>
                      )}
                    </div>
                    <p
                      className={`mt-0.5 min-w-0 truncate text-[var(--text-secondary)] ${fontScale.subtitle}`}
                    >
                      {info?.title || '自訂最愛看板'}
                    </p>
                  </button>
                )}

                {batchReorderMode && (
                  <button
                    type="button"
                    onClick={() => toggleFavorite(name)}
                    title="移出我的最愛"
                    aria-label={`移出我的最愛 ${displayName}`}
                    className="-mr-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition active:scale-95 hover:bg-rose-500/15 hover:text-rose-400 md:-mr-1.5 md:h-8 md:w-8"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            );
          };

          const renderFavoriteSeparatorNode = (
            pathKey: string,
            options?: { ordinal: number; precedingTopBoards: number },
          ): React.ReactNode => {
            const isTopLevel = options !== undefined;
            if (!isTopLevel) {
              return (
                <div
                  key={`nested-sep-${pathKey}`}
                  role="separator"
                  data-favorite-separator="true"
                  data-favorite-nested="true"
                  className="no-touch-callout flex select-none items-center gap-2 px-2 py-2"
                >
                  <span
                    aria-hidden="true"
                    className="h-px flex-1 bg-gradient-to-r from-transparent via-[var(--border-strong)]/45 to-[var(--border-strong)]/70"
                  />
                  <span
                    aria-hidden="true"
                    className="h-1 w-1 shrink-0 rounded-full bg-[var(--border-strong)]/80"
                  />
                  <span
                    aria-hidden="true"
                    className="h-px flex-1 bg-gradient-to-l from-transparent via-[var(--border-strong)]/45 to-[var(--border-strong)]/70"
                  />
                </div>
              );
            }

            const { ordinal, precedingTopBoards } = options;
            let sepShiftY = 0;
            if (dragState !== null) {
              if (
                dragState.fromIndex < dragState.toIndex &&
                precedingTopBoards > dragState.fromIndex &&
                precedingTopBoards <= dragState.toIndex
              ) {
                sepShiftY = -dragState.draggedStride;
              } else if (
                dragState.fromIndex > dragState.toIndex &&
                precedingTopBoards > dragState.toIndex &&
                precedingTopBoards <= dragState.fromIndex
              ) {
                sepShiftY = dragState.draggedStride;
              }
            }
            const sepTransformStyle: React.CSSProperties | undefined =
              dragState !== null
                ? {
                    transform: `translate3d(0, ${sepShiftY}px, 0)`,
                    transition: 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
                    zIndex: 1,
                    position: 'relative',
                    WebkitTouchCallout: 'none',
                    WebkitUserSelect: 'none',
                    userSelect: 'none',
                  }
                : undefined;

            const interactive = canManageSeparators && !batchReorderMode;
            return (
              <div
                key={`top-sep-${pathKey}-${ordinal}`}
                role="separator"
                aria-label="分隔線"
                data-favorite-separator="true"
                data-separator-ordinal={ordinal}
                data-testid={`fav-separator-${ordinal}`}
                style={sepTransformStyle}
                onContextMenu={
                  interactive
                    ? (e) => {
                        e.preventDefault();
                        clearSeparatorHold();
                        setActionSheetSeparator(ordinal);
                      }
                    : undefined
                }
                onTouchStart={
                  interactive
                    ? (e) => {
                        const t = e.touches[0];
                        if (!t) return;
                        clearSeparatorHold();
                        separatorHoldTimerRef.current = {
                          x: t.clientX,
                          y: t.clientY,
                          timer: setTimeout(() => {
                            separatorHoldTimerRef.current = null;
                            tryVibrate(12);
                            setActionSheetSeparator(ordinal);
                          }, FAV_LONG_PRESS_DELAY_MS),
                        };
                      }
                    : undefined
                }
                onTouchMove={
                  interactive
                    ? (e) => {
                        const hold = separatorHoldTimerRef.current;
                        const t = e.touches[0];
                        if (!hold || !t) return;
                        if (
                          Math.abs(t.clientX - hold.x) > FAV_HOLD_CANCEL_MOVE_PX ||
                          Math.abs(t.clientY - hold.y) > FAV_HOLD_CANCEL_MOVE_PX
                        ) {
                          clearSeparatorHold();
                        }
                      }
                    : undefined
                }
                onTouchEnd={interactive ? clearSeparatorHold : undefined}
                onTouchCancel={interactive ? clearSeparatorHold : undefined}
                className={`group no-touch-callout relative flex min-h-[1.875rem] select-none items-center rounded-xl px-2.5 py-1.5 transition-colors motion-reduce:transition-none ${
                  interactive ? 'hover:bg-[var(--bg-hover)]/60' : ''
                }`}
              >
                <div
                  className={`flex min-w-0 flex-1 items-center gap-2.5 px-1 ${
                    batchReorderMode && canManageSeparators ? 'pl-9' : ''
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="h-px flex-1 bg-gradient-to-r from-transparent via-[var(--border-strong)]/65 to-[var(--border-strong)]/90"
                  />
                  <span className="shrink-0 text-[0.625rem] font-medium tracking-[0.18em] text-[var(--text-muted)]/75 transition-colors group-hover:text-[var(--text-secondary)]">
                    分隔線
                  </span>
                  <span
                    aria-hidden="true"
                    className="h-px flex-1 bg-gradient-to-l from-transparent via-[var(--border-strong)]/65 to-[var(--border-strong)]/90"
                  />
                </div>
                {canManageSeparators && (
                  <button
                    type="button"
                    disabled={separatorBusy}
                    onClick={(e) => {
                      e.stopPropagation();
                      clearSeparatorHold();
                      void removeFavoriteSeparator(ordinal);
                    }}
                    title="移除分隔線"
                    aria-label="移除分隔線"
                    data-testid={`fav-separator-remove-${ordinal}`}
                    className={`flex shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] transition active:scale-95 hover:bg-rose-500/15 hover:text-rose-400 disabled:opacity-40 ${
                      batchReorderMode
                        ? 'ml-1 h-8 w-10 md:h-7 md:w-8'
                        : 'hidden h-6 w-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 md:absolute md:right-1.5 md:flex'
                    }`}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            );
          };

          const renderNestedTreeNode = (
            node: FavoriteTreeNode,
            pathKey: string,
            stableFolderKey?: string,
          ): React.ReactNode => {
            if (node.kind === 'folder') {
              return renderFavoriteFolderNode(node, pathKey, stableFolderKey ?? `${node.title}#0`);
            }
            if (node.kind === 'separator') {
              return renderFavoriteSeparatorNode(pathKey);
            }
            const info = hotMap.get(node.board.toLowerCase()) ?? getDirectoryBoard(node.board);
            const displayName = info?.name || node.board;
            const active = isBoardRowActive(node.board);
            const unread = isBoardUnread(node.board);
            return (
              <div
                key={`nested-board-${pathKey}-${node.board}`}
                data-favorite-board={node.board}
                data-favorite-nested="true"
                data-board-unread={unread ? 'true' : undefined}
                className={`group no-touch-callout flex select-none items-center rounded-xl px-2 transition-colors ${boardRowPadding} ${
                  active
                    ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
                    : 'active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectBoard(displayName)}
                  className="no-touch-callout min-w-0 flex-1 select-none text-left"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={`min-w-0 truncate font-semibold ${fontScale.boardName} ${
                        active ? 'text-[var(--accent-strong)]' : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {displayName}
                    </span>
                    {unread && (
                      <BoardUnreadIndicator
                        style={settings.pushColorStyle}
                        testId={`board-unread-${node.board}`}
                      />
                    )}
                    {info?.className && (
                      <span
                        className={`shrink-0 whitespace-nowrap rounded bg-[var(--bg-elevated)] px-1.5 py-[0.0625rem] text-[var(--text-muted)] ${fontScale.badge}`}
                      >
                        {info.className}
                      </span>
                    )}
                    {info?.nuserRaw && (
                      <span
                        className={`font-mono-num ml-auto shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 font-semibold ${fontScale.badge} ${getHotnessColor(
                          info.nuser,
                          info.nuserRaw,
                        )}`}
                      >
                        {info.nuserRaw}
                      </span>
                    )}
                  </div>
                  <p
                    className={`mt-0.5 min-w-0 truncate text-[var(--text-secondary)] ${fontScale.subtitle}`}
                  >
                    {info?.title || '自訂最愛看板'}
                  </p>
                </button>
              </div>
            );
          };

          const renderFavoriteFolderNode = (
            folder: FavoriteFolderItem,
            pathKey: string,
            stableFolderKey: string,
            precedingTopBoards?: number,
          ): React.ReactNode => {
            const isExpanded = Boolean(expandedFolders[stableFolderKey]);
            const boardCount = countFavoriteFolderBoards(folder);
            const folderUnread = !isExpanded && folderHasUnreadBoard(folder, isBoardUnread);
            const childTitleOrdinals = new Map<string, number>();
            let folderShiftY = 0;
            const isTopLevelFolder = precedingTopBoards !== undefined;
            if (isTopLevelFolder && dragState !== null) {
              if (
                dragState.fromIndex < dragState.toIndex &&
                precedingTopBoards > dragState.fromIndex &&
                precedingTopBoards <= dragState.toIndex
              ) {
                folderShiftY = -dragState.draggedStride;
              } else if (
                dragState.fromIndex > dragState.toIndex &&
                precedingTopBoards > dragState.toIndex &&
                precedingTopBoards <= dragState.fromIndex
              ) {
                folderShiftY = dragState.draggedStride;
              }
            }
            const folderTransformStyle: React.CSSProperties | undefined =
              isTopLevelFolder && dragState !== null
                ? {
                    transform: `translate3d(0, ${folderShiftY}px, 0)`,
                    transition: 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
                    zIndex: 1,
                    position: 'relative',
                    WebkitTouchCallout: 'none',
                    WebkitUserSelect: 'none',
                    userSelect: 'none',
                  }
                : undefined;
            return (
              <div
                key={`folder-${stableFolderKey}`}
                data-favorite-folder={folder.title}
                style={folderTransformStyle}
                className="space-y-1 motion-reduce:transition-none"
              >
                <button
                  type="button"
                  data-testid={`fav-folder-${pathKey}`}
                  data-folder-title={folder.title}
                  data-folder-key={stableFolderKey}
                  aria-expanded={isExpanded}
                  onClick={() => toggleFolderExpanded(stableFolderKey)}
                  className={`no-touch-callout group flex min-h-[2.5rem] w-full select-none items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-left transition-colors ${
                    isExpanded
                      ? 'bg-[var(--bg-elevated)]/80 text-[var(--text-primary)]'
                      : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400">
                      {isExpanded ? (
                        <FolderOpen className="h-4 w-4 shrink-0" />
                      ) : (
                        <Folder className="h-4 w-4 shrink-0" />
                      )}
                    </span>
                    <span
                      className={`min-w-0 truncate font-semibold text-[var(--text-primary)] ${fontScale.boardName}`}
                    >
                      {folder.title}
                    </span>
                    {folderUnread && (
                      <BoardUnreadIndicator
                        style={settings.pushColorStyle}
                        title="目錄內有未讀新文章"
                        ariaLabel="目錄內有未讀新文章"
                        testId={`folder-unread-${pathKey}`}
                      />
                    )}
                  </div>
                  <div className="ml-1 flex shrink-0 items-center gap-1.5">
                    <span
                      className={`font-mono-num shrink-0 whitespace-nowrap rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 font-medium text-[var(--text-muted)] ${fontScale.badge}`}
                    >
                      {boardCount} 板
                    </span>
                    {isExpanded ? (
                      <ChevronDown className="h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform" />
                    ) : (
                      <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform" />
                    )}
                  </div>
                </button>

                {isExpanded && (
                  <div
                    data-testid={`fav-folder-items-${pathKey}`}
                    className="ml-3 space-y-1 border-l-2 border-[var(--border-subtle)]/70 pl-2.5"
                  >
                    {folder.items.length === 0 ? (
                      <div
                        className={`no-touch-callout select-none rounded-xl px-2.5 py-2 text-[var(--text-muted)] ${fontScale.subtitle}`}
                      >
                        此目錄目前沒有看板
                      </div>
                    ) : (
                      folder.items.map((child, childIdx) => {
                        let childStableKey: string | undefined;
                        if (child.kind === 'folder') {
                          const ord = childTitleOrdinals.get(child.title) ?? 0;
                          childTitleOrdinals.set(child.title, ord + 1);
                          childStableKey = `${stableFolderKey}/${child.title}#${ord}`;
                        }
                        return renderNestedTreeNode(child, `${pathKey}-${childIdx}`, childStableKey);
                      })
                    )}
                  </div>
                )}
              </div>
            );
          };

          let topBoardCursor = 0;
          let topSeparatorCursor = 0;
          const topFolderTitleOrdinals = new Map<string, number>();

          return (
            <div ref={favListRef} className="no-touch-callout relative select-none space-y-0.5">
              {batchReorderMode && (reorderableFavorites.length > 0 || hasFavoriteSeparators) && (
                <div className="px-2.5 pb-1 text-[0.6875rem] text-[var(--text-muted)]">
                  {hasFavoriteFolders
                    ? '拖曳左側把手調整頂層看板順序，或點右側 × 移出最愛（自訂目錄會保留於 PTT 中）'
                    : hasFavoriteSeparators
                      ? '拖曳左側把手調整順序，或點右側 × 移出看板與分隔線'
                      : '拖曳左側把手調整順序，或點右側 × 移出最愛'}
                </div>
              )}
              {dragState && (
                <div
                  aria-hidden="true"
                  data-drag-target-slot={dragState.toIndex}
                  style={{
                    top: 0,
                    transform: `translate3d(0, ${dragState.targetSlotTop}px, 0)`,
                    height: `${dragState.draggedHeight}px`,
                    transition: 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1)',
                  }}
                  className="pointer-events-none absolute inset-x-0 z-0 rounded-xl border border-dashed border-[var(--accent)]/60 bg-[var(--accent-soft)]/50 motion-reduce:transition-none"
                />
              )}
              {favorites.length === 0 && !hasFavoriteStructure ? (
                syncingFavorites && !isPttFavorites ? (
                  <div className="space-y-2 p-2">
                    {Array.from({ length: 6 }).map((_, i) => (
                      <div
                        key={i}
                        className="h-12 animate-pulse rounded-xl bg-[var(--bg-elevated)] motion-reduce:animate-none"
                      />
                    ))}
                  </div>
                ) : (
                  <div className="px-4 py-12 text-center">
                    <Star className="mx-auto mb-2 h-8 w-8 text-[var(--text-muted)] opacity-40" />
                    <p className="text-xs font-medium text-[var(--text-secondary)]">
                      {isSignedIn || isPttFavorites
                        ? 'PTT 我的最愛目前沒有看板'
                        : '尚未加入最愛看板'}
                    </p>
                    <p className="mt-1 text-[0.6875rem] text-[var(--text-muted)]">
                      可至熱門看板、分類目錄或搜尋頁點擊 ★ 加入
                    </p>
                  </div>
                )
              ) : ((hasFavoriteStructure && !batchReorderMode) ||
                  (hasFavoriteSeparators && batchReorderMode)) &&
                favoriteTree ? (
                favoriteTree.map((node, treeIdx) => {
                  if (node.kind === 'folder') {
                    if (batchReorderMode) return null;
                    const ord = topFolderTitleOrdinals.get(node.title) ?? 0;
                    topFolderTitleOrdinals.set(node.title, ord + 1);
                    return renderFavoriteFolderNode(
                      node,
                      String(treeIdx),
                      `${node.title}#${ord}`,
                      topBoardCursor,
                    );
                  }
                  if (node.kind === 'separator') {
                    const ordinal = topSeparatorCursor++;
                    return renderFavoriteSeparatorNode(String(treeIdx), {
                      ordinal,
                      precedingTopBoards: topBoardCursor,
                    });
                  }
                  const idx = topBoardCursor++;
                  return renderTopLevelFavoriteBoardRow(
                    node.board,
                    idx,
                    `top-board-${treeIdx}-${node.board}`,
                  );
                })
              ) : (
                reorderableFavorites.map((name, idx) => renderTopLevelFavoriteBoardRow(name, idx))
              )}
              {batchReorderMode && canManageSeparators && (
                <div className="px-1 pt-2">
                  <button
                    type="button"
                    disabled={separatorBusy}
                    data-testid="fav-batch-add-separator"
                    onClick={() => void addFavoriteSeparator(null, 'after')}
                    className="flex min-h-[2.375rem] w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border-strong)]/65 bg-transparent px-3 py-2 text-xs font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)]/35 hover:text-[var(--accent-strong)] active:scale-[0.99] disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span>新增分隔線</span>
                  </button>
                </div>
              )}
            </div>
          );
        })()}

        {tab === 'hot' && !isBoardSearchMode && (
          <div className="space-y-0.5">
            {hotError && (
              <div className="m-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
                {hotError}
              </div>
            )}
            {loadingHot && hotBoards.length === 0 ? (
              <div className="space-y-2 p-2">
                {Array.from({ length: 10 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-12 animate-pulse rounded-xl bg-[var(--bg-elevated)] motion-reduce:animate-none"
                  />
                ))}
              </div>
            ) : !hotError && visibleHotBoards.length === 0 && hotBoards.length > 0 ? (
              <div
                data-testid="hot-boards-all-blocked"
                className="px-4 py-10 text-center"
              >
                <p className="text-xs font-medium text-[var(--text-secondary)]">
                  所有熱門看板皆已隱藏
                </p>
                <p className="mt-1 text-[0.6875rem] text-[var(--text-muted)]">
                  可至「設定 → 黑名單與關鍵字過濾」管理
                </p>
              </div>
            ) : (
              visibleHotBoards.map((board) => (
                <HotBoardRow
                  key={board.name}
                  board={board}
                  active={isBoardRowActive(board.name)}
                  fav={isFavorite(board.name)}
                  boardRowPadding={boardRowPadding}
                  fontScale={fontScale}
                  onSelectBoard={onSelectBoard}
                  onToggleFavorite={toggleFavorite}
                  onOpenActions={handleOpenDirectoryActions}
                  onLongPressTouchEnd={handleSavedArticleLongPressTouchEnd}
                  isGhostClickSuppressed={isSavedArticleClickSuppressed}
                />
              ))
            )}
          </div>
        )}

        {tab === 'cls' && !isBoardSearchMode && (
          <BoardClassBrowser
            path={clsPath}
            entries={visibleClsEntries}
            loading={clsLoading}
            error={clsError}
            boardRowPadding={boardRowPadding}
            fontScale={fontScale}
            isBoardRowActive={isBoardRowActive}
            isFavorite={isFavorite}
            getHotnessColor={getHotnessColor}
            onEnterClass={handleEnterClass}
            onNavigateBreadcrumb={handleNavigateBreadcrumb}
            onRetry={handleRetryBoardClass}
            onSelectBoard={onSelectBoard}
            onToggleFavorite={toggleFavorite}
            onOpenActions={handleOpenDirectoryActions}
            onLongPressTouchEnd={handleSavedArticleLongPressTouchEnd}
            isGhostClickSuppressed={isSavedArticleClickSuppressed}
          />
        )}

        {tab === 'bookmarks' && (
          <div className="space-y-1 pt-1">
            {bookmarks.length > 0 && (
              <div className="flex min-h-[2rem] items-center justify-between gap-2 px-2 pb-1 text-[0.6875rem] text-[var(--text-muted)]">
                <span className="truncate">
                  {savedArticleSelectActive
                    ? trimmed
                      ? `已選取 ${savedArticleSelectedCount} 篇（顯示 ${filteredBookmarks.length} 篇）`
                      : `已選取 ${savedArticleSelectedCount} / ${filteredBookmarks.length} 篇`
                    : trimmed
                      ? `已收藏 ${filteredBookmarks.length} / ${bookmarks.length} 篇`
                      : `已收藏 ${bookmarks.length} 篇`}
                </span>
                {!savedArticleSelectActive && (
                  <button
                    type="button"
                    data-testid="saved-article-enter-select"
                    onClick={() => handleEnterSavedArticleMultiSelect()}
                    className="min-h-[2rem] shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    選取
                  </button>
                )}
              </div>
            )}
            {filteredBookmarks.length === 0 ? (
              <div className="px-4 py-12 text-center">
                <Bookmark className="mx-auto mb-2 h-8 w-8 text-[var(--text-muted)] opacity-40" />
                <p className="text-xs font-medium text-[var(--text-secondary)]">
                  {bookmarks.length === 0 ? '尚未收藏任何文章' : '找不到符合的收藏文章'}
                </p>
                {bookmarks.length === 0 && (
                  <p className="mt-1 text-[0.6875rem] text-[var(--text-muted)]">
                    閱讀文章時點選書籤圖示，即可離線保留清單隨時重看
                  </p>
                )}
              </div>
            ) : (
              filteredBookmarks.map((bm) => {
                const key = makeArticleKey(bm.board, bm.id);
                return (
                  <BookmarkItemRow
                    key={key}
                    bookmark={bm}
                    boardItemPadding={boardItemPadding}
                    fontScale={fontScale}
                    selectionMode={savedArticleSelectActive}
                    selected={savedArticleMultiSelect.isSelected(key)}
                    onSelectBookmark={onSelectBookmark}
                    onToggleSelect={toggleSavedArticleSelect}
                    onOpenActions={handleOpenBookmarkActions}
                    onLongPressTouchEnd={handleSavedArticleLongPressTouchEnd}
                    isGhostClickSuppressed={isSavedArticleClickSuppressed}
                  />
                );
              })
            )}
          </div>
        )}

        {tab === 'history' && (
          <div className="space-y-1 pt-1">
            {history.length > 0 && (
              <div className="flex min-h-[2rem] items-center justify-between gap-2 px-2 pb-1 text-[0.6875rem] text-[var(--text-muted)]">
                <span className="truncate">
                  {savedArticleSelectActive
                    ? trimmed
                      ? `已選取 ${savedArticleSelectedCount} 篇（顯示 ${filteredHistory.length} 篇）`
                      : `已選取 ${savedArticleSelectedCount} / ${filteredHistory.length} 篇`
                    : trimmed
                      ? `最近閱讀 ${filteredHistory.length} / ${history.length} 篇`
                      : `最近閱讀 ${history.length} 篇`}
                </span>
                {!savedArticleSelectActive &&
                  (confirmClearHistory ? (
                    <div className="minptt-confirm-in flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setConfirmClearHistory(false)}
                        className="min-h-[2rem] rounded-lg bg-[var(--bg-elevated)] px-2 py-1 text-xs font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmClearHistory(false);
                          clearHistory();
                        }}
                        className="min-h-[2rem] rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-bold text-white transition active:scale-95"
                      >
                        確認清除？
                      </button>
                    </div>
                  ) : (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        data-testid="saved-article-enter-select"
                        onClick={() => handleEnterSavedArticleMultiSelect()}
                        className="min-h-[2rem] rounded-lg px-2 py-1 text-xs font-medium text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        選取
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearHistory(true)}
                        className="min-h-[2rem] rounded-lg px-2 py-1 text-xs font-medium text-rose-400 transition active:scale-95 hover:bg-rose-500/10"
                      >
                        清除紀錄
                      </button>
                    </div>
                  ))}
              </div>
            )}
            {filteredHistory.length === 0 ? (
              <div className="px-4 py-12 text-center">
                <Clock className="mx-auto mb-2 h-8 w-8 text-[var(--text-muted)] opacity-40" />
                <p className="text-xs font-medium text-[var(--text-secondary)]">
                  {history.length === 0 ? '尚無瀏覽紀錄' : '找不到符合的瀏覽紀錄'}
                </p>
                {history.length === 0 && (
                  <p className="mt-1 text-[0.6875rem] text-[var(--text-muted)]">
                    閱讀過的文章會自動保留最近 100 篇，方便隨時回頭查看
                  </p>
                )}
              </div>
            ) : (
              filteredHistory.map((item) => {
                const key = makeArticleKey(item.board, item.id);
                return (
                  <HistoryItemRow
                    key={key}
                    item={item}
                    boardItemPadding={boardItemPadding}
                    fontScale={fontScale}
                    selectionMode={savedArticleSelectActive}
                    selected={savedArticleMultiSelect.isSelected(key)}
                    onSelectBookmark={onSelectBookmark}
                    onToggleSelect={toggleSavedArticleSelect}
                    onOpenActions={handleOpenHistoryActions}
                    onLongPressTouchEnd={handleSavedArticleLongPressTouchEnd}
                    isGhostClickSuppressed={isSavedArticleClickSuppressed}
                  />
                );
              })
            )}
          </div>
        )}
          </div>
        </div>
      </div>

      {/* Docked Multi-Select Batch Action Bar for Bookmarks / History */}
      {isSavedArticleTab && savedArticleSelectActive && (
        <MultiSelectActionBar
          testId="saved-article-multiselect-bar"
          selectAllTestId="saved-article-select-all"
          deleteTestId="saved-article-batch-delete"
          confirmCancelTestId="saved-article-batch-delete-cancel"
          confirmSubmitTestId="saved-article-batch-delete-confirm"
          hasBottomNav={hasBottomNav}
          selectedCount={savedArticleSelectedCount}
          countLabel={`已選 ${savedArticleSelectedCount} 篇`}
          allSelected={allVisibleSavedSelected}
          selectAllDisabled={visibleSavedArticleKeys.length === 0}
          deleteLabel={
            savedArticleSelectedCount > 0 ? `移除 (${savedArticleSelectedCount})` : '移除'
          }
          confirming={confirmBatchDelete}
          confirmMessage={`確定移除 ${savedArticleSelectedCount} 篇${tab === 'bookmarks' ? '收藏' : '紀錄'}？`}
          confirmSubmitLabel="確認移除"
          confirmAriaLabel={tab === 'bookmarks' ? '確認移除收藏文章' : '確認移除瀏覽紀錄'}
          onToggleSelectAll={() =>
            savedArticleMultiSelect.toggleSelectAll(visibleSavedArticleKeys)
          }
          onRequestDelete={() => setConfirmBatchDelete(true)}
          onCancelConfirm={() => setConfirmBatchDelete(false)}
          onConfirmDelete={handleConfirmSavedArticleBatchDelete}
        />
      )}

      {/* Long-Press / Right-Click Favorite Board Action Bottom Sheet */}
      {actionSheetBoard && (
        <BoardActionSheet
          actionSheetBoard={actionSheetBoard}
          favorites={favorites}
          reorderableFavorites={reorderableFavorites}
          favoriteTree={favoriteTree}
          hotMap={hotMap}
          boardLatestMeta={boardLatestMeta}
          showBoardUnread={showBoardUnread}
          hasFavoriteSeparators={hasFavoriteSeparators}
          canManageSeparators={canManageSeparators}
          separatorBusy={separatorBusy}
          boardActionSwipe={boardActionSwipe}
          hasBoardUnread={hasBoardUnread}
          markBoardReadUpTo={markBoardReadUpTo}
          moveFavoriteToTop={moveFavoriteToTop}
          setBatchReorderMode={setBatchReorderMode}
          addFavoriteSeparator={addFavoriteSeparator}
          toggleFavorite={toggleFavorite}
          closeActionSheet={closeActionSheet}
          isBlocked={isBlockedBoard(actionSheetBoard)}
          onToggleBlockBoard={handleToggleBlockBoard}
        />
      )}

      {/* Long-Press / Right-Click Directory Board Action Bottom Sheet (#79) */}
      {directoryActionBoard && (
        <BoardActionSheet
          actionSheetBoard={directoryActionBoard}
          favorites={favorites}
          reorderableFavorites={reorderableFavorites}
          favoriteTree={favoriteTree}
          hotMap={hotMap}
          boardLatestMeta={boardLatestMeta}
          showBoardUnread={false}
          hasFavoriteSeparators={false}
          canManageSeparators={false}
          separatorBusy={false}
          boardActionSwipe={directoryActionSwipe}
          hasBoardUnread={hasBoardUnread}
          markBoardReadUpTo={markBoardReadUpTo}
          moveFavoriteToTop={moveFavoriteToTop}
          setBatchReorderMode={setBatchReorderMode}
          addFavoriteSeparator={addFavoriteSeparator}
          toggleFavorite={toggleFavorite}
          closeActionSheet={closeDirectoryActionSheet}
          isFavoriteBoard={false}
          isBlocked={isBlockedBoard(directoryActionBoard)}
          onToggleBlockBoard={handleToggleBlockBoard}
        />
      )}

      {/* Long-Press / Right-Click Saved Article (Bookmark / History) Action Bottom Sheet */}
      {resolvedSavedArticleAction && (
        <SavedArticleActionSheet
          kind={resolvedSavedArticleAction.kind}
          board={resolvedSavedArticleAction.board}
          title={resolvedSavedArticleAction.title}
          author={resolvedSavedArticleAction.author}
          metaRight={resolvedSavedArticleAction.metaRight}
          swipe={savedArticleActionSwipe}
          onOpenBoard={() => onSelectBoard(resolvedSavedArticleAction.board)}
          onEnterMultiSelect={() =>
            handleEnterSavedArticleMultiSelect(resolvedSavedArticleAction.key)
          }
          onRemove={() => {
            if (resolvedSavedArticleAction.kind === 'bookmarks') {
              removeBookmarks([resolvedSavedArticleAction.key]);
            } else {
              removeHistoryItems([resolvedSavedArticleAction.key]);
            }
          }}
          onClose={closeSavedArticleSheet}
        />
      )}

      {/* Long-Press / Right-Click Favorite Separator Action Bottom Sheet */}
      {actionSheetSeparator !== null && canManageSeparators && (
        <FavoriteSeparatorActionSheet
          actionSheetSeparator={actionSheetSeparator}
          separatorBusy={separatorBusy}
          separatorActionSwipe={separatorActionSwipe}
          removeFavoriteSeparator={removeFavoriteSeparator}
          closeSeparatorSheet={closeSeparatorSheet}
        />
      )}
    </div>
  );
});

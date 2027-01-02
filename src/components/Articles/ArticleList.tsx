import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  CornerDownRight,
  EyeOff,
  Flame,
  Loader2,
  MoreHorizontal,
  PenSquare,
  Pin,
  RefreshCw,
  Search,
  ShieldAlert,
  Star,
  X,
} from 'lucide-react';
import type {
  ArticleSummary,
  BoardInfo,
  HotArticleItem,
  HotArticlesMode,
  HotTimeWindow,
} from '../../../shared/types';
import { HOT_ARTICLES_BOARD } from '../../../shared/types';
import {
  articleIdToAid,
  isValidArticleId,
  parseArticleJumpTarget,
  parseArticleTimestamp,
} from '../../../shared/aid';
import { formatRelativeAge } from '../../../shared/hotRank';
import { getThumbCacheKey, hydrateHotThumbnails } from '../../lib/hotThumbnailHydrator';
import { BACK_LAYER, useBackHandler } from '../../lib/backButton';
import { readKeyboardOpenState, useKeyboardOpen } from '../../lib/keyboardInset';
import {
  clearCssAnimation,
  EASE_OUT_EXPO,
  getScrollBehavior,
  prefersReducedMotion,
  replayCssAnimation,
  triggerIconPop,
} from '../../lib/motion';
import { scheduleScrollRestore } from '../../lib/scrollRestore';
import { getBoardCategorySeed } from '../../data/pttBoardCategorySeeds';
import {
  formatArticleNewPushBadge,
  makeArticleKey,
  normalizeArticleKey,
} from '../../store/appStorePersistence';
import { getTrackedThreadKey, resolveTrackedOwnerKey } from '../../lib/trackedThreads';
import { useTrackedUnreadCounts } from '../../lib/trackedThreadsStore';
import { useBbsSessionSelector } from '../../hooks/useBbsSession';
import {
  DEFAULT_BOARD_PUSH_THRESHOLD,
  MAX_BOARD_PUSH_THRESHOLD,
  MIN_BOARD_PUSH_THRESHOLD,
  useAppFavorites,
  useAppModeration,
  useAppReadingState,
  useAppReadPushScores,
  useAppSettings,
  useAppStoreActions,
  type HotFeedLayout,
} from '../../store/useAppStore';
import { ToastHost, useScopedToast } from '../UI/ToastHost';
import { SearchHistoryStrip, type SearchHistoryChipItem } from '../UI/SearchHistoryStrip';
import {
  clearBoardSearchHistory,
  clearGlobalSearchHistory,
  getBoardHistoryEntries,
  getDeduplicatedGlobalHistory,
  isIncompleteSearchPrefix,
  recordBoardArticleSearch,
  removeBoardSearchEntry,
  removeGlobalSearchEntry,
  useSearchHistory,
} from '../../lib/searchHistory';
import { clearWindowSelection, useGhostClickGuard } from '../../hooks/useGhostClickGuard';
import {
  usePullToRefresh,
  usePullUpToRefresh,
  useSwipeBack,
  type SwipeBackHost,
} from '../../hooks/useMobileGestures';
import { useHorizontalSwipe, useTabSlideAnimation } from '../../hooks/useHorizontalSwipe';
import { PullToRefreshIndicator } from '../Layout/PullToRefreshIndicator';
import { ErrorBoundary } from '../Layout/ErrorBoundary';
import { LoadingProgressBar, ProgressiveLoadingCard } from '../Layout/LoadingState';
import type { ReportContentTarget } from '../../lib/legalLinks';

const ReportContentModal = React.lazy(() =>
  import('../Moderation/ReportContentModal').then((m) => ({ default: m.ReportContentModal })),
);
import {
  buildCategorySearchQuery,
  captureTopVisibleArticleAnchor,
  categoriesMatch,
  createFilterDockScrollState,
  FILTER_DOCK_EDGE_PIN_PX,
  FILTER_DOCK_MIN_OVERFLOW_PX,
  findArticleRowByKey,
  getArticleThreadKey,
  getHorizontalFadeClass,
  getSameThreadRole,
  HOT_GROUP_INITIAL_LIMIT,
  isThreadSearchQuery,
  LIST_SKELETON_ROWS,
  LONG_PRESS_DELAY_MS,
  hasSingleMatchingRecommendToken,
  LONG_PRESS_MOVE_THRESHOLD_PX,
  MAX_THUMB_CACHE_ENTRIES,
  mergeBoundedRecord,
  normalizeThreadTitleText,
  parseInlineRecommendThreshold,
  parseRecommendThreshold,
  PULL_UP_OVERLAY_HEIGHT_PX,
  resolveDeletableArticleAid,
  stepFilterDockScrollVisibility,
  withRecommendQuery,
  type FilterDockScrollState,
  type HotFeedMeta,
  type HorizontalFadeClass,
  type ReversedArticleAnchor,
} from './articleListUtils';
import { ArticleRow } from './ArticleRow';
import {
  areHotGroupedSectionPropsEqual,
  HotGroupedSection,
  PinnedArticleRow,
} from './HotGroupedSection';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { openExternalUrl } from '../../native/pttNative';
import { ArticleActionSheet, BoardMoreSheet, BoardSearchSheet, PushThresholdSheet } from './ArticleListSheets';

export {
  areHotGroupedSectionPropsEqual,
  LONG_PRESS_DELAY_MS,
  LONG_PRESS_MOVE_THRESHOLD_PX,
  resolveDeletableArticleAid,
};
export type { HotFeedMeta };

interface ArticleListProps {
  board: string;
  boardTitle?: string;
  articles: ArticleSummary[];
  pinnedArticles: ArticleSummary[];
  selectedArticleKey: string | null;
  /** Currently open reader article belonging to this list scope (including while hidden on mobile). */
  activeReaderArticleKey?: string | null;
  /** True in 2-pane desktop/tablet layouts; suppresses the single-pane last-visited marker beside an empty reader. */
  isTwoPane?: boolean;
  /** True when the app shell renders the mobile bottom navigation bar below this pane (false on side-rail shells). */
  hasBottomNav?: boolean;
  loading: boolean;
  loadingMore: boolean;
  loadMoreError?: string | null;
  error: string | null;
  requiresOver18: boolean;
  activeQuery: string;
  hasMore: boolean;
  showBackButton?: boolean;
  isHotFeed?: boolean;
  hotMode?: HotArticlesMode;
  hotMeta?: HotFeedMeta | null;
  hotBoards?: BoardInfo[];
  hasPendingHotUpdate?: boolean;
  isVisible?: boolean;
  /** True while revealed underneath a sliding ArticleReader during interactive swipe-back. */
  isPeeking?: boolean;
  canSwipeBackToBoards?: boolean;
  /** Optional parent-owned swipe-back host so the whole board pane slides over BoardsPanel. */
  swipeBackHost?: SwipeBackHost;
  scrollToTopSignal?: number;
  onHotModeChange?: (mode: HotArticlesMode) => void;
  onApplyPendingHotUpdate?: () => void;
  onScrollTopChange?: (scrollTop: number) => void;
  onOpenBoard?: (board: string) => void;
  onOpenBoardsDrawer?: () => void;
  onSelectArticle: (article: ArticleSummary) => void;
  onRefresh: () => void;
  onLoadMore: () => void | Promise<unknown>;
  onSearch: (q: string, targetBoard?: string) => void;
  onConfirmOver18: () => void;
  onComposePost?: (board: string) => void;
  onEditArticle?: (article: ArticleSummary) => void;
  onJumpToArticle?: (board: string, articleId: string) => void;
  onArticleDeleted?: (board: string, articleId: string) => void;
  onNotify?: (kind: 'ok' | 'err', message: string) => void;
}

export const ArticleList = React.memo(function ArticleList({
  board,
  boardTitle,
  articles,
  pinnedArticles,
  selectedArticleKey,
  activeReaderArticleKey = null,
  isTwoPane = false,
  hasBottomNav = true,
  loading,
  loadingMore,
  loadMoreError = null,
  error,
  requiresOver18,
  activeQuery,
  hasMore,
  showBackButton,
  isHotFeed = false,
  hotMode = 'favorites',
  hotMeta = null,
  hotBoards = [],
  hasPendingHotUpdate = false,
  isVisible = true,
  isPeeking = false,
  canSwipeBackToBoards,
  swipeBackHost,
  scrollToTopSignal = 0,
  onHotModeChange,
  onApplyPendingHotUpdate,
  onScrollTopChange,
  onOpenBoard,
  onOpenBoardsDrawer,
  onSelectArticle,
  onRefresh,
  onLoadMore,
  onSearch,
  onConfirmOver18,
  onComposePost,
  onEditArticle,
  onJumpToArticle,
  onArticleDeleted,
  onNotify,
}: ArticleListProps) {
  const { favorites, isFavorite } = useAppFavorites();
  const { isBookmarked, isRead } = useAppReadingState();
  const readPushScores = useAppReadPushScores();
  const { blockedAuthors, blockedKeywords, blockedBoards, hiddenArticleKeys, isBlockedAuthor, isBlockedBoard } =
    useAppModeration();
  const settings = useAppSettings();
  const showNewPushIndicator = settings.showArticleNewPushIndicator !== false;
  const trackedOwnerKey = useBbsSessionSelector(resolveTrackedOwnerKey);
  const trackedUnreadCounts = useTrackedUnreadCounts(showNewPushIndicator ? trackedOwnerKey : null);
  const getNewPushBadge = useCallback(
    (art: ArticleSummary, read: boolean, selected: boolean): string | undefined => {
      if (!showNewPushIndicator || !read || selected || art.isDeleted) return undefined;
      const key = makeArticleKey(art.board, art.id);
      const seenPushScore = Object.hasOwn(readPushScores, key) ? readPushScores[key] : undefined;
      const trackedKey = getTrackedThreadKey(art.board, art.id);
      const trackedUnreadCount = Object.hasOwn(trackedUnreadCounts, trackedKey)
        ? trackedUnreadCounts[trackedKey]
        : undefined;
      return formatArticleNewPushBadge({
        read,
        isDeleted: art.isDeleted,
        selected,
        currentPushScore: art.pushScore,
        seenPushScore,
        trackedUnreadCount,
      });
    },
    [showNewPushIndicator, readPushScores, trackedUnreadCounts],
  );
  const {
    toggleFavorite,
    toggleBookmark,
    markBoardReadUpTo,
    restoreBoardReadSnapshot,
    addBlockedAuthor,
    removeBlockedAuthor,
    addBlockedBoard,
    removeBlockedBoard,
    hideArticle,
    updateSettings,
  } = useAppStoreActions();
  const boardLower = board.trim().toLowerCase();
  const thresholdMap = settings.boardPushThresholds;
  const pushThreshold = isHotFeed
    ? DEFAULT_BOARD_PUSH_THRESHOLD
    : thresholdMap &&
        boardLower !== '__proto__' &&
        boardLower !== 'constructor' &&
        boardLower !== 'prototype' &&
        Object.hasOwn(thresholdMap, boardLower) &&
        typeof thresholdMap[boardLower] === 'number'
      ? thresholdMap[boardLower]
      : DEFAULT_BOARD_PUSH_THRESHOLD;
  const [isCompactViewport, setIsCompactViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? !window.matchMedia('(min-width: 768px)').matches
      : true,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(min-width: 768px)');
    const sync = () => setIsCompactViewport(!mql.matches);
    sync();
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', sync);
      return () => mql.removeEventListener('change', sync);
    }
    mql.addListener?.(sync);
    return () => mql.removeListener?.(sync);
  }, []);
  const isMobileBoardSearch = isCompactViewport && !isHotFeed;
  const isMobileBoardSearchRef = useRef(isMobileBoardSearch);
  isMobileBoardSearchRef.current = isMobileBoardSearch;
  const isKeyboardTrackingEnabled = isVisible && isMobileBoardSearch;
  const isKeyboardOpen = useKeyboardOpen(isKeyboardTrackingEnabled);
  const [keyboardClosingHold, setKeyboardClosingHold] = useState(false);
  const wasKeyboardOpenRef = useRef(isKeyboardOpen);
  useEffect(() => {
    const prev = wasKeyboardOpenRef.current;
    wasKeyboardOpenRef.current = isKeyboardOpen;
    if (isKeyboardOpen || !isKeyboardTrackingEnabled) {
      setKeyboardClosingHold(false);
      return;
    }
    if (prev) {
      // On iOS `keyboardWillHide` flips `data-keyboard-open` to false when the slide-down starts
      // (~250ms before the keyboard clears the bottom); hold the dock briefly so it glides in
      // once at the resting bottom instead of flashing mid-air above the dismissing keyboard.
      setKeyboardClosingHold(true);
      const timer = window.setTimeout(() => setKeyboardClosingHold(false), 220);
      return () => window.clearTimeout(timer);
    }
  }, [isKeyboardOpen, isKeyboardTrackingEnabled]);

  const exactRecommendThreshold = isHotFeed ? null : parseRecommendThreshold(activeQuery);
  const inlineRecommendThreshold = isHotFeed ? null : parseInlineRecommendThreshold(activeQuery);
  const initialSelectedCategory =
    inlineRecommendThreshold === 100
      ? '__boom__'
      : inlineRecommendThreshold !== null && inlineRecommendThreshold === pushThreshold
        ? '__hot30__'
        : '__all__';
  const [searchOpen, setSearchOpen] = useState(
    !isMobileBoardSearch &&
      Boolean(activeQuery) &&
      (exactRecommendThreshold === null ||
        (exactRecommendThreshold !== 100 && exactRecommendThreshold !== pushThreshold)),
  );
  const [searchInput, setSearchInput] = useState(activeQuery);
  const searchOpenRef = useRef(searchOpen);
  searchOpenRef.current = searchOpen;
  const searchInputValueRef = useRef(searchInput);
  searchInputValueRef.current = searchInput;
  const prevCompactViewportRef = useRef(isCompactViewport);
  useLayoutEffect(() => {
    const wasCompact = prevCompactViewportRef.current;
    prevCompactViewportRef.current = isCompactViewport;
    if (wasCompact === isCompactViewport || isHotFeed) return;
    if (isCompactViewport) {
      // Crossing >= 768px -> < 768px must never auto-open the modal BoardSearchSheet over results.
      searchInputRef.current?.blur();
      setSearchOpen(false);
    } else if (searchOpenRef.current && !searchInputValueRef.current.trim()) {
      // Crossing < 768px -> >= 768px with an empty sheet draft (e.g. opened over a chip filter)
      // closes instead of leaving an empty inline search bar open.
      setSearchOpen(false);
    }
  }, [isCompactViewport, isHotFeed]);
  const [localHotFilter, setLocalHotFilter] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>(initialSelectedCategory);
  const [hotTimeWindow, setHotTimeWindow] = useState<HotTimeWindow>('24h');
  const [expandedHotGroups, setExpandedHotGroups] = useState<Record<string, boolean>>({});
  const [showPinned, setShowPinned] = useState(false);
  const [hotThumbs, setHotThumbs] = useState<Record<string, string>>({});
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, true>>({});
  const [actionSheetArticle, setActionSheetArticle] = useState<ArticleSummary | null>(null);
  const [pushThresholdSheetOpen, setPushThresholdSheetOpen] = useState(false);
  const [boardMoreOpen, setBoardMoreOpen] = useState(false);
  const closeBoardMore = useCallback(() => setBoardMoreOpen(false), []);
  const boardMoreSwipe = useSheetSwipeDismiss({
    enabled: isVisible && !isHotFeed && boardMoreOpen,
    onClose: closeBoardMore,
  });
  useBackHandler(isVisible && !isHotFeed && boardMoreOpen, closeBoardMore);
  useEffect(() => {
    if (!isVisible || isHotFeed) setBoardMoreOpen(false);
  }, [isVisible, isHotFeed]);
  useEffect(() => {
    setBoardMoreOpen(false);
  }, [boardLower]);
  const [reportTarget, setReportTarget] = useState<ReportContentTarget | null>(null);
  useEffect(() => {
    if (
      !isVisible ||
      isHotFeed ||
      !boardMoreOpen ||
      actionSheetArticle !== null ||
      reportTarget !== null ||
      pushThresholdSheetOpen
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      const dialogs = document.querySelectorAll('[role="dialog"]');
      const topDialog = dialogs[dialogs.length - 1];
      if (
        topDialog &&
        !topDialog.matches('[data-testid="board-more-sheet"]') &&
        !topDialog.querySelector('[data-testid="board-more-sheet"]')
      ) {
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      setBoardMoreOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isVisible, isHotFeed, boardMoreOpen, actionSheetArticle, reportTarget, pushThresholdSheetOpen]);
  const [filterDockScrollHidden, setFilterDockScrollHidden] = useState(false);
  const filterDockScrollRef = useRef<FilterDockScrollState>(createFilterDockScrollState(false));
  const lastRestingReversedScrollRef = useRef<{
    scrollKey: string;
    selectedCategory: string;
    scrollTop: number;
    wasAtBottom: boolean;
  } | null>(null);
  const pendingReversedKeyboardRestoreRef = useRef(false);
  const recordRestingReversedScroll = useCallback(
    (
      el: HTMLDivElement,
      key: string,
      category: string,
      options?: { forceAtBottom?: boolean },
    ) => {
      if (options?.forceAtBottom) {
        lastRestingReversedScrollRef.current = {
          scrollKey: key,
          selectedCategory: category,
          scrollTop: Number.MAX_SAFE_INTEGER,
          wasAtBottom: true,
        };
        return;
      }
      if (readKeyboardOpenState() || el.clientHeight <= 0) return;
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      lastRestingReversedScrollRef.current = {
        scrollKey: key,
        selectedCategory: category,
        scrollTop: el.scrollTop,
        wasAtBottom: maxScroll - el.scrollTop <= FILTER_DOCK_EDGE_PIN_PX,
      };
    },
    [],
  );
  const syncFilterDockScrollAnchor = useCallback((scrollTop: number | null) => {
    filterDockScrollRef.current = {
      ...filterDockScrollRef.current,
      lastScrollTop: scrollTop,
      accum: 0,
    };
  }, []);
  const categoryStripRef = useRef<HTMLDivElement | null>(null);
  const categoryStripFadeRef = useRef<HorizontalFadeClass>('');
  const dockSawLoadingBoardRef = useRef<string | null>(null);
  const { scope: toastScope, show: showScopedToast, dismiss: dismissScopedToast } = useScopedToast();
  const [ptrRefreshing, setPtrRefreshing] = useState(false);
  const [pullUpRefreshing, setPullUpRefreshing] = useState(false);
  const [reversedManualFallback, setReversedManualFallback] = useState(false);
  const chipRecommendQueryRef = useRef<string | null>(null);
  const chipCategoryQueryRef = useRef<{ category: string; query: string } | null>(null);
  const suppressAutoOpenSearchForQueryRef = useRef<string | null>(null);
  const prevActiveQueryRef = useRef(activeQuery.trim());

  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const rootElRef = useRef<HTMLDivElement | null>(null);
  rootElRef.current = rootEl;
  const fallbackSwipeBackHost = useMemo<SwipeBackHost>(
    () => ({ getSurface: () => rootElRef.current }),
    [],
  );
  const [feedScrollEl, setFeedScrollEl] = useState<HTMLDivElement | null>(null);
  const feedScrollElRef = useRef<HTMLDivElement | null>(null);
  feedScrollElRef.current = feedScrollEl;
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const topLoadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const pinnedBottomSectionRef = useRef<HTMLDivElement | null>(null);
  const prevShowPinnedRef = useRef(false);
  const reversedAnchorRef = useRef<ReversedArticleAnchor | null>(null);
  const reversedAnchorRafRef = useRef<number | null>(null);
  const reversedAnchorDirtyRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollPosMapRef = useRef<Map<string, number>>(new Map());
  const setScrollPos = useCallback((key: string, top: number) => {
    const map = scrollPosMapRef.current;
    map.delete(key);
    map.set(key, top);
    while (map.size > 100) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }, []);
  const actionSheetArticleRef = useRef<ArticleSummary | null>(null);
  actionSheetArticleRef.current = actionSheetArticle;
  const { arm: armGhostClickGuard } = useGhostClickGuard();
  const hasFavorites = favorites.length > 0;
  const effectiveHotMode: HotArticlesMode = hasFavorites ? hotMode : 'all';
  const isReversedBoardList = !isHotFeed && Boolean(settings.reverseArticleList);
  const feedKey = `${board}:${effectiveHotMode}:${activeQuery}`;
  const scrollKey = `${feedKey}:${isReversedBoardList ? 'rev' : 'norm'}`;
  useEffect(() => {
    return () => {
      if (reversedAnchorRafRef.current !== null) {
        cancelAnimationFrame(reversedAnchorRafRef.current);
        reversedAnchorRafRef.current = null;
      }
      reversedAnchorDirtyRef.current = false;
    };
  }, [scrollKey]);
  const scrollKeyRef = useRef(scrollKey);
  scrollKeyRef.current = scrollKey;
  const boardRef = useRef(board);
  boardRef.current = board;
  const normalizedSelectedKey = useMemo(
    () => (selectedArticleKey ? normalizeArticleKey(selectedArticleKey) : null),
    [selectedArticleKey],
  );
  const normalizedReaderKey = useMemo(
    () => (activeReaderArticleKey ? normalizeArticleKey(activeReaderArticleKey) : null),
    [activeReaderArticleKey],
  );
  const visitedSyncKey = normalizedSelectedKey ?? normalizedReaderKey;
  const [lastFocusedThread, setLastFocusedThread] = useState<{
    scopeBoard: string;
    threadKey: string;
  } | null>(null);
  const [lastVisitedArticle, setLastVisitedArticle] = useState<{
    scopeBoard: string;
    articleKey: string;
  } | null>(null);
  useEffect(() => {
    setLastFocusedThread(null);
    setLastVisitedArticle(null);
  }, [boardLower]);
  useEffect(() => {
    if (!visitedSyncKey) return;
    if (!isHotFeed && !visitedSyncKey.startsWith(`${boardLower}:`)) return;
    setLastVisitedArticle((prev) =>
      prev && prev.scopeBoard === boardLower && prev.articleKey === visitedSyncKey
        ? prev
        : { scopeBoard: boardLower, articleKey: visitedSyncKey },
    );
  }, [visitedSyncKey, boardLower, isHotFeed]);
  const loadingMoreRef = useRef(loadingMore);
  loadingMoreRef.current = loadingMore;
  const articlesLengthRef = useRef(articles.length);
  articlesLengthRef.current = articles.length;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const reversedInitialSettledKeyRef = useRef<string | null>(null);
  const reversedAutoLoadTokenRef = useRef<string | null>(null);
  const reversedAutoLoadCooldownUntilRef = useRef(0);
  const reversedLoadMoreSeqRef = useRef(0);
  const reversedLoadMoreSawPendingRef = useRef(false);
  const autoFillCountRef = useRef<{
    scrollKey: string;
    count: number;
    lastAttemptArticleCount: number;
  }>({
    scrollKey: '',
    count: 0,
    lastAttemptArticleCount: -1,
  });
  const pendingPrependScrollHeightRef = useRef<number | null>(null);
  const pendingAutoFillAnchorRef = useRef<{
    scrollKey: string;
    seenLoadingMore: boolean;
  } | null>(null);
  const pendingPullUpAnchorRef = useRef<{
    scrollKey: string;
    seenLoading: boolean;
  } | null>(null);
  const normalScrollStateRef = useRef<{
    scrollKey: string;
    wasVisible: boolean;
  } | null>(null);
  const reversedLayoutSnapshotRef = useRef<{
    scrollKey: string;
    selectedCategory: string;
    count: number;
    firstId: string;
    lastId: string;
    scrollHeight: number;
    wasVisible: boolean;
  } | null>(null);
  const activeQueryRef = useRef(activeQuery);
  activeQueryRef.current = activeQuery;
  const onSelectArticleRef = useRef(onSelectArticle);
  onSelectArticleRef.current = onSelectArticle;

  const notify = useCallback(
    (kind: 'ok' | 'err', text: string) => {
      if (onNotify) {
        onNotify(kind, text);
        return;
      }
      showScopedToast({ kind, text, durationMs: 3000 });
    },
    [onNotify, showScopedToast],
  );

  const showActionToast = useCallback(
    (text: string, actionLabel: string, onAction: () => void, durationMs = 5000) => {
      showScopedToast({
        kind: 'ok',
        text,
        actionLabel,
        onAction,
        actionTestId: 'article-list-toast-action',
        durationMs,
      });
    },
    [showScopedToast],
  );

  const handleMarkReadUpTo = useCallback(
    (art: ArticleSummary) => {
      const snapshot = markBoardReadUpTo(art.board, art.id);
      if (!snapshot) return;
      showActionToast('已標記看到這裡', '復原', () => {
        restoreBoardReadSnapshot(snapshot);
        dismissScopedToast();
        notify('ok', '已復原');
      });
    },
    [markBoardReadUpTo, restoreBoardReadSnapshot, showActionToast, dismissScopedToast, notify],
  );

  const handleSelectRow = useCallback((art: ArticleSummary) => {
    pendingPullUpAnchorRef.current = null;
    pendingAutoFillAnchorRef.current = null;
    if (feedScrollElRef.current) {
      setScrollPos(scrollKeyRef.current, feedScrollElRef.current.scrollTop);
    }
    const threadKey = getArticleThreadKey(art);
    const scopeBoard = boardRef.current.trim().toLowerCase();
    const articleKey = makeArticleKey(art.board, art.id);
    setLastFocusedThread((prev) => {
      if (!threadKey) return prev === null ? prev : null;
      if (prev && prev.scopeBoard === scopeBoard && prev.threadKey === threadKey) return prev;
      return { scopeBoard, threadKey };
    });
    setLastVisitedArticle((prev) => {
      if (art.id.startsWith('optimistic-') && !isValidArticleId(art.id)) return prev;
      return prev && prev.scopeBoard === scopeBoard && prev.articleKey === articleKey
        ? prev
        : { scopeBoard, articleKey };
    });
    onSelectArticleRef.current(art);
  }, []);

  const handleOpenActions = useCallback(
    (art: ArticleSummary, source: 'touch' | 'contextmenu') => {
      if (art.isDeleted) return;
      clearWindowSelection();
      if (source === 'touch') {
        armGhostClickGuard(2_000);
      }
      const cur = actionSheetArticleRef.current;
      if (cur && cur.board === art.board && cur.id === art.id) return;
      setActionSheetArticle(art);
    },
    [armGhostClickGuard],
  );

  const handleLongPressTouchEnd = useCallback(() => {
    clearWindowSelection();
    armGhostClickGuard(500);
  }, [armGhostClickGuard]);

  // Defense-in-depth: clear any accidental WKWebView/browser text selection whenever the sheet opens
  useEffect(() => {
    if (actionSheetArticle !== null) {
      clearWindowSelection();
    }
  }, [actionSheetArticle]);

  const closeActionSheet = useCallback(() => {
    setActionSheetArticle(null);
  }, []);

  const handleThumbError = useCallback((thumbKey: string) => {
    setBrokenThumbs((prev) =>
      mergeBoundedRecord(prev, { [thumbKey]: true }, MAX_THUMB_CACHE_ENTRIES),
    );
  }, []);

  const handlePtrRefresh = useCallback(() => {
    normalAutoFillCountRef.current = {
      key: '',
      count: 0,
      lastAttemptArticleCount: -1,
      lastVisibleCount: -1,
    };
    reversedZeroGrowthRef.current = { key: '', count: 0, lastVisibleCount: -1 };
    setReversedZeroGrowthCapped(false);
    setPtrRefreshing(true);
    onRefresh();
  }, [onRefresh]);

  useEffect(() => {
    if (!ptrRefreshing) return;
    if (!loading) {
      const t = setTimeout(() => setPtrRefreshing(false), 120);
      return () => clearTimeout(t);
    }
  }, [ptrRefreshing, loading]);

  const ptr = usePullToRefresh({
    target: feedScrollEl,
    onRefresh: handlePtrRefresh,
    refreshing: ptrRefreshing && loading,
    enabled:
      isVisible &&
      !requiresOver18 &&
      actionSheetArticle === null &&
      reportTarget === null &&
      !pushThresholdSheetOpen &&
      !boardMoreOpen &&
      !(isMobileBoardSearch && searchOpen) &&
      !isReversedBoardList,
  });

  const handleBoardRefresh = useCallback(() => {
    normalAutoFillCountRef.current = {
      key: '',
      count: 0,
      lastAttemptArticleCount: -1,
      lastVisibleCount: -1,
    };
    reversedZeroGrowthRef.current = { key: '', count: 0, lastVisibleCount: -1 };
    setReversedZeroGrowthCapped(false);
    if (isReversedBoardList) {
      pendingPrependScrollHeightRef.current = null;
      reversedAnchorRef.current = null;
      pendingAutoFillAnchorRef.current = null;
      reversedAutoLoadTokenRef.current = null;
      reversedAutoLoadCooldownUntilRef.current = 0;
      setReversedManualFallback(false);
      autoFillCountRef.current = {
        scrollKey: scrollKeyRef.current,
        count: 0,
        lastAttemptArticleCount: -1,
      };
      pendingPullUpAnchorRef.current = {
        scrollKey: scrollKeyRef.current,
        seenLoading: false,
      };
    }
    onRefresh();
  }, [isReversedBoardList, onRefresh]);

  const handlePullUpRefresh = useCallback(() => {
    if (loading) return;
    setPullUpRefreshing(true);
    handleBoardRefresh();
  }, [loading, handleBoardRefresh]);

  useEffect(() => {
    if (!pullUpRefreshing) return;
    if (!loading) {
      const t = setTimeout(() => {
        setPullUpRefreshing(false);
        if (pendingPullUpAnchorRef.current && !pendingPullUpAnchorRef.current.seenLoading) {
          pendingPullUpAnchorRef.current = null;
        }
      }, 120);
      return () => clearTimeout(t);
    }
  }, [pullUpRefreshing, loading]);

  const pullUp = usePullUpToRefresh({
    target: feedScrollEl,
    onRefresh: handlePullUpRefresh,
    refreshing: pullUpRefreshing && loading,
    enabled:
      isVisible &&
      isReversedBoardList &&
      !requiresOver18 &&
      actionSheetArticle === null &&
      reportTarget === null &&
      !pushThresholdSheetOpen &&
      !boardMoreOpen &&
      !(isMobileBoardSearch && searchOpen),
  });

  const isPullUpRefreshing =
    isReversedBoardList && (pullUp.state === 'refreshing' || (pullUpRefreshing && loading));
  const isPullUpReady = isReversedBoardList && !isPullUpRefreshing && pullUp.state === 'ready';
  const isPullUpPulling =
    isReversedBoardList && !isPullUpRefreshing && !isPullUpReady && pullUp.state === 'pulling';
  const pullUpEffectiveState: 'idle' | 'pulling' | 'ready' | 'refreshing' = isPullUpRefreshing
    ? 'refreshing'
    : isPullUpReady
      ? 'ready'
      : isPullUpPulling
        ? 'pulling'
        : 'idle';
  const isPullUpIndicatorVisible =
    isReversedBoardList &&
    (isPullUpRefreshing || isPullUpReady || isPullUpPulling || pullUp.pullDistance > 2);
  const pullUpIndicatorHeight = isPullUpIndicatorVisible
    ? Math.max(pullUp.pullDistance, isPullUpRefreshing ? PULL_UP_OVERLAY_HEIGHT_PX : 0)
    : 0;
  const pullUpOffset = isReversedBoardList
    ? isPullUpRefreshing
      ? PULL_UP_OVERLAY_HEIGHT_PX
      : pullUp.pullDistance > 0
        ? Math.min(PULL_UP_OVERLAY_HEIGHT_PX, Math.round(pullUp.pullDistance * 0.6))
        : 0
    : 0;

  // Tab order: [0] 我的最愛 | [1] 全站
  const hotModeIndex = effectiveHotMode === 'favorites' ? 0 : 1;

  const handleSwipeHotLeft = useCallback(() => {
    if (effectiveHotMode === 'favorites') {
      onHotModeChange?.('all');
    }
  }, [effectiveHotMode, onHotModeChange]);

  const handleSwipeHotRight = useCallback(() => {
    if (effectiveHotMode === 'all' && hasFavorites) {
      onHotModeChange?.('favorites');
    }
  }, [effectiveHotMode, hasFavorites, onHotModeChange]);

  const hotSwipe = useHorizontalSwipe({
    target: feedScrollEl,
    onSwipeLeft: handleSwipeHotLeft,
    onSwipeRight: handleSwipeHotRight,
    canSwipeLeft: effectiveHotMode === 'favorites',
    canSwipeRight: effectiveHotMode === 'all' && hasFavorites,
    enabled:
      isVisible &&
      isHotFeed &&
      Boolean(onHotModeChange) &&
      !requiresOver18 &&
      actionSheetArticle === null &&
      reportTarget === null &&
      !pushThresholdSheetOpen &&
      !boardMoreOpen &&
      !(isMobileBoardSearch && searchOpen),
  });

  const effectiveCanSwipeBackToBoards = canSwipeBackToBoards ?? isCompactViewport;
  const boardBackSwipeEnabled =
    isVisible &&
    !isHotFeed &&
    Boolean(onOpenBoardsDrawer) &&
    effectiveCanSwipeBackToBoards &&
    actionSheetArticle === null &&
    reportTarget === null &&
    !pushThresholdSheetOpen &&
    !boardMoreOpen &&
    !(isMobileBoardSearch && searchOpen);

  const handleBoardBackSwipeRight = useCallback(() => {
    onOpenBoardsDrawer?.();
  }, [onOpenBoardsDrawer]);

  useSwipeBack({
    target: rootEl,
    onBack: handleBoardBackSwipeRight,
    enabled: boardBackSwipeEnabled,
    edgeOnly: false,
    mobileOnly: false,
    host: swipeBackHost ?? fallbackSwipeBackHost,
  });

  const hotTabSlide = useTabSlideAnimation(hotModeIndex, isHotFeed);
  const hotTabSlideElRef = useRef<HTMLDivElement | null>(null);
  const pendingRestoreTopRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = hotTabSlideElRef.current;
    if (!el) return;
    if (!isHotFeed || !hotTabSlide.className) {
      clearCssAnimation(el, 'animate-tab-slide-left');
      clearCssAnimation(el, 'animate-tab-slide-right');
      return;
    }
    if (hotTabSlide.slideKey === 0) return;
    clearCssAnimation(el, 'animate-tab-slide-left');
    clearCssAnimation(el, 'animate-tab-slide-right');
    replayCssAnimation(el, hotTabSlide.className);
  }, [isHotFeed, hotTabSlide.slideKey, hotTabSlide.className]);

  // Android back closes open inline search bar & clears active search query instead of leaving the board.
  // (Mobile board search uses `BoardSearchSheet`, which registers its own back/Escape dismiss handler.)
  useBackHandler(
    isVisible && searchOpen && !isMobileBoardSearch,
    () => {
      setSearchOpen(false);
      if (isHotFeed) {
        setLocalHotFilter('');
      } else {
        const hadChipCat = chipCategoryQueryRef.current !== null;
        chipRecommendQueryRef.current = null;
        chipCategoryQueryRef.current = null;
        suppressAutoOpenSearchForQueryRef.current = null;
        setSearchInput('');
        setSelectedCategory((prev) =>
          hadChipCat || prev === '__boom__' || prev === '__hot30__' ? '__all__' : prev,
        );
        if (activeQuery) onSearch('');
      }
    },
    BACK_LAYER.MODE,
  );

  // Release hidden search input focus and dismiss transient sheets when navigating away from the list
  useEffect(() => {
    if (!isVisible) {
      searchInputRef.current?.blur();
      if (isMobileBoardSearchRef.current) {
        setSearchOpen(false);
      }
      setActionSheetArticle(null);
      setReportTarget(null);
      setPushThresholdSheetOpen(false);
    }
  }, [isVisible]);

  const normalAutoFillKey = `${scrollKey}\0${selectedCategory}\0${activeQuery}`;
  const normalAutoFillKeyRef = useRef(normalAutoFillKey);
  normalAutoFillKeyRef.current = normalAutoFillKey;
  const visibleArticlesLengthRef = useRef(0);
  const normalAutoFillCountRef = useRef<{
    key: string;
    count: number;
    lastAttemptArticleCount: number;
    lastVisibleCount: number;
  }>({ key: '', count: 0, lastAttemptArticleCount: -1, lastVisibleCount: -1 });
  const reversedZeroGrowthRef = useRef<{
    key: string;
    count: number;
    lastVisibleCount: number;
  }>({ key: '', count: 0, lastVisibleCount: -1 });
  const [reversedZeroGrowthCapped, setReversedZeroGrowthCapped] = useState(false);

  useEffect(() => {
    reversedZeroGrowthRef.current = { key: normalAutoFillKey, count: 0, lastVisibleCount: -1 };
    setReversedZeroGrowthCapped(false);
    autoFillCountRef.current = {
      scrollKey: scrollKeyRef.current,
      count: 0,
      lastAttemptArticleCount: -1,
    };
  }, [normalAutoFillKey]);

  const handleTriggerLoadMore = useCallback((): void | Promise<unknown> => {
    if (loadingMore) return;
    reversedAutoLoadCooldownUntilRef.current = 0;
    setReversedManualFallback(false);
    normalAutoFillCountRef.current = {
      key: normalAutoFillKeyRef.current,
      count: 0,
      lastAttemptArticleCount: -1,
      lastVisibleCount: -1,
    };
    if (isReversedBoardList && feedScrollElRef.current) {
      if (reversedAnchorRafRef.current !== null) {
        cancelAnimationFrame(reversedAnchorRafRef.current);
        reversedAnchorRafRef.current = null;
      }
      reversedAnchorDirtyRef.current = false;
      pendingPrependScrollHeightRef.current = feedScrollElRef.current.scrollHeight;
      reversedAnchorRef.current = captureTopVisibleArticleAnchor(feedScrollElRef.current);
    }
    return onLoadMore();
  }, [isReversedBoardList, loadingMore, onLoadMore]);

  const requestReversedLoadMore = useCallback(
    (opts?: { countAsAutoFill?: boolean; force?: boolean }): boolean => {
      const token = `${scrollKey}:${articles.length}`;
      if (opts?.force) {
        reversedAutoLoadTokenRef.current = null;
        reversedAutoLoadCooldownUntilRef.current = 0;
        reversedZeroGrowthRef.current = {
          key: normalAutoFillKeyRef.current,
          count: 0,
          lastVisibleCount: -1,
        };
        setReversedZeroGrowthCapped(false);
      }
      if (reversedAutoLoadTokenRef.current === token) return false;
      if (Date.now() < reversedAutoLoadCooldownUntilRef.current) return false;
      let prevZeroGrowthState: { key: string; count: number; lastVisibleCount: number } | null = null;
      if (!opts?.force && !opts?.countAsAutoFill) {
        const curKey = normalAutoFillKeyRef.current;
        const curVisible = visibleArticlesLengthRef.current;
        const prev = reversedZeroGrowthRef.current;
        prevZeroGrowthState = { ...prev };
        if (prev.key !== curKey || prev.lastVisibleCount < 0 || curVisible > prev.lastVisibleCount) {
          reversedZeroGrowthRef.current = { key: curKey, count: 0, lastVisibleCount: curVisible };
        } else if (prev.count >= 2) {
          reversedZeroGrowthRef.current = { key: curKey, count: 3, lastVisibleCount: curVisible };
          setReversedZeroGrowthCapped(true);
          return false;
        } else {
          reversedZeroGrowthRef.current = {
            key: curKey,
            count: prev.count + 1,
            lastVisibleCount: curVisible,
          };
        }
      }
      reversedAutoLoadTokenRef.current = token;
      const prevAutoFillState = opts?.countAsAutoFill
        ? { ...autoFillCountRef.current }
        : null;
      if (opts?.countAsAutoFill) {
        const prevCount =
          autoFillCountRef.current.scrollKey === scrollKey
            ? autoFillCountRef.current.count
            : 0;
        autoFillCountRef.current = {
          scrollKey,
          count: prevCount + 1,
          lastAttemptArticleCount: articles.length,
        };
        pendingAutoFillAnchorRef.current = {
          scrollKey,
          seenLoadingMore: false,
        };
      }
      const triggerSeq = ++reversedLoadMoreSeqRef.current;
      const startArticleCount = articles.length;
      reversedLoadMoreSawPendingRef.current = false;
      const maybePromise = handleTriggerLoadMore();
      if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
        const releaseIfDropped = (checkUnchangedCount: boolean) => {
          if (
            reversedLoadMoreSeqRef.current === triggerSeq &&
            !reversedLoadMoreSawPendingRef.current &&
            !loadingMoreRef.current &&
            reversedAutoLoadTokenRef.current === token &&
            (!checkUnchangedCount || articlesLengthRef.current === startArticleCount) &&
            scrollKeyRef.current === scrollKey
          ) {
            // Parent dropped/aborted onLoadMore without ever flipping loadingMore to true:
            // release the dedupe latch (with a brief scroll throttle), roll back any consumed
            // auto-fill attempt, and expose a 1-tap retry button so the list cannot wedge.
            reversedAutoLoadTokenRef.current = null;
            reversedAutoLoadCooldownUntilRef.current = Date.now() + 300;
            if (
              prevAutoFillState &&
              autoFillCountRef.current.scrollKey === scrollKey &&
              autoFillCountRef.current.lastAttemptArticleCount === startArticleCount
            ) {
              autoFillCountRef.current = prevAutoFillState;
            }
            if (
              prevZeroGrowthState &&
              reversedZeroGrowthRef.current.key === normalAutoFillKeyRef.current
            ) {
              reversedZeroGrowthRef.current = prevZeroGrowthState;
              if (mountedRef.current) setReversedZeroGrowthCapped(false);
            }
            if (
              pendingAutoFillAnchorRef.current?.scrollKey === scrollKey &&
              !pendingAutoFillAnchorRef.current.seenLoadingMore
            ) {
              pendingAutoFillAnchorRef.current = null;
            }
            if (mountedRef.current) {
              setReversedManualFallback(true);
            }
          }
        };
        void Promise.resolve(maybePromise).then(
          () => releaseIfDropped(true),
          () => releaseIfDropped(false),
        );
      }
      return true;
    },
    [scrollKey, articles.length, handleTriggerLoadMore],
  );

  // Smooth scroll to newest end when tapping active mobile nav tab or after publishing a post
  useEffect(() => {
    if (scrollToTopSignal > 0 && feedScrollEl) {
      const targetTop = isReversedBoardList ? feedScrollEl.scrollHeight : 0;
      setScrollPos(scrollKeyRef.current, targetTop);
      onScrollTopChange?.(targetTop);
      if (typeof feedScrollEl.scrollTo === 'function') {
        feedScrollEl.scrollTo({ top: targetTop, behavior: getScrollBehavior() });
      } else {
        feedScrollEl.scrollTop = targetTop;
      }
    }
  }, [scrollToTopSignal, feedScrollEl, isReversedBoardList, onScrollTopChange]);

  const visiblePinnedArticles = useMemo(() => {
    if (pinnedArticles.length === 0) return pinnedArticles;
    const blockedAuthorSet = new Set(blockedAuthors.map((a) => a.toLowerCase()));
    const hiddenArticleKeySet = new Set(hiddenArticleKeys);
    const lowerKeywords = blockedKeywords.map((k) => k.toLowerCase());
    return pinnedArticles.filter((a) => {
      if (hiddenArticleKeySet.has(`${a.board.toLowerCase()}:${a.id}`)) return false;
      if (blockedAuthorSet.has(a.author.toLowerCase())) return false;
      if (lowerKeywords.some((kw) => a.title.toLowerCase().includes(kw))) return false;
      return true;
    });
  }, [pinnedArticles, blockedAuthors, blockedKeywords, hiddenArticleKeys]);

  // Keep local input & push-count chip synced with external/server searches (without
  // popping open the search bar when the user simply tapped a 爆 / N推+ filter chip).
  React.useEffect(() => {
    const trimmed = activeQuery.trim();
    const prevTrimmed = prevActiveQueryRef.current;
    prevActiveQueryRef.current = trimmed;
    if (trimmed !== prevTrimmed) {
      setSearchInput(activeQuery);
      const suppressed = suppressAutoOpenSearchForQueryRef.current === trimmed;
      if (suppressed) {
        suppressAutoOpenSearchForQueryRef.current = null;
      }
      if (trimmed && !suppressed && !isMobileBoardSearchRef.current) {
        setSearchOpen(true);
      }
      if (!isHotFeed && !trimmed) {
        const hadChipCat = chipCategoryQueryRef.current !== null;
        chipRecommendQueryRef.current = null;
        chipCategoryQueryRef.current = null;
        setSelectedCategory((prev) =>
          hadChipCat || prev === '__boom__' || prev === '__hot30__' ? '__all__' : prev,
        );
      } else if (!isHotFeed && trimmed && chipRecommendQueryRef.current !== trimmed) {
        chipRecommendQueryRef.current = null;
        const staleChipCat =
          chipCategoryQueryRef.current && chipCategoryQueryRef.current.query !== trimmed
            ? chipCategoryQueryRef.current.category
            : null;
        if (staleChipCat !== null) {
          chipCategoryQueryRef.current = null;
        }
        const exactRec = parseRecommendThreshold(trimmed);
        const inlineRec = parseInlineRecommendThreshold(trimmed);
        if (inlineRec === 100) {
          setSelectedCategory((prev) =>
            prev === '__all__' ||
            prev === '__boom__' ||
            prev === '__hot30__' ||
            prev === staleChipCat ||
            exactRec === 100
              ? '__boom__'
              : prev,
          );
        } else if (inlineRec !== null && inlineRec === pushThreshold) {
          setSelectedCategory((prev) =>
            prev === '__all__' ||
            prev === '__boom__' ||
            prev === '__hot30__' ||
            prev === staleChipCat ||
            exactRec === pushThreshold
              ? '__hot30__'
              : prev,
          );
        } else {
          setSelectedCategory((prev) => {
            if (prev === staleChipCat) return '__all__';
            if (prev === '__boom__' && inlineRec !== 100) return '__all__';
            if (prev === '__hot30__' && inlineRec !== pushThreshold) return '__all__';
            return prev;
          });
        }
      }
    } else if (!isHotFeed && trimmed) {
      const inlineRec = parseInlineRecommendThreshold(trimmed);
      setSelectedCategory((prev) => {
        if (inlineRec === 100 && (prev === '__all__' || prev === '__hot30__')) {
          return '__boom__';
        }
        if (
          inlineRec !== null &&
          inlineRec === pushThreshold &&
          (prev === '__all__' || prev === '__boom__')
        ) {
          return '__hot30__';
        }
        if (prev === '__boom__' && inlineRec !== 100) return '__all__';
        if (prev === '__hot30__' && inlineRec !== pushThreshold) return '__all__';
        return prev;
      });
    }
  }, [activeQuery, pushThreshold, isHotFeed]);

  // Reset filters & transient UI state before paint when switching board or hot scope
  useLayoutEffect(() => {
    chipRecommendQueryRef.current = null;
    chipCategoryQueryRef.current = null;
    suppressAutoOpenSearchForQueryRef.current = null;
    const trimmed = activeQueryRef.current.trim();
    const exactRec = board === HOT_ARTICLES_BOARD ? null : parseRecommendThreshold(trimmed);
    const inlineRec = board === HOT_ARTICLES_BOARD ? null : parseInlineRecommendThreshold(trimmed);
    const nextCat =
      inlineRec === 100
        ? '__boom__'
        : inlineRec !== null && inlineRec === pushThreshold
          ? '__hot30__'
          : '__all__';
    setSelectedCategory(nextCat);
    setLocalHotFilter('');
    setExpandedHotGroups({});
    setShowPinned(false);
    setActionSheetArticle(null);
    setReportTarget(null);
    setPushThresholdSheetOpen(false);
    dismissScopedToast();
    const isExactChipQuery =
      exactRec !== null && (exactRec === 100 || exactRec === pushThreshold);
    if (board === HOT_ARTICLES_BOARD || !trimmed || isExactChipQuery || isMobileBoardSearchRef.current) {
      setSearchOpen(false);
      if (!trimmed) setSearchInput('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only reset when board/hotMode changes
  }, [board, hotMode, dismissScopedToast]);

  const favoriteBoardSet = useMemo(
    () => new Set(favorites.map((b) => b.trim().toLowerCase()).filter(Boolean)),
    [favorites],
  );

  const blockedBoardSet = useMemo(
    () =>
      isHotFeed && blockedBoards.length > 0
        ? new Set(blockedBoards.map((b) => b.toLowerCase()))
        : null,
    [isHotFeed, blockedBoards],
  );

  const visibleSkippedOver18Boards = useMemo(() => {
    if (!isHotFeed || !hotMeta || hotMeta.skippedOver18Boards.length === 0) return [];
    const unblocked = blockedBoardSet
      ? hotMeta.skippedOver18Boards.filter((b) => !blockedBoardSet.has(b.toLowerCase()))
      : hotMeta.skippedOver18Boards;
    if (effectiveHotMode === 'favorites') {
      return unblocked.filter((b) => favoriteBoardSet.has(b.toLowerCase()));
    }
    return unblocked;
  }, [isHotFeed, hotMeta, blockedBoardSet, effectiveHotMode, favoriteBoardSet]);

  const boardTitleLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of hotBoards) {
      if (b.name && b.title) {
        map.set(b.name.toLowerCase(), b.title);
      }
    }
    return map;
  }, [hotBoards]);

  const boardNuserLookup = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of hotBoards) {
      const key = b.name?.trim().toLowerCase();
      if (!key || typeof b.nuser !== 'number' || !Number.isFinite(b.nuser)) continue;
      const prev = map.get(key);
      if (prev === undefined || b.nuser > prev) {
        map.set(key, b.nuser);
      }
    }
    return map;
  }, [hotBoards]);

  const trimmedActiveQuery = activeQuery.trim();
  const isStaleBoardDuringLoad =
    !isHotFeed &&
    loading &&
    articles.length > 0 &&
    Boolean(articles[0]?.board) &&
    articles[0].board.toLowerCase() !== boardLower;

  // Static curated category list for major high-traffic boards (4–6 tags; empty hides the filter).
  const displayedCategories = useMemo(
    () => (isHotFeed || isStaleBoardDuringLoad ? [] : getBoardCategorySeed(board)),
    [isHotFeed, isStaleBoardDuringLoad, board],
  );

  // Filter hot articles by selected time window (6h / 24h / 72h) instantaneously with 0 extra fetches
  const timeFilteredArticles = useMemo(() => {
    if (!isHotFeed) return articles;
    const maxHours = hotTimeWindow === '6h' ? 6 : hotTimeWindow === '24h' ? 24 : 72;
    return articles.filter((a) => {
      const age = (a as HotArticleItem).ageHours;
      return typeof age === 'number' ? age <= maxHours : true;
    });
  }, [articles, isHotFeed, hotTimeWindow]);

  const hasWiderFavoriteArticles = useMemo(() => {
    if (!isHotFeed || hotTimeWindow === '72h') return false;
    const hasCurrentFav = timeFilteredArticles.some((a) =>
      favoriteBoardSet.has(a.board.toLowerCase()),
    );
    if (hasCurrentFav) return false;
    return articles.some((a) => favoriteBoardSet.has(a.board.toLowerCase()));
  }, [isHotFeed, hotTimeWindow, timeFilteredArticles, favoriteBoardSet, articles]);

  const applyChipRecommendQuery = useCallback(
    (threshold: number) => {
      const rawTrimmed = activeQueryRef.current.trim();
      const isActiveChipCat =
        chipCategoryQueryRef.current !== null && chipCategoryQueryRef.current.query === rawTrimmed;
      if (isActiveChipCat) {
        chipCategoryQueryRef.current = null;
      }
      const baseQuery = isActiveChipCat ? '' : rawTrimmed;
      if (hasSingleMatchingRecommendToken(baseQuery, threshold)) {
        chipRecommendQueryRef.current = baseQuery;
        return;
      }
      const nextQuery = withRecommendQuery(baseQuery, threshold);
      if (nextQuery === null) return;
      chipRecommendQueryRef.current = nextQuery;
      if (nextQuery !== rawTrimmed) {
        suppressAutoOpenSearchForQueryRef.current = nextQuery;
        onSearch(nextQuery);
      }
    },
    [onSearch],
  );

  const clearChipRecommendQuery = useCallback(
    (includeMatchingToken: boolean) => {
      const trimmed = activeQueryRef.current.trim();
      if (chipCategoryQueryRef.current !== null && chipCategoryQueryRef.current.query === trimmed) {
        chipCategoryQueryRef.current = null;
        if (trimmed) {
          suppressAutoOpenSearchForQueryRef.current = '';
          onSearch('');
        }
        return;
      }
      const isTracked =
        chipRecommendQueryRef.current !== null && chipRecommendQueryRef.current === trimmed;
      const rec = parseInlineRecommendThreshold(trimmed);
      const isMatchingChipToken = rec !== null && (rec === 100 || rec === pushThreshold);
      if (!isTracked && !(includeMatchingToken && isMatchingChipToken)) return;
      chipRecommendQueryRef.current = null;
      const stripped = withRecommendQuery(trimmed, null);
      if (stripped !== null && stripped !== trimmed) {
        suppressAutoOpenSearchForQueryRef.current = stripped;
        onSearch(stripped);
      }
    },
    [pushThreshold, onSearch],
  );

  const handleSelectCategoryChip = useCallback(
    (cat: string) => {
      if (categoriesMatch(cat, selectedCategory)) {
        setSelectedCategory('__all__');
        clearChipRecommendQuery(false);
        return;
      }
      const trimmed = activeQueryRef.current.trim();
      const isActiveChipCat =
        chipCategoryQueryRef.current !== null && chipCategoryQueryRef.current.query === trimmed;
      const exactRec = parseRecommendThreshold(trimmed);
      const isExactChipRec =
        (chipRecommendQueryRef.current !== null &&
          chipRecommendQueryRef.current === trimmed &&
          exactRec !== null) ||
        exactRec === 100 ||
        exactRec === pushThreshold;
      const canFilterLocally =
        !isActiveChipCat &&
        !isExactChipRec &&
        articles.some((a) => !a.isDeleted && categoriesMatch(a.category, cat));

      if (canFilterLocally) {
        chipCategoryQueryRef.current = null;
        setSelectedCategory(cat);
        clearChipRecommendQuery(false);
        return;
      }

      if (!trimmed || isActiveChipCat || isExactChipRec) {
        const nextQuery = buildCategorySearchQuery(cat, articles);
        chipRecommendQueryRef.current = null;
        chipCategoryQueryRef.current = { category: cat, query: nextQuery };
        setSelectedCategory(cat);
        if (nextQuery && nextQuery !== trimmed) {
          suppressAutoOpenSearchForQueryRef.current = nextQuery;
          onSearch(nextQuery);
        }
        return;
      }

      // Inside a user-entered keyword or thread: search, keep filtering locally without overwriting it.
      setSelectedCategory(cat);
      clearChipRecommendQuery(false);
    },
    [selectedCategory, pushThreshold, articles, clearChipRecommendQuery, onSearch],
  );

  const handleSelectAllCategory = useCallback(() => {
    setSelectedCategory('__all__');
    clearChipRecommendQuery(true);
  }, [clearChipRecommendQuery]);

  const handleToggleRecommendChip = useCallback(
    (kind: '__boom__' | '__hot30__', threshold: number) => {
      if (selectedCategory === kind) {
        setSelectedCategory('__all__');
        clearChipRecommendQuery(true);
      } else {
        setSelectedCategory(kind);
        applyChipRecommendQuery(threshold);
      }
    },
    [selectedCategory, clearChipRecommendQuery, applyChipRecommendQuery],
  );

  const handleSavePushThreshold = useCallback(
    (nextThreshold: number, activateFilter = true) => {
      if (
        isHotFeed ||
        !boardLower ||
        boardLower === '__proto__' ||
        boardLower === 'constructor' ||
        boardLower === 'prototype'
      ) {
        setPushThresholdSheetOpen(false);
        return;
      }
      const clamped = Math.max(
        MIN_BOARD_PUSH_THRESHOLD,
        Math.min(MAX_BOARD_PUSH_THRESHOLD, Math.round(nextThreshold)),
      );
      const nextMap = { ...(settings.boardPushThresholds ?? {}) };
      if (clamped === DEFAULT_BOARD_PUSH_THRESHOLD) {
        delete nextMap[boardLower];
      } else {
        nextMap[boardLower] = clamped;
      }
      updateSettings({ boardPushThresholds: nextMap });
      if (activateFilter) {
        setSelectedCategory('__hot30__');
        applyChipRecommendQuery(clamped);
      } else if (selectedCategory === '__hot30__') {
        applyChipRecommendQuery(clamped);
      }
      setPushThresholdSheetOpen(false);
    },
    [
      isHotFeed,
      boardLower,
      settings.boardPushThresholds,
      updateSettings,
      selectedCategory,
      applyChipRecommendQuery,
    ],
  );

  const { visibleArticles, hiddenCount } = useMemo(() => {
    let hidden = 0;
    const blockedAuthorSet = new Set(blockedAuthors.map((a) => a.toLowerCase()));
    const hiddenArticleKeySet = new Set(hiddenArticleKeys);
    const lowerKeywords = blockedKeywords.map((k) => k.toLowerCase());
    const hotFilterLower = localHotFilter.trim().toLowerCase();
    const source = isHotFeed ? timeFilteredArticles : articles;

    const list = source.filter((a) => {
      if (isHotFeed && effectiveHotMode === 'favorites' && !favoriteBoardSet.has(a.board.toLowerCase())) {
        return false;
      }
      if (blockedBoardSet && blockedBoardSet.has(a.board.toLowerCase())) {
        hidden++;
        return false;
      }
      if (hiddenArticleKeySet.has(`${a.board.toLowerCase()}:${a.id}`)) {
        hidden++;
        return false;
      }
      if (blockedAuthorSet.has(a.author.toLowerCase())) {
        hidden++;
        return false;
      }
      if (lowerKeywords.some((kw) => a.title.toLowerCase().includes(kw))) {
        hidden++;
        return false;
      }
      if (isHotFeed) {
        if (
          hotFilterLower &&
          !a.title.toLowerCase().includes(hotFilterLower) &&
          !a.board.toLowerCase().includes(hotFilterLower) &&
          !a.author.toLowerCase().includes(hotFilterLower)
        ) {
          return false;
        }
        return true;
      }
      if (selectedCategory === '__boom__') {
        return a.pushScore >= 100 || a.pushRaw === '爆';
      }
      if (selectedCategory === '__hot30__') {
        return a.pushScore >= pushThreshold;
      }
      if (selectedCategory !== '__all__') {
        return categoriesMatch(a.category, selectedCategory);
      }
      return true;
    });
    return { visibleArticles: list, hiddenCount: hidden };
  }, [
    articles,
    timeFilteredArticles,
    blockedAuthors,
    blockedKeywords,
    blockedBoardSet,
    hiddenArticleKeys,
    selectedCategory,
    pushThreshold,
    isHotFeed,
    effectiveHotMode,
    favoriteBoardSet,
    localHotFilter,
  ]);

  visibleArticlesLengthRef.current = visibleArticles.length;

  const displayedArticles = useMemo(
    () => (isReversedBoardList ? [...visibleArticles].reverse() : visibleArticles),
    [isReversedBoardList, visibleArticles],
  );

  // Sync last-focused thread when selection changes externally (e.g. #AID jump / 2-pane handoff / mobile reader)
  useEffect(() => {
    if (!visitedSyncKey) return;
    if (!isHotFeed && !visitedSyncKey.startsWith(`${boardLower}:`)) return;
    const match =
      visibleArticles.find((a) => makeArticleKey(a.board, a.id) === visitedSyncKey) ??
      articles.find((a) => makeArticleKey(a.board, a.id) === visitedSyncKey) ??
      pinnedArticles.find((a) => makeArticleKey(a.board, a.id) === visitedSyncKey);
    if (!match) return;
    const threadKey = getArticleThreadKey(match);
    setLastFocusedThread((prev) => {
      if (!threadKey) return prev === null ? prev : null;
      if (prev && prev.scopeBoard === boardLower && prev.threadKey === threadKey) return prev;
      return { scopeBoard: boardLower, threadKey };
    });
  }, [visitedSyncKey, isHotFeed, visibleArticles, articles, pinnedArticles, boardLower]);

  // Reset top auto-load guard & dropped-promise cooldown once loadingMore finishes or board/list/visibility/error changes
  useEffect(() => {
    if (loadingMore) {
      reversedLoadMoreSawPendingRef.current = true;
      reversedAutoLoadCooldownUntilRef.current = 0;
      setReversedManualFallback(false);
    } else {
      reversedAutoLoadTokenRef.current = null;
      reversedAutoLoadCooldownUntilRef.current = 0;
      setReversedManualFallback(false);
    }
  }, [loadingMore, loading, loadMoreError, scrollKey, articles.length, visibleArticles.length, isVisible, hasMore]);

  // Auto-fill short initial pages in reversed mode (e.g. newly rolled-over index page with 2 articles)
  useEffect(() => {
    if (!isReversedBoardList || loading) {
      if (loading) {
        reversedZeroGrowthRef.current = {
          key: normalAutoFillKeyRef.current,
          count: 0,
          lastVisibleCount: -1,
        };
        setReversedZeroGrowthCapped(false);
      }
      if (autoFillCountRef.current.scrollKey !== scrollKey || loading) {
        autoFillCountRef.current = {
          scrollKey,
          count: 0,
          lastAttemptArticleCount: -1,
        };
      }
      return;
    }
    if (autoFillCountRef.current.scrollKey !== scrollKey) {
      autoFillCountRef.current = {
        scrollKey,
        count: 0,
        lastAttemptArticleCount: -1,
      };
    }
    if (
      !isVisible ||
      requiresOver18 ||
      !feedScrollEl ||
      !hasMore ||
      loadingMore ||
      Boolean(loadMoreError) ||
      visibleArticles.length === 0 ||
      reversedInitialSettledKeyRef.current !== scrollKey
    ) {
      return;
    }
    const needsFill =
      (feedScrollEl.clientHeight > 0 &&
        feedScrollEl.scrollHeight <= feedScrollEl.clientHeight + 160) ||
      visibleArticles.length < 12;
    if (!needsFill) return;
    if (autoFillCountRef.current.count >= 3) {
      setReversedManualFallback(true);
      return;
    }
    if (autoFillCountRef.current.lastAttemptArticleCount === articles.length) return;
    requestReversedLoadMore({ countAsAutoFill: true });
  }, [
    isReversedBoardList,
    isVisible,
    requiresOver18,
    feedScrollEl,
    hasMore,
    loading,
    loadingMore,
    loadMoreError,
    scrollKey,
    articles.length,
    visibleArticles.length,
    requestReversedLoadMore,
  ]);

  // Infinite scroll (reversed order): seamlessly load older pages as user approaches the top
  useEffect(() => {
    if (
      !isReversedBoardList ||
      !isVisible ||
      !hasMore ||
      loadingMore ||
      loading ||
      requiresOver18 ||
      Boolean(loadMoreError) ||
      visibleArticles.length === 0 ||
      !feedScrollEl ||
      reversedInitialSettledKeyRef.current !== scrollKey
    ) {
      return;
    }
    const sentinel = topLoadMoreSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        if (reversedInitialSettledKeyRef.current !== scrollKey) return;
        const isUnfilledViewport =
          (feedScrollEl.clientHeight > 0 &&
            feedScrollEl.scrollHeight <= feedScrollEl.clientHeight + 160) ||
          (feedScrollEl.clientHeight === 0 && visibleArticles.length < 12);
        if (
          isUnfilledViewport &&
          autoFillCountRef.current.scrollKey === scrollKey &&
          autoFillCountRef.current.count >= 3
        ) {
          return;
        }
        requestReversedLoadMore({ countAsAutoFill: isUnfilledViewport });
      },
      { root: feedScrollEl, rootMargin: '220px 0px 0px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    isReversedBoardList,
    isVisible,
    hasMore,
    loadingMore,
    loading,
    requiresOver18,
    loadMoreError,
    scrollKey,
    articles.length,
    visibleArticles.length,
    feedScrollEl,
    requestReversedLoadMore,
  ]);

  // Infinite scroll (normal order): automatically load older pages when approaching bottom.
  // Mirrors reversed mode's safeguards (`isVisible`, `visibleArticles.length > 0`, and a max
  // of 3 consecutive auto-loads when client-side filters leave the viewport unfilled) so rare
  // category chips or blacklist rules can never trigger an unbounded pagination storm.
  useEffect(() => {
    if (normalAutoFillCountRef.current.key !== normalAutoFillKey || loading) {
      normalAutoFillCountRef.current = {
        key: normalAutoFillKey,
        count: 0,
        lastAttemptArticleCount: -1,
        lastVisibleCount: -1,
      };
    }
    if (
      isReversedBoardList ||
      !isVisible ||
      !hasMore ||
      loadingMore ||
      loading ||
      requiresOver18 ||
      Boolean(loadMoreError) ||
      visibleArticles.length === 0 ||
      !feedScrollEl
    ) {
      return;
    }
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const isUnfilledViewport =
          (feedScrollEl.clientHeight > 0 &&
            feedScrollEl.scrollHeight <= feedScrollEl.clientHeight + 160) ||
          (feedScrollEl.clientHeight === 0 && visibleArticles.length < 12);
        if (!entries[0]?.isIntersecting) {
          if (!isUnfilledViewport) {
            normalAutoFillCountRef.current = {
              key: normalAutoFillKey,
              count: 0,
              lastAttemptArticleCount: -1,
              lastVisibleCount: -1,
            };
          }
          return;
        }
        const cur = normalAutoFillCountRef.current;
        if (isUnfilledViewport) {
          if (
            cur.key === normalAutoFillKey &&
            (cur.count >= 3 || cur.lastAttemptArticleCount === articles.length)
          ) {
            return;
          }
          normalAutoFillCountRef.current = {
            key: normalAutoFillKey,
            count: cur.key === normalAutoFillKey ? cur.count + 1 : 1,
            lastAttemptArticleCount: articles.length,
            lastVisibleCount: visibleArticles.length,
          };
        } else if (
          cur.key !== normalAutoFillKey ||
          cur.lastVisibleCount < 0 ||
          visibleArticles.length > cur.lastVisibleCount
        ) {
          normalAutoFillCountRef.current = {
            key: normalAutoFillKey,
            count: 0,
            lastAttemptArticleCount: articles.length,
            lastVisibleCount: visibleArticles.length,
          };
        } else if (cur.count >= 2) {
          return;
        } else {
          normalAutoFillCountRef.current = {
            key: normalAutoFillKey,
            count: cur.count + 1,
            lastAttemptArticleCount: articles.length,
            lastVisibleCount: visibleArticles.length,
          };
        }
        onLoadMore();
      },
      { root: feedScrollEl, rootMargin: '260px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    isReversedBoardList,
    isVisible,
    hasMore,
    loadingMore,
    loading,
    requiresOver18,
    loadMoreError,
    normalAutoFillKey,
    articles.length,
    visibleArticles.length,
    feedScrollEl,
    onLoadMore,
  ]);

  // Restore saved scrollTop when briefly revealed under a sliding ArticleReader on mobile
  useLayoutEffect(() => {
    if (!isPeeking || isVisible || !feedScrollEl || requiresOver18) return;
    const saved = scrollPosMapRef.current.get(scrollKey);
    if (saved !== undefined) {
      feedScrollEl.scrollTop = saved;
      syncFilterDockScrollAnchor(feedScrollEl.scrollTop);
    } else if (isReversedBoardList) {
      feedScrollEl.scrollTop = feedScrollEl.scrollHeight;
      syncFilterDockScrollAnchor(feedScrollEl.scrollTop);
    }
  }, [isPeeking, isVisible, feedScrollEl, requiresOver18, scrollKey, isReversedBoardList, syncFilterDockScrollAnchor]);

  const hasArticles = articles.length > 0;

  // Normal-mode scroll restoration (kept in its own effect so unrelated `displayedArticles` /
  // `loadingMore` / `articles.length` / `selectedCategory` commits do not cancel an in-flight rAF retry).
  useLayoutEffect(() => {
    if (!isVisible) {
      if (normalScrollStateRef.current) {
        normalScrollStateRef.current.wasVisible = false;
      }
      pendingRestoreTopRef.current = null;
      return;
    }
    if (isReversedBoardList) {
      normalScrollStateRef.current = null;
      pendingRestoreTopRef.current = null;
      return;
    }
    if (!feedScrollEl || requiresOver18) {
      pendingRestoreTopRef.current = null;
      return;
    }

    const prevNormal = normalScrollStateRef.current;
    if (loading && !hasArticles) {
      if (prevNormal?.scrollKey !== scrollKey) {
        pendingRestoreTopRef.current = null;
        feedScrollEl.scrollTop = 0;
        syncFilterDockScrollAnchor(0);
      }
      return;
    }
    const saved = scrollPosMapRef.current.get(scrollKey);
    let restoreCleanup: (() => void) | undefined;
    if (prevNormal?.scrollKey !== scrollKey) {
      const target = saved ?? 0;
      if (target > 0) {
        restoreCleanup = scheduleScrollRestore(
          feedScrollEl,
          target,
          pendingRestoreTopRef,
          syncFilterDockScrollAnchor,
        );
      } else {
        pendingRestoreTopRef.current = null;
        feedScrollEl.scrollTop = 0;
        syncFilterDockScrollAnchor(0);
      }
    } else if (!prevNormal.wasVisible && saved !== undefined) {
      if (saved > 0) {
        restoreCleanup = scheduleScrollRestore(
          feedScrollEl,
          saved,
          pendingRestoreTopRef,
          syncFilterDockScrollAnchor,
        );
      } else {
        pendingRestoreTopRef.current = null;
        feedScrollEl.scrollTop = 0;
        syncFilterDockScrollAnchor(0);
      }
    }
    normalScrollStateRef.current = {
      scrollKey,
      wasVisible: true,
    };
    return restoreCleanup;
  }, [
    isVisible,
    isReversedBoardList,
    scrollKey,
    feedScrollEl,
    requiresOver18,
    loading,
    hasArticles,
    syncFilterDockScrollAnchor,
  ]);

  // Manage reversed initial scroll-to-bottom and prepend scroll preservation
  useLayoutEffect(() => {
    if (!isVisible) {
      if (reversedLayoutSnapshotRef.current) {
        reversedLayoutSnapshotRef.current.wasVisible = false;
      }
      return;
    }
    if (!feedScrollEl || requiresOver18) return;

    if (!isReversedBoardList) {
      reversedInitialSettledKeyRef.current = null;
      reversedLayoutSnapshotRef.current = null;
      reversedAnchorRef.current = null;
      pendingPrependScrollHeightRef.current = null;
      pendingAutoFillAnchorRef.current = null;
      pendingPullUpAnchorRef.current = null;
      return;
    }

    const pendingAnchor = pendingPullUpAnchorRef.current;
    if (pendingAnchor && pendingAnchor.scrollKey !== scrollKey) {
      pendingPullUpAnchorRef.current = null;
    } else if (pendingAnchor && loading) {
      pendingAnchor.seenLoading = true;
    }

    const pendingAutoFill = pendingAutoFillAnchorRef.current;
    if (pendingAutoFill && pendingAutoFill.scrollKey !== scrollKey) {
      pendingAutoFillAnchorRef.current = null;
    } else if (pendingAutoFill && loadingMore) {
      pendingAutoFill.seenLoadingMore = true;
    }

    if (displayedArticles.length === 0) {
      return;
    }

    const firstId = `${displayedArticles[0].board}:${displayedArticles[0].id}`;
    const lastId = `${displayedArticles[displayedArticles.length - 1].board}:${displayedArticles[displayedArticles.length - 1].id}`;
    const prev = reversedLayoutSnapshotRef.current;

    // 0. Bottom pull-up refresh completion: keep user anchored cleanly at bottom showing fresh articles
    const activeAnchor = pendingPullUpAnchorRef.current;
    if (activeAnchor && activeAnchor.scrollKey === scrollKey && !loading) {
      const articlesChanged =
        !prev ||
        prev.scrollKey !== scrollKey ||
        prev.selectedCategory !== selectedCategory ||
        displayedArticles.length !== prev.count ||
        firstId !== prev.firstId ||
        lastId !== prev.lastId;
      if (activeAnchor.seenLoading || articlesChanged) {
        feedScrollEl.scrollTop = feedScrollEl.scrollHeight;
        syncFilterDockScrollAnchor(feedScrollEl.scrollTop);
        setScrollPos(scrollKey, feedScrollEl.scrollTop);
        recordRestingReversedScroll(feedScrollEl, scrollKey, selectedCategory, { forceAtBottom: true });
        pendingPullUpAnchorRef.current = null;
        pendingAutoFillAnchorRef.current = null;
        pendingPrependScrollHeightRef.current = null;
        reversedInitialSettledKeyRef.current = scrollKey;
        reversedLayoutSnapshotRef.current = {
          scrollKey,
          selectedCategory,
          count: displayedArticles.length,
          firstId,
          lastId,
          scrollHeight: feedScrollEl.scrollHeight,
          wasVisible: true,
        };
        return;
      }
    }

    // 1. Prepend preservation: older articles prepended at TOP while reading in reversed mode
    if (
      prev &&
      prev.scrollKey === scrollKey &&
      prev.selectedCategory === selectedCategory &&
      displayedArticles.length > prev.count &&
      firstId !== prev.firstId
    ) {
      if (pendingAutoFillAnchorRef.current?.scrollKey === scrollKey) {
        feedScrollEl.scrollTop = feedScrollEl.scrollHeight;
        syncFilterDockScrollAnchor(feedScrollEl.scrollTop);
        setScrollPos(scrollKey, feedScrollEl.scrollTop);
        recordRestingReversedScroll(feedScrollEl, scrollKey, selectedCategory, { forceAtBottom: true });
        pendingAutoFillAnchorRef.current = null;
      } else {
        const anchor = reversedAnchorRef.current;
        const anchorEl = anchor ? findArticleRowByKey(feedScrollEl, anchor.key) : null;
        if (anchor && anchorEl) {
          const scrollRect = feedScrollEl.getBoundingClientRect();
          const nextRect = anchorEl.getBoundingClientRect();
          const delta = nextRect.top - scrollRect.top - anchor.offsetTop;
          const nextScrollTop = Math.max(0, Math.round(feedScrollEl.scrollTop + delta));
          if (delta !== 0 || !prev.wasVisible) {
            feedScrollEl.scrollTop = nextScrollTop;
            syncFilterDockScrollAnchor(feedScrollEl.scrollTop);
            setScrollPos(scrollKey, feedScrollEl.scrollTop);
            recordRestingReversedScroll(feedScrollEl, scrollKey, selectedCategory);
          }
        } else {
          const baseScrollHeight = pendingPrependScrollHeightRef.current ?? prev.scrollHeight;
          const delta = feedScrollEl.scrollHeight - baseScrollHeight;
          const baseScrollTop = !prev.wasVisible
            ? (scrollPosMapRef.current.get(scrollKey) ?? feedScrollEl.scrollTop)
            : feedScrollEl.scrollTop;
          const nextScrollTop = delta > 0 ? baseScrollTop + delta : baseScrollTop;
          if (delta > 0 || !prev.wasVisible) {
            feedScrollEl.scrollTop = nextScrollTop;
            syncFilterDockScrollAnchor(feedScrollEl.scrollTop);
            setScrollPos(scrollKey, feedScrollEl.scrollTop);
            recordRestingReversedScroll(feedScrollEl, scrollKey, selectedCategory);
          }
        }
      }
      pendingPrependScrollHeightRef.current = null;
      reversedInitialSettledKeyRef.current = scrollKey;
      reversedAnchorRef.current = captureTopVisibleArticleAnchor(feedScrollEl);
      reversedLayoutSnapshotRef.current = {
        scrollKey,
        selectedCategory,
        count: displayedArticles.length,
        firstId,
        lastId,
        scrollHeight: feedScrollEl.scrollHeight,
        wasVisible: true,
      };
      return;
    }

    // 2. Initial entry (auto-scroll to newest articles at bottom) or returning to saved position
    if (reversedInitialSettledKeyRef.current !== scrollKey || prev?.scrollKey !== scrollKey) {
      const saved = scrollPosMapRef.current.get(scrollKey);
      if (saved !== undefined) {
        feedScrollEl.scrollTop = saved;
        syncFilterDockScrollAnchor(feedScrollEl.scrollTop);
        recordRestingReversedScroll(feedScrollEl, scrollKey, selectedCategory);
      } else {
        feedScrollEl.scrollTop = feedScrollEl.scrollHeight;
        syncFilterDockScrollAnchor(feedScrollEl.scrollTop);
        recordRestingReversedScroll(feedScrollEl, scrollKey, selectedCategory, { forceAtBottom: true });
      }
      reversedInitialSettledKeyRef.current = scrollKey;
    } else if (prev && prev.scrollKey === scrollKey && prev.selectedCategory !== selectedCategory) {
      feedScrollEl.scrollTop = feedScrollEl.scrollHeight;
      syncFilterDockScrollAnchor(feedScrollEl.scrollTop);
      setScrollPos(scrollKey, feedScrollEl.scrollTop);
      recordRestingReversedScroll(feedScrollEl, scrollKey, selectedCategory, { forceAtBottom: true });
    } else if (prev && !prev.wasVisible) {
      const saved = scrollPosMapRef.current.get(scrollKey);
      if (saved !== undefined) {
        feedScrollEl.scrollTop = saved;
        syncFilterDockScrollAnchor(feedScrollEl.scrollTop);
        recordRestingReversedScroll(feedScrollEl, scrollKey, selectedCategory);
      }
    }

    if (!loadingMore) {
      pendingPrependScrollHeightRef.current = null;
      if (pendingAutoFillAnchorRef.current?.seenLoadingMore) {
        pendingAutoFillAnchorRef.current = null;
      }
    }
    reversedAnchorRef.current = captureTopVisibleArticleAnchor(feedScrollEl);
    reversedLayoutSnapshotRef.current = {
      scrollKey,
      selectedCategory,
      count: displayedArticles.length,
      firstId,
      lastId,
      scrollHeight: feedScrollEl.scrollHeight,
      wasVisible: true,
    };
  }, [
    isVisible,
    isReversedBoardList,
    scrollKey,
    feedScrollEl,
    requiresOver18,
    selectedCategory,
    displayedArticles,
    articles.length,
    loading,
    loadingMore,
    syncFilterDockScrollAnchor,
    recordRestingReversedScroll,
  ]);

  // On fixed-height viewports (native iOS), hiding `mobile-bottom-nav` while `data-keyboard-open`
  // is true grows `clientHeight` and causes the browser to clamp a bottom-pinned reversed list's
  // `scrollTop` upward; restore the pre-keyboard resting bottom/offset once the keyboard closes.
  useLayoutEffect(() => {
    if (!isReversedBoardList || !isVisible || !feedScrollEl) {
      pendingReversedKeyboardRestoreRef.current = false;
      return;
    }
    if (isKeyboardOpen) {
      pendingReversedKeyboardRestoreRef.current = true;
      return;
    }
    if (!pendingReversedKeyboardRestoreRef.current) return;
    pendingReversedKeyboardRestoreRef.current = false;
    const saved = lastRestingReversedScrollRef.current;
    if (
      saved &&
      saved.scrollKey === scrollKey &&
      saved.selectedCategory === selectedCategory &&
      reversedInitialSettledKeyRef.current === scrollKey &&
      feedScrollEl.clientHeight > 0
    ) {
      const maxScroll = Math.max(0, feedScrollEl.scrollHeight - feedScrollEl.clientHeight);
      const target = saved.wasAtBottom ? maxScroll : Math.min(maxScroll, saved.scrollTop);
      if (feedScrollEl.scrollTop < target - 1) {
        feedScrollEl.scrollTop = target;
        syncFilterDockScrollAnchor(feedScrollEl.scrollTop);
        setScrollPos(scrollKey, feedScrollEl.scrollTop);
      }
    }
  }, [
    isReversedBoardList,
    isVisible,
    feedScrollEl,
    isKeyboardOpen,
    scrollKey,
    selectedCategory,
    syncFilterDockScrollAnchor,
    setScrollPos,
  ]);

  // Scroll newly expanded bottom pinned announcements into view in reversed mode
  useEffect(() => {
    const wasShown = prevShowPinnedRef.current;
    prevShowPinnedRef.current = showPinned;
    if (isReversedBoardList && showPinned && !wasShown) {
      const el = pinnedBottomSectionRef.current;
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: getScrollBehavior(), block: 'nearest' });
      }
    }
  }, [isReversedBoardList, showPinned]);

  const isGroupedHotView = isHotFeed && settings.hotFeedLayout === 'by-board';

  const hotBoardGroups = useMemo(() => {
    if (!isGroupedHotView || visibleArticles.length === 0) return [];
    const byKey = new Map<
      string,
      {
        key: string;
        board: string;
        title?: string;
        articles: ArticleSummary[];
        maxHotScore: number;
      }
    >();
    const hotGroupSort = settings.hotGroupSort;
    const favoriteOrderMap = new Map<string, number>();
    if (hotGroupSort === 'favorites' && effectiveHotMode === 'favorites') {
      favorites.forEach((favBoard, idx) => {
        const k = favBoard.trim().toLowerCase();
        if (k && !favoriteOrderMap.has(k)) {
          favoriteOrderMap.set(k, idx);
        }
      });
    }

    for (const art of visibleArticles) {
      const key = art.board.toLowerCase();
      const score = (art as HotArticleItem).hotScore ?? art.pushScore;
      const existing = byKey.get(key);
      if (existing) {
        existing.articles.push(art);
        if (score > existing.maxHotScore) existing.maxHotScore = score;
      } else {
        byKey.set(key, {
          key,
          board: art.board,
          title: boardTitleLookup.get(key),
          articles: [art],
          maxHotScore: score,
        });
      }
    }

    const groups = Array.from(byKey.values());
    groups.sort((a, b) => {
      if (hotGroupSort === 'favorites' && effectiveHotMode === 'favorites') {
        const idxA = favoriteOrderMap.get(a.key);
        const idxB = favoriteOrderMap.get(b.key);
        if (idxA !== undefined && idxB !== undefined && idxA !== idxB) return idxA - idxB;
        if (idxA !== undefined && idxB === undefined) return -1;
        if (idxB !== undefined && idxA === undefined) return 1;
      } else if (hotGroupSort === 'popularity') {
        const nuserA = boardNuserLookup.get(a.key) ?? -1;
        const nuserB = boardNuserLookup.get(b.key) ?? -1;
        if (nuserB !== nuserA) return nuserB - nuserA;
      }
      if (b.maxHotScore !== a.maxHotScore) return b.maxHotScore - a.maxHotScore;
      return b.articles.length - a.articles.length;
    });

    return groups;
  }, [
    isGroupedHotView,
    visibleArticles,
    favorites,
    boardTitleLookup,
    boardNuserLookup,
    effectiveHotMode,
    settings.hotGroupSort,
  ]);

  const displayedHotArticles = useMemo(() => {
    if (!isHotFeed) return [] as ArticleSummary[];
    if (!isGroupedHotView) return visibleArticles;
    const out: ArticleSummary[] = [];
    for (const group of hotBoardGroups) {
      const limit = expandedHotGroups[group.key]
        ? group.articles.length
        : HOT_GROUP_INITIAL_LIMIT;
      for (let i = 0; i < Math.min(limit, group.articles.length); i++) {
        out.push(group.articles[i]);
      }
    }
    return out;
  }, [isHotFeed, isGroupedHotView, visibleArticles, hotBoardGroups, expandedHotGroups]);

  const activeThreadKey = useMemo(() => {
    const threadScanList = isHotFeed && isGroupedHotView ? displayedHotArticles : visibleArticles;
    const hasAtLeastTwo = (key: string | null): key is string => {
      if (!key) return false;
      let matchCount = 0;
      for (let i = 0; i < threadScanList.length; i++) {
        if (getArticleThreadKey(threadScanList[i]) === key) {
          matchCount++;
          if (matchCount >= 2) return true;
        }
      }
      return false;
    };

    let candidate: string | null = null;
    if (normalizedSelectedKey) {
      const match =
        visibleArticles.find((a) => makeArticleKey(a.board, a.id) === normalizedSelectedKey) ??
        articles.find((a) => makeArticleKey(a.board, a.id) === normalizedSelectedKey) ??
        pinnedArticles.find((a) => makeArticleKey(a.board, a.id) === normalizedSelectedKey);
      candidate = match ? getArticleThreadKey(match) : null;
    } else if (lastFocusedThread && lastFocusedThread.scopeBoard === boardLower) {
      candidate = lastFocusedThread.threadKey;
    }
    if (hasAtLeastTwo(candidate)) return candidate;

    if (!isHotFeed && isThreadSearchQuery(activeQuery)) {
      const queryTitle = normalizeThreadTitleText(activeQuery.trim().slice(7));
      const queryKey = queryTitle ? `${boardLower}\0${queryTitle}` : null;
      if (hasAtLeastTwo(queryKey)) return queryKey;
    }
    return null;
  }, [
    normalizedSelectedKey,
    isHotFeed,
    isGroupedHotView,
    displayedHotArticles,
    visibleArticles,
    articles,
    pinnedArticles,
    lastFocusedThread,
    boardLower,
    activeQuery,
  ]);

  const activeLastVisitedKey =
    !isTwoPane &&
    !normalizedSelectedKey &&
    lastVisitedArticle &&
    lastVisitedArticle.scopeBoard === boardLower
      ? lastVisitedArticle.articleKey
      : null;

  const topVisibleHotKey = useMemo(() => {
    if (!isHotFeed) return '';
    return displayedHotArticles
      .slice(0, 14)
      .map((a) => `${a.board}:${a.id}`)
      .join('|');
  }, [isHotFeed, displayedHotArticles]);

  const topVisibleHotArticlesRef = useRef<ArticleSummary[]>([]);
  topVisibleHotArticlesRef.current = isHotFeed ? displayedHotArticles.slice(0, 14) : [];

  const showHotThumbnails = settings.autoLoadImages && !settings.hideHotThumbnails;

  // Politely hydrate right-side image thumbnails for the currently visible top Hot Articles (48KB capped on native)
  useEffect(() => {
    if (!isHotFeed || !showHotThumbnails || !topVisibleHotKey) return;
    return hydrateHotThumbnails({
      articles: topVisibleHotArticlesRef.current,
      over18: settings.over18Confirmed,
      maxArticles: 14,
      concurrency: 3,
      onBatch: (updates) => {
        setHotThumbs((prev) => mergeBoundedRecord(prev, updates, MAX_THUMB_CACHE_ENTRIES));
      },
    });
  }, [isHotFeed, topVisibleHotKey, showHotThumbnails, settings.over18Confirmed]);

  const parsedSearchJump = useMemo(
    () =>
      parseArticleJumpTarget(
        isHotFeed ? localHotFilter : searchInput,
        isHotFeed ? null : board,
      ),
    [isHotFeed, localHotFilter, searchInput, board],
  );

  const handleSubmitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    searchInputRef.current?.blur();
    if (parsedSearchJump && parsedSearchJump.board && onJumpToArticle) {
      onJumpToArticle(parsedSearchJump.board, parsedSearchJump.articleId);
      setSearchInput('');
      setLocalHotFilter('');
      setSearchOpen(false);
      return;
    }
    if (isHotFeed) return;
    const next = searchInput.trim();
    if (isMobileBoardSearch && !next) {
      // Match the visible `取消` button inside BoardSearchSheet: pressing Enter/Search with an
      // empty draft dismisses without wiping an active `爆` / `N推+` / category chip filter.
      setSearchOpen(false);
      return;
    }
    const hadChipCat = chipCategoryQueryRef.current?.category ?? null;
    chipRecommendQueryRef.current = null;
    chipCategoryQueryRef.current = null;
    suppressAutoOpenSearchForQueryRef.current = null;
    const inlineRec = parseInlineRecommendThreshold(next);
    setSelectedCategory((prev) => {
      if (prev === hadChipCat) return '__all__';
      if (!next && (prev === '__boom__' || prev === '__hot30__')) return '__all__';
      if (inlineRec === 100) return '__boom__';
      if (inlineRec !== null && inlineRec === pushThreshold) return '__hot30__';
      if (prev === '__boom__' && inlineRec !== 100) return '__all__';
      if (prev === '__hot30__' && inlineRec !== pushThreshold) return '__all__';
      return prev;
    });
    onSearch(next);
    if (next && !isHotFeed) {
      recordBoardArticleSearch(board, next, { pushThreshold, isDirectJump: false });
    }
    if (isMobileBoardSearch) {
      setSearchOpen(false);
    }
  };

  const handleClearSearch = useCallback(() => {
    if (isHotFeed) {
      setLocalHotFilter('');
      setSearchOpen(false);
      return;
    }
    const hadChipCat = chipCategoryQueryRef.current !== null;
    chipRecommendQueryRef.current = null;
    chipCategoryQueryRef.current = null;
    suppressAutoOpenSearchForQueryRef.current = null;
    setSearchInput('');
    setSelectedCategory((prev) =>
      hadChipCat || prev === '__boom__' || prev === '__hot30__' ? '__all__' : prev,
    );
    if (activeQueryRef.current) {
      onSearch('');
    }
    setSearchOpen(false);
  }, [isHotFeed, onSearch]);

  // Escape closes open inline search input & clears transient filter (yields to any open overlay/dialog)
  useEffect(() => {
    if (
      !isVisible ||
      !searchOpen ||
      isMobileBoardSearch ||
      actionSheetArticle !== null ||
      reportTarget !== null ||
      pushThresholdSheetOpen ||
      boardMoreOpen
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== 'Escape' ||
        e.defaultPrevented ||
        document.querySelector('[role="dialog"], [data-testid="floor-ref-preview"], [data-testid="reader-search-bar"]')
      ) {
        return;
      }
      e.preventDefault();
      handleClearSearch();
      searchInputRef.current?.blur();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isVisible,
    searchOpen,
    isMobileBoardSearch,
    actionSheetArticle,
    reportTarget,
    pushThresholdSheetOpen,
    boardMoreOpen,
    handleClearSearch,
  ]);

  const handleOpenHotGroupBoard = useCallback(
    (targetBoard: string) => {
      if (onOpenBoard) {
        onOpenBoard(targetBoard);
      } else {
        onSearch('', targetBoard);
      }
    },
    [onOpenBoard, onSearch],
  );

  const handleToggleHotGroupExpand = useCallback((groupKey: string) => {
    setExpandedHotGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  }, []);

  const fav = !isHotFeed && isFavorite(board);
  const isFeedEmptyLoading = loading && articles.length === 0;
  const hasCurrentBoardArticles = articles.length > 0 && !isStaleBoardDuringLoad;

  // Keep the floating mobile capsule hidden only during a cold/uncached board load (or stale
  // cross-board transition), then glide it up after rows finish painting. Keying by `boardLower`
  // (instead of `scrollKey`) keeps the capsule anchored under the user's finger when tapping
  // same-board filter chips (`爆`, `N推+`, silent category search, `全部`), and renders cached
  // boards immediately on frame 0 without a diagonal double entrance during `minptt-page-push-in`.
  const [dockReadyBoard, setDockReadyBoard] = useState<string>(() =>
    !isHotFeed && !requiresOver18 && !loading && hasCurrentBoardArticles ? boardLower : '',
  );
  const isBoardDockReady = !isHotFeed && !requiresOver18 && dockReadyBoard === boardLower;
  const isFeedLoadingForDock =
    !isBoardDockReady && (isFeedEmptyLoading || isStaleBoardDuringLoad || loading);
  const isDockAwaitingEntrance =
    !isBoardDockReady &&
    (loading || !hasCurrentBoardArticles || dockSawLoadingBoardRef.current === boardLower);
  const showBoardCategoryStrip =
    !isHotFeed &&
    !requiresOver18 &&
    (articles.length > 0 ||
      Boolean(activeQuery) ||
      selectedCategory !== '__all__' ||
      (isBoardDockReady && loading && !error));
  const isFilterDockHidden =
    isFeedLoadingForDock ||
    isDockAwaitingEntrance ||
    filterDockScrollHidden ||
    searchOpen ||
    (isMobileBoardSearch && (isKeyboardOpen || keyboardClosingHold)) ||
    (isReversedBoardList && isPullUpIndicatorVisible);

  const revealFilterDock = useCallback(() => {
    filterDockScrollRef.current = createFilterDockScrollState(false);
    setFilterDockScrollHidden(false);
  }, []);

  const handleOpenMobileSearch = useCallback(() => {
    revealFilterDock();
    const trimmed = activeQueryRef.current.trim();
    const isChipOnlyCat =
      chipCategoryQueryRef.current !== null && chipCategoryQueryRef.current.query === trimmed;
    const exactRec = parseRecommendThreshold(trimmed);
    const isChipOnlyRec =
      exactRec !== null && (exactRec === 100 || exactRec === pushThreshold);
    setSearchInput(isChipOnlyCat || isChipOnlyRec ? '' : activeQueryRef.current);
    flushSync(() => {
      setSearchOpen(true);
    });
    searchInputRef.current?.focus({ preventScroll: true });
  }, [pushThreshold, revealFilterDock]);

  const handleSelectMobileSearchRecommend = useCallback(
    (threshold: number) => {
      searchInputRef.current?.blur();
      const trimmed = activeQueryRef.current.trim();
      const isActiveChipCat =
        chipCategoryQueryRef.current !== null && chipCategoryQueryRef.current.query === trimmed;
      if (parseInlineRecommendThreshold(trimmed) === threshold) {
        const stripped = withRecommendQuery(trimmed, null)?.trim() ?? '';
        if (!stripped) {
          handleClearSearch();
        } else {
          chipRecommendQueryRef.current = null;
          suppressAutoOpenSearchForQueryRef.current = stripped;
          setSearchInput(stripped);
          setSelectedCategory((prev) =>
            prev === '__boom__' || prev === '__hot30__' ? '__all__' : prev,
          );
          onSearch(stripped);
        }
      } else if (threshold === 100) {
        handleToggleRecommendChip('__boom__', 100);
      } else if (threshold === pushThreshold) {
        handleToggleRecommendChip('__hot30__', pushThreshold);
      } else {
        const baseQuery = isActiveChipCat ? '' : trimmed;
        const nextQuery = withRecommendQuery(baseQuery, threshold) ?? `recommend:${threshold}`;
        chipCategoryQueryRef.current = null;
        chipRecommendQueryRef.current = null;
        suppressAutoOpenSearchForQueryRef.current = null;
        setSelectedCategory((prev) =>
          isActiveChipCat || prev === '__boom__' || prev === '__hot30__' ? '__all__' : prev,
        );
        setSearchInput(nextQuery);
        onSearch(nextQuery);
      }
      setSearchOpen(false);
    },
    [pushThreshold, handleToggleRecommendChip, handleClearSearch, onSearch],
  );

  const handleSelectMobileSearchCategory = useCallback(
    (cat: string) => {
      searchInputRef.current?.blur();
      handleSelectCategoryChip(cat);
      setSearchOpen(false);
    },
    [handleSelectCategoryChip],
  );

  const handleClearMobileSearchDraft = useCallback(() => {
    setSearchInput('');
    searchInputRef.current?.focus({ preventScroll: true });
  }, []);

  const handleCloseMobileSearch = useCallback(() => {
    searchInputRef.current?.blur();
    setSearchOpen(false);
  }, []);

  const mobileParsedJump = useMemo(
    () =>
      parsedSearchJump && parsedSearchJump.board && onJumpToArticle
        ? {
            board: parsedSearchJump.board,
            aid: parsedSearchJump.aid,
            articleId: parsedSearchJump.articleId,
          }
        : null,
    [parsedSearchJump, onJumpToArticle],
  );

  const handleJumpFromMobileSearch = useCallback(() => {
    if (!mobileParsedJump || !onJumpToArticle) return;
    searchInputRef.current?.blur();
    onJumpToArticle(mobileParsedJump.board, mobileParsedJump.articleId);
    setSearchInput('');
    setSearchOpen(false);
  }, [mobileParsedJump, onJumpToArticle]);

  const searchHistorySnapshot = useSearchHistory();
  const boardSearchHistoryEntries = useMemo(
    () => (isHotFeed ? [] : getBoardHistoryEntries(searchHistorySnapshot, board)),
    [isHotFeed, searchHistorySnapshot, board],
  );
  const boardSearchHistoryChips = useMemo<SearchHistoryChipItem[]>(
    () =>
      boardSearchHistoryEntries.map((entry) => ({
        key: `b:${entry.query.toLowerCase()}`,
        query: entry.query,
      })),
    [boardSearchHistoryEntries],
  );
  const globalSearchHistoryChips = useMemo<SearchHistoryChipItem[]>(
    () =>
      isHotFeed
        ? []
        : getDeduplicatedGlobalHistory(searchHistorySnapshot, boardSearchHistoryEntries).map(
            (entry) => ({
              key: `g:${entry.query.toLowerCase()}`,
              query: entry.query,
            }),
          ),
    [isHotFeed, searchHistorySnapshot, boardSearchHistoryEntries],
  );

  const handleSelectSearchHistory = useCallback(
    (rawQuery: string) => {
      const next = rawQuery.trim();
      if (!next) return;
      if (isIncompleteSearchPrefix(next)) {
        flushSync(() => {
          setSearchInput(next);
        });
        const el = searchInputRef.current;
        if (el) {
          el.focus({ preventScroll: true });
          el.setSelectionRange(next.length, next.length);
        }
        return;
      }
      const hadChipCat = chipCategoryQueryRef.current?.category ?? null;
      chipRecommendQueryRef.current = null;
      chipCategoryQueryRef.current = null;
      suppressAutoOpenSearchForQueryRef.current = null;
      const inlineRec = parseInlineRecommendThreshold(next);
      setSelectedCategory((prev) => {
        if (prev === hadChipCat) return '__all__';
        if (inlineRec === 100) return '__boom__';
        if (inlineRec !== null && inlineRec === pushThreshold) return '__hot30__';
        if (prev === '__boom__' && inlineRec !== 100) return '__all__';
        if (prev === '__hot30__' && inlineRec !== pushThreshold) return '__all__';
        return prev;
      });
      setSearchInput(next);
      recordBoardArticleSearch(board, next, { pushThreshold, isDirectJump: false });
      onSearch(next);
      if (isMobileBoardSearch) {
        searchInputRef.current?.blur();
        setSearchOpen(false);
      }
    },
    [board, isMobileBoardSearch, onSearch, pushThreshold],
  );

  const handleRemoveBoardSearchHistory = useCallback(
    (query: string) => {
      removeBoardSearchEntry(board, query);
    },
    [board],
  );

  const handleClearBoardSearchHistory = useCallback(() => {
    clearBoardSearchHistory(board);
  }, [board]);

  const handleInsertMobileSearchPrefix = useCallback((prefix: string) => {
    flushSync(() => {
      setSearchInput(prefix);
    });
    const el = searchInputRef.current;
    if (el) {
      el.focus({ preventScroll: true });
      el.setSelectionRange(prefix.length, prefix.length);
    }
  }, []);

  useLayoutEffect(() => {
    revealFilterDock();
  }, [scrollKey, selectedCategory, scrollToTopSignal, showBoardCategoryStrip, isReversedBoardList, revealFilterDock]);

  useLayoutEffect(() => {
    if (isHotFeed || requiresOver18) {
      dockSawLoadingBoardRef.current = null;
      return;
    }
    if (dockSawLoadingBoardRef.current && dockSawLoadingBoardRef.current !== boardLower) {
      dockSawLoadingBoardRef.current = null;
    }
    if (!isBoardDockReady && (isFeedEmptyLoading || isStaleBoardDuringLoad)) {
      dockSawLoadingBoardRef.current = boardLower;
    }
  }, [isHotFeed, requiresOver18, boardLower, isBoardDockReady, isFeedEmptyLoading, isStaleBoardDuringLoad]);

  useEffect(() => {
    if (isHotFeed || requiresOver18) {
      setDockReadyBoard((prev) => (prev === '' ? prev : ''));
      return;
    }
    if (!showBoardCategoryStrip || isFeedLoadingForDock || isBoardDockReady) return;
    const cameFromLoading = dockSawLoadingBoardRef.current === boardLower;
    if (!cameFromLoading && hasCurrentBoardArticles) {
      setDockReadyBoard(boardLower);
      return;
    }
    // Cold load just finished: let the article rows paint & settle slightly first so the
    // floating capsule gracefully rises after the list instead of popping ahead of it.
    let raf1 = 0;
    let raf2 = 0;
    let timer = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        timer = window.setTimeout(() => {
          dockSawLoadingBoardRef.current = null;
          setDockReadyBoard(boardLower);
        }, 60);
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.clearTimeout(timer);
    };
  }, [isHotFeed, requiresOver18, showBoardCategoryStrip, isFeedLoadingForDock, isBoardDockReady, boardLower, hasCurrentBoardArticles]);

  useEffect(() => {
    if (pushThresholdSheetOpen) {
      revealFilterDock();
    }
  }, [pushThresholdSheetOpen, revealFilterDock]);

  useEffect(() => {
    if (isVisible && !searchOpen && !(isMobileBoardSearch && (isKeyboardOpen || keyboardClosingHold))) {
      // Avoid a large synthetic delta when returning mid-scroll from ArticleReader, closing
      // search, or restoring viewport height after the software keyboard dismisses.
      syncFilterDockScrollAnchor(null);
      if (
        feedScrollEl &&
        feedScrollEl.clientHeight > 0 &&
        feedScrollEl.scrollHeight - feedScrollEl.clientHeight <= FILTER_DOCK_MIN_OVERFLOW_PX
      ) {
        revealFilterDock();
      }
    }
  }, [
    isVisible,
    searchOpen,
    isMobileBoardSearch,
    isKeyboardOpen,
    keyboardClosingHold,
    feedScrollEl,
    syncFilterDockScrollAnchor,
    revealFilterDock,
  ]);

  const syncCategoryStripFade = useCallback(() => {
    const el = categoryStripRef.current;
    if (!el) return;
    if (isMobileBoardSearchRef.current) {
      if (categoryStripFadeRef.current) {
        el.classList.remove(categoryStripFadeRef.current);
        categoryStripFadeRef.current = '';
      }
      return;
    }
    const next = getHorizontalFadeClass(el.scrollLeft, el.scrollWidth, el.clientWidth);
    if (next === categoryStripFadeRef.current) return;
    if (categoryStripFadeRef.current) el.classList.remove(categoryStripFadeRef.current);
    if (next) el.classList.add(next);
    categoryStripFadeRef.current = next;
  }, []);

  useLayoutEffect(() => {
    if (!showBoardCategoryStrip) {
      categoryStripFadeRef.current = '';
      return;
    }
    syncCategoryStripFade();
    const el = categoryStripRef.current;
    if (!el || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(syncCategoryStripFade);
    observer.observe(el);
    return () => observer.disconnect();
  }, [
    showBoardCategoryStrip,
    isMobileBoardSearch,
    displayedCategories,
    pushThreshold,
    selectedCategory,
    syncCategoryStripFade,
  ]);

  const isExactChipCategoryQuery =
    !isHotFeed &&
    chipCategoryQueryRef.current !== null &&
    trimmedActiveQuery === chipCategoryQueryRef.current.query;
  const isExactChipRecommendQuery =
    exactRecommendThreshold !== null &&
    ((selectedCategory === '__boom__' && exactRecommendThreshold === 100) ||
      (selectedCategory === '__hot30__' && exactRecommendThreshold === pushThreshold));
  const isCustomSelectedCategory =
    selectedCategory !== '__all__' &&
    selectedCategory !== '__boom__' &&
    selectedCategory !== '__hot30__';
  const strippedMobileQuery = (() => {
    if (!trimmedActiveQuery || isExactChipCategoryQuery || isExactChipRecommendQuery) return '';
    if (exactRecommendThreshold !== null) {
      return `${exactRecommendThreshold}推+`;
    }
    if (isThreadSearchQuery(trimmedActiveQuery)) {
      const subject = trimmedActiveQuery.slice('thread:'.length).trim();
      return subject ? `同標題：${subject}` : '同標題';
    }
    return selectedCategory === '__boom__' || selectedCategory === '__hot30__'
      ? withRecommendQuery(trimmedActiveQuery, null)?.trim() || trimmedActiveQuery
      : trimmedActiveQuery;
  })();
  const isManualMatchingCategoryQuery =
    isCustomSelectedCategory &&
    Boolean(trimmedActiveQuery) &&
    (trimmedActiveQuery.toLowerCase() === `[${selectedCategory.trim().toLowerCase()}]` ||
      trimmedActiveQuery.toLowerCase() ===
        buildCategorySearchQuery(selectedCategory, articles).toLowerCase());
  const mobileSearchPillBadge: {
    label: string;
    tone: 'cat' | 'amber' | 'query';
  } | null = (() => {
    if (isHotFeed) return null;
    if (isExactChipCategoryQuery || isManualMatchingCategoryQuery) {
      return { label: `[${selectedCategory}]`, tone: 'cat' };
    }
    if (isCustomSelectedCategory) {
      return strippedMobileQuery
        ? { label: `[${selectedCategory}] ${strippedMobileQuery}`, tone: 'cat' }
        : { label: `[${selectedCategory}]`, tone: 'cat' };
    }
    if (strippedMobileQuery) {
      return {
        label: strippedMobileQuery,
        tone: exactRecommendThreshold !== null ? 'amber' : 'query',
      };
    }
    return null;
  })();
  const handleClearMobileSearchPill = useCallback(() => {
    if (mobileSearchPillBadge?.tone === 'cat') {
      if (isExactChipCategoryQuery || !trimmedActiveQuery) {
        handleSelectAllCategory();
      } else if (isManualMatchingCategoryQuery) {
        setSelectedCategory('__all__');
        handleClearSearch();
      } else {
        setSelectedCategory('__all__');
      }
      return;
    }
    handleClearSearch();
  }, [
    mobileSearchPillBadge?.tone,
    isExactChipCategoryQuery,
    isManualMatchingCategoryQuery,
    trimmedActiveQuery,
    handleSelectAllCategory,
    handleClearSearch,
  ]);
  const showActiveQueryBadge =
    !isHotFeed &&
    Boolean(activeQuery) &&
    !(isMobileBoardSearch && showBoardCategoryStrip) &&
    !(!searchOpen && (isExactChipCategoryQuery || isExactChipRecommendQuery));
  const collapsedFilterBadge =
    showBoardCategoryStrip &&
    filterDockScrollHidden &&
    !isFeedLoadingForDock &&
    !isDockAwaitingEntrance &&
    !searchOpen &&
    !(isMobileBoardSearch && (isKeyboardOpen || keyboardClosingHold)) &&
    !showActiveQueryBadge
      ? selectedCategory === '__boom__'
        ? { label: '爆', tone: 'bg-rose-500/15 text-rose-400', isBoom: true }
        : selectedCategory === '__hot30__'
          ? { label: `${pushThreshold}推+`, tone: 'bg-amber-500/15 text-amber-400', isBoom: false }
          : isCustomSelectedCategory
            ? {
                label:
                  strippedMobileQuery && !isManualMatchingCategoryQuery
                    ? `[${selectedCategory}] ${strippedMobileQuery}`
                    : selectedCategory,
                tone: 'bg-[var(--accent-soft)] text-[var(--accent-strong)]',
                isBoom: false,
              }
            : mobileSearchPillBadge
              ? {
                  label: mobileSearchPillBadge.label,
                  tone:
                    mobileSearchPillBadge.tone === 'amber'
                      ? 'bg-amber-500/15 text-amber-400'
                      : 'bg-[var(--accent-soft)] text-[var(--accent-strong)]',
                  isBoom: false,
                }
              : null
      : null;

  const hotTimeWindowLabel = hotTimeWindow === '6h' ? '6h' : hotTimeWindow === '24h' ? '24h' : '3天';
  const hotSubtitle = useMemo(() => {
    if (!isHotFeed) return boardTitle;
    if (loading && articles.length === 0) return '正在直連 PTT 即時彙整…';
    if (hotMeta && hotMeta.scannedCount > 0) {
      const updated = formatRelativeAge(Math.floor(hotMeta.updatedAt / 1000));
      return `已掃描 ${hotMeta.scannedCount} 看板 · ${updated}更新`;
    }
    return '即時彙整 PTT 熱門看板高推文';
  }, [isHotFeed, boardTitle, loading, articles.length, hotMeta]);

  return (
    <div
      ref={setRootEl}
      className="@container/list relative flex h-full w-full min-w-0 flex-col overflow-hidden bg-[var(--bg-app)]"
    >
      {/* Sticky Top Header */}
      <div
        className={`pt-safe @container relative z-10 shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-md ${
          showBoardCategoryStrip ? 'md:border-b-0' : ''
        }`}
      >
        <div
          className={`flex items-center justify-between gap-x-2 gap-y-1.5 px-3 py-2 ${
            isHotFeed ? '@max-[21.5rem]:flex-wrap' : '@max-[20rem]:gap-x-1 @max-[20rem]:px-2'
          }`}
        >
          <div className={`order-1 flex min-w-0 flex-1 items-center gap-2 ${isHotFeed ? '' : '@max-[20rem]:gap-1'}`}>
            {showBackButton && !isHotFeed && (
              <button
                type="button"
                onClick={onOpenBoardsDrawer}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-primary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
                title="返回看板列表"
                aria-label="返回看板列表"
              >
                <ArrowLeft className="h-4.5 w-4.5" />
              </button>
            )}
            <div className="min-w-0 flex-1 text-left">
              <div className="flex min-w-0 items-center gap-1.5">
                <h1 className="m-0 min-w-0 text-base font-bold tracking-tight text-[var(--text-primary)]">
                  <button
                    type="button"
                    onClick={() => {
                      if (!feedScrollEl) return;
                      const targetTop = isReversedBoardList ? feedScrollEl.scrollHeight : 0;
                      if (typeof feedScrollEl.scrollTo === 'function') {
                        feedScrollEl.scrollTo({ top: targetTop, behavior: getScrollBehavior() });
                      } else {
                        feedScrollEl.scrollTop = targetTop;
                      }
                    }}
                    className="flex min-w-0 max-w-full items-center gap-1.5 text-left"
                    title={isReversedBoardList ? '點擊回到最新文章' : '點擊回到頂部'}
                  >
                    {isHotFeed && <Flame className="h-4 w-4 shrink-0 text-rose-400" />}
                    <span className="truncate">{isHotFeed ? '熱門文章' : board}</span>
                    {showActiveQueryBadge && (
                      <span className="max-w-[140px] truncate rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[0.625rem] font-medium text-[var(--accent-strong)]">
                        搜: {activeQuery}
                      </span>
                    )}
                  </button>
                </h1>
                {collapsedFilterBadge && (
                  <button
                    type="button"
                    data-testid="board-active-filter-pill"
                    onClick={revealFilterDock}
                    aria-label={`目前篩選：${collapsedFilterBadge.label}，點擊顯示篩選列`}
                    className={`minptt-pill-in inline-flex max-w-[110px] shrink-0 items-center gap-0.5 truncate rounded-full px-2 py-0.5 text-[0.625rem] font-semibold transition-[transform,opacity] active:scale-95 md:hidden ${collapsedFilterBadge.tone}`}
                  >
                    {collapsedFilterBadge.isBoom && <Flame className="h-2.5 w-2.5 shrink-0" />}
                    <span className="truncate">{collapsedFilterBadge.label}</span>
                  </button>
                )}
              </div>
              {hotSubtitle && (
                <p className="truncate text-[0.6875rem] text-[var(--text-muted)]">{hotSubtitle}</p>
              )}
            </div>
          </div>

          {isHotFeed && (
            <div
              role="group"
              aria-label="時間範圍篩選"
              className="relative order-2 inline-grid shrink-0 grid-cols-3 items-center rounded-xl bg-[var(--bg-segment-track)] p-0.5 text-[0.6875rem] font-medium @max-[21.5rem]:order-3 @max-[21.5rem]:grid @max-[21.5rem]:w-full"
            >
              <span
                aria-hidden="true"
                className="segment-active minptt-segment-indicator pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%-0.25rem)/3)] rounded-lg bg-[var(--bg-segment-active)] shadow-xs"
                style={{
                  transform: `translate3d(${
                    (hotTimeWindow === '6h' ? 0 : hotTimeWindow === '24h' ? 1 : 2) * 100
                  }%, 0, 0)`,
                }}
              />
              {(
                [
                  { id: '6h', label: '6h' },
                  { id: '24h', label: '24h' },
                  { id: '72h', label: '3天' },
                ] as const
              ).map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => setHotTimeWindow(w.id)}
                  className={`relative z-10 flex min-h-[1.875rem] min-w-[2.125rem] items-center justify-center whitespace-nowrap rounded-lg px-2 py-1 font-medium transition-colors ${
                    hotTimeWindow === w.id
                      ? 'text-[var(--accent-strong)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {w.label}
                </button>
              ))}
            </div>
          )}

          <div className={`order-3 flex shrink-0 items-center gap-0.5 @max-[21.5rem]:order-2 ${isHotFeed ? '' : '@max-[20rem]:gap-0'}`}>
            {!isHotFeed && onComposePost && (
              <button
                type="button"
                onClick={() => onComposePost(board)}
                title={`在 ${board} 板發表文章`}
                aria-label="發表文章"
                className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--accent-strong)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
              >
                <PenSquare className="h-4 w-4" />
              </button>
            )}
            {!isHotFeed && (
              <button
                type="button"
                onClick={(e) => {
                  if (!fav) triggerIconPop(e.currentTarget);
                  toggleFavorite(board);
                }}
                title={fav ? '從最愛移除' : '加入最愛'}
                aria-label={fav ? '從最愛移除' : '加入最愛'}
                className={`flex h-9 w-9 items-center justify-center rounded-xl transition active:scale-95 hover:bg-[var(--bg-hover)] ${
                  fav ? 'text-amber-400' : 'text-[var(--text-secondary)]'
                }`}
              >
                <Star className={`h-4 w-4 ${fav ? 'fill-current' : ''}`} />
              </button>
            )}
            <button
              type="button"
              onClick={() => setSearchOpen((v) => !v)}
              title={isHotFeed ? '過濾熱門文章標題或看板' : '搜尋看板文章'}
              aria-label={isHotFeed ? '過濾熱門文章' : '搜尋看板文章'}
              className={`${
                isHotFeed ? 'flex' : 'hidden md:flex'
              } h-9 w-9 items-center justify-center rounded-xl transition active:scale-95 hover:bg-[var(--bg-hover)] ${
                searchOpen || activeQuery || localHotFilter
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-strong)]'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              <Search className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleBoardRefresh}
              title="重新整理文章列表 (r)"
              aria-label="重新整理文章列表"
              className={`${
                !isHotFeed && isTwoPane
                  ? 'hidden @[22rem]:flex'
                  : isReversedBoardList
                    ? 'flex'
                    : 'hidden sm:flex'
              } h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)]`}
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            {!isHotFeed && (
              <button
                type="button"
                data-testid="board-header-more"
                onClick={() => setBoardMoreOpen(true)}
                title="看板更多功能"
                aria-label="看板更多功能"
                aria-haspopup="dialog"
                aria-expanded={boardMoreOpen}
                className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Clean Single-Row Hot Feed Bar (Left: Scope Pills | Right: 分區 / 混搭) */}
        {isHotFeed && (
          <div
            data-testid="hot-filter-strip"
            className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/60 px-3 py-2 text-xs @max-[20.5rem]:gap-1.5 @max-[20.5rem]:text-[0.71875rem]"
          >
            <div className="flex min-w-0 items-center gap-1.5 @max-[20.5rem]:gap-1">
              {hasFavorites && (
                <button
                  type="button"
                  aria-pressed={effectiveHotMode === 'favorites'}
                  onClick={() => onHotModeChange?.('favorites')}
                  className={`inline-flex min-h-[2rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 py-1 font-medium transition active:scale-95 @max-[20.5rem]:px-2.5 ${
                    effectiveHotMode === 'favorites'
                      ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                      : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Star
                    className={`h-3 w-3 shrink-0 ${
                      effectiveHotMode === 'favorites' ? 'fill-current' : 'text-amber-400'
                    }`}
                  />
                  <span>我的最愛</span>
                </button>
              )}

              <button
                type="button"
                aria-pressed={effectiveHotMode === 'all'}
                onClick={() => onHotModeChange?.('all')}
                className={`inline-flex min-h-[2rem] shrink-0 items-center whitespace-nowrap rounded-full px-3 py-1 font-medium transition active:scale-95 @max-[20.5rem]:px-2.5 ${
                  effectiveHotMode === 'all'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                全站
              </button>
            </div>

            <div
              role="group"
              aria-label="熱門文章排版"
              data-testid="hot-layout-toggle"
              className="relative inline-grid shrink-0 grid-cols-2 items-center rounded-xl bg-[var(--bg-segment-track)] p-0.5 text-xs font-medium @max-[20.5rem]:text-[0.71875rem]"
            >
              <span
                aria-hidden="true"
                className="segment-active minptt-segment-indicator pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%-0.25rem)/2)] rounded-lg bg-[var(--bg-segment-active)] shadow-xs"
                style={{
                  transform: `translate3d(${(settings.hotFeedLayout === 'mixed' ? 1 : 0) * 100}%, 0, 0)`,
                }}
              />
              {(
                [
                  { id: 'by-board', label: '分區' },
                  { id: 'mixed', label: '混搭' },
                ] as Array<{ id: HotFeedLayout; label: string }>
              ).map((opt) => {
                const active = settings.hotFeedLayout === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => updateSettings({ hotFeedLayout: opt.id })}
                    className={`relative z-10 flex min-h-[1.875rem] items-center justify-center whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition-colors @max-[20.5rem]:px-2 ${
                      active
                        ? 'text-[var(--accent-strong)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Collapsible Native PTT Search Bar (Desktop/Tablet or Instant Local Filter in Hot Feed) */}
        {searchOpen && !isMobileBoardSearch && (
          <form onSubmit={handleSubmitSearch} className="minptt-preview-in border-t border-[var(--border-subtle)] px-3 py-2">
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  ref={searchInputRef}
                  type="text"
                  aria-label={isHotFeed ? '篩選熱門文章' : '搜尋看板文章'}
                  value={isHotFeed ? localHotFilter : searchInput}
                  onChange={(e) =>
                    isHotFeed ? setLocalHotFilter(e.target.value) : setSearchInput(e.target.value)
                  }
                  onKeyDown={(e) => {
                    if (
                      e.key === 'Escape' &&
                      !e.defaultPrevented &&
                      actionSheetArticle === null &&
                      reportTarget === null &&
                      !pushThresholdSheetOpen &&
                      !boardMoreOpen &&
                      !document.querySelector('[role="dialog"], [data-testid="floor-ref-preview"]')
                    ) {
                      e.preventDefault();
                      e.stopPropagation();
                      handleClearSearch();
                      searchInputRef.current?.blur();
                    }
                  }}
                  placeholder={
                    isHotFeed
                      ? '篩選熱門文章、#AID 或網址...'
                      : '搜尋標題、author:ID、#AID 或網址...'
                  }
                  autoFocus={isVisible && !activeQuery}
                  className={`w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] py-1.5 pl-8 text-sm text-ellipsis text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-xs ${
                    (isHotFeed ? localHotFilter : searchInput) ? 'pr-9' : 'pr-3'
                  }`}
                />
                {(isHotFeed ? localHotFilter : searchInput) && (
                  <button
                    type="button"
                    onClick={handleClearSearch}
                    aria-label="清除搜尋"
                    className="absolute right-0.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {!isHotFeed && (
                <button
                  type="submit"
                  className="shrink-0 rounded-xl bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-fg)] transition hover:brightness-110"
                >
                  搜尋
                </button>
              )}
            </div>
            {parsedSearchJump && parsedSearchJump.board && onJumpToArticle && (
              <button
                type="submit"
                className="mt-2 flex w-full items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-[var(--accent-soft)] px-3 py-2 text-left text-xs font-semibold text-[var(--accent-strong)] transition active:scale-[0.99] hover:brightness-110"
              >
                <span className="flex min-w-0 items-center gap-1.5 truncate">
                  <CornerDownRight className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    直達文章：{parsedSearchJump.board} · {parsedSearchJump.aid}
                  </span>
                </span>
                <span className="font-mono-num shrink-0 text-[0.6875rem] opacity-80">開啟 ↵</span>
              </button>
            )}
            {!isHotFeed && (
              <div className="mt-1.5 flex flex-wrap gap-1.5 text-[0.6875rem]">
                {[
                  { label: '爆文 (100+)', q: 'recommend:100' },
                  { label: '推文 50+', q: 'recommend:50' },
                  { label: '推文 20+', q: 'recommend:20' },
                  { label: '依作者搜', q: 'author:' },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      const hadChipCat = chipCategoryQueryRef.current?.category ?? null;
                      chipRecommendQueryRef.current = null;
                      chipCategoryQueryRef.current = null;
                      suppressAutoOpenSearchForQueryRef.current = null;
                      setSearchInput(preset.q);
                      if (!preset.q.endsWith(':')) {
                        const presetRec = parseRecommendThreshold(preset.q);
                        setSelectedCategory((prev) => {
                          if (presetRec === 100) return '__boom__';
                          if (presetRec !== null && presetRec === pushThreshold) return '__hot30__';
                          return prev === hadChipCat || prev === '__boom__' || prev === '__hot30__' ? '__all__' : prev;
                        });
                        onSearch(preset.q);
                      }
                    }}
                    className="min-h-[2rem] rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}
            {!isHotFeed &&
              !searchInput.trim() &&
              (boardSearchHistoryChips.length > 0 || globalSearchHistoryChips.length > 0) && (
                <div className="mt-2 space-y-1.5 border-t border-[var(--border-subtle)]/70 pt-1.5">
                  {boardSearchHistoryChips.length > 0 && (
                    <SearchHistoryStrip
                      testId="board-search-history-local"
                      label={`${board} 近期搜尋`}
                      items={boardSearchHistoryChips}
                      onSelect={(item) => handleSelectSearchHistory(item.query)}
                      onRemove={(item) => handleRemoveBoardSearchHistory(item.query)}
                      onClear={handleClearBoardSearchHistory}
                    />
                  )}
                  {globalSearchHistoryChips.length > 0 && (
                    <SearchHistoryStrip
                      testId="board-search-history-global"
                      label="跨板近期搜尋"
                      items={globalSearchHistoryChips}
                      onSelect={(item) => handleSelectSearchHistory(item.query)}
                      onRemove={(item) => removeGlobalSearchEntry(item.query)}
                      onClear={() => clearGlobalSearchHistory()}
                    />
                  )}
                </div>
              )}
          </form>
        )}

      </div>

      {/* Instant Search & Popularity Dock (Regular Board):
          Single DOM node — on mobile (< md), a zero-horizontal-scroll split floating dock
          (search trigger pill + 爆 / N推+ companion pill; static categories live inside the
          expanded `BoardSearchSheet`). Promoted to a flat header bar on tablet/desktop (>= md). */}
      {showBoardCategoryStrip && (
        <div
          data-testid="board-category-dock"
          data-dock-hidden={isFilterDockHidden ? 'true' : 'false'}
          data-has-bottom-nav={hasBottomNav ? 'true' : 'false'}
          className={`board-filter-dock pointer-events-none absolute inset-x-0 bottom-0 z-10 px-2.5 pt-6 md:pointer-events-auto md:static md:inset-auto md:z-auto md:shrink-0 md:border-b md:border-[var(--border-subtle)] md:bg-[var(--bg-surface)]/95 md:p-0 md:backdrop-blur-md ${
            hasBottomNav
              ? 'pb-2'
              : 'pb-[max(0.5rem,var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))]'
          }`}
        >
          <div
            data-no-swipe="true"
            className={`board-filter-capsule w-full md:pointer-events-auto ${
              isFilterDockHidden ? 'pointer-events-none' : 'pointer-events-auto'
            }`}
          >
            <div
              ref={categoryStripRef}
              data-testid="board-category-strip"
              onScroll={syncCategoryStripFade}
              className="no-scrollbar flex w-full items-center gap-1.5 text-[0.6875rem] md:overflow-x-auto md:overflow-y-hidden md:overscroll-x-contain md:px-3 md:py-2"
            >
              {/* Mobile Bottom Search & Category Trigger Pill (< md) */}
              <div
                className={`flex min-h-[2.5rem] min-w-0 flex-1 items-center rounded-full border bg-[var(--bg-surface)]/88 p-1 shadow-[var(--filter-capsule-shadow)] backdrop-blur-md transition-colors md:hidden ${
                  mobileSearchPillBadge
                    ? 'border-[var(--accent)]/50'
                    : 'border-[var(--border-strong)]/80'
                }`}
              >
                <button
                  type="button"
                  data-testid="board-mobile-search-trigger"
                  aria-label="開啟看板搜尋與篩選"
                  onClick={handleOpenMobileSearch}
                  className="flex min-h-[2rem] min-w-0 flex-1 items-center gap-1.5 rounded-full pr-1.5 pl-2 text-left text-xs font-medium text-[var(--text-muted)] transition active:scale-[0.99]"
                >
                  <Search
                    className={`h-3.5 w-3.5 shrink-0 ${
                      mobileSearchPillBadge ? 'text-[var(--accent-strong)]' : ''
                    }`}
                  />
                  {mobileSearchPillBadge ? (
                    <span
                      className={`inline-flex max-w-full min-w-0 items-center truncate rounded-full px-2 py-0.5 text-[0.6875rem] font-semibold ${
                        mobileSearchPillBadge.tone === 'amber'
                          ? 'bg-amber-500/15 text-amber-400'
                          : 'bg-[var(--accent-soft)] text-[var(--accent-strong)]'
                      }`}
                    >
                      <span className="truncate">{mobileSearchPillBadge.label}</span>
                    </span>
                  ) : (
                    <span className="truncate">
                      {displayedCategories.length > 0 ? '搜尋或分類…' : '搜尋文章…'}
                    </span>
                  )}
                </button>
                {mobileSearchPillBadge && (
                  <button
                    type="button"
                    data-testid="board-mobile-search-clear"
                    aria-label="清除篩選"
                    onClick={handleClearMobileSearchPill}
                    className="group -my-1 -mr-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                  >
                    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--bg-elevated)] transition group-active:scale-95">
                      <X className="h-3.5 w-3.5" />
                    </span>
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={handleSelectAllCategory}
                className={`hidden min-h-[2.125rem] shrink-0 items-center rounded-full px-3 py-1.5 font-medium transition-[background-color,color,opacity] md:inline-flex ${
                  selectedCategory === '__all__'
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                全部
              </button>

              {/* Heat Companion Pill (grouped frosted pill on < md, flat separate pills on >= md) */}
              <div className="flex min-h-[2.5rem] shrink-0 items-center gap-0.5 rounded-full border border-[var(--border-strong)]/80 bg-[var(--bg-surface)]/88 p-1 shadow-[var(--filter-capsule-shadow)] backdrop-blur-md md:min-h-0 md:gap-1.5 md:rounded-none md:border-0 md:bg-transparent md:p-0 md:shadow-none md:backdrop-blur-none">
                <button
                  type="button"
                  aria-pressed={selectedCategory === '__boom__'}
                  onClick={() => handleToggleRecommendChip('__boom__', 100)}
                  className={`inline-flex min-h-[2rem] shrink-0 items-center gap-0.5 rounded-full px-2.5 py-1 font-medium transition-[background-color,color,opacity] md:min-h-[2.125rem] md:px-3 md:py-1.5 ${
                    selectedCategory === '__boom__'
                      ? 'bg-rose-600 text-white'
                      : 'bg-transparent text-rose-400 hover:bg-rose-500/15 md:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <Flame className="h-3 w-3" />
                  爆
                </button>
                <span
                  aria-hidden="true"
                  className={`h-3.5 w-px shrink-0 bg-[var(--border-strong)]/70 transition-opacity md:hidden ${
                    selectedCategory === '__boom__' || selectedCategory === '__hot30__'
                      ? 'opacity-0'
                      : 'opacity-100'
                  }`}
                />
                <div
                  className={`inline-flex min-h-[2rem] shrink-0 items-center overflow-hidden rounded-full transition-[background-color,color] md:min-h-[2.125rem] ${
                    selectedCategory === '__hot30__'
                      ? 'bg-amber-500 text-[var(--accent-fg)]'
                      : 'bg-transparent text-amber-400 md:bg-[var(--bg-elevated)]'
                  }`}
                >
                  <button
                    type="button"
                    data-testid="board-push-threshold-pill"
                    aria-pressed={selectedCategory === '__hot30__'}
                    onClick={() => handleToggleRecommendChip('__hot30__', pushThreshold)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setPushThresholdSheetOpen(true);
                    }}
                    className={`inline-flex min-h-[2rem] items-center py-1 pr-1.5 pl-2.5 font-medium transition-[background-color,color,filter] md:min-h-[2.125rem] md:py-1.5 md:pl-3 ${
                      selectedCategory === '__hot30__' ? 'hover:brightness-95' : 'hover:bg-amber-500/15'
                    }`}
                  >
                    {pushThreshold}推+
                  </button>
                  <button
                    type="button"
                    data-testid="board-push-threshold-trigger"
                    aria-label={`調整 ${board} 推數篩選門檻`}
                    aria-haspopup="dialog"
                    title="自訂此板推數門檻"
                    onClick={() => setPushThresholdSheetOpen(true)}
                    className={`inline-flex min-h-[2rem] items-center justify-center border-l py-1 pr-2 pl-1 transition-[background-color,color,filter] md:min-h-[2.125rem] md:py-1.5 ${
                      selectedCategory === '__hot30__'
                        ? 'border-current/20 hover:brightness-95'
                        : 'border-amber-500/20 hover:bg-amber-500/15'
                    }`}
                  >
                    <ChevronUp className="h-3 w-3 opacity-80 md:hidden" aria-hidden="true" />
                    <ChevronDown className="hidden h-3 w-3 opacity-80 md:block" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {displayedCategories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => handleSelectCategoryChip(cat)}
                  className={`hidden min-h-[2.125rem] shrink-0 items-center rounded-full px-3 py-1.5 font-medium transition-[background-color,color,opacity] md:inline-flex ${
                    categoriesMatch(selectedCategory, cat)
                      ? 'bg-[var(--text-primary)] text-[var(--bg-app)]'
                      : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Main Scrollable Feed (Pull-to-Refresh + Scroll Preservation + Infinite Scroll) */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {/* Zero-shift hairline indeterminate progress bar right beneath active top chrome */}
        {!requiresOver18 && loading && (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5">
            <LoadingProgressBar label={articles.length > 0 ? '正在更新列表' : '載入文章列表中'} />
          </div>
        )}
        {isHotFeed && hasPendingHotUpdate && onApplyPendingHotUpdate && (
          <div className="pointer-events-none absolute inset-x-0 top-2.5 z-20 flex justify-center px-3">
            <button
              type="button"
              onClick={onApplyPendingHotUpdate}
              className="minptt-fade-in pointer-events-auto inline-flex min-h-[2.25rem] items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-xs font-bold text-[var(--accent-fg)] shadow-lg transition active:scale-95 hover:brightness-110"
            >
              <ArrowUp className="h-3.5 w-3.5 shrink-0" />
              <span>有最新熱門文章 · 點擊更新</span>
            </button>
          </div>
        )}
        <div
          ref={setFeedScrollEl}
          data-testid="article-list-scroll"
          style={{ overflowAnchor: isReversedBoardList ? 'none' : 'auto' }}
          onScroll={(e) => {
            const el = e.currentTarget;
            const st = el.scrollTop;
            // Ignore stale scrollTop=0 emitted by WebKit right as display:none is lifted
            if (pendingRestoreTopRef.current !== null && st === 0) return;
            const canPersistNormalScroll =
              normalScrollStateRef.current?.scrollKey === scrollKey &&
              normalScrollStateRef.current.wasVisible &&
              !(loading && articles.length === 0);
            const isReversedKeyboardClamping =
              isReversedBoardList &&
              (isKeyboardOpen || readKeyboardOpenState() || pendingReversedKeyboardRestoreRef.current);
            if (
              isVisible &&
              !isReversedKeyboardClamping &&
              (isReversedBoardList
                ? reversedInitialSettledKeyRef.current === scrollKey
                : canPersistNormalScroll)
            ) {
              setScrollPos(scrollKey, st);
              if (isReversedBoardList) {
                recordRestingReversedScroll(el, scrollKey, selectedCategory);
              }
            }
            if (isVisible && isReversedBoardList && reversedInitialSettledKeyRef.current === scrollKey) {
              // Capture the top-visible anchor near the top prepend zone or while a prepend is
              // in flight; clear any stale anchor when scrolling past 320px so unexpected prepends
              // fall back cleanly to the scrollHeight delta instead of snapping back up.
              const shouldTrackAnchor =
                st <= 320 || loadingMoreRef.current || pendingPrependScrollHeightRef.current !== null;
              if (shouldTrackAnchor) {
                if (reversedAnchorRafRef.current === null) {
                  reversedAnchorDirtyRef.current = false;
                  reversedAnchorRef.current = captureTopVisibleArticleAnchor(el);
                  reversedAnchorRafRef.current = requestAnimationFrame(() => {
                    reversedAnchorRafRef.current = null;
                    if (reversedAnchorDirtyRef.current) {
                      reversedAnchorDirtyRef.current = false;
                      if (
                        el.scrollTop <= 320 ||
                        loadingMoreRef.current ||
                        pendingPrependScrollHeightRef.current !== null
                      ) {
                        reversedAnchorRef.current = captureTopVisibleArticleAnchor(el);
                      } else {
                        reversedAnchorRef.current = null;
                      }
                    }
                  });
                } else {
                  reversedAnchorDirtyRef.current = true;
                }
              } else {
                if (reversedAnchorRafRef.current !== null) {
                  cancelAnimationFrame(reversedAnchorRafRef.current);
                  reversedAnchorRafRef.current = null;
                }
                reversedAnchorDirtyRef.current = false;
                reversedAnchorRef.current = null;
              }
              if (pendingPrependScrollHeightRef.current !== null) {
                pendingPrependScrollHeightRef.current = el.scrollHeight;
              }
            }
            if (
              (pendingPullUpAnchorRef.current || pendingAutoFillAnchorRef.current) &&
              el.clientHeight > 0 &&
              el.scrollHeight - st - el.clientHeight > 120
            ) {
              pendingPullUpAnchorRef.current = null;
              pendingAutoFillAnchorRef.current = null;
            }
            onScrollTopChange?.(st);
            if (
              showBoardCategoryStrip &&
              isVisible &&
              !searchOpen &&
              !(isMobileBoardSearch && (isKeyboardOpen || keyboardClosingHold)) &&
              (!isReversedBoardList || reversedInitialSettledKeyRef.current === scrollKey)
            ) {
              const prevDock = filterDockScrollRef.current;
              const nextDock = stepFilterDockScrollVisibility(prevDock, {
                scrollTop: st,
                scrollHeight: el.scrollHeight,
                clientHeight: el.clientHeight,
                reversed: isReversedBoardList,
              });
              filterDockScrollRef.current = nextDock;
              if (nextDock.hidden !== prevDock.hidden) {
                setFilterDockScrollHidden(nextDock.hidden);
              }
            }
            if (isReversedBoardList && st > 320 && reversedZeroGrowthRef.current.lastVisibleCount >= 0) {
              reversedZeroGrowthRef.current = {
                key: normalAutoFillKeyRef.current,
                count: 0,
                lastVisibleCount: -1,
              };
              if (reversedZeroGrowthCapped) setReversedZeroGrowthCapped(false);
            }
            if (
              isReversedBoardList &&
              isVisible &&
              hasMore &&
              !loadingMore &&
              !loading &&
              !requiresOver18 &&
              !loadMoreError &&
              visibleArticles.length > 0 &&
              reversedInitialSettledKeyRef.current === scrollKey &&
              st <= 240
            ) {
              const isUnfilledViewport =
                (el.clientHeight > 0 && el.scrollHeight <= el.clientHeight + 160) ||
                (el.clientHeight === 0 && visibleArticles.length < 12);
              if (
                isUnfilledViewport &&
                autoFillCountRef.current.scrollKey === scrollKey &&
                autoFillCountRef.current.count >= 3
              ) {
                return;
              }
              requestReversedLoadMore({ countAsAutoFill: isUnfilledViewport });
            }
          }}
          className="flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain"
        >
        {!isReversedBoardList && (
          <PullToRefreshIndicator
            pullDistance={ptr.pullDistance}
            state={ptr.state}
            isDragging={ptr.isDragging}
          />
        )}
        {/* 18+ Verification Gate */}
        {requiresOver18 && (
          <div className="flex h-full items-center justify-center p-6">
            <div className="max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center shadow-xl">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400">
                <ShieldAlert className="h-6 w-6" />
              </div>
              <h2 className="text-base font-bold text-[var(--text-primary)]">
                看板「{board}」包含十八歲以上內容
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                依 PTT 看板分級規定，進入本看板需確認您已年滿十八歲。確認後 MinPtt 會儲存在本機設定中，下次不再重複詢問。
              </p>
              <button
                type="button"
                onClick={onConfirmOver18}
                className="mt-5 w-full rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition hover:brightness-110"
              >
                我已年滿 18 歲，進入看板
              </button>
            </div>
          </div>
        )}

        {/* Swipeable + Directional Slide Feed Content (Hot: 我的最愛 ⇄ 全站) */}
        {!requiresOver18 && (
        <div
          data-swipe-drag-container={isHotFeed ? 'true' : undefined}
          style={isHotFeed ? hotSwipe.swipeStyle : undefined}
        >
          <div
            ref={hotTabSlideElRef}
            data-hot-tab-slide={isHotFeed ? hotTabSlide.direction ?? 'none' : undefined}
            data-pullup-offset={isReversedBoardList ? pullUpOffset : undefined}
            style={
              isReversedBoardList
                ? {
                    ...(pullUpOffset > 0
                      ? { transform: `translate3d(0, -${pullUpOffset}px, 0)` }
                      : {}),
                    transition:
                      pullUp.isDragging || prefersReducedMotion()
                        ? 'none'
                        : `transform 200ms ${EASE_OUT_EXPO}`,
                  }
                : undefined
            }
            className={
              showBoardCategoryStrip
                ? hasBottomNav
                  ? 'pb-[3.75rem] md:pb-0'
                  : 'pb-[calc(3.75rem+var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] md:pb-0'
                : undefined
            }
          >
        {/* Error Box (TOP in normal mode) */}
        {!isReversedBoardList && error && (
          <div
            data-testid="article-list-error"
            className="m-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-center text-xs text-rose-300"
          >
            <p>{error}</p>
            <button
              type="button"
              onClick={handleBoardRefresh}
              className="mt-2 min-h-[2.25rem] rounded-lg bg-rose-500/20 px-3.5 py-1.5 font-medium text-rose-200 hover:bg-rose-500/30"
            >
              重試
            </button>
          </div>
        )}

        {/* Loading Skeleton */}
        {!requiresOver18 && loading && articles.length === 0 && (
          <div className="relative min-h-[26rem]">
            <div
              aria-hidden="true"
              className="minptt-skeleton-fade divide-y divide-[var(--border-subtle)] select-none"
            >
              {LIST_SKELETON_ROWS.map(([titleWidth, metaWidth], i) => (
                <div key={i} className="flex items-center gap-2 py-3 pl-2.5 pr-3">
                  <div className="flex w-[calc(2.25rem*var(--list-font-scale,1))] shrink-0 flex-col items-center gap-1">
                    <div className="minptt-skeleton h-2.5 w-6 rounded-sm" />
                    <div className="minptt-skeleton h-3.5 w-5 rounded-sm" />
                  </div>
                  <div className="flex-1 space-y-2">
                    <div
                      style={{ width: titleWidth }}
                      className="minptt-skeleton h-4 rounded"
                    />
                    <div className="flex items-center gap-2">
                      <div
                        style={{ width: metaWidth }}
                        className="minptt-skeleton h-3 rounded"
                      />
                      {!isHotFeed && (
                        <div className="minptt-skeleton ml-auto h-3 w-9 shrink-0 rounded" />
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="pointer-events-none absolute inset-x-0 top-24 z-10 flex justify-center px-4">
              <ProgressiveLoadingCard
                active
                testId="article-list-loading-status"
                resetKey={isHotFeed ? `${board}:${effectiveHotMode}` : `${board}:${activeQuery}`}
                label={isHotFeed ? '載入熱門文章中…' : '載入看板文章中…'}
                onRetry={handleBoardRefresh}
                onBack={showBackButton && !isHotFeed ? onOpenBoardsDrawer : undefined}
                backLabel="返回看板"
              />
            </div>
          </div>
        )}

        {/* Top Infinite-Scroll Sentinel & Lightweight Loading/Error Status (TOP in reversed mode, reserved height to prevent jump) */}
        {isReversedBoardList && hasMore && articles.length > 0 && (
          <div
            ref={topLoadMoreSentinelRef}
            data-testid="article-list-load-more"
            aria-live="polite"
            className="flex min-h-[2.25rem] w-full items-center justify-center gap-2 px-3 py-1.5 text-[0.71875rem] font-medium text-[var(--text-muted)]"
          >
            {loadingMore ? (
              <>
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-strong)]" />
                <span>載入更舊文章中…</span>
              </>
            ) : loadMoreError ? (
              <>
                <span className="min-w-0 truncate text-rose-300">{loadMoreError}</span>
                <button
                  type="button"
                  data-testid="article-list-load-more-retry"
                  onClick={handleTriggerLoadMore}
                  className="shrink-0 rounded-lg bg-rose-500/20 px-2.5 py-1 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/30 active:scale-95"
                >
                  重試
                </button>
              </>
            ) : !loading &&
              (reversedManualFallback ||
                reversedZeroGrowthCapped ||
                visibleArticles.length === 0) ? (
              <button
                type="button"
                data-testid="article-list-load-more-manual"
                onClick={() => {
                  requestReversedLoadMore({ force: true });
                }}
                className="min-h-[2rem] rounded-lg bg-[var(--bg-elevated)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                載入更舊文章
              </button>
            ) : null}
          </div>
        )}

        {/* Collapsible Pinned Announcements (TOP in normal mode) */}
        {!isReversedBoardList && !requiresOver18 && visiblePinnedArticles.length > 0 && !activeQuery && (
          <div
            data-testid="pinned-articles-section"
            className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/60"
          >
            <button
              type="button"
              onClick={() => setShowPinned((v) => !v)}
              className="flex min-h-[2.5rem] w-full items-center justify-between px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <span className="flex items-center gap-1.5">
                <Pin className="h-3.5 w-3.5 text-amber-400" />
                置底公告（{visiblePinnedArticles.length}）
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform duration-200 ${
                  showPinned ? 'rotate-180' : ''
                }`}
              />
            </button>
            {showPinned && (
              <div className="minptt-preview-in divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                {visiblePinnedArticles.map((art) => {
                  const canonicalKey = makeArticleKey(art.board, art.id);
                  const selected =
                    normalizedSelectedKey !== null && canonicalKey === normalizedSelectedKey;
                  const read = isRead(art.board, art.id);
                  return (
                    <PinnedArticleRow
                      key={`${art.board}:${art.id}`}
                      article={art}
                      selected={selected}
                      lastVisited={!selected && canonicalKey === activeLastVisitedKey}
                      read={read}
                      newPushBadge={getNewPushBadge(art, read, selected)}
                      fontSize={settings.fontSize}
                      onSelect={handleSelectRow}
                      onOpenActions={handleOpenActions}
                      onLongPressTouchEnd={handleLongPressTouchEnd}
                    />
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Skipped 18+ Boards Banner in Hot Feed */}
        {visibleSkippedOver18Boards.length > 0 && (
          <div className="flex items-center justify-between gap-2 border-b border-amber-500/20 bg-amber-500/10 px-3.5 py-2 text-[0.6875rem] text-amber-200">
            <span className="min-w-0 truncate">
              已略過 {visibleSkippedOver18Boards.slice(0, 2).join('、')}
              {visibleSkippedOver18Boards.length > 2
                ? ` 等 ${visibleSkippedOver18Boards.length} 個`
                : ''}{' '}
              18+ 看板
            </span>
            <button
              type="button"
              onClick={onConfirmOver18}
              className="shrink-0 rounded-lg bg-amber-400 px-2.5 py-1 text-[0.6875rem] font-bold text-[var(--accent-fg)] transition hover:brightness-110"
            >
              滿 18 歲並納入
            </button>
          </div>
        )}

        {/* Non-blocking notice when directly viewing a hidden board (#79) */}
        {!isHotFeed && isBlockedBoard(board) && (
          <div
            data-testid="blocked-board-banner"
            className="flex items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/10 px-3.5 py-2 text-[0.75rem] text-amber-300"
          >
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">此看板已設為隱藏，仍可繼續瀏覽</span>
            </span>
            <button
              type="button"
              data-testid="blocked-board-banner-unblock"
              onClick={() => removeBlockedBoard(board)}
              className="shrink-0 rounded-lg bg-amber-500/20 px-2.5 py-1 text-[0.6875rem] font-semibold text-amber-200 transition hover:bg-amber-500/30 active:scale-95"
            >
              解除隱藏
            </button>
          </div>
        )}

        {/* Hidden Blacklist Notice */}
        {hiddenCount > 0 && (
          <div className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-[0.6875rem] text-[var(--text-muted)]">
            <EyeOff className="h-3 w-3" />
            已依黑名單隱藏 {hiddenCount} 篇文章
          </div>
        )}

        {/* Article Rows (Mixed Flat List or Grouped-by-Board Sections) */}
        {!requiresOver18 && visibleArticles.length > 0 && (
          isGroupedHotView ? (
            <div className="no-touch-callout select-none space-y-[10px] px-[6px] py-[9px]">
              {hotBoardGroups.map((group) => (
                <HotGroupedSection
                  key={group.key}
                  group={group}
                  isExpanded={Boolean(expandedHotGroups[group.key])}
                  selectedArticleKey={
                    normalizedSelectedKey &&
                    normalizedSelectedKey.startsWith(`${group.key}:`)
                      ? normalizedSelectedKey
                      : null
                  }
                  lastVisitedArticleKey={
                    activeLastVisitedKey &&
                    activeLastVisitedKey.startsWith(`${group.key}:`)
                      ? activeLastVisitedKey
                      : null
                  }
                  activeThreadKey={
                    activeThreadKey && activeThreadKey.startsWith(`${group.key}\0`)
                      ? activeThreadKey
                      : null
                  }
                  isRead={isRead}
                  isBookmarked={isBookmarked}
                  getNewPushBadge={showNewPushIndicator ? getNewPushBadge : undefined}
                  fontSize={settings.fontSize}
                  autoLoadImages={showHotThumbnails}
                  hotThumbs={hotThumbs}
                  brokenThumbs={brokenThumbs}
                  onOpenBoard={handleOpenHotGroupBoard}
                  onToggleExpand={handleToggleHotGroupExpand}
                  onSelect={handleSelectRow}
                  onOpenActions={handleOpenActions}
                  onLongPressTouchEnd={handleLongPressTouchEnd}
                  onThumbError={handleThumbError}
                />
              ))}
            </div>
          ) : (
            <div
              data-testid="article-list-items"
              className="no-touch-callout select-none divide-y divide-[var(--border-subtle)]"
            >
              {displayedArticles.map((art) => {
                const rowKey = `${art.board}:${art.id}`;
                const canonicalKey = makeArticleKey(art.board, art.id);
                const selected =
                  normalizedSelectedKey !== null && canonicalKey === normalizedSelectedKey;
                const sameThreadRole = getSameThreadRole(art, selected, activeThreadKey);
                const read = isRead(art.board, art.id);
                const bookmarked = isBookmarked(art.board, art.id);
                const thumbKey = isHotFeed ? getThumbCacheKey(art.board, art.id) : '';
                const thumbUrl =
                  isHotFeed && showHotThumbnails && !brokenThumbs[thumbKey]
                    ? hotThumbs[thumbKey]
                    : undefined;

                return (
                  <ArticleRow
                    key={rowKey}
                    article={art}
                    selected={selected}
                    lastVisited={!selected && canonicalKey === activeLastVisitedKey}
                    sameThreadRole={sameThreadRole}
                    read={read}
                    newPushBadge={getNewPushBadge(art, read, selected)}
                    bookmarked={bookmarked}
                    isHotFeed={isHotFeed}
                    disableContentVisibility={isReversedBoardList}
                    reserveThumbHeight={isHotFeed && showHotThumbnails}
                    fontSize={settings.fontSize}
                    thumbKey={thumbKey}
                    thumbUrl={thumbUrl}
                    onSelect={handleSelectRow}
                    onOpenActions={handleOpenActions}
                    onLongPressTouchEnd={handleLongPressTouchEnd}
                    onThumbError={handleThumbError}
                  />
                );
              })}
            </div>
          )
        )}

        {/* Empty Filter Result */}
        {!requiresOver18 && !loading && articles.length > 0 && visibleArticles.length === 0 && (
          <div className="px-4 py-12 text-center text-xs text-[var(--text-muted)]">
            {isHotFeed ? (
              <div className="space-y-3">
                <p>
                  {effectiveHotMode === 'favorites'
                    ? hasWiderFavoriteArticles
                      ? `近 ${hotTimeWindowLabel} 內最愛看板沒有熱門文章。`
                      : '目前最愛看板在近期沒有符合的熱門文章。'
                    : hotTimeWindow === '6h'
                      ? '近 6 小時內沒有符合的熱門文章，可切換到 24h 或 3天 查看。'
                      : '目前篩選條件下沒有文章，試著清除關鍵字或切換時間範圍。'}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {hotTimeWindow !== '72h' && (
                    <button
                      type="button"
                      onClick={() => setHotTimeWindow('72h')}
                      className="rounded-full bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                    >
                      切換到 3天
                    </button>
                  )}
                  {effectiveHotMode === 'favorites' && onHotModeChange && (
                    <button
                      type="button"
                      onClick={() => onHotModeChange('all')}
                      className="rounded-full bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-fg)] transition hover:brightness-110"
                    >
                      改看全站熱門
                    </button>
                  )}
                </div>
              </div>
            ) : (
              '目前篩選條件下沒有文章，試著切回「全部」或清除關鍵字。'
            )}
          </div>
        )}

        {!requiresOver18 && !loading && !error && articles.length === 0 && (
          <div className="px-4 py-12 text-center text-xs text-[var(--text-muted)]">
            {isHotFeed
              ? '目前沒有可顯示的熱門文章，下拉重新整理再試一次。'
              : activeQuery ? (
                  <div className="space-y-3">
                    <p>
                      找不到符合「
                      {exactRecommendThreshold === 100
                        ? '爆文 (100+)'
                        : exactRecommendThreshold !== null && exactRecommendThreshold === pushThreshold
                          ? `${pushThreshold}推+`
                          : isExactChipCategoryQuery
                            ? `[${selectedCategory}]`
                            : activeQuery}
                      」的文章
                    </p>
                    <button
                      type="button"
                      data-testid="article-list-empty-reset"
                      onClick={
                        !searchOpen &&
                        (isExactChipCategoryQuery ||
                          (exactRecommendThreshold !== null &&
                            (exactRecommendThreshold === 100 || exactRecommendThreshold === pushThreshold)))
                          ? handleSelectAllCategory
                          : handleClearSearch
                      }
                      className="rounded-full bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                    >
                      {!searchOpen &&
                      (isExactChipCategoryQuery ||
                        (exactRecommendThreshold !== null &&
                          (exactRecommendThreshold === 100 || exactRecommendThreshold === pushThreshold)))
                        ? '切回全部'
                        : '清除搜尋'}
                    </button>
                  </div>
                ) : (
                  '目前沒有可顯示的文章'
                )}
          </div>
        )}

        {/* Collapsible Pinned Announcements (BOTTOM in reversed mode — classic PTT 置底公告) */}
        {isReversedBoardList && !requiresOver18 && visiblePinnedArticles.length > 0 && !activeQuery && (
          <div
            ref={pinnedBottomSectionRef}
            data-testid="pinned-articles-section"
            className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/60"
          >
            <button
              type="button"
              onClick={() => setShowPinned((v) => !v)}
              className="flex min-h-[2.5rem] w-full items-center justify-between px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <span className="flex items-center gap-1.5">
                <Pin className="h-3.5 w-3.5 text-amber-400" />
                置底公告（{visiblePinnedArticles.length}）
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform duration-200 ${
                  showPinned ? 'rotate-180' : ''
                }`}
              />
            </button>
            {showPinned && (
              <div className="minptt-preview-in divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                {visiblePinnedArticles.map((art) => {
                  const canonicalKey = makeArticleKey(art.board, art.id);
                  const selected =
                    normalizedSelectedKey !== null && canonicalKey === normalizedSelectedKey;
                  const read = isRead(art.board, art.id);
                  return (
                    <PinnedArticleRow
                      key={`${art.board}:${art.id}`}
                      article={art}
                      selected={selected}
                      lastVisited={!selected && canonicalKey === activeLastVisitedKey}
                      read={read}
                      newPushBadge={getNewPushBadge(art, read, selected)}
                      fontSize={settings.fontSize}
                      onSelect={handleSelectRow}
                      onOpenActions={handleOpenActions}
                      onLongPressTouchEnd={handleLongPressTouchEnd}
                    />
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Error Box (BOTTOM in reversed mode so it stays visible near newest articles) */}
        {isReversedBoardList && error && (
          <div
            data-testid="article-list-error"
            className="m-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-center text-xs text-rose-300"
          >
            <p>{error}</p>
            <button
              type="button"
              onClick={handleBoardRefresh}
              className="mt-2 min-h-[2.25rem] rounded-lg bg-rose-500/20 px-3.5 py-1.5 font-medium text-rose-200 hover:bg-rose-500/30"
            >
              重試
            </button>
          </div>
        )}

        {/* Load Older Pagination Button + Infinite Scroll Sentinel (BOTTOM in normal mode) */}
        {!isReversedBoardList && hasMore && articles.length > 0 && (
          <div
            ref={loadMoreSentinelRef}
            data-testid="article-list-load-more"
            className="p-4 text-center"
          >
            {loadMoreError && !loadingMore ? (
              <div className="mx-auto flex max-w-xs flex-col items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
                <p>{loadMoreError}</p>
                <button
                  type="button"
                  data-testid="article-list-load-more-retry"
                  onClick={handleTriggerLoadMore}
                  className="min-h-[2.25rem] rounded-lg bg-rose-500/20 px-3.5 py-1.5 font-semibold text-rose-200 transition hover:bg-rose-500/30 active:scale-95"
                >
                  重試
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleTriggerLoadMore}
                disabled={loadingMore}
                className="w-full max-w-xs rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-xs font-semibold text-[var(--text-primary)] transition active:scale-[0.98] hover:bg-[var(--bg-elevated)] disabled:opacity-50"
              >
                {loadingMore ? '正在載入更舊文章…' : '載入更舊文章'}
              </button>
            )}
          </div>
        )}
          </div>
        </div>
        )}
        </div>
        {/* Bottom Pull-Up Indicator overlay (uses transform so scrollport never shrinks or clips newest row) */}
        {isReversedBoardList && !requiresOver18 && (
          <div
            data-testid="reversed-pullup-overlay"
            aria-hidden={!isPullUpIndicatorVisible}
            style={{
              height: `${PULL_UP_OVERLAY_HEIGHT_PX}px`,
              transform: `translate3d(0, ${
                isPullUpIndicatorVisible
                  ? Math.max(0, PULL_UP_OVERLAY_HEIGHT_PX - pullUpIndicatorHeight)
                  : PULL_UP_OVERLAY_HEIGHT_PX
              }px, 0)`,
              transition:
                pullUp.isDragging || prefersReducedMotion()
                  ? 'none'
                  : `transform 200ms ${EASE_OUT_EXPO}`,
            }}
            className={`pointer-events-none absolute inset-x-0 z-10 flex items-center justify-center overflow-hidden bg-[var(--bg-app)]/95 ${
              hasBottomNav
                ? 'bottom-0'
                : 'bottom-[var(--safe-area-bottom,env(safe-area-inset-bottom,0px))]'
            } ${isPullUpIndicatorVisible ? 'backdrop-blur-xs' : 'invisible'}`}
          >
            {isPullUpIndicatorVisible && (
              <div
                data-testid="reversed-pullup-indicator"
                data-pull-state={pullUpEffectiveState}
                className="flex items-center gap-1.5 text-[0.71875rem] font-medium text-[var(--text-secondary)]"
              >
                {isPullUpRefreshing ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-strong)]" />
                    <span>正在更新最新文章…</span>
                  </>
                ) : (
                  <>
                    <ArrowUp
                      className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${
                        isPullUpReady
                          ? 'rotate-180 text-[var(--accent-strong)]'
                          : 'text-[var(--text-muted)]'
                      }`}
                    />
                    <span className={isPullUpReady ? 'text-[var(--accent-strong)]' : ''}>
                      {isPullUpReady ? '放開載入最新文章' : '繼續上拉更新文章'}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Standalone toast fallback when rendered outside app-level ToastProvider */}
      <ToastHost
        standaloneScope={toastScope}
        hasSideRail={!hasBottomNav}
        extraBottomOffset={showBoardCategoryStrip}
      />

      {/* Mobile Bottom Board Search & Category Sheet (< md) */}
      {isVisible && isMobileBoardSearch && searchOpen && (
        <BoardSearchSheet
          board={board}
          isVisible={isVisible}
          value={searchInput}
          onChange={setSearchInput}
          onSubmit={handleSubmitSearch}
          onClose={handleCloseMobileSearch}
          onClearDraft={handleClearMobileSearchDraft}
          onInsertPrefix={handleInsertMobileSearchPrefix}
          inputRef={searchInputRef}
          pushThreshold={pushThreshold}
          selectedCategory={selectedCategory}
          activeRecommendThreshold={inlineRecommendThreshold}
          categories={displayedCategories}
          onSelectRecommend={handleSelectMobileSearchRecommend}
          onSelectCategory={handleSelectMobileSearchCategory}
          parsedJump={mobileParsedJump}
          onJumpSubmit={mobileParsedJump ? handleJumpFromMobileSearch : undefined}
          boardHistory={boardSearchHistoryChips}
          globalHistory={globalSearchHistoryChips}
          onSelectHistory={handleSelectSearchHistory}
          onRemoveBoardHistory={handleRemoveBoardSearchHistory}
          onClearBoardHistory={handleClearBoardSearchHistory}
          onRemoveGlobalHistory={removeGlobalSearchEntry}
          onClearGlobalHistory={clearGlobalSearchHistory}
        />
      )}

      {/* Per-Board Custom Push Threshold Sheet (#56) */}
      {isVisible && !isHotFeed && pushThresholdSheetOpen && (
        <PushThresholdSheet
          key={boardLower}
          board={board}
          value={pushThreshold}
          isVisible={isVisible}
          onApply={(next) => handleSavePushThreshold(next, true)}
          onReset={() => handleSavePushThreshold(DEFAULT_BOARD_PUSH_THRESHOLD, false)}
          onClose={() => setPushThresholdSheetOpen(false)}
        />
      )}

      {/* Board Header More Sheet (#79) */}
      {isVisible && !isHotFeed && boardMoreOpen && (
        <BoardMoreSheet
          board={board}
          boardTitle={boardTitle}
          isBlocked={isBlockedBoard(board)}
          loading={loading}
          swipe={boardMoreSwipe}
          onToggleBlock={() => {
            if (isBlockedBoard(board)) removeBlockedBoard(board);
            else addBlockedBoard(board);
          }}
          onRefresh={handleBoardRefresh}
          onOpenExternal={() =>
            void openExternalUrl(`https://www.ptt.cc/bbs/${encodeURIComponent(board)}/index.html`)
          }
          onClose={closeBoardMore}
        />
      )}

      {/* Long-Press / Right-Click Article Action Bottom Sheet (isolated useBbsSession) */}
      {isVisible && actionSheetArticle && (
        <ArticleActionSheet
          key={`${actionSheetArticle.board}:${actionSheetArticle.id}`}
          article={actionSheetArticle}
          isHotFeed={isHotFeed}
          isReversedBoardList={isReversedBoardList}
          isVisible={isVisible}
          bookmarked={isBookmarked(actionSheetArticle.board, actionSheetArticle.id)}
          isBlockedAuthor={isBlockedAuthor}
          onToggleBookmark={toggleBookmark}
          onMarkReadUpTo={
            !isHotFeed &&
            !activeQuery &&
            !actionSheetArticle.isDeleted &&
            parseArticleTimestamp(actionSheetArticle.id) !== null &&
            !pinnedArticles.some(
              (p) =>
                p.board.toLowerCase() === actionSheetArticle.board.toLowerCase() &&
                p.id === actionSheetArticle.id,
            )
              ? handleMarkReadUpTo
              : undefined
          }
          onAddBlockedAuthor={addBlockedAuthor}
          onRemoveBlockedAuthor={removeBlockedAuthor}
          onReportArticle={(art) => {
            const shareUrl =
              art.url ||
              (isValidArticleId(art.id)
                ? `https://www.ptt.cc/bbs/${encodeURIComponent(art.board)}/${encodeURIComponent(art.id)}.html`
                : undefined);
            setReportTarget({
              kind: 'article',
              board: art.board,
              articleId: art.id,
              aid: art.aid?.trim() || articleIdToAid(art.id) || undefined,
              title: art.title,
              authorId: art.author && art.author !== '-' ? art.author.trim() : undefined,
              url: shareUrl,
            });
          }}
          onSearch={onSearch}
          onEditArticle={onEditArticle}
          onArticleDeleted={onArticleDeleted}
          onNotify={notify}
          onClose={closeActionSheet}
        />
      )}
      {/* Report / Hide Objectionable Content Modal (App Store Guideline 1.2) */}
      {isVisible && reportTarget && (
        <ErrorBoundary
          variant="modal"
          title="檢舉視窗載入失敗"
          onClose={() => setReportTarget(null)}
        >
          <React.Suspense fallback={null}>
            <ReportContentModal
              target={reportTarget}
              canBlockAuthor={Boolean(reportTarget.authorId)}
              authorAlreadyBlocked={Boolean(
                reportTarget.authorId && isBlockedAuthor(reportTarget.authorId),
              )}
              onConfirm={({ alsoBlockAuthor }) => {
                hideArticle(reportTarget.board, reportTarget.articleId);
                if (alsoBlockAuthor && reportTarget.authorId) {
                  addBlockedAuthor(reportTarget.authorId);
                  notify('ok', `已隱藏文章並封鎖作者 ${reportTarget.authorId}`);
                } else {
                  notify('ok', '已隱藏此篇文章');
                }
              }}
              onClose={() => setReportTarget(null)}
            />
          </React.Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
});

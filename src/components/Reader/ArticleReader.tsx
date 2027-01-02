import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowUp,
  BarChart3,
  Bookmark,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  CornerDownLeft,
  EyeOff,
  Globe,
  Highlighter,
  Layers,
  Loader2,
  MessageSquare,
  Monitor,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  RefreshCw,
  Share2,
  ShieldAlert,
  ThumbsDown,
  ThumbsUp,
  User,
  X,
} from 'lucide-react';
import type {
  ArticleDetail,
  ArticleRatingInfo,
  ArticleSummary,
  PushItem,
  PushTag,
  VoteDetailItem,
} from '../../../shared/types';
import { isValidArticleId } from '../../../shared/aid';
import { getImageFallbackCandidates, isSameUserId } from '../../../shared/pttParserCore';
import { invalidateArticleCache } from '../../api/pttApi';
import {
  getDetailPushScoreBucket,
  hasReliableDetailPushScore,
} from '../../store/appStorePersistence';
import {
  useAppModeration,
  useAppReadingState,
  useAppSettings,
  useAppStoreActions,
  type ReaderDockSide,
} from '../../store/useAppStore';
import { useBbsSessionSelector } from '../../hooks/useBbsSession';
import { ToastHost, useScopedToast } from '../UI/ToastHost';
import { resolveBbsAccountState } from '../../lib/bbsAccountState';
import {
  getLastMyFloor,
  getTrackedOwnerKey,
  getTrackedThreadKey,
  resolveTrackedOwnerUsername,
  type ArticleInitialJump,
} from '../../lib/trackedThreads';
import { trackedThreadsStore, useTrackedThread } from '../../lib/trackedThreadsStore';
import { pttBbsSession } from '../../backend';
import { isDemoMode } from '../../lib/demoMode';
import { copyTextNative, openExternalUrl, shareArticleNative } from '../../native/pttNative';
import { parsePttDeepLinkUrl } from '../../app/appRouting';
import { BACK_LAYER, useBackHandler } from '../../lib/backButton';
import { getScrollBehavior, prefersReducedMotion, triggerIconPop } from '../../lib/motion';
import { formatPttArticleDate, parsePttAuthorDisplay } from '../../lib/formatArticleMeta';
import { LoadingProgressBar, ProgressiveLoadingCard } from '../Layout/LoadingState';
import {
  ARTICLE_TITLE_FONT_CLASS,
  getReaderWidthClass,
} from '../../lib/pushColorClasses';
import { buildSameIpGroups, EMPTY_SAME_IP_GROUPS, splitPushIpAndTime } from '../../lib/pushSameIp';
import { ImageExpandObserverContext, ImageLightbox, ScrollAnchorContext } from './MediaWidgets';
import { ReportContentModal } from '../Moderation/ReportContentModal';
import type { ReportContentTarget } from '../../lib/legalLinks';
import { PUSH_LONG_PRESS_GHOST_CLICK_MS } from './usePushRowLongPress';
import { blurActiveEditableOnCoarsePointer } from '../../hooks/useFocusTrap';
import { clearWindowSelection, useGhostClickGuard } from '../../hooks/useGhostClickGuard';
import {
  isScrolledNearBottom,
  PTR_THRESHOLD,
  usePullToRefresh,
  usePullUpToRefresh,
  useSwipeBack,
  type SwipeBackHost,
  type SwipeBackPhase,
} from '../../hooks/useMobileGestures';
import { useHorizontalSwipe } from '../../hooks/useHorizontalSwipe';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { PullToRefreshIndicator } from '../Layout/PullToRefreshIndicator';
import { ArticleBody } from './ArticleBody';
import { ArticleSearchBar } from './ArticleSearchBar';
import {
  buildArticleSearchIndex,
  collectMatchingPushUserIds,
  EMPTY_ARTICLE_SEARCH_INDEX,
  resolveCanonicalPushUserId,
  type ArticleSearchMatch,
} from './articleSearch';
import { PushRow } from './PushRow';
import {
  clearReaderSearchHistory,
  recordReaderSearch,
  removeReaderSearchEntry,
  useSearchHistory,
  type ReaderSearchMode,
} from '../../lib/searchHistory';
import { QuickPushBar, type QuickPushBarHandle } from './QuickPushBar';
import {
  ArticleMoreSheet,
  ArticleRatingDetailsSheet,
  AuthorActionSheet,
  ManualCopySheet,
  PushUserActionSheet,
} from './ReaderSheets';
import { ThreadNavSheet } from './ThreadNavSheet';
import { useArticleThreadNav } from './useArticleThreadNav';
import {
  alignElementInScroller,
  BBS_SYNC_ERROR_DURATION_MS,
  BBS_SYNC_LONG_PRESS_MOVE_PX,
  BBS_SYNC_LONG_PRESS_MS,
  BBS_SYNC_OFFER_DURATION_MS,
  BOTTOM_FEEDBACK_DURATION_MS,
  BOTTOM_NEAR_THRESHOLD_PX,
  BOTTOM_SETTLE_MAX_MS,
  BOTTOM_SETTLE_TICKS_MS,
  canMergePushWithPrev,
  collectArticleLinkPreviews,
  collectPushLinkPreviews,
  computePushMergeLayout,
  extractCommentPlainText,
  formatOptimisticPushTime,
  inferBoardPushShowIp,
  INITIAL_PUSH_BATCH,
  LIVE_PROGRAMMATIC_SCROLL_WINDOW_MS,
  LIVE_REFRESH_INTERVAL_MS,
  LIVE_REPIN_DISTANCE_PX,
  LIVE_UNPIN_DISTANCE_PX,
  matchesPushTabFilter,
  matchesPushUser,
  PROGRAMMATIC_SCROLL_GUARD_MS,
  PUSH_BATCH_STEP,
  READER_SKELETON_PARAGRAPH_1,
  READER_SKELETON_PARAGRAPH_2,
  READER_SKELETON_PUSHES,
  READER_TOAST_DURATION_MS,
  reconcileOptimisticPushes,
  resolveArticleBaseYear,
  SCROLL_ANCHOR_MAX_SETTLE_MS,
  SCROLL_ANCHOR_SETTLE_TICKS_MS,
  SCROLL_ANCHOR_TOP_PADDING_PX,
  shouldUseInstantJump,
  stripCategoryPrefix,
  USER_INTERACT_COOLDOWN_MS,
  type ArticlePreviewMeta,
  type OptimisticPushEntry,
  type PushColorStyle,
  type PushFilter,
  type PushLinkPreviewEntry,
  type PushPolarity,
  type PushSheetOpenSource,
  type PushUserSheetTarget,
  type ScrollAnchorOptions,
} from './readerUtils';

export {
  collectArticleLinkPreviews,
  collectPushLinkPreviews,
  formatOptimisticPushTime,
  reconcileOptimisticPushes,
};
export type { ArticlePreviewMeta, OptimisticPushEntry, PushLinkPreviewEntry };

const EMPTY_PUSH_LINK_PREVIEWS: ReadonlyMap<number, PushLinkPreviewEntry> = new Map();

const EMPTY_EXPANDED_IMAGE_IDS: ReadonlySet<string> = new Set();

const EMPTY_SAME_THREAD_ARTICLES: readonly ArticleSummary[] = [];

interface ArticleReaderProps {
  article: ArticleDetail | null;
  /** Optional known summary metadata shown immediately while fetching full article HTML. */
  preview?: ArticlePreviewMeta | null;
  loading: boolean;
  error: string | null;
  requiresOver18?: boolean;
  onConfirmOver18?: () => void;
  showBackButton?: boolean;
  /** Keep the phone-style compact bottom dock (pill + Refresh/Jump/More) regardless of viewport width. */
  preferCompactDock?: boolean;
  canToggleMasterPane?: boolean;
  masterPaneCollapsed?: boolean;
  onToggleMasterPane?: () => void;
  isVisible?: boolean;
  /** Optional parent-owned swipe-back host so the whole reader slides over ArticleList. */
  swipeBackHost?: SwipeBackHost;
  onBack?: () => void;
  onRefresh: () => void;
  /** Monotonic counter incremented on external explicit refresh (e.g. desktop `r` shortcut) to reset temporary image expansion. */
  refreshResetSeq?: number;
  /** Optional BBS tail push sync fallback / 2nd-tap / long-press in live-bottom-footer. */
  onBbsTailSync?: () => Promise<{ addedCount: number; updatedInlineReplies: number }>;
  /** Optional parent-owned real-time PTT long-polling controller (`bbs.js` protocol). */
  onLiveModeChange?: (active: boolean) => void;
  /** Notifies parent when the user commits optimistic push(es) so leaving/re-opening preserves them during stale HTML windows. */
  onPushCommitted?: (board: string, articleId: string, entries: OptimisticPushEntry[]) => void;
  /** Recently recorded vote for this article/user (used when HTML omits `rating.myVote`). */
  rememberedMyVote?: 1 | -1 | 0;
  /** Notifies parent when the user's vote on this article changes or is backfilled from rating details. */
  onRatingChanged?: (
    board: string,
    articleId: string,
    myVote: 1 | -1 | 0,
    ownerUserLower?: string,
  ) => void;
  onSearchInBoard: (query: string, board?: string) => void;
  onSelectBoard?: (board: string) => void;
  onJumpToArticle?: (board: string, articleId: string) => void;
  /** Origin-preserving in-reader article switch (used by same-title thread navigation). */
  onSwitchArticleInReader?: (
    board: string,
    articleId: string,
    meta?: { title?: string; author?: string; date?: string },
  ) => void;
  /** Zero-network in-memory articles matching the current article's same-title thread. */
  sameThreadArticles?: readonly ArticleSummary[];
  onComposeReply?: (article: ArticleDetail) => void;
  onEditArticle?: (article: ArticleDetail) => void;
  onSendMailToUser?: (userId: string, subjectHint?: string) => void;
  onArticleDeleted?: (board: string, articleId: string) => void;
  onNotify?: (kind: 'ok' | 'err', message: string) => void;
  onOpenLogin: () => void;
  initialJump?: ArticleInitialJump | null;
  onConsumeInitialJump?: (nonce: number) => void;
}


export const ArticleReader = React.memo(function ArticleReader({
  article,
  preview,
  loading,
  error,
  requiresOver18 = false,
  onConfirmOver18,
  showBackButton,
  preferCompactDock = false,
  canToggleMasterPane = false,
  masterPaneCollapsed = false,
  onToggleMasterPane,
  isVisible = true,
  swipeBackHost,
  onBack,
  onRefresh,
  refreshResetSeq = 0,
  onBbsTailSync,
  onLiveModeChange,
  onPushCommitted,
  rememberedMyVote,
  onRatingChanged,
  onSearchInBoard,
  onSelectBoard,
  onJumpToArticle,
  onSwitchArticleInReader,
  sameThreadArticles = EMPTY_SAME_THREAD_ARTICLES,
  onComposeReply,
  onEditArticle,
  onSendMailToUser,
  onArticleDeleted,
  onNotify,
  onOpenLogin,
  initialJump = null,
  onConsumeInitialJump,
}: ArticleReaderProps) {
  const bbs = useBbsSessionSelector((s) => ({
    isAuthenticated: s.isAuthenticated,
    isBbsConnected: Boolean(s.isAuthenticated || s.status === 'logged_in'),
    accountState: Boolean(s.isAuthenticated || s.status === 'logged_in')
      ? ('connected' as const)
      : resolveBbsAccountState(s),
    username: s.username,
    effectiveUsername: s.effectiveUsername,
    trackedUserLower: resolveTrackedOwnerUsername(s),
  }));
  const isBbsConnected = bbs.isBbsConnected;
  const readerAccountState = bbs.accountState;
  const isReaderSignedIn = readerAccountState !== 'logged_out';
  const trackedUserLower = bbs.trackedUserLower;
  const trackedOwnerKey = getTrackedOwnerKey(trackedUserLower);
  const currentTrackedThread = useTrackedThread(trackedOwnerKey, article?.board, article?.id);
  const myLastFloor = useMemo(() => {
    if (!article || article.pushes.length === 0) return null;
    if (trackedUserLower && !isDemoMode()) {
      for (let i = article.pushes.length - 1; i >= 0; i--) {
        const p = article.pushes[i];
        if (!p.isDeleted && !p.isRemoved && p.userId.toLowerCase() === trackedUserLower) {
          return p.floor;
        }
      }
    }
    return currentTrackedThread ? getLastMyFloor(currentTrackedThread) : null;
  }, [article, trackedUserLower, currentTrackedThread]);
  const [readerRootEl, setReaderRootEl] = useState<HTMLDivElement | null>(null);
  const readerRootElRef = useRef<HTMLDivElement | null>(null);
  readerRootElRef.current = readerRootEl;
  const fallbackSwipeBackHost = useMemo<SwipeBackHost>(
    () => ({ getSurface: () => readerRootElRef.current }),
    [],
  );
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [articleContentEl, setArticleContentEl] = useState<HTMLElement | null>(null);
  const scrollElRef = useRef<HTMLDivElement | null>(null);
  scrollElRef.current = scrollEl;
  const articleContentElRef = useRef<HTMLElement | null>(null);
  articleContentElRef.current = articleContentEl;
  const scrollAnchorCleanupRef = useRef<(() => void) | null>(null);
  const userInteractingRef = useRef(false);
  const touchActiveRef = useRef(false);
  const pointerActiveRef = useRef(false);
  const userInteractCooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastScrollTopRef = useRef(0);
  const pushSectionRef = useRef<HTMLDivElement | null>(null);
  const pushMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const quickPushRef = useRef<QuickPushBarHandle | null>(null);

  const [copiedAid, setCopiedAid] = useState(false);
  const [copyFallbackText, setCopyFallbackText] = useState<string | null>(null);
  const [sharedToast, setSharedToast] = useState(false);
  const {
    scope: readerToastScope,
    show: showScopedReaderToast,
    dismiss: dismissScopedReaderToast,
  } = useScopedToast();
  const [isPushing, setIsPushing] = useState(false);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [pushFilter, setPushFilter] = useState<PushFilter>('all');
  const [filterUserId, setFilterUserId] = useState<string | null>(null);
  const [filterIp, setFilterIp] = useState<string | null>(null);
  const [highlightUserId, setHighlightUserId] = useState<string | null>(null);
  const highlightUserIdRef = useRef(highlightUserId);
  highlightUserIdRef.current = highlightUserId;
  const [highlightCursor, setHighlightCursor] = useState(0);
  const highlightCursorRef = useRef(highlightCursor);
  highlightCursorRef.current = highlightCursor;
  const [expandImagesOverride, setExpandImagesOverride] = useState(false);
  const expandImagesOverrideRef = useRef(expandImagesOverride);
  expandImagesOverrideRef.current = expandImagesOverride;
  const expandTouchEndCleanupRef = useRef<(() => void) | null>(null);
  const [imageResetSeq, setImageResetSeq] = useState(0);
  const [manuallyExpandedImgIds, setManuallyExpandedImgIds] =
    useState<ReadonlySet<string>>(EMPTY_EXPANDED_IMAGE_IDS);
  const resetArticleImageExpansion = useCallback(() => {
    expandTouchEndCleanupRef.current?.();
    if (expandImagesOverrideRef.current) {
      dismissScopedReaderToast();
    }
    setExpandImagesOverride(false);
    setManuallyExpandedImgIds(EMPTY_EXPANDED_IMAGE_IDS);
    setImageResetSeq((n) => n + 1);
  }, [dismissScopedReaderToast]);
  useEffect(() => () => expandTouchEndCleanupRef.current?.(), []);
  const prevRefreshResetSeqRef = useRef(refreshResetSeq);
  useEffect(() => {
    if (prevRefreshResetSeqRef.current !== refreshResetSeq) {
      prevRefreshResetSeqRef.current = refreshResetSeq;
      resetArticleImageExpansion();
    }
  }, [refreshResetSeq, resetArticleImageExpansion]);
  const [readerSearchOpen, setReaderSearchOpen] = useState(false);
  const [readerSearchMode, setReaderSearchMode] = useState<ReaderSearchMode>('content');
  const [readerSearchDraft, setReaderSearchDraft] = useState('');
  const [readerSearchQuery, setReaderSearchQuery] = useState('');
  const readerSearchQueryRef = useRef(readerSearchQuery);
  readerSearchQueryRef.current = readerSearchQuery;
  const [readerSearchCursor, setReaderSearchCursor] = useState(0);
  const [readerSearchUserMode, setReaderSearchUserMode] = useState<'highlight' | 'filter'>(
    'highlight',
  );
  const readerSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [readerSearchOwnedUser, setReaderSearchOwnedUser] = useState<{
    kind: 'highlight' | 'filter';
    userId: string;
  } | null>(null);
  const readerSearchUserOwnedRef = useRef(readerSearchOwnedUser);
  readerSearchUserOwnedRef.current = readerSearchOwnedUser;
  const readerSearchPrevManualRef = useRef<{
    highlightUserId: string | null;
    highlightCursor: number;
    filterUserId: string | null;
    filterIp: string | null;
  } | null>(null);
  const clearReaderSearchOwnership = useCallback(() => {
    readerSearchUserOwnedRef.current = null;
    readerSearchPrevManualRef.current = null;
    setReaderSearchOwnedUser(null);
  }, []);
  const clearReaderSearchFilterOwnership = useCallback(
    (ipOnly = false) => {
      const owned = readerSearchUserOwnedRef.current;
      const prev = readerSearchPrevManualRef.current;
      if (!ipOnly && owned?.kind === 'filter') {
        clearReaderSearchOwnership();
        if (prev?.highlightUserId) {
          setHighlightUserId(prev.highlightUserId);
          setHighlightCursor(prev.highlightCursor);
        }
        return;
      }
      if (prev) {
        readerSearchPrevManualRef.current = ipOnly
          ? { ...prev, filterIp: null }
          : { ...prev, filterUserId: null, filterIp: null };
      }
    },
    [clearReaderSearchOwnership],
  );
  const releaseOwnedReaderSearchUser = useCallback(() => {
    const owned = readerSearchUserOwnedRef.current;
    if (!owned) {
      readerSearchPrevManualRef.current = null;
      return;
    }
    const prevManual = readerSearchPrevManualRef.current;
    clearReaderSearchOwnership();
    if (prevManual) {
      setHighlightUserId(prevManual.highlightUserId);
      setHighlightCursor(prevManual.highlightCursor);
      setFilterUserId(prevManual.filterUserId);
      setFilterIp(prevManual.filterIp);
    }
  }, [clearReaderSearchOwnership]);
  const lastAutoScrolledQueryRef = useRef('');
  const lastAutoAppliedUserKeyRef = useRef('');
  const searchHistorySnapshot = useSearchHistory();
  const [pushUserSheet, setPushUserSheet] = useState<PushUserSheetTarget | null>(null);
  const pushUserSheetRef = useRef(pushUserSheet);
  pushUserSheetRef.current = pushUserSheet;
  const { arm: armGhostClickGuard, isSuppressed: isGhostClickSuppressed } = useGhostClickGuard();
  const [showAuthorMenu, setShowAuthorMenu] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [moreMenuAnchor, setMoreMenuAnchor] = useState<'bottom' | 'header'>('header');
  const [reportTarget, setReportTarget] = useState<ReportContentTarget | null>(null);
  const [showRatingDetails, setShowRatingDetails] = useState(false);
  const [ratingDetailsLoading, setRatingDetailsLoading] = useState(false);
  const [ratingDetailsError, setRatingDetailsError] = useState<string | null>(null);
  const [ratingDetailsData, setRatingDetailsData] = useState<{
    summary: ArticleRatingInfo | null;
    items: VoteDetailItem[];
  } | null>(null);
  const [ratingOverride, setRatingOverride] = useState<{
    articleKey: string;
    upvotes: number;
    downvotes: number;
    score: number;
    myVote: 1 | -1 | 0;
    countsKnown: boolean;
  } | null>(null);
  const [ratingBusy, setRatingBusy] = useState(false);
  const [ratingFeedback, setRatingFeedback] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [highlightedFloor, setHighlightedFloor] = useState<number | null>(null);
  const [floorPreview, setFloorPreview] = useState<{
    fromFloor: number;
    targetFloor: number;
    inInlineReply?: boolean;
  } | null>(null);
  const [floorJumpStack, setFloorJumpStack] = useState<number[]>([]);
  const floorJumpStackRef = useRef<number[]>([]);
  floorJumpStackRef.current = floorJumpStack;
  const [confirmDeleteArticle, setConfirmDeleteArticle] = useState(false);
  const [deletingArticle, setDeletingArticle] = useState(false);
  const [deleteArticleError, setDeleteArticleError] = useState<string | null>(null);
  const [inPushZone, setInPushZone] = useState(false);
  const [isAtBottom, setIsAtBottom] = useState(false);
  const [isLongArticle, setIsLongArticle] = useState(false);
  const isAtBottomRef = useRef(false);
  const [boardMode, setBoardMode] = useState(false);
  const [boardModeZoomed, setBoardModeZoomed] = useState(false);
  const [ptrRefreshing, setPtrRefreshing] = useState(false);
  const [bottomRefreshing, setBottomRefreshing] = useState(false);
  const [bbsTailSyncing, setBbsTailSyncing] = useState(false);
  const [bbsSyncOfferActive, setBbsSyncOfferActive] = useState(false);
  const [bottomFeedback, setBottomFeedback] = useState<{
    kind: 'new' | 'latest' | 'demo' | 'error';
    text: string;
  } | null>(null);

  // Incremental push rendering + Live 15s mode + New Push floor divider + Optimistic pushes
  const [visiblePushLimit, setVisiblePushLimit] = useState(INITIAL_PUSH_BATCH);
  const [liveMode, setLiveMode] = useState(false);
  const liveModeRef = useRef(liveMode);
  liveModeRef.current = liveMode;
  const liveFollowPinnedRef = useRef(false);
  const [livePausedNewCount, setLivePausedNewCount] = useState(0);
  const programmaticLiveScrollUntilRef = useRef(0);
  const [baselineFloor, setBaselineFloor] = useState(0);
  const [optimisticPushes, setOptimisticPushes] = useState<OptimisticPushEntry[]>([]);
  const trackedArticleKeyRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const onBbsTailSyncRef = useRef(onBbsTailSync);
  onBbsTailSyncRef.current = onBbsTailSync;
  const isReaderSignedInRef = useRef(isReaderSignedIn);
  isReaderSignedInRef.current = isReaderSignedIn;
  const isBbsConnectedRef = useRef(isBbsConnected);
  isBbsConnectedRef.current = isBbsConnected;
  const onLiveModeChangeRef = useRef(onLiveModeChange);
  onLiveModeChangeRef.current = onLiveModeChange;
  const onPushCommittedRef = useRef(onPushCommitted);
  onPushCommittedRef.current = onPushCommitted;
  const onRatingChangedRef = useRef(onRatingChanged);
  onRatingChangedRef.current = onRatingChanged;
  const rememberedMyVoteRef = useRef(rememberedMyVote);
  rememberedMyVoteRef.current = rememberedMyVote;
  const errorRef = useRef(error);
  errorRef.current = error;
  const ratingDetailsSeqRef = useRef(0);
  const ratingDetailsInFlightKeyRef = useRef<string | null>(null);
  const rateReqSeqRef = useRef(0);
  const signedInUserLowerRef = useRef('');
  const hasExternalLivePoller = Boolean(onLiveModeChange);
  const postPushTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const scrollToBottomTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const bottomSettleCleanupRef = useRef<(() => void) | null>(null);
  const programmaticScrollUntilRef = useRef(0);
  const scrollRafIdsRef = useRef<number[]>([]);
  const scrollMetricsRafRef = useRef<number | null>(null);
  const scrollMetricsDirtyRef = useRef(false);
  const copiedAidTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sharedToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightFloorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightScrollRafRef = useRef<number | null>(null);
  const readerSearchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readerSearchScrollRafRef = useRef<number | null>(null);
  const ratingFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bottomFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bottomRefreshFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bbsSyncOfferTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressClickGuardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const longPressTriggeredRef = useRef(false);
  const bbsTailSyncingRef = useRef(false);
  const bottomRefreshingRef = useRef(false);
  bottomRefreshingRef.current = bottomRefreshing;
  const loadingRef = useRef(false);
  loadingRef.current = loading;
  const bbsTailSyncSeqRef = useRef(0);
  const lastBbsSyncSuccessAtRef = useRef(0);
  const bottomRefreshPendingRef = useRef<{
    active: boolean;
    sawLoading: boolean;
    prevCount: number;
    prevError: string | null;
    wasAtBottom: boolean;
    articleKey: string;
  } | null>(null);
  const prevLivePushCountRef = useRef<{ articleKey: string; count: number }>({
    articleKey: '',
    count: 0,
  });
  const articlePushCountRef = useRef(0);
  articlePushCountRef.current = article?.pushes.length ?? 0;
  const articlePushCountByKeyRef = useRef<Map<string, number>>(new Map());
  if (article) {
    const k = `${article.board.toLowerCase()}:${article.id}`;
    articlePushCountByKeyRef.current.set(k, article.pushes.length);
    if (articlePushCountByKeyRef.current.size > 50) {
      const oldest = articlePushCountByKeyRef.current.keys().next().value;
      if (oldest) articlePushCountByKeyRef.current.delete(oldest);
    }
  }

  const clearScrollToBottomTimers = useCallback(() => {
    for (const rafId of scrollRafIdsRef.current) {
      cancelAnimationFrame(rafId);
    }
    scrollRafIdsRef.current = [];
    for (const timer of scrollToBottomTimersRef.current) {
      clearTimeout(timer);
    }
    scrollToBottomTimersRef.current = [];
    const settleCleanup = bottomSettleCleanupRef.current;
    bottomSettleCleanupRef.current = null;
    settleCleanup?.();
    programmaticScrollUntilRef.current = 0;
  }, []);

  const clearPostPushTimers = useCallback(() => {
    clearScrollToBottomTimers();
    for (const timer of postPushTimersRef.current) {
      clearTimeout(timer);
    }
    postPushTimersRef.current = [];
  }, [clearScrollToBottomTimers]);

  const momentumScrollUntilRef = useRef(0);
  const prevScrollClientHeightRef = useRef<number | null>(null);

  const resetUserInteraction = useCallback(() => {
    if (userInteractCooldownTimerRef.current) {
      clearTimeout(userInteractCooldownTimerRef.current);
      userInteractCooldownTimerRef.current = null;
    }
    touchActiveRef.current = false;
    pointerActiveRef.current = false;
    userInteractingRef.current = false;
    momentumScrollUntilRef.current = 0;
  }, []);

  const scrollAnchorContextValue = useMemo(
    () => ({
      getScrollEl: () => scrollElRef.current,
      isUserInteracting: () =>
        userInteractingRef.current || Date.now() < momentumScrollUntilRef.current,
      isProgrammaticScrolling: () =>
        Date.now() < programmaticScrollUntilRef.current ||
        scrollAnchorCleanupRef.current !== null ||
        bottomSettleCleanupRef.current !== null,
      adjustScrollTop: (delta: number) => {
        const el = scrollElRef.current;
        if (!el || delta === 0) return;
        const nextTop = Math.max(0, el.scrollTop + delta);
        programmaticLiveScrollUntilRef.current = Math.max(
          programmaticLiveScrollUntilRef.current,
          Date.now() + 200,
        );
        lastScrollTopRef.current = nextTop;
        el.scrollTop = nextTop;
      },
    }),
    [],
  );

  const cancelActiveScrollAnchor = useCallback(() => {
    const cleanup = scrollAnchorCleanupRef.current;
    scrollAnchorCleanupRef.current = null;
    cleanup?.();
  }, []);

  const scrollToAnchoredElement = useCallback(
    ({
      elementId,
      articleKey: expectedKey,
      align = 'top',
      topPaddingPx = SCROLL_ANCHOR_TOP_PADDING_PX,
      maxSettleMs = SCROLL_ANCHOR_MAX_SETTLE_MS,
      immediateIfPresent = false,
      fallbackScrollIntoView = { block: align === 'center' ? 'center' : 'start' },
    }: ScrollAnchorOptions) => {
      cancelActiveScrollAnchor();
      clearScrollToBottomTimers();

      let cancelled = false;
      const rafIds: number[] = [];
      const timerIds: Array<ReturnType<typeof setTimeout>> = [];
      let observer: ResizeObserver | null = null;
      let gestureScroller: HTMLDivElement | null = null;
      let windowKeyListenerAttached = false;

      const onUserGesture = () => {
        cleanup();
      };

      const cleanup = () => {
        if (cancelled) return;
        cancelled = true;
        if (scrollAnchorCleanupRef.current === cleanup) {
          scrollAnchorCleanupRef.current = null;
        }
        for (const id of rafIds) {
          cancelAnimationFrame(id);
        }
        rafIds.length = 0;
        for (const tid of timerIds) {
          clearTimeout(tid);
        }
        timerIds.length = 0;
        if (observer) {
          observer.disconnect();
          observer = null;
        }
        if (gestureScroller) {
          gestureScroller.removeEventListener('touchstart', onUserGesture);
          gestureScroller.removeEventListener('wheel', onUserGesture);
          gestureScroller.removeEventListener('pointerdown', onUserGesture);
          gestureScroller.removeEventListener('keydown', onUserGesture);
          gestureScroller = null;
        }
        if (windowKeyListenerAttached) {
          window.removeEventListener('keydown', onUserGesture);
          windowKeyListenerAttached = false;
        }
      };

      scrollAnchorCleanupRef.current = cleanup;

      const attachGestureCancellation = () => {
        const scroller = scrollElRef.current;
        if (scroller && !gestureScroller) {
          gestureScroller = scroller;
          scroller.addEventListener('touchstart', onUserGesture, { passive: true });
          scroller.addEventListener('wheel', onUserGesture, { passive: true });
          scroller.addEventListener('pointerdown', onUserGesture, { passive: true });
          scroller.addEventListener('keydown', onUserGesture, { passive: true });
        }
        if (!windowKeyListenerAttached) {
          window.addEventListener('keydown', onUserGesture, { passive: true });
          windowKeyListenerAttached = true;
        }
      };

      const findTargetEl = (): HTMLElement | null => {
        const contentRoot = articleContentElRef.current;
        if (contentRoot) {
          const scoped = contentRoot.querySelector<HTMLElement>(`[id="${elementId}"]`);
          if (scoped) return scoped;
        }
        return document.getElementById(elementId);
      };

      const performAlign = (): 'direct' | 'fallback' | 'missing' => {
        if (cancelled || !mountedRef.current || trackedArticleKeyRef.current !== expectedKey) {
          cleanup();
          return 'missing';
        }
        const targetEl = findTargetEl();
        if (!targetEl) return 'missing';
        return alignElementInScroller(
          scrollElRef.current,
          targetEl,
          align,
          topPaddingPx,
          fallbackScrollIntoView,
        );
      };

      const startSettleWatch = () => {
        if (cancelled || !mountedRef.current || trackedArticleKeyRef.current !== expectedKey) {
          cleanup();
          return;
        }
        attachGestureCancellation();
        const activeScroller = scrollElRef.current;
        const activeContent = articleContentElRef.current;
        if (typeof ResizeObserver !== 'undefined' && (activeContent || activeScroller)) {
          observer = new ResizeObserver(() => {
            if (cancelled || !mountedRef.current || trackedArticleKeyRef.current !== expectedKey) {
              cleanup();
              return;
            }
            performAlign();
          });
          if (activeContent) observer.observe(activeContent);
          if (activeScroller) observer.observe(activeScroller);
        }
        for (const delay of SCROLL_ANCHOR_SETTLE_TICKS_MS) {
          if (delay >= maxSettleMs) continue;
          const tid = setTimeout(() => {
            if (cancelled || !mountedRef.current || trackedArticleKeyRef.current !== expectedKey) {
              cleanup();
              return;
            }
            performAlign();
          }, delay);
          timerIds.push(tid);
        }
      };

      attachGestureCancellation();
      const capTimer = setTimeout(() => {
        cleanup();
      }, maxSettleMs);
      timerIds.push(capTimer);

      if (immediateIfPresent) {
        const existingEl = findTargetEl();
        if (existingEl) {
          const mode = alignElementInScroller(
            scrollElRef.current,
            existingEl,
            align,
            topPaddingPx,
            fallbackScrollIntoView,
          );
          if (mode === 'direct') {
            startSettleWatch();
          } else {
            cleanup();
          }
          return;
        }
      }

      const raf1 = requestAnimationFrame(() => {
        if (cancelled || !mountedRef.current || trackedArticleKeyRef.current !== expectedKey) {
          cleanup();
          return;
        }
        const raf2 = requestAnimationFrame(() => {
          if (cancelled || !mountedRef.current || trackedArticleKeyRef.current !== expectedKey) {
            cleanup();
            return;
          }
          const mode = performAlign();
          if (mode === 'fallback') {
            cleanup();
            return;
          }
          startSettleWatch();
        });
        rafIds.push(raf2);
      });
      rafIds.push(raf1);
    },
    [cancelActiveScrollAnchor, clearScrollToBottomTimers],
  );

  const clearToastTimers = useCallback(() => {
    if (copiedAidTimerRef.current) {
      clearTimeout(copiedAidTimerRef.current);
      copiedAidTimerRef.current = null;
    }
    if (sharedToastTimerRef.current) {
      clearTimeout(sharedToastTimerRef.current);
      sharedToastTimerRef.current = null;
    }
    if (highlightFloorTimerRef.current) {
      clearTimeout(highlightFloorTimerRef.current);
      highlightFloorTimerRef.current = null;
    }
    if (highlightScrollRafRef.current !== null) {
      cancelAnimationFrame(highlightScrollRafRef.current);
      highlightScrollRafRef.current = null;
    }
    if (readerSearchDebounceRef.current !== null) {
      clearTimeout(readerSearchDebounceRef.current);
      readerSearchDebounceRef.current = null;
    }
    if (readerSearchScrollRafRef.current !== null) {
      cancelAnimationFrame(readerSearchScrollRafRef.current);
      readerSearchScrollRafRef.current = null;
    }
    if (ratingFeedbackTimerRef.current) {
      clearTimeout(ratingFeedbackTimerRef.current);
      ratingFeedbackTimerRef.current = null;
    }
    if (scrollMetricsRafRef.current !== null) {
      cancelAnimationFrame(scrollMetricsRafRef.current);
      scrollMetricsRafRef.current = null;
    }
    scrollMetricsDirtyRef.current = false;
    cancelActiveScrollAnchor();
  }, [cancelActiveScrollAnchor]);

  const clearBbsSyncOffer = useCallback(() => {
    if (bbsSyncOfferTimerRef.current) {
      clearTimeout(bbsSyncOfferTimerRef.current);
      bbsSyncOfferTimerRef.current = null;
    }
    setBbsSyncOfferActive(false);
  }, []);

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  }, []);

  const clearBottomTimers = useCallback(() => {
    if (bottomFeedbackTimerRef.current) {
      clearTimeout(bottomFeedbackTimerRef.current);
      bottomFeedbackTimerRef.current = null;
    }
    if (bottomRefreshFallbackTimerRef.current) {
      clearTimeout(bottomRefreshFallbackTimerRef.current);
      bottomRefreshFallbackTimerRef.current = null;
    }
    if (bbsSyncOfferTimerRef.current) {
      clearTimeout(bbsSyncOfferTimerRef.current);
      bbsSyncOfferTimerRef.current = null;
    }
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    if (longPressClickGuardTimerRef.current) {
      clearTimeout(longPressClickGuardTimerRef.current);
      longPressClickGuardTimerRef.current = null;
    }
    longPressOriginRef.current = null;
    longPressTriggeredRef.current = false;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      bbsTailSyncSeqRef.current++;
      bbsTailSyncingRef.current = false;
      ratingDetailsSeqRef.current++;
      ratingDetailsInFlightKeyRef.current = null;
      clearPostPushTimers();
      clearBottomTimers();
      clearToastTimers();
      resetUserInteraction();
    };
  }, [clearPostPushTimers, clearBottomTimers, clearToastTimers, resetUserInteraction]);

  const showBottomFeedback = useCallback(
    (
      kind: 'new' | 'latest' | 'demo' | 'error',
      text: string,
      durationMs = BOTTOM_FEEDBACK_DURATION_MS,
    ) => {
      if (bottomFeedbackTimerRef.current) {
        clearTimeout(bottomFeedbackTimerRef.current);
      }
      setBottomFeedback({ kind, text });
      bottomFeedbackTimerRef.current = setTimeout(() => {
        setBottomFeedback(null);
        bottomFeedbackTimerRef.current = null;
      }, durationMs);
    },
    [],
  );

  const scheduleScrollToBottom = useCallback(
    (
      expectedKey: string | null,
      opts?: {
        respectUserInteraction?: boolean;
        markLiveProgrammatic?: boolean;
        allowInstant?: boolean;
        forceInstant?: boolean;
        settle?: boolean;
      },
    ) => {
      cancelActiveScrollAnchor();
      clearScrollToBottomTimers();

      const startBottomSettle = (scroller: HTMLDivElement, usedInstant: boolean) => {
        let cancelled = false;
        const timerIds: Array<ReturnType<typeof setTimeout>> = [];
        let observer: ResizeObserver | null = null;
        let windowKeyListenerAttached = false;
        let lastObservedScrollHeight = scroller.scrollHeight;
        let lastObservedScrollTop = scroller.scrollTop;
        let hasReachedBottom =
          usedInstant ||
          isScrolledNearBottom(
            scroller.scrollTop,
            scroller.clientHeight,
            scroller.scrollHeight,
            BOTTOM_NEAR_THRESHOLD_PX,
          );
        let lastSnappedTop: number | null = hasReachedBottom ? scroller.scrollTop : null;

        const onUserGesture = () => {
          cleanup();
        };

        const cleanup = () => {
          if (cancelled) return;
          cancelled = true;
          if (bottomSettleCleanupRef.current === cleanup) {
            bottomSettleCleanupRef.current = null;
          }
          for (const tid of timerIds) {
            clearTimeout(tid);
          }
          timerIds.length = 0;
          if (observer) {
            observer.disconnect();
            observer = null;
          }
          scroller.removeEventListener('scroll', onScroll);
          scroller.removeEventListener('touchstart', onUserGesture);
          scroller.removeEventListener('wheel', onUserGesture);
          scroller.removeEventListener('pointerdown', onUserGesture);
          scroller.removeEventListener('keydown', onUserGesture);
          if (windowKeyListenerAttached) {
            window.removeEventListener('keydown', onUserGesture);
            windowKeyListenerAttached = false;
          }
        };

        const isInvalid = () =>
          cancelled ||
          !mountedRef.current ||
          scrollElRef.current !== scroller ||
          (expectedKey !== null && trackedArticleKeyRef.current !== expectedKey) ||
          userInteractingRef.current ||
          Boolean(opts?.respectUserInteraction && !liveFollowPinnedRef.current);

        const checkUpwardEscape = (curTop: number): boolean => {
          const nextMaxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
          if (
            curTop < lastObservedScrollTop - 4 ||
            (lastSnappedTop !== null && curTop < lastSnappedTop - 16)
          ) {
            // Browser shrink-clamping (e.g. keyboard closing or placeholder decoding shorter)
            // pulls scrollTop down to the new bottom; treat it as staying pinned, not escaping.
            if (nextMaxTop < lastObservedScrollTop && curTop >= nextMaxTop - 4) {
              lastObservedScrollTop = curTop;
              lastSnappedTop = Math.min(lastSnappedTop ?? curTop, curTop);
              lastObservedScrollHeight = scroller.scrollHeight;
              return false;
            }
            cleanup();
            return true;
          }
          if (curTop > lastObservedScrollTop) {
            lastObservedScrollTop = curTop;
          }
          return false;
        };

        const onScroll = () => {
          if (isInvalid()) {
            cleanup();
            return;
          }
          const curTop = scroller.scrollTop;
          if (checkUpwardEscape(curTop)) return;
          if (
            isScrolledNearBottom(
              curTop,
              scroller.clientHeight,
              lastObservedScrollHeight,
              BOTTOM_NEAR_THRESHOLD_PX,
            )
          ) {
            hasReachedBottom = true;
            lastSnappedTop = Math.max(lastSnappedTop ?? 0, curTop);
          }
        };

        const realignIfGrown = (fromTick: boolean) => {
          if (isInvalid()) {
            cleanup();
            return;
          }
          const curTop = scroller.scrollTop;
          if (checkUpwardEscape(curTop)) return;
          const nextSh = scroller.scrollHeight;
          const nextMaxTop = Math.max(0, nextSh - scroller.clientHeight);
          const grew = nextSh > lastObservedScrollHeight + 2;
          if (grew || nextSh < lastObservedScrollHeight - 2) {
            lastObservedScrollHeight = nextSh;
          }
          if (usedInstant || hasReachedBottom) {
            if (grew || (fromTick && nextMaxTop - curTop > BOTTOM_NEAR_THRESHOLD_PX)) {
              if (opts?.markLiveProgrammatic) {
                programmaticLiveScrollUntilRef.current =
                  Date.now() + LIVE_PROGRAMMATIC_SCROLL_WINDOW_MS;
              }
              scroller.scrollTop = nextMaxTop;
              lastScrollTopRef.current = nextMaxTop;
              lastObservedScrollTop = nextMaxTop;
              lastSnappedTop = nextMaxTop;
              hasReachedBottom = true;
            }
          } else if (grew) {
            const behavior = getScrollBehavior();
            programmaticScrollUntilRef.current =
              behavior === 'auto' ? 0 : Date.now() + PROGRAMMATIC_SCROLL_GUARD_MS;
            if (opts?.markLiveProgrammatic) {
              programmaticLiveScrollUntilRef.current =
                Date.now() + LIVE_PROGRAMMATIC_SCROLL_WINDOW_MS;
            }
            if (typeof scroller.scrollTo === 'function') {
              scroller.scrollTo({ top: nextSh, behavior });
            } else {
              scroller.scrollTop = nextMaxTop;
            }
          }
        };

        bottomSettleCleanupRef.current = cleanup;
        scroller.addEventListener('scroll', onScroll, { passive: true });
        scroller.addEventListener('touchstart', onUserGesture, { passive: true });
        scroller.addEventListener('wheel', onUserGesture, { passive: true });
        scroller.addEventListener('pointerdown', onUserGesture, { passive: true });
        scroller.addEventListener('keydown', onUserGesture, { passive: true });
        window.addEventListener('keydown', onUserGesture, { passive: true });
        windowKeyListenerAttached = true;

        const activeContent = articleContentElRef.current;
        if (typeof ResizeObserver !== 'undefined' && (activeContent || scroller)) {
          observer = new ResizeObserver(() => realignIfGrown(false));
          if (activeContent) observer.observe(activeContent);
          observer.observe(scroller);
        }
        for (const delay of BOTTOM_SETTLE_TICKS_MS) {
          if (delay >= BOTTOM_SETTLE_MAX_MS) continue;
          timerIds.push(setTimeout(() => realignIfGrown(true), delay));
        }
        timerIds.push(setTimeout(cleanup, BOTTOM_SETTLE_MAX_MS));
      };

      const rafId = requestAnimationFrame(() => {
        scrollRafIdsRef.current = scrollRafIdsRef.current.filter((id) => id !== rafId);
        if (expectedKey !== null && trackedArticleKeyRef.current !== expectedKey) return;
        if (
          opts?.respectUserInteraction &&
          (userInteractingRef.current || !liveFollowPinnedRef.current)
        ) {
          return;
        }
        const t = setTimeout(() => {
          scrollToBottomTimersRef.current = scrollToBottomTimersRef.current.filter((id) => id !== t);
          if (expectedKey !== null && trackedArticleKeyRef.current !== expectedKey) return;
          if (
            opts?.respectUserInteraction &&
            (userInteractingRef.current || !liveFollowPinnedRef.current)
          ) {
            return;
          }
          const scroller = scrollElRef.current;
          if (scroller) {
            const targetHeight = scroller.scrollHeight;
            const useInstant = Boolean(
              opts?.forceInstant ||
                prefersReducedMotion() ||
                (opts?.allowInstant && shouldUseInstantJump(scroller, targetHeight)),
            );
            const behavior: ScrollBehavior = getScrollBehavior(useInstant);
            if (opts?.markLiveProgrammatic) {
              programmaticLiveScrollUntilRef.current =
                Date.now() + LIVE_PROGRAMMATIC_SCROLL_WINDOW_MS;
            }
            programmaticScrollUntilRef.current = useInstant
              ? 0
              : Date.now() + PROGRAMMATIC_SCROLL_GUARD_MS;
            if (typeof scroller.scrollTo === 'function') {
              scroller.scrollTo({ top: targetHeight, behavior });
            } else {
              scroller.scrollTop = targetHeight;
            }
            if (useInstant) {
              lastScrollTopRef.current = scroller.scrollTop;
            }
            if (opts?.settle) {
              startBottomSettle(scroller, useInstant);
            }
          }
        }, 40);
        scrollToBottomTimersRef.current.push(t);
      });
      scrollRafIdsRef.current.push(rafId);
    },
    [cancelActiveScrollAnchor, clearScrollToBottomTimers],
  );

  const scrollToBottomSmooth = useCallback(() => {
    scheduleScrollToBottom(trackedArticleKeyRef.current);
  }, [scheduleScrollToBottom]);

  const settings = useAppSettings();
  const { isBookmarked, isRead } = useAppReadingState();
  const {
    blockedAuthors,
    isBlockedAuthor,
    isBlockedBoard,
    hiddenPushKeys,
    isHiddenArticle,
  } = useAppModeration();
  const {
    toggleBookmark,
    addBlockedAuthor,
    removeBlockedAuthor,
    removeBlockedBoard,
    hideArticle,
    unhideArticle,
    hidePush,
    getLastReadFloor,
    setLastReadFloor,
    setLastReadPushScore,
  } = useAppStoreActions();
  const pushColorStyle: PushColorStyle = settings.pushColorStyle ?? 'modern';
  const readerDockSide: ReaderDockSide = settings.readerDockSide ?? 'right';
  const readerWidthClass = getReaderWidthClass(settings.readerWidth ?? 'standard');
  const mergeConsecutivePushes = settings.mergeConsecutivePushes ?? true;
  const highlightSameIpPushes = settings.highlightSameIpPushes ?? false;

  useEffect(() => {
    if (!highlightSameIpPushes) {
      if (readerSearchPrevManualRef.current?.filterIp) {
        readerSearchPrevManualRef.current = { ...readerSearchPrevManualRef.current, filterIp: null };
      }
      setFilterIp(null);
    }
  }, [highlightSameIpPushes]);

  const handlePtrRefresh = useCallback(() => {
    clearPostPushTimers();
    resetArticleImageExpansion();
    setPtrRefreshing(true);
    onRefresh();
  }, [clearPostPushTimers, resetArticleImageExpansion, onRefresh]);

  useEffect(() => {
    if (!ptrRefreshing) return;
    if (!loading) {
      const t = setTimeout(() => setPtrRefreshing(false), 120);
      return () => clearTimeout(t);
    }
  }, [ptrRefreshing, loading]);

  const articleKey = article ? `${article.board.toLowerCase()}:${article.id}` : '';

  const handleBbsTailSync = useCallback(
    async (opts?: { wasAtBottom?: boolean }) => {
      const syncFn = onBbsTailSyncRef.current;
      if (!article || !syncFn || isDemoMode() || !isReaderSignedInRef.current) return;
      if (article.commentMode === 'nest') return;
      if (bbsTailSyncingRef.current) return;

      const reqKey = `${article.board.toLowerCase()}:${article.id}`;
      const wasAtBottom = opts?.wasAtBottom ?? isAtBottomRef.current;
      const seq = ++bbsTailSyncSeqRef.current;

      clearBbsSyncOffer();
      clearLongPress();
      bbsTailSyncingRef.current = true;
      setBbsTailSyncing(true);
      setBottomFeedback(null);

      try {
        const { addedCount, updatedInlineReplies } = await syncFn();
        if (!mountedRef.current || trackedArticleKeyRef.current !== reqKey) return;

        if (addedCount > 0 && updatedInlineReplies > 0) {
          lastBbsSyncSuccessAtRef.current = Date.now();
          showBottomFeedback('new', `已從 BBS 補抓 +${addedCount} 則最新推文與回覆`);
        } else if (addedCount > 0) {
          lastBbsSyncSuccessAtRef.current = Date.now();
          showBottomFeedback('new', `已從 BBS 補抓 +${addedCount} 則最新推文`);
        } else if (updatedInlineReplies > 0) {
          lastBbsSyncSuccessAtRef.current = Date.now();
          showBottomFeedback('new', '已從 BBS 更新最新回覆');
        } else {
          showBottomFeedback('latest', '目前已是最新推文');
        }

        if ((addedCount > 0 || updatedInlineReplies > 0) && wasAtBottom) {
          setVisiblePushLimit((cur) => Math.max(cur, articlePushCountRef.current + addedCount + 10));
          scrollToBottomSmooth();
        }
      } catch (err) {
        if (!mountedRef.current || trackedArticleKeyRef.current !== reqKey) return;
        const rawMsg = err instanceof Error ? err.message : String(err || '請稍後再試');
        const cleanMsg = rawMsg.trim() || '請稍後再試';
        showBottomFeedback('error', `BBS 同步失敗：${cleanMsg}`, BBS_SYNC_ERROR_DURATION_MS);
      } finally {
        if (bbsTailSyncSeqRef.current === seq) {
          bbsTailSyncingRef.current = false;
          if (mountedRef.current) {
            setBbsTailSyncing(false);
          }
        }
      }
    },
    [article, clearBbsSyncOffer, clearLongPress, showBottomFeedback, scrollToBottomSmooth],
  );

  const finalizeBottomRefresh = useCallback(
    (currentPushCount: number) => {
      const pending = bottomRefreshPendingRef.current;
      if (!pending || !pending.active) return;
      bottomRefreshPendingRef.current = null;
      if (bottomRefreshFallbackTimerRef.current) {
        clearTimeout(bottomRefreshFallbackTimerRef.current);
        bottomRefreshFallbackTimerRef.current = null;
      }
      setBottomRefreshing(false);
      if (pending.articleKey !== trackedArticleKeyRef.current) return;

      if (errorRef.current) {
        clearBbsSyncOffer();
        const cleanErr = errorRef.current.trim();
        showBottomFeedback(
          'error',
          cleanErr ? `更新失敗：${cleanErr}` : '更新失敗，請稍後重試',
          BBS_SYNC_ERROR_DURATION_MS,
        );
        return;
      }

      const delta = Math.max(0, currentPushCount - pending.prevCount);
      if (delta > 0) {
        clearBbsSyncOffer();
        showBottomFeedback('new', `+${delta} 則新推文`);
        if (pending.wasAtBottom) {
          setVisiblePushLimit((cur) => Math.max(cur, currentPushCount + 10));
          scrollToBottomSmooth();
        }
        return;
      }

      const canSync = Boolean(
        onBbsTailSyncRef.current &&
          isReaderSignedInRef.current &&
          !isDemoMode() &&
          articleRef.current?.commentMode !== 'nest',
      );
      if (canSync && isBbsConnectedRef.current) {
        void handleBbsTailSync({ wasAtBottom: pending.wasAtBottom });
        return;
      }
      if (canSync) {
        if (bottomFeedbackTimerRef.current) {
          clearTimeout(bottomFeedbackTimerRef.current);
          bottomFeedbackTimerRef.current = null;
        }
        setBottomFeedback(null);
        if (bbsSyncOfferTimerRef.current) {
          clearTimeout(bbsSyncOfferTimerRef.current);
        }
        setBbsSyncOfferActive(true);
        bbsSyncOfferTimerRef.current = setTimeout(() => {
          setBbsSyncOfferActive(false);
          bbsSyncOfferTimerRef.current = null;
        }, BBS_SYNC_OFFER_DURATION_MS);
        return;
      }

      showBottomFeedback('latest', '目前已是最新推文');
    },
    [showBottomFeedback, scrollToBottomSmooth, clearBbsSyncOffer, handleBbsTailSync],
  );

  const handleBottomRefresh = useCallback(() => {
    if (!article) return;
    if (isDemoMode()) {
      showBottomFeedback('demo', '試用快照為每日定時更新');
      return;
    }
    if (bottomRefreshing || bbsTailSyncingRef.current || loading) return;

    clearPostPushTimers();

    if (
      bbsSyncOfferActive &&
      onBbsTailSyncRef.current &&
      isReaderSignedInRef.current &&
      article.commentMode !== 'nest'
    ) {
      void handleBbsTailSync();
      return;
    }

    clearBbsSyncOffer();
    const currentKey = `${article.board.toLowerCase()}:${article.id}`;
    bottomRefreshPendingRef.current = {
      active: true,
      sawLoading: false,
      prevCount: article.pushes.length,
      prevError: errorRef.current,
      wasAtBottom: isAtBottomRef.current,
      articleKey: currentKey,
    };
    setBottomRefreshing(true);
    setBottomFeedback(null);
    // Intentionally preserves `expandImagesOverride` — bottom pull-up only checks for new tail
    // pushes, and collapsing already-expanded images above the viewport would disrupt reading.
    onRefresh();

    if (bottomRefreshFallbackTimerRef.current) {
      clearTimeout(bottomRefreshFallbackTimerRef.current);
    }
    // Safety fallback if parent onRefresh completes synchronously without toggling `loading`
    bottomRefreshFallbackTimerRef.current = setTimeout(() => {
      bottomRefreshFallbackTimerRef.current = null;
      const pending = bottomRefreshPendingRef.current;
      if (pending && pending.active && !pending.sawLoading) {
        finalizeBottomRefresh(articlePushCountRef.current);
      }
    }, 350);
  }, [
    article,
    bottomRefreshing,
    loading,
    bbsSyncOfferActive,
    onRefresh,
    showBottomFeedback,
    finalizeBottomRefresh,
    handleBbsTailSync,
    clearBbsSyncOffer,
    clearPostPushTimers,
  ]);

  const handleFooterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (
        !article ||
        article.commentMode === 'nest' ||
        !onBbsTailSyncRef.current ||
        !isReaderSignedInRef.current ||
        isDemoMode() ||
        bottomRefreshing ||
        bbsTailSyncingRef.current ||
        loading
      ) {
        return;
      }
      clearLongPress();
      if (longPressClickGuardTimerRef.current) {
        clearTimeout(longPressClickGuardTimerRef.current);
        longPressClickGuardTimerRef.current = null;
      }
      longPressTriggeredRef.current = false;
      longPressOriginRef.current = {
        x: e.clientX,
        y: e.clientY,
        pointerId: e.pointerId,
      };
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        longPressOriginRef.current = null;
        if (
          !mountedRef.current ||
          bottomRefreshingRef.current ||
          bbsTailSyncingRef.current ||
          loadingRef.current
        ) {
          return;
        }
        longPressTriggeredRef.current = true;
        try {
          window.getSelection()?.removeAllRanges();
        } catch {
          // ignore selection clearing errors
        }
        void handleBbsTailSync();
      }, BBS_SYNC_LONG_PRESS_MS);
    },
    [article, bottomRefreshing, loading, clearLongPress, handleBbsTailSync],
  );

  const handleFooterPointerMove = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const origin = longPressOriginRef.current;
      if (!origin || e.pointerId !== origin.pointerId) return;
      if (
        Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > BBS_SYNC_LONG_PRESS_MOVE_PX
      ) {
        clearLongPress();
      }
    },
    [clearLongPress],
  );

  const handleFooterPointerEnd = useCallback(() => {
    clearLongPress();
    if (longPressTriggeredRef.current) {
      if (longPressClickGuardTimerRef.current) {
        clearTimeout(longPressClickGuardTimerRef.current);
      }
      longPressClickGuardTimerRef.current = setTimeout(() => {
        longPressTriggeredRef.current = false;
        longPressClickGuardTimerRef.current = null;
      }, 350);
    }
  }, [clearLongPress]);

  const handleFooterClick = useCallback(() => {
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      if (longPressClickGuardTimerRef.current) {
        clearTimeout(longPressClickGuardTimerRef.current);
        longPressClickGuardTimerRef.current = null;
      }
      return;
    }
    handleBottomRefresh();
  }, [handleBottomRefresh]);

  useEffect(() => {
    const pending = bottomRefreshPendingRef.current;
    if (!pending || !pending.active) return;
    if (!article || pending.articleKey !== articleKey) {
      bottomRefreshPendingRef.current = null;
      setBottomRefreshing(false);
      return;
    }
    if (loading) {
      pending.sawLoading = true;
      if (bottomRefreshFallbackTimerRef.current) {
        clearTimeout(bottomRefreshFallbackTimerRef.current);
        bottomRefreshFallbackTimerRef.current = null;
      }
      return;
    }
    if (
      pending.sawLoading ||
      article.pushes.length > pending.prevCount ||
      Boolean(error && error !== pending.prevError)
    ) {
      finalizeBottomRefresh(article.pushes.length);
    }
  }, [loading, error, article, articleKey, finalizeBottomRefresh]);

  const closePushUserSheet = useCallback(() => {
    setPushUserSheet(null);
  }, []);

  useEffect(() => {
    if (pushUserSheet !== null) {
      clearWindowSelection();
    }
  }, [pushUserSheet]);

  const closeAuthorMenu = useCallback(() => {
    setShowAuthorMenu(false);
  }, []);

  const blockAuthorAndClearFilters = useCallback(
    (userId: string) => {
      addBlockedAuthor(userId);
      const lower = userId.toLowerCase();
      const prev = readerSearchPrevManualRef.current;
      if (prev) {
        const nextFilter = prev.filterUserId?.toLowerCase() === lower ? null : prev.filterUserId;
        const clearedHighlight = prev.highlightUserId?.toLowerCase() === lower;
        if (nextFilter !== prev.filterUserId || clearedHighlight) {
          readerSearchPrevManualRef.current = {
            ...prev,
            filterUserId: nextFilter,
            highlightUserId: clearedHighlight ? null : prev.highlightUserId,
            highlightCursor: clearedHighlight ? 0 : prev.highlightCursor,
          };
        }
      }
      if (readerSearchUserOwnedRef.current?.userId.toLowerCase() === lower) {
        releaseOwnedReaderSearchUser();
        return;
      }
      if (filterUserId?.toLowerCase() === lower) {
        setFilterUserId(null);
      }
      if (highlightUserId?.toLowerCase() === lower) {
        setHighlightUserId(null);
        setHighlightCursor(0);
      }
    },
    [addBlockedAuthor, releaseOwnedReaderSearchUser, filterUserId, highlightUserId],
  );

  const handleToggleBlockAuthor = useCallback(
    (userId: string) => {
      if (isBlockedAuthor(userId)) {
        removeBlockedAuthor(userId);
      } else {
        blockAuthorAndClearFilters(userId);
      }
    },
    [blockAuthorAndClearFilters, isBlockedAuthor, removeBlockedAuthor],
  );

  const closeMoreMenu = useCallback(() => {
    if (deletingArticle) return;
    setShowMoreMenu(false);
    setConfirmDeleteArticle(false);
    setDeleteArticleError(null);
  }, [deletingArticle]);

  const closeRatingDetails = useCallback(() => {
    setShowRatingDetails(false);
  }, []);

  const pushUserSwipe = useSheetSwipeDismiss({
    enabled: Boolean(article && pushUserSheet),
    onClose: closePushUserSheet,
  });

  const authorMenuSwipe = useSheetSwipeDismiss({
    enabled: Boolean(article && showAuthorMenu && article.authorId),
    onClose: closeAuthorMenu,
  });

  const moreMenuSwipe = useSheetSwipeDismiss({
    enabled: Boolean(article && showMoreMenu && moreMenuAnchor === 'bottom' && !deletingArticle),
    onClose: closeMoreMenu,
  });

  const ratingDetailsSwipe = useSheetSwipeDismiss({
    enabled: Boolean(article && showRatingDetails),
    onClose: closeRatingDetails,
  });

  const isCurrentAuthorBlocked = Boolean(
    article && article.authorId && article.authorId !== '-' && isBlockedAuthor(article.authorId),
  );
  const isCurrentArticleExplicitlyHidden = Boolean(
    article && isHiddenArticle(article.board, article.id),
  );
  const isCurrentArticleHidden = isCurrentArticleExplicitlyHidden || isCurrentAuthorBlocked;

  const deletingArticleRef = useRef(deletingArticle);
  deletingArticleRef.current = deletingArticle;
  const notifyReaderBridgeRef = useRef<(kind: 'ok' | 'err', text: string) => void>(() => {});
  const closeOtherReaderSheetsForThread = useCallback(() => {
    if (!deletingArticleRef.current) {
      setShowMoreMenu(false);
      setConfirmDeleteArticle(false);
      setDeleteArticleError(null);
    }
    setShowAuthorMenu(false);
    setPushUserSheet(null);
    setShowRatingDetails(false);
    setFloorPreview(null);
  }, []);
  const handleSwitchThreadArticle = useCallback(
    (board: string, articleId: string, meta?: { title?: string; author?: string; date?: string }) => {
      if (onSwitchArticleInReader) {
        onSwitchArticleInReader(board, articleId, meta);
      } else {
        onJumpToArticle?.(board, articleId);
      }
    },
    [onSwitchArticleInReader, onJumpToArticle],
  );
  const handleThreadNotify = useCallback((kind: 'ok' | 'err', text: string) => {
    notifyReaderBridgeRef.current(kind, text);
  }, []);

  const threadNav = useArticleThreadNav({
    article,
    preview,
    loading,
    isVisible,
    boardMode,
    requiresOver18,
    over18Confirmed: settings.over18Confirmed,
    isCurrentArticleHidden,
    isPushing,
    deletingArticle,
    readerSearchOpen,
    hasOtherOverlay: Boolean(
      lightboxIdx !== null ||
        pushUserSheet ||
        showMoreMenu ||
        showAuthorMenu ||
        showRatingDetails ||
        reportTarget !== null ||
        copyFallbackText !== null,
    ),
    hasExternalModal: lightboxIdx !== null || reportTarget !== null,
    scrollEl,
    articleContentEl,
    sameThreadArticles,
    isBlockedAuthor,
    isHiddenArticle,
    attachSwipe: false,
    onCloseOtherSheets: closeOtherReaderSheetsForThread,
    onSwitchArticle: handleSwitchThreadArticle,
    onNotify: handleThreadNotify,
  });

  const threadSheetSwipe = useSheetSwipeDismiss({
    enabled: Boolean(
      !requiresOver18 && !isCurrentArticleHidden && threadNav.activeTarget && threadNav.showThreadSheet,
    ),
    onClose: threadNav.closeThreadSheet,
  });

  const ptr = usePullToRefresh({
    target: scrollEl,
    onRefresh: handlePtrRefresh,
    refreshing: ptrRefreshing && loading,
    enabled:
      isVisible &&
      Boolean(article) &&
      !isCurrentArticleHidden &&
      lightboxIdx === null &&
      !pushUserSheet &&
      !showMoreMenu &&
      !showAuthorMenu &&
      !showRatingDetails &&
      !threadNav.showThreadSheet &&
      !reportTarget &&
      copyFallbackText === null,
  });

  const pullUp = usePullUpToRefresh({
    target: scrollEl,
    onRefresh: handleBottomRefresh,
    refreshing: bottomRefreshing || bbsTailSyncing || loading,
    enabled:
      isVisible &&
      Boolean(article) &&
      !isCurrentArticleHidden &&
      lightboxIdx === null &&
      !pushUserSheet &&
      !showMoreMenu &&
      !showAuthorMenu &&
      !showRatingDetails &&
      !threadNav.showThreadSheet &&
      !reportTarget &&
      copyFallbackText === null,
  });

  const swipeBackPhaseRef = useRef<SwipeBackPhase>('idle');
  const pullDraggingRef = useRef(false);
  pullDraggingRef.current = ptr.isDragging || pullUp.isDragging;
  const threadSwipeBlockedRef = useRef(false);
  const swipeBackHostRef = useRef<SwipeBackHost | undefined>(swipeBackHost);
  swipeBackHostRef.current = swipeBackHost;
  const resolvedSwipeBackHost = useMemo<SwipeBackHost>(
    () => ({
      getSurface: () => (swipeBackHostRef.current ?? fallbackSwipeBackHost).getSurface(),
      getUnderlay: () => swipeBackHostRef.current?.getUnderlay?.() ?? null,
      getScrim: () => swipeBackHostRef.current?.getScrim?.() ?? null,
      onPhaseChange: (phase) => {
        swipeBackPhaseRef.current = phase;
        threadSwipeBlockedRef.current = pullDraggingRef.current || phase !== 'idle';
        swipeBackHostRef.current?.onPhaseChange?.(phase);
      },
    }),
    [fallbackSwipeBackHost],
  );

  const swipeBack = useSwipeBack({
    target: readerRootEl,
    onBack: () => onBack?.(),
    enabled:
      isVisible &&
      Boolean(showBackButton && onBack) &&
      !isPushing &&
      lightboxIdx === null &&
      !pushUserSheet &&
      !showMoreMenu &&
      !showAuthorMenu &&
      !showRatingDetails &&
      !threadNav.showThreadSheet &&
      !reportTarget &&
      copyFallbackText === null,
    edgeOnly: false,
    mobileOnly: false,
    host: resolvedSwipeBackHost,
  });

  threadSwipeBlockedRef.current =
    ptr.isDragging ||
    pullUp.isDragging ||
    swipeBack.phase !== 'idle' ||
    swipeBackPhaseRef.current !== 'idle';

  useHorizontalSwipe({
    ...threadNav.swipeBinding,
    enabled:
      Boolean(threadNav.swipeBinding.enabled) &&
      !ptr.isDragging &&
      !pullUp.isDragging &&
      swipeBack.phase === 'idle',
    isBlockedRef: threadSwipeBlockedRef,
  });

  const canSearchArticle = Boolean(article && !requiresOver18 && !isCurrentArticleHidden);

  const clearReaderSearchTimers = useCallback(() => {
    if (readerSearchDebounceRef.current !== null) {
      clearTimeout(readerSearchDebounceRef.current);
      readerSearchDebounceRef.current = null;
    }
    if (readerSearchScrollRafRef.current !== null) {
      cancelAnimationFrame(readerSearchScrollRafRef.current);
      readerSearchScrollRafRef.current = null;
    }
  }, []);

  const resetReaderSearchState = useCallback(() => {
    clearReaderSearchTimers();
    clearReaderSearchOwnership();
    lastAutoScrolledQueryRef.current = '';
    lastAutoAppliedUserKeyRef.current = '';
    setReaderSearchOpen(false);
    setReaderSearchMode('content');
    setReaderSearchDraft('');
    setReaderSearchQuery('');
    setReaderSearchCursor(0);
    setReaderSearchUserMode('highlight');
  }, [clearReaderSearchTimers, clearReaderSearchOwnership]);

  const closeReaderSearch = useCallback(() => {
    releaseOwnedReaderSearchUser();
    resetReaderSearchState();
  }, [releaseOwnedReaderSearchUser, resetReaderSearchState]);

  const openReaderSearch = useCallback(() => {
    if (!canSearchArticle) return;
    flushSync(() => {
      setReaderSearchOpen(true);
    });
    const el = readerSearchInputRef.current;
    if (el) {
      el.focus({ preventScroll: true });
      el.select();
    }
  }, [canSearchArticle]);

  // Android back-button overlays in priority order (LIGHTBOX > MODAL > SHEET > MODE),
  // strictly gated on `isVisible` so a CSS-hidden reader never swallows Back presses.
  useBackHandler(
    isVisible && floorPreview !== null,
    () => {
      setFloorPreview(null);
    },
    BACK_LAYER.SHEET,
  );
  useBackHandler(
    isVisible &&
      highlightUserId !== null &&
      filterUserId === null &&
      filterIp === null &&
      !pushUserSheet &&
      floorPreview === null &&
      !readerSearchOpen,
    () => {
      clearReaderSearchOwnership();
      setHighlightUserId(null);
      setHighlightCursor(0);
    },
    BACK_LAYER.MODE,
  );
  useBackHandler(
    isVisible &&
      (filterUserId !== null || filterIp !== null) &&
      floorPreview === null &&
      !readerSearchOpen,
    () => {
      clearReaderSearchOwnership();
      setFilterUserId(null);
      setFilterIp(null);
    },
    BACK_LAYER.MODE,
  );
  useBackHandler(isVisible && readerSearchOpen, closeReaderSearch, BACK_LAYER.MODE);
  useBackHandler(
    isVisible && !requiresOver18 && !isCurrentArticleHidden && threadNav.showThreadSheet,
    threadNav.closeThreadSheet,
    BACK_LAYER.SHEET,
  );
  useBackHandler(
    isVisible && showAuthorMenu,
    () => {
      setShowAuthorMenu(false);
    },
    BACK_LAYER.SHEET,
  );
  useBackHandler(
    isVisible && showRatingDetails,
    () => {
      setShowRatingDetails(false);
    },
    BACK_LAYER.SHEET,
  );
  useBackHandler(
    isVisible && showMoreMenu,
    () => {
      if (deletingArticle) return;
      if (confirmDeleteArticle) {
        setConfirmDeleteArticle(false);
        setDeleteArticleError(null);
      } else {
        setShowMoreMenu(false);
        setDeleteArticleError(null);
      }
    },
    BACK_LAYER.SHEET,
  );
  useBackHandler(
    isVisible && pushUserSheet !== null,
    () => {
      setPushUserSheet(null);
    },
    BACK_LAYER.SHEET,
  );
  useBackHandler(
    isVisible && lightboxIdx !== null,
    () => {
      setLightboxIdx(null);
    },
    BACK_LAYER.LIGHTBOX,
  );
  useBackHandler(
    isVisible && copyFallbackText !== null,
    () => {
      setCopyFallbackText(null);
    },
    BACK_LAYER.MODAL,
  );

  useEffect(() => {
    if (!isVisible) {
      setShowMoreMenu(false);
      setConfirmDeleteArticle(false);
      setDeleteArticleError(null);
      setShowAuthorMenu(false);
      setPushUserSheet(null);
      setShowRatingDetails(false);
      setLightboxIdx(null);
      setCopyFallbackText(null);
      setFloorPreview(null);
      setReportTarget(null);
      closeReaderSearch();
    }
  }, [isVisible, closeReaderSearch]);

  useEffect(() => {
    if (readerSearchOpen && !canSearchArticle) {
      closeReaderSearch();
    }
  }, [readerSearchOpen, canSearchArticle, closeReaderSearch]);

  useEffect(() => {
    if (!isVisible || !canSearchArticle || readerSearchOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== '/' ||
        e.isComposing ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.defaultPrevented ||
        lightboxIdx !== null ||
        reportTarget !== null ||
        Boolean(document.querySelector('[role="dialog"]'))
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          (target instanceof Element &&
            Boolean(target.closest('[contenteditable="true"], [contenteditable=""]'))))
      ) {
        return;
      }
      e.preventDefault();
      openReaderSearch();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isVisible, canSearchArticle, readerSearchOpen, lightboxIdx, reportTarget, openReaderSearch]);

  useEffect(() => {
    if (
      !isVisible ||
      (!pushUserSheet &&
        !showMoreMenu &&
        !showAuthorMenu &&
        !showRatingDetails &&
        !threadNav.showThreadSheet &&
        copyFallbackText === null &&
        floorPreview === null &&
        !readerSearchOpen)
    ) {
      return;
    }
    const hasReaderDialog =
      copyFallbackText !== null ||
      showRatingDetails ||
      Boolean(pushUserSheet) ||
      showMoreMenu ||
      showAuthorMenu ||
      threadNav.showThreadSheet;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== 'Escape' ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.defaultPrevented ||
        lightboxIdx !== null ||
        reportTarget !== null ||
        (!hasReaderDialog && Boolean(document.querySelector('[role="dialog"]')))
      ) {
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      if (copyFallbackText !== null) {
        setCopyFallbackText(null);
        return;
      }
      if (showRatingDetails) {
        setShowRatingDetails(false);
      } else if (pushUserSheet) {
        setPushUserSheet(null);
      } else if (showMoreMenu && !deletingArticle) {
        if (confirmDeleteArticle) {
          setConfirmDeleteArticle(false);
          setDeleteArticleError(null);
        } else {
          setShowMoreMenu(false);
          setDeleteArticleError(null);
        }
      } else if (showAuthorMenu) {
        setShowAuthorMenu(false);
      } else if (threadNav.showThreadSheet) {
        threadNav.closeThreadSheet();
      } else if (floorPreview !== null) {
        setFloorPreview(null);
      } else if (readerSearchOpen) {
        closeReaderSearch();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isVisible,
    lightboxIdx,
    reportTarget,
    pushUserSheet,
    showMoreMenu,
    confirmDeleteArticle,
    showAuthorMenu,
    showRatingDetails,
    threadNav.showThreadSheet,
    threadNav.closeThreadSheet,
    deletingArticle,
    copyFallbackText,
    floorPreview,
    readerSearchOpen,
    closeReaderSearch,
  ]);

  // Reset visual state & scroll offset before paint on article transitions (prevents 1-frame
  // stale scrollTop, baselineFloor banner jump, or boardMode flip).
  useLayoutEffect(() => {
    if (!article) {
      trackedArticleKeyRef.current = null;
      clearPostPushTimers();
      clearBottomTimers();
      clearToastTimers();
      resetUserInteraction();
      liveFollowPinnedRef.current = false;
      programmaticLiveScrollUntilRef.current = 0;
      lastScrollTopRef.current = 0;
      if (scrollEl) {
        try {
          scrollEl.scrollTop = 0;
        } catch {
          // ignore read-only scrollTop in minimal test doubles
        }
      }
      setLivePausedNewCount(0);
      bottomRefreshPendingRef.current = null;
      prevLivePushCountRef.current = { articleKey: '', count: 0 };
      setLightboxIdx(null);
      setCopiedAid(false);
      setSharedToast(false);
      dismissScopedReaderToast();
      setBaselineFloor(0);
      setOptimisticPushes([]);
      setPushFilter('all');
      setFilterUserId(null);
      setFilterIp(null);
      setHighlightUserId(null);
      setHighlightCursor(0);
      setExpandImagesOverride(false);
      setManuallyExpandedImgIds(EMPTY_EXPANDED_IMAGE_IDS);
      expandTouchEndCleanupRef.current?.();
      resetReaderSearchState();
      setPushUserSheet(null);
      setShowAuthorMenu(false);
      setShowMoreMenu(false);
      setShowRatingDetails(false);
      setRatingDetailsData(null);
      setRatingDetailsError(null);
      setRatingDetailsLoading(false);
      setRatingOverride(null);
      setRatingBusy(false);
      setRatingFeedback(null);
      setHighlightedFloor(null);
      setFloorPreview(null);
      setReportTarget(null);
      setCopyFallbackText(null);
      floorJumpStackRef.current = [];
      setFloorJumpStack([]);
      setConfirmDeleteArticle(false);
      setDeletingArticle(false);
      setDeleteArticleError(null);
      setLiveMode(false);
      setInPushZone(false);
      isAtBottomRef.current = false;
      setIsAtBottom(false);
      setIsLongArticle(false);
      setBottomRefreshing(false);
      bbsTailSyncSeqRef.current++;
      bbsTailSyncingRef.current = false;
      ratingDetailsSeqRef.current++;
      ratingDetailsInFlightKeyRef.current = null;
      lastBbsSyncSuccessAtRef.current = 0;
      setBbsTailSyncing(false);
      setBbsSyncOfferActive(false);
      setBottomFeedback(null);
      setBoardMode(false);
      setBoardModeZoomed(false);
      setVisiblePushLimit(INITIAL_PUSH_BATCH);
      return;
    }
    const key = `${article.board.toLowerCase()}:${article.id}`;
    if (trackedArticleKeyRef.current !== key) {
      trackedArticleKeyRef.current = key;
      clearPostPushTimers();
      clearBottomTimers();
      clearToastTimers();
      resetUserInteraction();
      liveFollowPinnedRef.current = false;
      programmaticLiveScrollUntilRef.current = 0;
      lastScrollTopRef.current = 0;
      setLivePausedNewCount(0);
      bottomRefreshPendingRef.current = null;
      prevLivePushCountRef.current = { articleKey: key, count: article.pushes.length };
      const matchingUnreadBaseline =
        initialJump &&
        initialJump.kind === 'unread' &&
        initialJump.baselineFloor !== undefined &&
        getTrackedThreadKey(initialJump.board, initialJump.articleId) ===
          getTrackedThreadKey(article.board, article.id)
          ? initialJump.baselineFloor
          : null;
      const prevSeen =
        matchingUnreadBaseline !== null
          ? matchingUnreadBaseline
          : getLastReadFloor(article.board, article.id);
      setLightboxIdx(null);
      setCopiedAid(false);
      setSharedToast(false);
      dismissScopedReaderToast();
      setBaselineFloor(prevSeen);
      setOptimisticPushes([]);
      setPushFilter('all');
      setFilterUserId(null);
      setFilterIp(null);
      setHighlightUserId(null);
      setHighlightCursor(0);
      setExpandImagesOverride(false);
      setManuallyExpandedImgIds(EMPTY_EXPANDED_IMAGE_IDS);
      expandTouchEndCleanupRef.current?.();
      resetReaderSearchState();
      setPushUserSheet(null);
      setShowAuthorMenu(false);
      setShowMoreMenu(false);
      setShowRatingDetails(false);
      setRatingDetailsData(null);
      setRatingDetailsError(null);
      setRatingDetailsLoading(false);
      setRatingOverride(null);
      setRatingBusy(false);
      setRatingFeedback(null);
      setHighlightedFloor(null);
      setFloorPreview(null);
      setReportTarget(null);
      setCopyFallbackText(null);
      floorJumpStackRef.current = [];
      setFloorJumpStack([]);
      setConfirmDeleteArticle(false);
      setDeletingArticle(false);
      setDeleteArticleError(null);
      setLiveMode(false);
      setInPushZone(false);
      isAtBottomRef.current = false;
      setIsAtBottom(false);
      setIsLongArticle(false);
      setBottomRefreshing(false);
      bbsTailSyncSeqRef.current++;
      bbsTailSyncingRef.current = false;
      ratingDetailsSeqRef.current++;
      ratingDetailsInFlightKeyRef.current = null;
      lastBbsSyncSuccessAtRef.current = 0;
      setBbsTailSyncing(false);
      setBbsSyncOfferActive(false);
      setBottomFeedback(null);
      setBoardMode(Boolean(article.hasAnsiArt));
      setBoardModeZoomed(false);
      setVisiblePushLimit(
        prevSeen > 0 && article.pushes.length > prevSeen
          ? Math.max(INITIAL_PUSH_BATCH, prevSeen + 80)
          : INITIAL_PUSH_BATCH,
      );
      if (scrollEl) {
        try {
          scrollEl.scrollTop = 0;
        } catch {
          // ignore read-only scrollTop in minimal test doubles
        }
        scrollEl.scrollTo?.({ top: 0 });
      }
    }
  }, [
    article,
    initialJump,
    scrollEl,
    getLastReadFloor,
    clearPostPushTimers,
    clearBottomTimers,
    clearToastTimers,
    resetUserInteraction,
    resetReaderSearchState,
    dismissScopedReaderToast,
  ]);

  // Persist last-read floor & sync tracked thread state after commit
  useEffect(() => {
    if (!article || !isVisible) return;
    if (article.pushes.length > 0) {
      let maxFloor = article.pushes.length;
      for (const p of article.pushes) {
        if (p.floor > maxFloor) maxFloor = p.floor;
      }
      setLastReadFloor(article.board, article.id, maxFloor);
    }
    if (!article.requiresOver18) {
      if (
        hasReliableDetailPushScore(article) &&
        !(article.id.startsWith('optimistic-') && !isValidArticleId(article.id))
      ) {
        setLastReadPushScore(article.board, article.id, getDetailPushScoreBucket(article));
      }
      trackedThreadsStore.syncOpenedArticle(trackedOwnerKey, article);
    }
  }, [article, isVisible, trackedOwnerKey, setLastReadFloor, setLastReadPushScore]);

  const readerEffectiveUser = bbs.effectiveUsername || bbs.username || '';
  const signedInUserLower =
    readerAccountState !== 'logged_out' && readerEffectiveUser
      ? readerEffectiveUser.trim().toLowerCase()
      : '';
  signedInUserLowerRef.current = signedInUserLower;

  // Clear rating state and invalidate in-flight rating/details requests when account changes
  useEffect(() => {
    rateReqSeqRef.current++;
    ratingDetailsSeqRef.current++;
    ratingDetailsInFlightKeyRef.current = null;
    setRatingOverride(null);
    setRatingBusy(false);
    setShowRatingDetails(false);
    setRatingDetailsData(null);
    setRatingDetailsError(null);
    setRatingDetailsLoading(false);
  }, [signedInUserLower]);

  // Clear local optimistic rating override when refreshed article rating arrives
  useEffect(() => {
    setRatingOverride(null);
  }, [articleKey, article?.rating]);

  // Prune optimistic pushes cleanly once the refreshed article includes them
  useEffect(() => {
    if (!article || optimisticPushes.length === 0) return;
    const { remainingOptimistic } = reconcileOptimisticPushes(
      article.pushes,
      optimisticPushes,
      article.authorId,
    );
    if (remainingOptimistic.length !== optimisticPushes.length) {
      setOptimisticPushes(remainingOptimistic);
    }
  }, [article, optimisticPushes]);

  // Sync real-time Live mode state to parent long-polling loop when supported;
  // fall back to 15s interval only when rendered standalone without `onLiveModeChange`.
  useEffect(() => {
    const active = Boolean(liveMode && article && !isCurrentArticleHidden && isVisible && !isDemoMode());
    if (hasExternalLivePoller) {
      onLiveModeChangeRef.current?.(active);
      return () => {
        onLiveModeChangeRef.current?.(false);
      };
    }
    if (!active) return;

    let timer: ReturnType<typeof setInterval> | null = null;
    const startPolling = () => {
      if (timer !== null) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      timer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        onRefreshRef.current();
      }, LIVE_REFRESH_INTERVAL_MS);
    };
    const stopPolling = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        stopPolling();
      } else {
        startPolling();
      }
    };

    startPolling();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      stopPolling();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [liveMode, article?.id, article?.board, isCurrentArticleHidden, isVisible, hasExternalLivePoller]);

  // When Live mode is active, auto-follow newly arriving pushes while pinned (or show resume pill when user scrolled up)
  useEffect(() => {
    if (!article) return;
    const prev = prevLivePushCountRef.current;
    const count = article.pushes.length;
    if (prev.articleKey === articleKey && count > prev.count) {
      const recentlySyncedFromBbs = Date.now() - lastBbsSyncSuccessAtRef.current < 500;
      if (
        liveMode &&
        !bottomRefreshPendingRef.current?.active &&
        !bbsTailSyncingRef.current &&
        !recentlySyncedFromBbs
      ) {
        const delta = count - prev.count;
        if (liveFollowPinnedRef.current && !userInteractingRef.current) {
          clearBbsSyncOffer();
          setVisiblePushLimit((cur) => Math.max(cur, count + 10));
          showBottomFeedback('new', `+${delta} 則新推文`);
          scheduleScrollToBottom(articleKey, {
            respectUserInteraction: true,
            markLiveProgrammatic: true,
          });
        } else {
          setLivePausedNewCount((c) => c + delta);
        }
      }
    }
    prevLivePushCountRef.current = { articleKey, count };
  }, [article, articleKey, liveMode, showBottomFeedback, scheduleScrollToBottom, clearBbsSyncOffer]);

  const { mergedPushes, mergedStats } = useMemo(() => {
    if (!article) {
      return {
        mergedPushes: [] as PushItem[],
        mergedStats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
      };
    }
    const { mergedPushes: combined, remainingOptimistic } = reconcileOptimisticPushes(
      article.pushes,
      optimisticPushes,
      article.authorId,
    );
    if (remainingOptimistic.length === 0) {
      return { mergedPushes: combined, mergedStats: article.stats };
    }
    let addPush = 0;
    let addBoo = 0;
    let addArrow = 0;
    for (const opt of remainingOptimistic) {
      if (opt.tag === '推') addPush++;
      else if (opt.tag === '噓') addBoo++;
      else addArrow++;
    }
    return {
      mergedPushes: combined,
      mergedStats: {
        total: article.stats.total + remainingOptimistic.length,
        push: article.stats.push + addPush,
        boo: article.stats.boo + addBoo,
        arrow: article.stats.arrow + addArrow,
        score: article.stats.score + addPush - addBoo,
      },
    };
  }, [article, optimisticPushes]);

  const blockedSet = useMemo(
    () => new Set(blockedAuthors.map((a) => a.toLowerCase())),
    [blockedAuthors],
  );
  const blockedSetRef = useRef(blockedSet);
  blockedSetRef.current = blockedSet;

  const hiddenPushKeySet = useMemo(() => new Set(hiddenPushKeys), [hiddenPushKeys]);
  const hiddenPushKeySetRef = useRef(hiddenPushKeySet);
  hiddenPushKeySetRef.current = hiddenPushKeySet;

  const sameIpGroups = useMemo(() => {
    if (!highlightSameIpPushes || mergedPushes.length < 2) return EMPTY_SAME_IP_GROUPS;
    return buildSameIpGroups(mergedPushes);
  }, [highlightSameIpPushes, mergedPushes]);

  const inferredPushShowIp = useMemo(() => {
    if (!article || article.commentMode === 'nest') return null;
    return inferBoardPushShowIp(article.pushes);
  }, [article?.commentMode, article?.pushes]);

  const sameIpGroupByFloor = useMemo(() => {
    if (sameIpGroups.size === 0) return null;
    const map = new Map<number, number>();
    for (let i = 0; i < mergedPushes.length; i++) {
      const p = mergedPushes[i];
      if (p.isDeleted || p.isRemoved) continue;
      const ip = splitPushIpAndTime(p.ipDatetime).ip;
      if (!ip) continue;
      const group = sameIpGroups.get(ip.toLowerCase());
      if (group) map.set(p.floor, group.index);
    }
    return map;
  }, [sameIpGroups, mergedPushes]);

  const { filteredPushes, hiddenBlockedPushCount } = useMemo(() => {
    if (!article) return { filteredPushes: [], hiddenBlockedPushCount: 0 };
    const boardLower = article.board.toLowerCase();
    const filterIpLower = filterIp ? filterIp.toLowerCase() : null;
    let hidden = 0;
    const list = mergedPushes.filter((p) => {
      if (
        blockedSet.has(p.userId.toLowerCase()) ||
        hiddenPushKeySet.has(`${boardLower}:${article.id}:${p.floor}`)
      ) {
        hidden++;
        return false;
      }
      if (filterUserId && !matchesPushUser(p, filterUserId, article.authorId)) {
        return false;
      }
      if (filterIpLower) {
        const { ip } = splitPushIpAndTime(p.ipDatetime);
        if (!ip || ip.toLowerCase() !== filterIpLower) return false;
      }
      return matchesPushTabFilter(p, pushFilter);
    });
    return { filteredPushes: list, hiddenBlockedPushCount: hidden };
  }, [article, mergedPushes, blockedSet, hiddenPushKeySet, filterUserId, filterIp, pushFilter]);

  const highlightedPushIndices = useMemo(() => {
    if (!article || !highlightUserId) return [] as number[];
    const indices: number[] = [];
    for (let i = 0; i < filteredPushes.length; i++) {
      if (matchesPushUser(filteredPushes[i], highlightUserId, article.authorId)) {
        indices.push(i);
      }
    }
    return indices;
  }, [article, filteredPushes, highlightUserId]);

  const highlightedPushIndexSet = useMemo(
    () => new Set(highlightedPushIndices),
    [highlightedPushIndices],
  );

  useEffect(() => {
    if (settings.autoLoadImages) {
      expandTouchEndCleanupRef.current?.();
      if (expandImagesOverrideRef.current) {
        dismissScopedReaderToast();
      }
      setExpandImagesOverride(false);
      setManuallyExpandedImgIds(EMPTY_EXPANDED_IMAGE_IDS);
    }
  }, [settings.autoLoadImages, dismissScopedReaderToast]);

  const effectiveAutoLoadImages = settings.autoLoadImages || expandImagesOverride;

  const handleManualImageExpandChange = useCallback((instanceId: string, expanded: boolean) => {
    setManuallyExpandedImgIds((prev) => {
      if (expanded) {
        if (prev.has(instanceId)) return prev;
        const next = new Set(prev);
        next.add(instanceId);
        return next;
      }
      if (!prev.has(instanceId)) return prev;
      if (prev.size === 1) return EMPTY_EXPANDED_IMAGE_IDS;
      const next = new Set(prev);
      next.delete(instanceId);
      return next;
    });
  }, []);

  const totalVisibleImageCount = useMemo(() => {
    if (settings.autoLoadImages || !article || isCurrentArticleHidden) return 0;
    let count = 0;
    const countSegs = (segs: readonly { type: string; url?: string; originalUrl?: string }[]) => {
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i];
        if (
          seg.type === 'image' &&
          getImageFallbackCandidates(seg.url ?? '', seg.originalUrl ?? '').length > 0
        ) {
          count++;
        }
      }
    };
    if (!boardMode) {
      for (let i = 0; i < article.lines.length; i++) {
        countSegs(article.lines[i].segments);
      }
    }
    for (let i = 0; i < filteredPushes.length; i++) {
      const p = filteredPushes[i];
      if (!p.isDeleted && !p.isRemoved) {
        if (p.commentLines && p.commentLines.length > 0) {
          for (let j = 0; j < p.commentLines.length; j++) countSegs(p.commentLines[j].segments);
        } else {
          countSegs(p.segments);
        }
      }
      if (p.inlineReplies && p.inlineReplies.length > 0) {
        for (let j = 0; j < p.inlineReplies.length; j++) countSegs(p.inlineReplies[j].segments);
      }
    }
    return count;
  }, [settings.autoLoadImages, article, isCurrentArticleHidden, boardMode, filteredPushes]);

  const unexpandedImageCount = Math.max(0, totalVisibleImageCount - manuallyExpandedImgIds.size);
  const canExpandAllImages =
    !settings.autoLoadImages && !expandImagesOverride && unexpandedImageCount >= 2;

  const handleExpandAllImages = useCallback(
    (source: 'touch' | 'contextmenu', touchHost?: HTMLElement | null) => {
      if (source === 'touch') {
        clearWindowSelection();
        armGhostClickGuard(2_000);
        // The collapsed <button> detaches immediately as images expand; per W3C Touch Events,
        // `touchend`/`touchcancel` for that active touch stays on the detached subtree and never
        // reaches `window` capture, so attach directly to `touchHost` (with `window` fallback).
        const cleanupPendingTouchEnd = () => {
          touchHost?.removeEventListener('touchend', onLift, true);
          touchHost?.removeEventListener('touchcancel', onLift, true);
          window.removeEventListener('touchend', onLift, true);
          window.removeEventListener('touchcancel', onLift, true);
          window.removeEventListener('touchstart', onNextTouchStart, true);
          if (expandTouchEndCleanupRef.current === cleanupPendingTouchEnd) {
            expandTouchEndCleanupRef.current = null;
          }
          // Release the orphaned scrollEl/window touch-interaction latch when `touchHost` detached
          // mid-touch so `touchend` won't leave `touchActiveRef`/`userInteractingRef` stuck `true`
          // and suppress above-viewport image scroll-anchor compensation or Live Mode auto-scroll.
          if (touchHost && !touchHost.isConnected) {
            if (pointerActiveRef.current) {
              touchActiveRef.current = false;
            } else {
              resetUserInteraction();
            }
          }
        };
        const onNextTouchStart = (ev: TouchEvent) => {
          if (ev.touches && ev.touches.length > 1) return;
          cleanupPendingTouchEnd();
        };
        const onLift = (ev: TouchEvent) => {
          if (ev.touches && ev.touches.length > 0) return;
          if (ev.cancelable) ev.preventDefault();
          cleanupPendingTouchEnd();
          armGhostClickGuard(PUSH_LONG_PRESS_GHOST_CLICK_MS);
        };
        expandTouchEndCleanupRef.current?.();
        expandTouchEndCleanupRef.current = cleanupPendingTouchEnd;
        touchHost?.addEventListener('touchend', onLift, { capture: true, passive: false });
        touchHost?.addEventListener('touchcancel', onLift, { capture: true, passive: false });
        window.addEventListener('touchend', onLift, { capture: true, passive: false });
        window.addEventListener('touchcancel', onLift, { capture: true, passive: false });
        window.addEventListener('touchstart', onNextTouchStart, true);
      }
      setManuallyExpandedImgIds(EMPTY_EXPANDED_IMAGE_IDS);
      setExpandImagesOverride(true);
      showScopedReaderToast({
        kind: 'info',
        text: '已展開本篇全部圖片（僅限本次閱讀）',
        actionLabel: '收合',
        actionTestId: 'reader-collapse-images-toast-btn',
        onAction: resetArticleImageExpansion,
        testId: 'reader-expand-all-images-toast',
        durationMs: 4_200,
      });
    },
    [armGhostClickGuard, resetArticleImageExpansion, resetUserInteraction, showScopedReaderToast],
  );

  const handleExpandAllTouchEnd = useCallback(() => {
    expandTouchEndCleanupRef.current?.();
    clearWindowSelection();
    armGhostClickGuard(PUSH_LONG_PRESS_GHOST_CLICK_MS);
  }, [armGhostClickGuard]);

  const imageExpandObserver = useMemo(() => {
    if (settings.autoLoadImages) return null;
    return {
      resetKey: `${articleKey}:${imageResetSeq}`,
      onManualExpandChange: expandImagesOverride ? null : handleManualImageExpandChange,
      onExpandAll: canExpandAllImages ? handleExpandAllImages : null,
      onExpandAllTouchEnd: handleExpandAllTouchEnd,
      isGhostClickSuppressed,
    };
  }, [
    settings.autoLoadImages,
    articleKey,
    imageResetSeq,
    expandImagesOverride,
    handleManualImageExpandChange,
    canExpandAllImages,
    handleExpandAllImages,
    handleExpandAllTouchEnd,
    isGhostClickSuppressed,
  ]);

  const highlightCount = highlightedPushIndices.length;
  const safeHighlightCursor =
    highlightCount > 0 ? Math.min(highlightCursor, highlightCount - 1) : 0;
  const activeHighlightedPushIndex =
    highlightCount > 0 ? highlightedPushIndices[safeHighlightCursor] : -1;

  useEffect(() => {
    if (highlightCount === 0) {
      setHighlightCursor(0);
    } else {
      setHighlightCursor((cur) => (cur >= highlightCount ? highlightCount - 1 : cur));
    }
  }, [highlightCount]);

  const pushUserStats = useMemo(() => {
    if (!article || !pushUserSheet) return null;
    let total = 0;
    let push = 0;
    let boo = 0;
    let arrow = 0;
    for (const p of mergedPushes) {
      if (isSameUserId(p.userId, pushUserSheet.userId)) {
        total++;
        if (p.tag === '推') push++;
        else if (p.tag === '噓') boo++;
        else arrow++;
      }
    }
    return { total, push, boo, arrow };
  }, [article, mergedPushes, pushUserSheet]);

  const articleBaseYear = useMemo(() => resolveArticleBaseYear(article?.id), [article?.id]);

  const { mediaPushCount, opPushCount } = useMemo(() => {
    const boardLower = article?.board.toLowerCase() ?? '';
    const artId = article?.id ?? '';
    let mediaCount = 0;
    let opCount = 0;
    for (const p of mergedPushes) {
      if (blockedSet.has(p.userId.toLowerCase())) continue;
      if (artId && hiddenPushKeySet.has(`${boardLower}:${artId}:${p.floor}`)) continue;
      if (p.media.length > 0) mediaCount++;
      if (p.isOp || Boolean(p.inlineReplies?.length)) opCount++;
    }
    return { mediaPushCount: mediaCount, opPushCount: opCount };
  }, [article?.board, article?.id, mergedPushes, blockedSet, hiddenPushKeySet]);

  const newPushCount = useMemo(() => {
    if (!article || baselineFloor <= 0) return 0;
    let count = 0;
    for (const p of mergedPushes) {
      if (p.floor > baselineFloor) count++;
    }
    return count;
  }, [article, baselineFloor, mergedPushes]);

  const canShowNewPushDivider =
    newPushCount > 0 && pushFilter === 'all' && !filterUserId && !filterIp;

  const renderedPushes = useMemo(() => {
    if (visiblePushLimit >= filteredPushes.length) return filteredPushes;
    if (!mergeConsecutivePushes || article?.commentMode === 'nest' || visiblePushLimit <= 0) {
      return filteredPushes.slice(0, visiblePushLimit);
    }
    let end = visiblePushLimit;
    let groupStart = end - 1;
    while (groupStart > 0) {
      const prev = filteredPushes[groupStart - 1];
      const curr = filteredPushes[groupStart];
      const currIsFirstNew =
        canShowNewPushDivider && curr.floor > baselineFloor && prev.floor <= baselineFloor;
      if (!canMergePushWithPrev(prev, curr, currIsFirstNew, article?.commentMode, undefined, articleBaseYear)) {
        break;
      }
      groupStart--;
    }
    let groupPolarity: PushPolarity = null;
    for (let i = groupStart; i < end; i++) {
      const tag = filteredPushes[i].tag;
      if (tag === '推' || tag === '噓') groupPolarity = tag;
    }
    while (end < filteredPushes.length) {
      const prev = filteredPushes[end - 1];
      const curr = filteredPushes[end];
      const currIsFirstNew =
        canShowNewPushDivider && curr.floor > baselineFloor && prev.floor <= baselineFloor;
      if (
        !canMergePushWithPrev(prev, curr, currIsFirstNew, article?.commentMode, groupPolarity, articleBaseYear)
      ) {
        break;
      }
      if (curr.tag === '推' || curr.tag === '噓') groupPolarity = curr.tag;
      end++;
    }
    return filteredPushes.slice(0, end);
  }, [
    filteredPushes,
    visiblePushLimit,
    mergeConsecutivePushes,
    article?.commentMode,
    canShowNewPushDivider,
    baselineFloor,
    articleBaseYear,
  ]);

  // Auto-expand more pushes smoothly as user scrolls near bottom of long threads
  const hasMorePushesToRender = renderedPushes.length < filteredPushes.length;
  useEffect(() => {
    const sentinel = pushMoreSentinelRef.current;
    if (!sentinel || !scrollEl || !hasMorePushesToRender) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisiblePushLimit((n) => n + PUSH_BATCH_STEP);
        }
      },
      { root: scrollEl, rootMargin: '420px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [scrollEl, hasMorePushesToRender]);

  const articlePushesForPreview = article?.pushes;
  const articleLinesForPreview = article?.lines;
  const articleUrlForPreview = article?.url;
  const articleBoardForPreview = article?.board;
  const articleIdForPreview = article?.id;
  const pushLinkPreviewsByFloor = useMemo(() => {
    if (
      !articlePushesForPreview ||
      !articleLinesForPreview ||
      !settings.showLinkPreviews ||
      articlePushesForPreview.length === 0
    ) {
      return EMPTY_PUSH_LINK_PREVIEWS;
    }
    const excludeUrls = boardMode
      ? undefined
      : Array.from(
          collectArticleLinkPreviews(articleLinesForPreview, articleUrlForPreview, true).values(),
        ).flat();
    const boardLower = articleBoardForPreview?.toLowerCase() ?? '';
    const artId = articleIdForPreview ?? '';
    const eligiblePushes =
      blockedSet.size === 0 && hiddenPushKeySet.size === 0
        ? articlePushesForPreview
        : articlePushesForPreview.filter(
            (p) =>
              !blockedSet.has(p.userId.toLowerCase()) &&
              !(artId && hiddenPushKeySet.has(`${boardLower}:${artId}:${p.floor}`)),
          );
    return collectPushLinkPreviews(eligiblePushes, {
      enabled: true,
      articleUrl: articleUrlForPreview,
      excludeUrls,
    });
  }, [
    articlePushesForPreview,
    articleLinesForPreview,
    articleUrlForPreview,
    articleBoardForPreview,
    articleIdForPreview,
    boardMode,
    settings.showLinkPreviews,
    blockedSet,
    hiddenPushKeySet,
  ]);

  const pushMergeLayout = useMemo(
    () =>
      computePushMergeLayout(
        renderedPushes,
        mergeConsecutivePushes,
        article?.commentMode,
        canShowNewPushDivider,
        baselineFloor,
        articleBaseYear,
      ),
    [
      renderedPushes,
      mergeConsecutivePushes,
      article?.commentMode,
      canShowNewPushDivider,
      baselineFloor,
      articleBaseYear,
    ],
  );

  const articleRef = useRef(article);
  articleRef.current = article;
  const articleKeyRef = useRef(articleKey);
  articleKeyRef.current = articleKey;
  const mergedPushesRef = useRef(mergedPushes);
  mergedPushesRef.current = mergedPushes;
  const visiblePushLimitRef = useRef(visiblePushLimit);
  visiblePushLimitRef.current = visiblePushLimit;
  const pushFilterRef = useRef(pushFilter);
  pushFilterRef.current = pushFilter;
  const filterUserIdRef = useRef(filterUserId);
  filterUserIdRef.current = filterUserId;
  const filterIpRef = useRef(filterIp);
  filterIpRef.current = filterIp;
  const handleToggleFilterIp = useCallback(
    (ip: string) => {
      const normalized = ip.trim();
      if (!normalized) return;
      clearReaderSearchOwnership();
      setFilterIp((prev) => (prev?.toLowerCase() === normalized.toLowerCase() ? null : normalized));
      setFilterUserId(null);
      setHighlightUserId(null);
      setHighlightCursor(0);
    },
    [clearReaderSearchOwnership],
  );
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const openLightboxByUrl = useCallback((url: string) => {
    const curArticle = articleRef.current;
    if (!curArticle || curArticle.media.length === 0) return;
    const idx = curArticle.media.findIndex(
      (m) =>
        m.url === url ||
        getImageFallbackCandidates(m.url, m.originalUrl).includes(url),
    );
    setLightboxIdx(idx >= 0 ? idx : 0);
  }, []);

  const handleOpenArticleLink = useCallback(
    (url: string) => {
      if (!isDemoMode()) {
        const parsed = parsePttDeepLinkUrl(url);
        if (parsed) {
          if (parsed.article) {
            const cur = articleRef.current;
            const isSameCurrentArticle = Boolean(
              cur &&
                cur.board.toLowerCase() === parsed.article.board.toLowerCase() &&
                cur.id.replace(/\.html$/i, '').toUpperCase() === parsed.article.id,
            );
            if (!isSameCurrentArticle && onJumpToArticle) {
              onJumpToArticle(parsed.article.board, parsed.article.id);
              return;
            }
          } else if (onSelectBoard) {
            onSelectBoard(parsed.board);
            return;
          }
        }
      }
      void openExternalUrl(url);
    },
    [onJumpToArticle, onSelectBoard],
  );

  const handleToggleBoardMode = useCallback(() => {
    setBoardMode((v) => {
      if (v) setBoardModeZoomed(false);
      return !v;
    });
  }, []);

  const handleToggleBoardZoom = useCallback(() => {
    setBoardModeZoomed((v) => !v);
  }, []);

  const handleSelectPushUser = useCallback(
    (target: PushUserSheetTarget, source: PushSheetOpenSource = 'click') => {
      if (source === 'touch') {
        clearWindowSelection();
        armGhostClickGuard(2_000);
      }
      const cur = pushUserSheetRef.current;
      if (
        source === 'touch' &&
        cur &&
        cur.userId === target.userId &&
        cur.pushKey !== undefined &&
        cur.pushKey === target.pushKey
      ) {
        return;
      }
      setPushUserSheet(target);
    },
    [armGhostClickGuard],
  );

  const handlePushLongPressTouchEnd = useCallback(() => {
    clearWindowSelection();
    armGhostClickGuard(PUSH_LONG_PRESS_GHOST_CLICK_MS);
  }, [armGhostClickGuard]);

  const scrollToHighlightPush = useCallback(
    (floor: number, needsExpansion: boolean) => {
      cancelActiveScrollAnchor();
      const elementId = `minptt-floor-${floor}`;
      const expectedKey = articleKeyRef.current;
      const findEl = (): HTMLElement | null =>
        articleContentElRef.current?.querySelector<HTMLElement>(`[id="${elementId}"]`) ??
        document.getElementById(elementId);

      if (highlightScrollRafRef.current !== null) {
        cancelAnimationFrame(highlightScrollRafRef.current);
        highlightScrollRafRef.current = null;
      }

      if (!needsExpansion) {
        const el = findEl();
        if (el) {
          el.scrollIntoView({ behavior: getScrollBehavior(), block: 'center' });
          return;
        }
      }

      highlightScrollRafRef.current = requestAnimationFrame(() => {
        highlightScrollRafRef.current = null;
        if (!mountedRef.current || trackedArticleKeyRef.current !== expectedKey) return;
        const el = findEl();
        if (el) {
          el.scrollIntoView({ behavior: getScrollBehavior(), block: 'center' });
          return;
        }
        highlightScrollRafRef.current = requestAnimationFrame(() => {
          highlightScrollRafRef.current = null;
          if (!mountedRef.current || trackedArticleKeyRef.current !== expectedKey) return;
          findEl()?.scrollIntoView({ behavior: getScrollBehavior(), block: 'center' });
        });
      });
    },
    [cancelActiveScrollAnchor],
  );

  const handleToggleHighlightUser = useCallback(
    (target: PushUserSheetTarget) => {
      const curArticle = articleRef.current;
      if (!curArticle) return;
      clearReaderSearchOwnership();
      if (highlightUserId === target.userId) {
        setHighlightUserId(null);
        setHighlightCursor(0);
        return;
      }
      const wasFiltered = filterUserIdRef.current !== null || filterIpRef.current !== null;
      setFilterUserId(null);
      setFilterIp(null);
      setHighlightUserId(target.userId);
      // Resolve anchor index against the post-clear list so highlightCursor matches
      // the tapped push even when switching directly out of filterUserId mode.
      const nextMatches: Array<{ filteredIdx: number; floor: number }> = [];
      let filteredIdx = 0;
      const boardLower = curArticle.board.toLowerCase();
      for (const p of mergedPushesRef.current) {
        if (blockedSet.has(p.userId.toLowerCase())) continue;
        if (hiddenPushKeySetRef.current.has(`${boardLower}:${curArticle.id}:${p.floor}`)) continue;
        if (!matchesPushTabFilter(p, pushFilter)) continue;
        if (matchesPushUser(p, target.userId, curArticle.authorId)) {
          nextMatches.push({ filteredIdx, floor: p.floor });
        }
        filteredIdx++;
      }
      let anchor = 0;
      if (typeof target.pushFloor === 'number') {
        const floorMatchIdx = nextMatches.findIndex((m) => m.floor === target.pushFloor);
        if (floorMatchIdx >= 0) anchor = floorMatchIdx;
      } else if (typeof target.pushIndex === 'number' && !wasFiltered) {
        const idxMatch = nextMatches.findIndex((m) => m.filteredIdx === target.pushIndex);
        if (idxMatch >= 0) anchor = idxMatch;
      }
      setHighlightCursor(anchor);
      const anchored = nextMatches[anchor];
      if (anchored) {
        const needsExpansion = anchored.filteredIdx + 1 > visiblePushLimitRef.current;
        if (needsExpansion) {
          setVisiblePushLimit((cur) => Math.max(cur, anchored.filteredIdx + 20));
        }
        if (wasFiltered || needsExpansion) {
          scrollToHighlightPush(anchored.floor, true);
        }
      }
    },
    [blockedSet, clearReaderSearchOwnership, highlightUserId, pushFilter, scrollToHighlightPush],
  );

  const handleStepHighlight = useCallback(
    (delta: -1 | 1) => {
      const count = highlightedPushIndices.length;
      if (count <= 1) return;
      const nextCursor = (safeHighlightCursor + delta + count) % count;
      setHighlightCursor(nextCursor);
      const targetFilteredIdx = highlightedPushIndices[nextCursor];
      const targetPush = filteredPushes[targetFilteredIdx];
      if (!targetPush) return;
      if (liveModeRef.current) {
        liveFollowPinnedRef.current = false;
        programmaticLiveScrollUntilRef.current = 0;
        clearScrollToBottomTimers();
      }
      const needsExpansion = targetFilteredIdx + 1 > visiblePushLimitRef.current;
      if (needsExpansion) {
        setVisiblePushLimit((cur) => Math.max(cur, targetFilteredIdx + 20));
      }
      scrollToHighlightPush(targetPush.floor, needsExpansion);
    },
    [
      clearScrollToBottomTimers,
      filteredPushes,
      highlightedPushIndices,
      safeHighlightCursor,
      scrollToHighlightPush,
    ],
  );

  // Debounce reader search input (150ms); clear immediately when empty.
  useEffect(() => {
    if (readerSearchDebounceRef.current !== null) {
      clearTimeout(readerSearchDebounceRef.current);
      readerSearchDebounceRef.current = null;
    }
    if (!readerSearchOpen) return;
    const trimmed = readerSearchDraft.trim();
    if (!trimmed) {
      if (readerSearchQueryRef.current !== '') setReaderSearchQuery('');
      return;
    }
    if (trimmed === readerSearchQueryRef.current) return;
    readerSearchDebounceRef.current = setTimeout(() => {
      readerSearchDebounceRef.current = null;
      setReaderSearchQuery(trimmed);
    }, 150);
    return () => {
      if (readerSearchDebounceRef.current !== null) {
        clearTimeout(readerSearchDebounceRef.current);
        readerSearchDebounceRef.current = null;
      }
    };
  }, [readerSearchOpen, readerSearchDraft]);

  const unblockedReaderPushes = useMemo(() => {
    if (!article || !readerSearchOpen || readerSearchMode !== 'user') return [] as PushItem[];
    const boardLower = article.board.toLowerCase();
    return mergedPushes.filter(
      (p) =>
        !blockedSet.has(p.userId.toLowerCase()) &&
        !hiddenPushKeySet.has(`${boardLower}:${article.id}:${p.floor}`),
    );
  }, [article, readerSearchOpen, readerSearchMode, mergedPushes, blockedSet, hiddenPushKeySet]);

  const readerSearchIndex = useMemo(() => {
    if (!article || !readerSearchOpen || readerSearchMode !== 'content' || !readerSearchQuery) {
      return EMPTY_ARTICLE_SEARCH_INDEX;
    }
    return buildArticleSearchIndex(article.lines, filteredPushes, readerSearchQuery);
  }, [article, readerSearchOpen, readerSearchMode, readerSearchQuery, filteredPushes]);

  const readerContentMatchCount = readerSearchIndex.matches.length;
  const readerContentSearchActive =
    readerSearchOpen && readerSearchMode === 'content' && readerContentMatchCount > 0;
  const safeReaderSearchCursor =
    readerContentMatchCount > 0
      ? Math.min(readerSearchCursor, readerContentMatchCount - 1)
      : 0;
  const activeReaderSearchMatch =
    readerContentMatchCount > 0 ? readerSearchIndex.matches[safeReaderSearchCursor] : null;

  useEffect(() => {
    if (readerContentMatchCount === 0) {
      setReaderSearchCursor(0);
    } else {
      setReaderSearchCursor((cur) =>
        cur >= readerContentMatchCount ? readerContentMatchCount - 1 : cur,
      );
    }
  }, [readerContentMatchCount]);

  const scrollToContentSearchMatch = useCallback(
    (match: ArticleSearchMatch | null | undefined) => {
      if (!match) return;
      cancelActiveScrollAnchor();
      if (liveModeRef.current) {
        liveFollowPinnedRef.current = false;
        programmaticLiveScrollUntilRef.current = 0;
        clearScrollToBottomTimers();
      }
      if (
        typeof match.filteredIdx === 'number' &&
        match.filteredIdx + 1 > visiblePushLimitRef.current
      ) {
        const needed = match.filteredIdx + 20;
        setVisiblePushLimit((cur) => Math.max(cur, needed));
      }
      if (readerSearchScrollRafRef.current !== null) {
        cancelAnimationFrame(readerSearchScrollRafRef.current);
        readerSearchScrollRafRef.current = null;
      }
      const expectedKey = articleKeyRef.current;
      const findTarget = (): HTMLElement | null => {
        const root = articleContentElRef.current;
        const activeMark = root?.querySelector<HTMLElement>(
          'mark[data-reader-search-mark="active"]',
        );
        if (activeMark) return activeMark;
        if (typeof match.lineIndex === 'number') {
          return (
            root?.querySelector<HTMLElement>(`[data-body-line-idx="${match.lineIndex}"]`) ?? null
          );
        }
        if (typeof match.floor === 'number') {
          return (
            root?.querySelector<HTMLElement>(`[id="minptt-floor-${match.floor}"]`) ??
            document.getElementById(`minptt-floor-${match.floor}`)
          );
        }
        return null;
      };
      const scrollNow = (el: HTMLElement) => {
        if (typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({
            behavior: getScrollBehavior(),
            block: 'center',
          });
        }
      };
      readerSearchScrollRafRef.current = requestAnimationFrame(() => {
        readerSearchScrollRafRef.current = null;
        if (!mountedRef.current || trackedArticleKeyRef.current !== expectedKey) return;
        const el = findTarget();
        if (el) {
          scrollNow(el);
          return;
        }
        readerSearchScrollRafRef.current = requestAnimationFrame(() => {
          readerSearchScrollRafRef.current = null;
          if (!mountedRef.current || trackedArticleKeyRef.current !== expectedKey) return;
          const retryEl = findTarget();
          if (retryEl) scrollNow(retryEl);
        });
      });
    },
    [cancelActiveScrollAnchor, clearScrollToBottomTimers],
  );

  useEffect(() => {
    if (!readerSearchOpen || readerSearchMode !== 'content') return;
    const q = readerSearchIndex.queryLower;
    if (!q) {
      lastAutoScrolledQueryRef.current = '';
      return;
    }
    if (lastAutoScrolledQueryRef.current === q) return;
    lastAutoScrolledQueryRef.current = q;
    setReaderSearchCursor(0);
    if (readerSearchIndex.matches.length > 0) {
      scrollToContentSearchMatch(readerSearchIndex.matches[0]);
    }
  }, [readerSearchOpen, readerSearchMode, readerSearchIndex, scrollToContentSearchMatch]);

  const applyReaderUserSearch = useCallback(
    (rawUserId: string, displayMode: 'highlight' | 'filter', record: boolean) => {
      const curArticle = articleRef.current;
      if (!curArticle) return;
      const trimmed = rawUserId.trim();
      if (!trimmed) return;
      const boardLower = curArticle.board.toLowerCase();
      const visiblePool = mergedPushesRef.current.filter(
        (p) =>
          !blockedSet.has(p.userId.toLowerCase()) &&
          !hiddenPushKeySetRef.current.has(`${boardLower}:${curArticle.id}:${p.floor}`),
      );
      const visibleAuthorId = blockedSet.has(curArticle.authorId.trim().toLowerCase())
        ? ''
        : curArticle.authorId;
      const canonical =
        resolveCanonicalPushUserId(visiblePool, visibleAuthorId, trimmed) ?? trimmed;
      if (record) recordReaderSearch(canonical, 'user');
      if (readerSearchUserOwnedRef.current === null) {
        readerSearchPrevManualRef.current = {
          highlightUserId: highlightUserIdRef.current,
          highlightCursor: highlightCursorRef.current,
          filterUserId: filterUserIdRef.current,
          filterIp: filterIpRef.current,
        };
      }
      const nextOwned = { kind: displayMode, userId: canonical };
      readerSearchUserOwnedRef.current = nextOwned;
      setReaderSearchOwnedUser(nextOwned);
      lastAutoAppliedUserKeyRef.current = `${displayMode}\0${canonical.toLowerCase()}`;
      if (displayMode === 'filter') {
        setHighlightUserId(null);
        setHighlightCursor(0);
        setFilterIp(null);
        setFilterUserId(canonical);
        return;
      }
      setFilterUserId(null);
      setFilterIp(null);
      setHighlightUserId(canonical);
      setHighlightCursor(0);
      let filteredIdx = 0;
      let firstMatch: { filteredIdx: number; floor: number } | null = null;
      for (const p of visiblePool) {
        if (!matchesPushTabFilter(p, pushFilter)) continue;
        if (matchesPushUser(p, canonical, curArticle.authorId)) {
          firstMatch = { filteredIdx, floor: p.floor };
          break;
        }
        filteredIdx++;
      }
      if (firstMatch) {
        if (liveModeRef.current) {
          liveFollowPinnedRef.current = false;
          programmaticLiveScrollUntilRef.current = 0;
          clearScrollToBottomTimers();
        }
        const needsExpansion = firstMatch.filteredIdx + 1 > visiblePushLimitRef.current;
        if (needsExpansion) {
          setVisiblePushLimit((cur) => Math.max(cur, firstMatch.filteredIdx + 20));
        }
        scrollToHighlightPush(firstMatch.floor, true);
      }
    },
    [blockedSet, clearScrollToBottomTimers, pushFilter, scrollToHighlightPush],
  );

  useEffect(() => {
    if (!readerSearchOpen || readerSearchMode !== 'user' || !article) return;
    const trimmed = readerSearchQuery.trim();
    if (!trimmed) {
      lastAutoAppliedUserKeyRef.current = '';
      releaseOwnedReaderSearchUser();
      return;
    }
    const key = `${readerSearchUserMode}\0${trimmed.toLowerCase()}`;
    if (lastAutoAppliedUserKeyRef.current === key) return;
    lastAutoAppliedUserKeyRef.current = key;
    const visibleAuthorId = blockedSet.has(article.authorId.trim().toLowerCase())
      ? ''
      : article.authorId;
    const canonical = resolveCanonicalPushUserId(unblockedReaderPushes, visibleAuthorId, trimmed);
    if (!canonical) {
      releaseOwnedReaderSearchUser();
      return;
    }
    applyReaderUserSearch(canonical, readerSearchUserMode, false);
  }, [
    readerSearchOpen,
    readerSearchMode,
    readerSearchQuery,
    readerSearchUserMode,
    article,
    blockedSet,
    unblockedReaderPushes,
    applyReaderUserSearch,
    releaseOwnedReaderSearchUser,
  ]);

  const activeReaderSearchUser = useMemo(() => {
    if (!readerSearchOpen || readerSearchMode !== 'user' || !readerSearchOwnedUser) return null;
    const current = readerSearchOwnedUser.kind === 'filter' ? filterUserId : highlightUserId;
    if (!current || current.toLowerCase() !== readerSearchOwnedUser.userId.toLowerCase()) {
      return null;
    }
    return current;
  }, [readerSearchOpen, readerSearchMode, readerSearchOwnedUser, filterUserId, highlightUserId]);

  const rawReaderUserSuggestions = useMemo(
    () =>
      readerSearchOpen && readerSearchMode === 'user'
        ? collectMatchingPushUserIds(unblockedReaderPushes, readerSearchDraft, 6)
        : [],
    [readerSearchOpen, readerSearchMode, unblockedReaderPushes, readerSearchDraft],
  );

  const readerUserSuggestions = useMemo(() => {
    if (!activeReaderSearchUser) return rawReaderUserSuggestions;
    const activeLower = activeReaderSearchUser.toLowerCase();
    return rawReaderUserSuggestions.filter((uid) => uid.toLowerCase() !== activeLower);
  }, [rawReaderUserSuggestions, activeReaderSearchUser]);

  const handleChangeReaderSearchMode = useCallback(
    (next: ReaderSearchMode) => {
      if (next === readerSearchMode) return;
      if (readerSearchDebounceRef.current !== null) {
        clearTimeout(readerSearchDebounceRef.current);
        readerSearchDebounceRef.current = null;
      }
      if (readerSearchMode === 'user') {
        releaseOwnedReaderSearchUser();
        lastAutoAppliedUserKeyRef.current = '';
      } else {
        setReaderSearchCursor(0);
        lastAutoScrolledQueryRef.current = '';
      }
      setReaderSearchMode(next);
      setReaderSearchQuery(readerSearchDraft.trim());
    },
    [readerSearchMode, readerSearchDraft, releaseOwnedReaderSearchUser],
  );

  const handleClearReaderSearchDraft = useCallback(() => {
    if (readerSearchDebounceRef.current !== null) {
      clearTimeout(readerSearchDebounceRef.current);
      readerSearchDebounceRef.current = null;
    }
    lastAutoScrolledQueryRef.current = '';
    lastAutoAppliedUserKeyRef.current = '';
    setReaderSearchDraft('');
    setReaderSearchQuery('');
    setReaderSearchCursor(0);
    if (readerSearchMode === 'user') {
      releaseOwnedReaderSearchUser();
    }
    readerSearchInputRef.current?.focus({ preventScroll: true });
  }, [readerSearchMode, releaseOwnedReaderSearchUser]);

  const handleStepReaderSearch = useCallback(
    (delta: -1 | 1, record = true) => {
      if (readerSearchMode === 'user') {
        if (readerSearchUserMode === 'highlight' && activeReaderSearchUser) {
          if (record) recordReaderSearch(activeReaderSearchUser, 'user');
          handleStepHighlight(delta);
        }
        return;
      }
      const count = readerSearchIndex.matches.length;
      if (count === 0) return;
      const indexed = readerSearchQuery.trim();
      if (record && indexed) recordReaderSearch(indexed, 'content');
      const nextCursor = (safeReaderSearchCursor + delta + count) % count;
      setReaderSearchCursor(nextCursor);
      scrollToContentSearchMatch(readerSearchIndex.matches[nextCursor]);
    },
    [
      readerSearchMode,
      readerSearchUserMode,
      activeReaderSearchUser,
      handleStepHighlight,
      readerSearchIndex,
      readerSearchQuery,
      safeReaderSearchCursor,
      scrollToContentSearchMatch,
    ],
  );

  const handleSubmitReaderSearch = useCallback(
    (reverse = false) => {
      const curArticle = articleRef.current;
      if (!curArticle) return;
      if (readerSearchDebounceRef.current !== null) {
        clearTimeout(readerSearchDebounceRef.current);
        readerSearchDebounceRef.current = null;
      }
      const trimmed = readerSearchDraft.trim();
      if (!trimmed) return;
      if (readerSearchMode === 'content') {
        recordReaderSearch(trimmed, 'content');
        if (trimmed.toLowerCase() === readerSearchIndex.queryLower) {
          if (readerSearchIndex.matches.length > 0) {
            handleStepReaderSearch(reverse ? -1 : 1, false);
          }
          return;
        }
        const nextIndex = buildArticleSearchIndex(curArticle.lines, filteredPushes, trimmed);
        lastAutoScrolledQueryRef.current = nextIndex.queryLower;
        const initialCursor =
          reverse && nextIndex.matches.length > 0 ? nextIndex.matches.length - 1 : 0;
        setReaderSearchQuery(trimmed);
        setReaderSearchCursor(initialCursor);
        if (nextIndex.matches.length > 0) {
          scrollToContentSearchMatch(nextIndex.matches[initialCursor]);
        }
        return;
      }
      const visibleAuthorId = blockedSet.has(curArticle.authorId.trim().toLowerCase())
        ? ''
        : curArticle.authorId;
      const canonical = resolveCanonicalPushUserId(
        unblockedReaderPushes,
        visibleAuthorId,
        trimmed,
      );
      const targetUser = canonical ?? rawReaderUserSuggestions[0] ?? null;
      if (!targetUser) {
        setReaderSearchQuery(trimmed);
        releaseOwnedReaderSearchUser();
        return;
      }
      if (
        activeReaderSearchUser &&
        activeReaderSearchUser.toLowerCase() === targetUser.toLowerCase()
      ) {
        recordReaderSearch(activeReaderSearchUser, 'user');
        if (readerSearchUserMode === 'highlight') {
          handleStepHighlight(reverse ? -1 : 1);
        }
        return;
      }
      setReaderSearchDraft(targetUser);
      setReaderSearchQuery(targetUser);
      applyReaderUserSearch(targetUser, readerSearchUserMode, true);
    },
    [
      readerSearchDraft,
      readerSearchMode,
      readerSearchIndex,
      filteredPushes,
      handleStepReaderSearch,
      scrollToContentSearchMatch,
      blockedSet,
      unblockedReaderPushes,
      rawReaderUserSuggestions,
      activeReaderSearchUser,
      readerSearchUserMode,
      handleStepHighlight,
      applyReaderUserSearch,
      releaseOwnedReaderSearchUser,
    ],
  );

  const handleSelectReaderUserSuggestion = useCallback(
    (userId: string) => {
      if (readerSearchDebounceRef.current !== null) {
        clearTimeout(readerSearchDebounceRef.current);
        readerSearchDebounceRef.current = null;
      }
      setReaderSearchDraft(userId);
      setReaderSearchQuery(userId);
      applyReaderUserSearch(userId, readerSearchUserMode, true);
    },
    [applyReaderUserSearch, readerSearchUserMode],
  );

  const handleChangeReaderUserDisplayMode = useCallback(
    (next: 'highlight' | 'filter') => {
      if (next === readerSearchUserMode) return;
      setReaderSearchUserMode(next);
      if (activeReaderSearchUser) {
        applyReaderUserSearch(activeReaderSearchUser, next, false);
      }
    },
    [readerSearchUserMode, activeReaderSearchUser, applyReaderUserSearch],
  );

  const handleSelectReaderSearchHistory = useCallback(
    (entry: { query: string; mode: ReaderSearchMode }) => {
      const curArticle = articleRef.current;
      if (!curArticle) return;
      if (readerSearchDebounceRef.current !== null) {
        clearTimeout(readerSearchDebounceRef.current);
        readerSearchDebounceRef.current = null;
      }
      setReaderSearchMode(entry.mode);
      setReaderSearchDraft(entry.query);
      setReaderSearchQuery(entry.query);
      if (entry.mode === 'content') {
        const wasUserMode = readerSearchMode === 'user';
        releaseOwnedReaderSearchUser();
        lastAutoAppliedUserKeyRef.current = '';
        recordReaderSearch(entry.query, 'content');
        setReaderSearchCursor(0);
        if (wasUserMode) {
          // Wait for any owned/restored filterUserId update before indexing & scrolling.
          lastAutoScrolledQueryRef.current = '';
        } else {
          const nextIndex = buildArticleSearchIndex(curArticle.lines, filteredPushes, entry.query);
          lastAutoScrolledQueryRef.current = nextIndex.queryLower;
          if (nextIndex.matches.length > 0) {
            scrollToContentSearchMatch(nextIndex.matches[0]);
          }
        }
        return;
      }
      lastAutoScrolledQueryRef.current = '';
      setReaderSearchCursor(0);
      const boardLower = curArticle.board.toLowerCase();
      const visiblePool = mergedPushesRef.current.filter(
        (p) =>
          !blockedSet.has(p.userId.toLowerCase()) &&
          !hiddenPushKeySetRef.current.has(`${boardLower}:${curArticle.id}:${p.floor}`),
      );
      const visibleAuthorId = blockedSet.has(curArticle.authorId.trim().toLowerCase())
        ? ''
        : curArticle.authorId;
      const canonical = resolveCanonicalPushUserId(visiblePool, visibleAuthorId, entry.query);
      if (!canonical) {
        recordReaderSearch(entry.query, 'user');
        lastAutoAppliedUserKeyRef.current = `${readerSearchUserMode}\0${entry.query.trim().toLowerCase()}`;
        releaseOwnedReaderSearchUser();
        return;
      }
      applyReaderUserSearch(canonical, readerSearchUserMode, true);
    },
    [
      blockedSet,
      readerSearchMode,
      filteredPushes,
      releaseOwnedReaderSearchUser,
      scrollToContentSearchMatch,
      applyReaderUserSearch,
      readerSearchUserMode,
    ],
  );

  const handleSwitchReaderSearchToReadingMode = useCallback(() => {
    if (!boardMode) return;
    handleToggleBoardMode();
    if (activeReaderSearchMatch) {
      scrollToContentSearchMatch(activeReaderSearchMatch);
    }
  }, [boardMode, handleToggleBoardMode, activeReaderSearchMatch, scrollToContentSearchMatch]);

  const pushUserMergedGroup = useMemo(() => {
    if (!pushUserSheet || pushUserSheet.pushContent === undefined) return null;
    let idx =
      pushUserSheet.pushIndex !== undefined &&
      renderedPushes[pushUserSheet.pushIndex]?.floor === pushUserSheet.pushFloor
        ? pushUserSheet.pushIndex
        : -1;
    if (idx < 0 && pushUserSheet.pushFloor !== undefined) {
      idx = renderedPushes.findIndex((item) => item.floor === pushUserSheet.pushFloor);
    }
    if (idx < 0) return null;
    const meta = pushMergeLayout[idx];
    if (!meta || meta.groupEndIdx <= meta.groupStartIdx) return null;
    const items = renderedPushes
      .slice(meta.groupStartIdx, meta.groupEndIdx + 1)
      .filter((item) => !item.isDeleted && !item.isRemoved);
    if (items.length < 2) return null;
    return {
      items,
      startFloor: items[0].floor,
      endFloor: items[items.length - 1].floor,
    };
  }, [pushUserSheet, renderedPushes, pushMergeLayout]);

  const handleCopyPush = useCallback(async (target: PushUserSheetTarget) => {
    if (target.pushContent === undefined) return;
    const formatted = `${target.pushTag ? `${target.pushTag} ` : ''}${target.userId}: ${target.pushContent}`;
    const copied = await copyTextNative(formatted);
    if (copied) {
      onNotifyRef.current?.('ok', '已複製推文');
    } else if (mountedRef.current) {
      setCopyFallbackText(formatted);
    }
  }, []);

  const handleCopyPushGroup = useCallback(async (items: PushItem[]) => {
    if (items.length === 0) return;
    const formatted = items
      .map((item) => `${item.tag ? `${item.tag} ` : ''}${item.userId}: ${extractCommentPlainText(item)}`)
      .join('\n');
    const copied = await copyTextNative(formatted);
    if (copied) {
      onNotifyRef.current?.('ok', `已複製整段推文（${items.length} 則）`);
    } else if (mountedRef.current) {
      setCopyFallbackText(formatted);
    }
  }, []);

  const handleQuoteFloor = useCallback((floor: number) => {
    quickPushRef.current?.insertFloorQuote(floor);
  }, []);

  const notifyReader = useCallback(
    (kind: 'ok' | 'err', text: string) => {
      if (onNotifyRef.current) {
        onNotifyRef.current(kind, text);
        return;
      }
      showScopedReaderToast({
        kind,
        text,
        role: kind === 'err' ? 'alert' : 'status',
        testId: 'reader-toast',
        durationMs: READER_TOAST_DURATION_MS,
      });
    },
    [showScopedReaderToast],
  );
  notifyReaderBridgeRef.current = notifyReader;

  const floorPreviewTargetPush = useMemo(() => {
    if (!floorPreview) return null;
    const found = mergedPushes.find((item) => item.floor === floorPreview.targetFloor);
    if (!found) return null;
    if (
      blockedSet.has(found.userId.toLowerCase()) ||
      hiddenPushKeySet.has(`${articleKey}:${found.floor}`)
    ) {
      return null;
    }
    return found;
  }, [floorPreview, mergedPushes, blockedSet, hiddenPushKeySet, articleKey]);

  useEffect(() => {
    if (!floorPreview) return;
    if (
      !floorPreviewTargetPush ||
      !filteredPushes.some((p) => p.floor === floorPreview.fromFloor)
    ) {
      setFloorPreview(null);
    }
  }, [floorPreview, floorPreviewTargetPush, filteredPushes]);

  const handleJumpToFloor = useCallback(
    (floor: number, options?: { fromFloor?: number }) => {
      if (!articleRef.current) return;
      setFloorPreview(null);
      const key = articleKeyRef.current;
      const pushes = mergedPushesRef.current;
      const targetIndex = pushes.findIndex((p) => p.floor === floor);
      if (targetIndex < 0) {
        notifyReader('err', `找不到 ${floor}F 留言`);
        return;
      }
      const targetPush = pushes[targetIndex];
      if (
        blockedSetRef.current.has(targetPush.userId.toLowerCase()) ||
        hiddenPushKeySetRef.current.has(`${key}:${targetPush.floor}`)
      ) {
        notifyReader('err', `${floor}F 來自已封鎖或隱藏的使用者`);
        return;
      }
      if (options?.fromFloor !== undefined && options.fromFloor !== floor) {
        const origin = options.fromFloor;
        const prev = floorJumpStackRef.current;
        if (prev[prev.length - 1] !== origin) {
          const next = [...prev.slice(-9), origin];
          floorJumpStackRef.current = next;
          setFloorJumpStack(next);
        }
      }
      if (liveModeRef.current) {
        liveFollowPinnedRef.current = false;
        programmaticLiveScrollUntilRef.current = 0;
        clearScrollToBottomTimers();
      }
      const needsFilterReset =
        pushFilterRef.current !== 'all' ||
        filterUserIdRef.current !== null ||
        filterIpRef.current !== null;
      if (needsFilterReset) {
        clearReaderSearchFilterOwnership();
        setPushFilter('all');
        setFilterUserId(null);
        setFilterIp(null);
      }
      const neededLimit = targetIndex + 20;
      const needsLimitExpansion = neededLimit > visiblePushLimitRef.current;
      if (needsLimitExpansion) {
        setVisiblePushLimit((cur) => Math.max(cur, neededLimit));
      }

      setHighlightedFloor(floor);
      if (highlightFloorTimerRef.current) clearTimeout(highlightFloorTimerRef.current);
      highlightFloorTimerRef.current = setTimeout(() => {
        highlightFloorTimerRef.current = null;
        if (mountedRef.current) setHighlightedFloor(null);
      }, 2400);

      scrollToAnchoredElement({
        elementId: `minptt-floor-${floor}`,
        articleKey: key,
        align: 'center',
        maxSettleMs: 1200,
        immediateIfPresent: !needsFilterReset && !needsLimitExpansion,
        fallbackScrollIntoView: { behavior: getScrollBehavior(), block: 'center' },
      });
    },
    [clearReaderSearchFilterOwnership, clearScrollToBottomTimers, notifyReader, scrollToAnchoredElement],
  );

  const handlePreviewFloorRef = useCallback(
    (targetFloor: number, fromFloor?: number, inInlineReply = false) => {
      if (fromFloor === undefined || fromFloor === targetFloor) {
        handleJumpToFloor(targetFloor);
        return;
      }
      if (!articleRef.current) return;
      const key = articleKeyRef.current;
      const targetPush = mergedPushesRef.current.find((p) => p.floor === targetFloor);
      if (!targetPush) {
        notifyReader('err', `找不到 ${targetFloor}F 留言`);
        return;
      }
      if (
        blockedSetRef.current.has(targetPush.userId.toLowerCase()) ||
        hiddenPushKeySetRef.current.has(`${key}:${targetPush.floor}`)
      ) {
        notifyReader('err', `${targetFloor}F 來自已封鎖或隱藏的使用者`);
        return;
      }
      setFloorPreview((prev) =>
        prev &&
        prev.fromFloor === fromFloor &&
        prev.targetFloor === targetFloor &&
        Boolean(prev.inInlineReply) === inInlineReply
          ? null
          : { fromFloor, targetFloor, inInlineReply },
      );
    },
    [handleJumpToFloor, notifyReader],
  );

  const handleJumpFromFloorPreview = useCallback(
    (targetFloor: number, fromFloor: number) => {
      setFloorPreview(null);
      handleJumpToFloor(targetFloor, { fromFloor });
    },
    [handleJumpToFloor],
  );

  const handleCloseFloorPreview = useCallback(() => {
    setFloorPreview(null);
  }, []);

  const handleReturnFromFloorJump = useCallback(() => {
    const prev = floorJumpStackRef.current;
    if (prev.length === 0) return;
    const target = prev[prev.length - 1];
    const next = prev.slice(0, -1);
    floorJumpStackRef.current = next;
    setFloorJumpStack(next);
    setFloorPreview(null);
    handleJumpToFloor(target);
  }, [handleJumpToFloor]);

  const showRatingFeedbackMessage = useCallback(
    (kind: 'ok' | 'err', text: string, autoHideMs = 4000) => {
      if (ratingFeedbackTimerRef.current) {
        clearTimeout(ratingFeedbackTimerRef.current);
      }
      setRatingFeedback({ kind, text });
      if (autoHideMs > 0) {
        ratingFeedbackTimerRef.current = setTimeout(() => {
          ratingFeedbackTimerRef.current = null;
          if (mountedRef.current) setRatingFeedback(null);
        }, autoHideMs);
      }
    },
    [],
  );

  const handleEditComment = useCallback(async (floor: number, newText: string) => {
    const curArticle = articleRef.current;
    if (!curArticle || !curArticle.aid) {
      throw new Error('此文章無法換算文章代碼，暫不支援編輯留言');
    }
    const reqKey = `${curArticle.board.toLowerCase()}:${curArticle.id}`;
    await pttBbsSession.editMyComment(curArticle.board, curArticle.aid, floor, newText);
    invalidateArticleCache?.(curArticle.board, curArticle.id);
    onNotifyRef.current?.('ok', '留言已更新');
    if (mountedRef.current && trackedArticleKeyRef.current === reqKey) {
      onRefreshRef.current();
    }
  }, []);

  const handleDeleteComment = useCallback(async (floor: number) => {
    const curArticle = articleRef.current;
    if (!curArticle || !curArticle.aid) {
      throw new Error('此文章無法換算文章代碼，暫不支援刪除留言');
    }
    const reqKey = `${curArticle.board.toLowerCase()}:${curArticle.id}`;
    await pttBbsSession.deleteMyComment(curArticle.board, curArticle.aid, floor);
    invalidateArticleCache?.(curArticle.board, curArticle.id);
    onNotifyRef.current?.('ok', '留言已刪除');
    if (mountedRef.current && trackedArticleKeyRef.current === reqKey) {
      onRefreshRef.current();
    }
  }, []);

  const handleCopyAid = async () => {
    if (!article?.aid) return;
    const key = articleKey;
    const formatted = `${article.aid} (${article.board})`;
    const copied = await copyTextNative(formatted);
    if (!mountedRef.current || trackedArticleKeyRef.current !== key) return;
    if (!copied) {
      setCopyFallbackText(formatted);
      return;
    }
    setCopiedAid(true);
    if (copiedAidTimerRef.current) clearTimeout(copiedAidTimerRef.current);
    copiedAidTimerRef.current = setTimeout(() => {
      copiedAidTimerRef.current = null;
      if (mountedRef.current) setCopiedAid(false);
    }, 1800);
  };

  const handleToggleBookmark = (notify = false) => {
    if (!article) return;
    const wasBookmarked = bookmarked;
    toggleBookmark({
      id: article.id,
      board: article.board,
      title: article.title,
      author: article.authorId || article.author,
      date: article.date,
    });
    if (notify) {
      onNotifyRef.current?.('ok', wasBookmarked ? '已取消收藏' : '已加入收藏');
    }
  };

  const handleShareArticle = async () => {
    if (!article) return;
    const key = articleKey;
    const res = await shareArticleNative({
      title: `${article.title} - ${article.board} | PTT`,
      text: `[${article.board}] ${article.title}${article.aid ? ` (${article.aid})` : ''}`,
      url: article.url,
    });
    if (!mountedRef.current || trackedArticleKeyRef.current !== key) return;
    if (res === 'copied') {
      setSharedToast(true);
      onNotifyRef.current?.('ok', '已複製文章連結');
      if (sharedToastTimerRef.current) clearTimeout(sharedToastTimerRef.current);
      sharedToastTimerRef.current = setTimeout(() => {
        sharedToastTimerRef.current = null;
        if (mountedRef.current) setSharedToast(false);
      }, 1800);
    }
  };

  const handleJumpToNewPushes = useCallback(() => {
    if (!articleRef.current) return;
    const key = articleKeyRef.current;
    if (liveModeRef.current) {
      liveFollowPinnedRef.current = false;
      programmaticLiveScrollUntilRef.current = 0;
      clearScrollToBottomTimers();
    }
    clearReaderSearchFilterOwnership();
    setPushFilter('all');
    setFilterUserId(null);
    setFilterIp(null);
    setVisiblePushLimit((cur) => Math.max(cur, baselineFloor + 100));
    scrollToAnchoredElement({
      elementId: 'minptt-new-pushes-divider',
      articleKey: key,
      align: 'top',
      topPaddingPx: SCROLL_ANCHOR_TOP_PADDING_PX,
      maxSettleMs: SCROLL_ANCHOR_MAX_SETTLE_MS,
      fallbackScrollIntoView: { block: 'start' },
    });
  }, [baselineFloor, clearReaderSearchFilterOwnership, clearScrollToBottomTimers, scrollToAnchoredElement]);

  const consumedJumpNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!initialJump || !article || !isVisible) return;
    if (consumedJumpNonceRef.current === initialJump.nonce) return;
    if (
      getTrackedThreadKey(initialJump.board, initialJump.articleId) !==
      getTrackedThreadKey(article.board, article.id)
    ) {
      return;
    }
    const targetReady =
      initialJump.kind === 'unread'
        ? initialJump.baselineFloor !== undefined &&
          initialJump.baselineFloor > 0 &&
          article.pushes.some((p) => p.floor > initialJump.baselineFloor!)
        : initialJump.kind === 'floor' &&
            initialJump.floor !== undefined &&
            initialJump.floor > 0
          ? article.pushes.some((p) => p.floor >= initialJump.floor!)
          : true;
    // Wait for an in-flight refresh when the currently mounted snapshot predates the target floor.
    if (loading && !targetReady) {
      return;
    }
    consumedJumpNonceRef.current = initialJump.nonce;
    onConsumeInitialJump?.(initialJump.nonce);
    if (initialJump.kind === 'unread') {
      const base = initialJump.baselineFloor ?? 0;
      if (base > 0 && article.pushes.some((p) => p.floor > base)) {
        setBaselineFloor(base);
        clearReaderSearchFilterOwnership();
        setPushFilter('all');
        setFilterUserId(null);
        setFilterIp(null);
        setVisiblePushLimit((cur) => Math.max(cur, base + 100));
        scrollToAnchoredElement({
          elementId: 'minptt-new-pushes-divider',
          articleKey,
          align: 'top',
          topPaddingPx: SCROLL_ANCHOR_TOP_PADDING_PX,
          maxSettleMs: SCROLL_ANCHOR_MAX_SETTLE_MS,
          fallbackScrollIntoView: { block: 'start' },
        });
      } else if (article.pushes.length > 0) {
        const fallbackFloor =
          base > 0 ? article.pushes[article.pushes.length - 1].floor : article.pushes[0].floor;
        handleJumpToFloor(fallbackFloor);
      }
      return;
    }
    if (initialJump.kind === 'floor' && initialJump.floor !== undefined && initialJump.floor > 0) {
      const targetFloor = initialJump.floor;
      const exact = article.pushes.find((p) => p.floor === targetFloor);
      if (exact) {
        handleJumpToFloor(targetFloor);
      } else if (article.pushes.length > 0) {
        const nearest =
          article.pushes.find((p) => p.floor > targetFloor) ??
          article.pushes[article.pushes.length - 1];
        handleJumpToFloor(nearest.floor);
      }
    }
  }, [
    initialJump,
    article,
    articleKey,
    isVisible,
    loading,
    onConsumeInitialJump,
    handleJumpToFloor,
    clearReaderSearchFilterOwnership,
    scrollToAnchoredElement,
  ]);

  const handleResumeLiveFollow = useCallback(() => {
    if (!articleRef.current) return;
    cancelActiveScrollAnchor();
    resetUserInteraction();
    setLivePausedNewCount(0);
    liveFollowPinnedRef.current = true;
    const needsExpansion = mergedPushesRef.current.length > visiblePushLimitRef.current;
    setVisiblePushLimit((cur) => Math.max(cur, mergedPushesRef.current.length + 10));
    scheduleScrollToBottom(articleKeyRef.current, {
      markLiveProgrammatic: true,
      allowInstant: true,
      forceInstant: needsExpansion,
      settle: true,
    });
  }, [cancelActiveScrollAnchor, resetUserInteraction, scheduleScrollToBottom]);

  const handleToggleLiveMode = useCallback(() => {
    const next = !liveModeRef.current;
    setLiveMode(next);
    if (next) {
      cancelActiveScrollAnchor();
      resetUserInteraction();
      setLivePausedNewCount(0);
      liveFollowPinnedRef.current = true;
      if (isDemoMode()) {
        showBottomFeedback('demo', '試用快照為每日定時更新');
      }
      if (articleRef.current) {
        const needsExpansion = mergedPushesRef.current.length > visiblePushLimitRef.current;
        setVisiblePushLimit((cur) => Math.max(cur, mergedPushesRef.current.length + 10));
        scheduleScrollToBottom(articleKeyRef.current, {
          markLiveProgrammatic: true,
          allowInstant: true,
          forceInstant: needsExpansion,
          settle: true,
        });
      }
    } else {
      liveFollowPinnedRef.current = false;
      programmaticLiveScrollUntilRef.current = 0;
      setLivePausedNewCount(0);
      clearScrollToBottomTimers();
    }
  }, [
    cancelActiveScrollAnchor,
    clearScrollToBottomTimers,
    resetUserInteraction,
    scheduleScrollToBottom,
    showBottomFeedback,
  ]);

  const syncScrollMetrics = useCallback((scroller: HTMLDivElement | null) => {
    if (!scroller) return;
    const pushEl = pushSectionRef.current;
    if (pushEl) {
      const scrollerRect = scroller.getBoundingClientRect();
      const pushRect = pushEl.getBoundingClientRect();
      const pushTop =
        scrollerRect.height > 0 || pushRect.top !== 0 || scrollerRect.top !== 0
          ? pushRect.top - scrollerRect.top + scroller.scrollTop
          : pushEl.offsetTop;
      const threshold = pushTop - scroller.clientHeight * 0.45;
      const nextInPush = scroller.scrollTop >= Math.max(120, threshold);
      setInPushZone((prev) => (prev === nextInPush ? prev : nextInPush));
    }
    const nextAtBottom = isScrolledNearBottom(
      scroller.scrollTop,
      scroller.clientHeight,
      scroller.scrollHeight,
      BOTTOM_NEAR_THRESHOLD_PX,
    );
    isAtBottomRef.current = nextAtBottom;
    setIsAtBottom((prev) => (prev === nextAtBottom ? prev : nextAtBottom));
    const nextIsLong =
      scroller.clientHeight > 0 && scroller.scrollHeight > scroller.clientHeight * 1.65;
    setIsLongArticle((prev) => (prev === nextIsLong ? prev : nextIsLong));
  }, []);

  const scheduleSyncScrollMetrics = useCallback(
    (scroller: HTMLDivElement) => {
      if (scrollMetricsRafRef.current === null) {
        scrollMetricsDirtyRef.current = false;
        syncScrollMetrics(scroller);
        scrollMetricsRafRef.current = requestAnimationFrame(() => {
          scrollMetricsRafRef.current = null;
          if (scrollMetricsDirtyRef.current && mountedRef.current) {
            scrollMetricsDirtyRef.current = false;
            syncScrollMetrics(scroller);
          }
        });
      } else {
        scrollMetricsDirtyRef.current = true;
      }
    },
    [syncScrollMetrics],
  );

  const handleScrollElScroll = useCallback(
    (scroller: HTMLDivElement) => {
      scheduleSyncScrollMetrics(scroller);
      const prevTop = lastScrollTopRef.current;
      const nextTop = scroller.scrollTop;
      lastScrollTopRef.current = nextTop;
      // Keep above-viewport scroll anchoring paused throughout iOS momentum gliding
      if (Math.abs(nextTop - prevTop) >= 1) {
        const now = Date.now();
        if (
          now >= programmaticLiveScrollUntilRef.current &&
          (userInteractingRef.current || now < momentumScrollUntilRef.current)
        ) {
          momentumScrollUntilRef.current = now + 220;
        }
      }
      if (!liveModeRef.current) return;
      const distanceFromBottom = scroller.scrollHeight - (nextTop + scroller.clientHeight);
      const scrolledUp = nextTop < prevTop - 2;
      if (
        distanceFromBottom > LIVE_UNPIN_DISTANCE_PX &&
        (Date.now() >= programmaticLiveScrollUntilRef.current ||
          userInteractingRef.current ||
          scrolledUp)
      ) {
        liveFollowPinnedRef.current = false;
        programmaticLiveScrollUntilRef.current = 0;
        clearScrollToBottomTimers();
      } else if (!scrolledUp && distanceFromBottom <= LIVE_REPIN_DISTANCE_PX) {
        liveFollowPinnedRef.current = true;
        setLivePausedNewCount((c) => (c === 0 ? c : 0));
      }
    },
    [clearScrollToBottomTimers, scheduleSyncScrollMetrics],
  );

  // Track active user touch/pointer/wheel interaction (+ 350ms cooldown) for strict user-priority
  // scroll anchoring and Live-mode unpinning. Touch and non-touch pointer lifecycles are tracked
  // separately so mobile native-scroll `pointercancel` never clears an active finger touch, and
  // window `blur` / `contextmenu` / document `pointerleave` prevent desktop stuck-true leaks.
  useEffect(() => {
    if (!scrollEl) return;

    const scheduleCooldown = () => {
      if (userInteractCooldownTimerRef.current) {
        clearTimeout(userInteractCooldownTimerRef.current);
      }
      userInteractCooldownTimerRef.current = setTimeout(() => {
        userInteractCooldownTimerRef.current = null;
        if (!touchActiveRef.current && !pointerActiveRef.current) {
          userInteractingRef.current = false;
        }
      }, USER_INTERACT_COOLDOWN_MS);
    };

    const handlePressInterrupt = () => {
      clearScrollToBottomTimers();
      if (liveModeRef.current) {
        programmaticLiveScrollUntilRef.current = 0;
        const distanceFromBottom =
          scrollEl.scrollHeight - (scrollEl.scrollTop + scrollEl.clientHeight);
        if (distanceFromBottom > LIVE_UNPIN_DISTANCE_PX) {
          liveFollowPinnedRef.current = false;
        }
      }
    };

    const onTouchStart = () => {
      if (userInteractCooldownTimerRef.current) {
        clearTimeout(userInteractCooldownTimerRef.current);
        userInteractCooldownTimerRef.current = null;
      }
      touchActiveRef.current = true;
      userInteractingRef.current = true;
      handlePressInterrupt();
    };

    const onTouchMove = () => {
      userInteractingRef.current = true;
      scheduleCooldown();
    };

    const onTouchEnd = (e: TouchEvent) => {
      const remainingTouches = e.touches?.length ?? 0;
      if (remainingTouches === 0) {
        touchActiveRef.current = false;
        scheduleCooldown();
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (userInteractCooldownTimerRef.current) {
        clearTimeout(userInteractCooldownTimerRef.current);
        userInteractCooldownTimerRef.current = null;
      }
      pointerActiveRef.current = true;
      userInteractingRef.current = true;
      handlePressInterrupt();
    };

    const onPointerEnd = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (!pointerActiveRef.current) return;
      pointerActiveRef.current = false;
      scheduleCooldown();
    };

    const onDocumentPointerLeave = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (e.buttons === 0 && pointerActiveRef.current) {
        pointerActiveRef.current = false;
        scheduleCooldown();
      }
    };

    const onBlurOrContextMenu = () => {
      resetUserInteraction();
    };

    const onWheel = (e: WheelEvent) => {
      userInteractingRef.current = true;
      scheduleCooldown();
      clearScrollToBottomTimers();
      if (liveModeRef.current) {
        const distanceFromBottom =
          scrollEl.scrollHeight - (scrollEl.scrollTop + scrollEl.clientHeight);
        if (e.deltaY < 0 || distanceFromBottom > LIVE_UNPIN_DISTANCE_PX) {
          liveFollowPinnedRef.current = false;
          programmaticLiveScrollUntilRef.current = 0;
        }
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const isUpwardKey =
        e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home' || e.key === 'k';
      if (isUpwardKey) {
        clearScrollToBottomTimers();
      }
      if (!liveModeRef.current) return;
      const distanceFromBottom =
        scrollEl.scrollHeight - (scrollEl.scrollTop + scrollEl.clientHeight);
      if (isUpwardKey || distanceFromBottom > LIVE_UNPIN_DISTANCE_PX) {
        liveFollowPinnedRef.current = false;
        programmaticLiveScrollUntilRef.current = 0;
        clearScrollToBottomTimers();
      }
    };

    const docEl = document.documentElement;
    scrollEl.addEventListener('touchstart', onTouchStart, { passive: true });
    scrollEl.addEventListener('touchmove', onTouchMove, { passive: true });
    scrollEl.addEventListener('touchend', onTouchEnd, { passive: true });
    scrollEl.addEventListener('touchcancel', onTouchEnd, { passive: true });
    scrollEl.addEventListener('pointerdown', onPointerDown, { passive: true });
    scrollEl.addEventListener('pointerup', onPointerEnd, { passive: true });
    scrollEl.addEventListener('pointercancel', onPointerEnd, { passive: true });
    scrollEl.addEventListener('wheel', onWheel, { passive: true });
    scrollEl.addEventListener('keydown', onKeyDown, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { passive: true });
    window.addEventListener('pointerup', onPointerEnd, { passive: true });
    window.addEventListener('pointercancel', onPointerEnd, { passive: true });
    window.addEventListener('blur', onBlurOrContextMenu);
    window.addEventListener('contextmenu', onBlurOrContextMenu, { passive: true });
    docEl?.addEventListener('pointerleave', onDocumentPointerLeave, { passive: true });

    return () => {
      scrollEl.removeEventListener('touchstart', onTouchStart);
      scrollEl.removeEventListener('touchmove', onTouchMove);
      scrollEl.removeEventListener('touchend', onTouchEnd);
      scrollEl.removeEventListener('touchcancel', onTouchEnd);
      scrollEl.removeEventListener('pointerdown', onPointerDown);
      scrollEl.removeEventListener('pointerup', onPointerEnd);
      scrollEl.removeEventListener('pointercancel', onPointerEnd);
      scrollEl.removeEventListener('wheel', onWheel);
      scrollEl.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      window.removeEventListener('blur', onBlurOrContextMenu);
      window.removeEventListener('contextmenu', onBlurOrContextMenu);
      docEl?.removeEventListener('pointerleave', onDocumentPointerLeave);
      resetUserInteraction();
    };
  }, [scrollEl, clearScrollToBottomTimers, resetUserInteraction]);

  // Keep `isAtBottom` and `inPushZone` accurate across content/viewport resizes without
  // tearing down ResizeObserver on every Live push update.
  const hasArticle = Boolean(article);
  useEffect(() => {
    if (!scrollEl || !hasArticle || typeof ResizeObserver === 'undefined' || !articleContentEl) {
      return;
    }
    prevScrollClientHeightRef.current = scrollEl.clientHeight;
    const handleResize = () => {
      const nextHeight = scrollEl.clientHeight;
      const prevHeight = prevScrollClientHeightRef.current;
      prevScrollClientHeightRef.current = nextHeight;
      // When the viewport shrinks (e.g. keyboard or QuickPushBar expanding), stay pinned to the bottom
      if (
        prevHeight !== null &&
        nextHeight > 0 &&
        nextHeight < prevHeight - 2 &&
        isAtBottomRef.current &&
        !userInteractingRef.current &&
        Date.now() >= momentumScrollUntilRef.current
      ) {
        const maxScrollTop = Math.max(0, scrollEl.scrollHeight - nextHeight);
        if (maxScrollTop > scrollEl.scrollTop) {
          scrollEl.scrollTop = maxScrollTop;
          lastScrollTopRef.current = maxScrollTop;
        }
      }
      syncScrollMetrics(scrollEl);
    };
    const observer = new ResizeObserver(handleResize);
    observer.observe(articleContentEl);
    observer.observe(scrollEl);
    return () => {
      observer.disconnect();
    };
  }, [scrollEl, articleContentEl, hasArticle, syncScrollMetrics]);

  useEffect(() => {
    if (!scrollEl || !hasArticle) return;
    const raf = requestAnimationFrame(() => {
      prevScrollClientHeightRef.current = scrollEl.clientHeight;
      syncScrollMetrics(scrollEl);
    });
    return () => cancelAnimationFrame(raf);
  }, [
    scrollEl,
    hasArticle,
    articleKey,
    filteredPushes.length,
    visiblePushLimit,
    boardMode,
    loading,
    syncScrollMetrics,
  ]);

  const hasMergedPushes = mergedPushes.length > 0;
  const mobileJump = useMemo<{ kind: 'top' | 'pushes' | 'latest'; label: string } | null>(() => {
    if (!isLongArticle) return null;
    if (isAtBottom) return { kind: 'top', label: '回到頂部' };
    if (!inPushZone && hasMergedPushes) return { kind: 'pushes', label: '跳至推文區' };
    return { kind: 'latest', label: hasMergedPushes ? '跳至最新推文' : '跳至底部' };
  }, [isLongArticle, isAtBottom, inPushZone, hasMergedPushes]);

  const handleToggleMoreMenu = useCallback(
    (anchor: 'bottom' | 'header' = 'header') => {
      if (showMoreMenu) {
        closeMoreMenu();
      } else {
        blurActiveEditableOnCoarsePointer();
        setConfirmDeleteArticle(false);
        setDeleteArticleError(null);
        setMoreMenuAnchor(anchor);
        setShowMoreMenu(true);
      }
    },
    [showMoreMenu, closeMoreMenu],
  );

  const handleToggleHeaderMoreMenu = useCallback(() => {
    handleToggleMoreMenu('header');
  }, [handleToggleMoreMenu]);

  const handleToggleBottomMoreMenu = useCallback(() => {
    handleToggleMoreMenu('bottom');
  }, [handleToggleMoreMenu]);

  const handleMobileRefresh = useCallback(() => {
    clearPostPushTimers();
    resetArticleImageExpansion();
    onRefresh();
  }, [clearPostPushTimers, resetArticleImageExpansion, onRefresh]);

  const handleScrollTop = useCallback(() => {
    cancelActiveScrollAnchor();
    clearScrollToBottomTimers();
    if (liveModeRef.current) {
      liveFollowPinnedRef.current = false;
      programmaticLiveScrollUntilRef.current = 0;
    }
    if (!scrollEl) return;
    const useInstant = shouldUseInstantJump(scrollEl, 0) || prefersReducedMotion();
    programmaticScrollUntilRef.current = useInstant
      ? 0
      : Date.now() + PROGRAMMATIC_SCROLL_GUARD_MS;
    scrollEl.scrollTo({ top: 0, behavior: getScrollBehavior(useInstant) });
  }, [cancelActiveScrollAnchor, clearScrollToBottomTimers, scrollEl]);

  const handleScrollToPushes = useCallback(() => {
    cancelActiveScrollAnchor();
    clearScrollToBottomTimers();
    if (liveModeRef.current) {
      liveFollowPinnedRef.current = false;
      programmaticLiveScrollUntilRef.current = 0;
    }
    const pushEl = pushSectionRef.current;
    if (!pushEl) return;
    const scroller = scrollElRef.current;
    if (scroller) {
      const scrollerRect = scroller.getBoundingClientRect();
      const pushRect = pushEl.getBoundingClientRect();
      const pushTop =
        scrollerRect.height > 0 || pushRect.top !== 0 || scrollerRect.top !== 0
          ? pushRect.top - scrollerRect.top + scroller.scrollTop
          : pushEl.offsetTop;
      if (shouldUseInstantJump(scroller, pushTop)) {
        scrollToAnchoredElement({
          elementId: 'minptt-pushes',
          articleKey,
          align: 'top',
          topPaddingPx: 8,
          immediateIfPresent: true,
          fallbackScrollIntoView: { behavior: 'auto' },
        });
        return;
      }
      const behavior = getScrollBehavior();
      programmaticScrollUntilRef.current =
        behavior === 'auto' ? 0 : Date.now() + PROGRAMMATIC_SCROLL_GUARD_MS;
    }
    pushEl.scrollIntoView({ behavior: getScrollBehavior() });
  }, [articleKey, cancelActiveScrollAnchor, clearScrollToBottomTimers, scrollToAnchoredElement]);

  const handleScrollToLatestPushes = useCallback(() => {
    if (!articleRef.current) return;
    cancelActiveScrollAnchor();
    resetUserInteraction();
    if (liveModeRef.current) {
      liveFollowPinnedRef.current = true;
      setLivePausedNewCount(0);
    }
    const needsExpansion = mergedPushesRef.current.length > visiblePushLimitRef.current;
    setVisiblePushLimit((cur) => Math.max(cur, mergedPushesRef.current.length + 10));
    scheduleScrollToBottom(articleKey, {
      markLiveProgrammatic: liveModeRef.current,
      allowInstant: true,
      forceInstant: needsExpansion,
      settle: true,
    });
  }, [
    articleKey,
    cancelActiveScrollAnchor,
    resetUserInteraction,
    scheduleScrollToBottom,
  ]);

  const handlePushCommitted = useCallback(
    (payload: {
      articleKey: string;
      board: string;
      articleId: string;
      chunks: string[];
      primaryTag: PushTag;
      userId: string;
      isNest?: boolean;
    }) => {
      const isCurrentArticle = trackedArticleKeyRef.current === payload.articleKey;
      const nowStr = formatOptimisticPushTime();
      const baseCount = isCurrentArticle
        ? articlePushCountRef.current
        : (articlePushCountByKeyRef.current.get(payload.articleKey) ?? 0);
      const stamp = Date.now();
      const entries: OptimisticPushEntry[] = payload.isNest
        ? [
            {
              id: `opt-${stamp}-0`,
              tag: '→',
              userId: payload.userId || '你',
              content: payload.chunks.join('\n'),
              ipDatetime: nowStr,
              baseCount,
              mode: 'nest',
              commentLines: payload.chunks
                .join('\n')
                .split(/\r?\n/)
                .map((lineText) => ({
                  segments: lineText ? [{ type: 'text' as const, text: lineText }] : [],
                })),
            },
          ]
        : payload.chunks.map((chunk, idx) => ({
            id: `opt-${stamp}-${idx}`,
            tag: idx === 0 ? payload.primaryTag : '→',
            userId: payload.userId || '你',
            content: chunk,
            ipDatetime: nowStr,
            baseCount,
          }));

      // Always propagate committed pushes to parent even if the user switched away or closed the reader
      onPushCommittedRef.current?.(payload.board, payload.articleId, entries);

      if (!mountedRef.current || !isCurrentArticle) return;

      clearReaderSearchFilterOwnership();
      setPushFilter('all');
      setFilterUserId(null);
      setFilterIp(null);
      setOptimisticPushes((prev) => [...prev, ...entries]);
      const needsExpansion = baseCount + entries.length > visiblePushLimitRef.current;
      setVisiblePushLimit((cur) => Math.max(cur, baseCount + entries.length + 40));

      // Reconcile with real PTT pushes (now live-hydrated via /v1/longpoll + /poll)
      clearPostPushTimers();
      // Scroll immediately to the newly appended optimistic push (instant if far or expanding)
      scheduleScrollToBottom(payload.articleKey, {
        markLiveProgrammatic: liveModeRef.current,
        allowInstant: true,
        forceInstant: needsExpansion,
        settle: true,
      });
      const t1 = setTimeout(() => {
        if (trackedArticleKeyRef.current === payload.articleKey) {
          onRefreshRef.current();
        }
      }, 650);
      const t2 = setTimeout(() => {
        if (trackedArticleKeyRef.current === payload.articleKey) {
          onRefreshRef.current();
        }
      }, 2400);
      postPushTimersRef.current.push(t1, t2);
    },
    [clearReaderSearchFilterOwnership, scheduleScrollToBottom, clearPostPushTimers],
  );

  if (!article && !loading && !error && !requiresOver18) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-[var(--bg-app)] p-8 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-strong)]">
          <MessageSquare className="h-7 w-7" />
        </div>
        <h2 className="text-lg font-bold text-[var(--text-primary)]">選擇一篇文章開始閱讀</h2>
        <p className="mt-2 max-w-sm text-xs leading-relaxed text-[var(--text-secondary)]">
          MinPtt 專注純淨、零廣告的閱讀體驗。支援自動開圖、整篇相冊、只看原 PO、推文 ID 追蹤、同標題討論串與即時推文。
        </p>
        <div className="mt-5 hidden flex-wrap justify-center gap-2 text-[0.6875rem] text-[var(--text-muted)] lg:flex">
          <span className="rounded-lg bg-[var(--bg-surface)] px-2.5 py-1 ring-1 ring-[var(--border-subtle)]">
            j / k 切換文章
          </span>
          <span className="rounded-lg bg-[var(--bg-surface)] px-2.5 py-1 ring-1 ring-[var(--border-subtle)]">
            r 重新整理
          </span>
          <span className="rounded-lg bg-[var(--bg-surface)] px-2.5 py-1 ring-1 ring-[var(--border-subtle)]">
            g 跳至推文區
          </span>
        </div>
      </div>
    );
  }

  const bookmarked = article ? isBookmarked(article.board, article.id) : false;
  const articleOwnerId = article
    ? (article.authorId || article.author.split(/\s+/)[0] || '').trim()
    : '';
  const isOwnArticle = Boolean(
    article &&
      article.aid &&
      signedInUserLower &&
      articleOwnerId &&
      articleOwnerId.toLowerCase() === signedInUserLower,
  );
  const canManageCurrentArticle = Boolean(isOwnArticle && !isDemoMode());
  const isNestMode = article?.commentMode === 'nest';
  const showRatingBar = Boolean(article && (isNestMode || article.rating?.enabled));
  const baseRating = article?.rating;
  const activeRating =
    ratingOverride && ratingOverride.articleKey === articleKey
      ? ratingOverride
      : {
          upvotes: baseRating?.upvotes ?? 0,
          downvotes: baseRating?.downvotes ?? 0,
          score: baseRating?.score ?? (baseRating ? baseRating.upvotes - baseRating.downvotes : 0),
          myVote: baseRating?.myVote ?? rememberedMyVote ?? (0 as 1 | -1 | 0),
        };
  const canBbsTailSync = Boolean(
    article && onBbsTailSync && isReaderSignedIn && !isDemoMode() && !isNestMode,
  );

  const handleRateArticle = async (vote: 1 | -1) => {
    if (!article || ratingBusy) return;
    if (isDemoMode() || !isReaderSignedIn) {
      onOpenLogin();
      return;
    }
    if (!article.aid) {
      showRatingFeedbackMessage('err', '此文章無法換算文章代碼，暫不支援評分', 4500);
      return;
    }
    const targetVote: 1 | -1 | 0 = activeRating.myVote === vote ? 0 : vote;
    const reqKey = articleKey;
    const reqUserLower = signedInUserLower;
    const rateSeq = ++rateReqSeqRef.current;
    const prevRating = activeRating;
    const hasKnownRatingCounts = Boolean(
      ratingOverride && ratingOverride.articleKey === reqKey
        ? ratingOverride.countsKnown
        : hasReliableDetailPushScore(article),
    );
    setRatingBusy(true);
    try {
      const res = await pttBbsSession.rateArticle(article.board, article.aid, targetVote);
      if (
        !mountedRef.current ||
        trackedArticleKeyRef.current !== reqKey ||
        rateReqSeqRef.current !== rateSeq ||
        signedInUserLowerRef.current !== reqUserLower
      ) {
        return;
      }
      const msg = (res.message || '').trim();
      const rejected =
        (Boolean(msg) && /未開放|不開放|不支援|無法|失敗|權限不足|已被鎖定/.test(msg)) ||
        res.vote !== targetVote;
      if (rejected) {
        showRatingFeedbackMessage('err', msg || '目前無法完成評分', 5000);
        return;
      }
      const alreadyRatedNoChange = /已評分過|未重覆計分|未重複計分/.test(msg);
      let nextUpvotes = prevRating.upvotes;
      let nextDownvotes = prevRating.downvotes;
      if (!alreadyRatedNoChange) {
        if (prevRating.myVote === 1) nextUpvotes = Math.max(0, nextUpvotes - 1);
        if (prevRating.myVote === -1) nextDownvotes = Math.max(0, nextDownvotes - 1);
        if (res.vote === 1) nextUpvotes += 1;
        if (res.vote === -1) nextDownvotes += 1;
      }
      const hadInFlightDetails = ratingDetailsInFlightKeyRef.current !== null;
      ratingDetailsSeqRef.current++;
      ratingDetailsInFlightKeyRef.current = null;
      setRatingDetailsData(null);
      if (hadInFlightDetails) {
        setRatingDetailsLoading(false);
        setRatingDetailsError('評分已更新，請點擊重試載入最新明細');
      }
      if (!alreadyRatedNoChange) {
        invalidateArticleCache?.(article.board, article.id);
        if (
          hasKnownRatingCounts &&
          isNestMode &&
          !(article.id.startsWith('optimistic-') && !isValidArticleId(article.id))
        ) {
          setLastReadPushScore(article.board, article.id, nextUpvotes - nextDownvotes);
        }
      }
      onRatingChangedRef.current?.(article.board, article.id, res.vote, reqUserLower);
      setRatingOverride({
        articleKey: reqKey,
        upvotes: nextUpvotes,
        downvotes: nextDownvotes,
        score: alreadyRatedNoChange ? prevRating.score : nextUpvotes - nextDownvotes,
        myVote: res.vote,
        countsKnown: hasKnownRatingCounts,
      });
      showRatingFeedbackMessage(
        'ok',
        msg || (res.vote === 1 ? '已給推' : res.vote === -1 ? '已給噓' : '已取消評分'),
        3000,
      );
    } catch (err) {
      if (
        !mountedRef.current ||
        trackedArticleKeyRef.current !== reqKey ||
        rateReqSeqRef.current !== rateSeq ||
        signedInUserLowerRef.current !== reqUserLower
      ) {
        return;
      }
      showRatingFeedbackMessage(
        'err',
        err instanceof Error ? err.message : '評分失敗，請稍後重試',
        5000,
      );
    } finally {
      if (
        mountedRef.current &&
        trackedArticleKeyRef.current === reqKey &&
        rateReqSeqRef.current === rateSeq
      ) {
        setRatingBusy(false);
      }
    }
  };

  const handleOpenRatingDetails = async () => {
    if (!article) return;
    if (isDemoMode()) {
      setShowRatingDetails(true);
      setRatingDetailsLoading(false);
      setRatingDetailsData(null);
      setRatingDetailsError('網頁試用版不支援評分明細查詢');
      return;
    }
    if (!isReaderSignedIn) {
      onOpenLogin();
      return;
    }
    setShowRatingDetails(true);
    if (!article.aid) {
      setRatingDetailsLoading(false);
      setRatingDetailsData(null);
      setRatingDetailsError('此文章無法換算文章代碼，無法查詢評分明細');
      return;
    }
    const reqKey = articleKey;
    if (ratingDetailsInFlightKeyRef.current === reqKey) {
      return;
    }
    const reqBoard = article.board;
    const reqArticleId = article.id;
    const reqUserLower = signedInUserLower;
    const seq = ++ratingDetailsSeqRef.current;
    ratingDetailsInFlightKeyRef.current = reqKey;
    setRatingDetailsLoading(true);
    setRatingDetailsError(null);
    try {
      const details = await pttBbsSession.fetchArticleRatingDetails(reqBoard, article.aid);
      if (
        !mountedRef.current ||
        trackedArticleKeyRef.current !== reqKey ||
        ratingDetailsSeqRef.current !== seq ||
        signedInUserLowerRef.current !== reqUserLower
      ) {
        return;
      }
      setRatingDetailsData(details);
      let matchedVote: 1 | -1 | 0 | undefined;
      if (reqUserLower) {
        for (let i = details.items.length - 1; i >= 0; i--) {
          if (details.items[i].userId.trim().toLowerCase() === reqUserLower) {
            matchedVote = details.items[i].score;
            break;
          }
        }
      }
      const explicitVote = details.summary?.myVote ?? matchedVote;
      if (explicitVote !== undefined) {
        onRatingChangedRef.current?.(reqBoard, reqArticleId, explicitVote, reqUserLower);
      }
      if (
        details.summary &&
        articleRef.current?.commentMode === 'nest' &&
        !(reqArticleId.startsWith('optimistic-') && !isValidArticleId(reqArticleId))
      ) {
        setLastReadPushScore(reqBoard, reqArticleId, details.summary.score);
      }
      if (details.summary || explicitVote !== undefined) {
        setRatingOverride((prev) => {
          const fallbackRating = articleRef.current?.rating;
          const prevSame = prev && prev.articleKey === reqKey ? prev : null;
          const baseUp = prevSame?.upvotes ?? fallbackRating?.upvotes ?? 0;
          const baseDown = prevSame?.downvotes ?? fallbackRating?.downvotes ?? 0;
          const baseScore = prevSame?.score ?? fallbackRating?.score ?? baseUp - baseDown;
          const baseVote =
            prevSame?.myVote ?? fallbackRating?.myVote ?? rememberedMyVoteRef.current ?? 0;
          return {
            articleKey: reqKey,
            upvotes: details.summary ? details.summary.upvotes : baseUp,
            downvotes: details.summary ? details.summary.downvotes : baseDown,
            score: details.summary ? details.summary.score : baseScore,
            myVote: explicitVote ?? baseVote,
            countsKnown: Boolean(
              details.summary ||
                (prevSame
                  ? prevSame.countsKnown
                  : articleRef.current && hasReliableDetailPushScore(articleRef.current)),
            ),
          };
        });
      }
    } catch (err) {
      if (
        !mountedRef.current ||
        trackedArticleKeyRef.current !== reqKey ||
        ratingDetailsSeqRef.current !== seq
      ) {
        return;
      }
      setRatingDetailsError(
        err instanceof Error ? err.message : '無法載入評分明細，請稍後重試',
      );
    } finally {
      if (ratingDetailsSeqRef.current === seq) {
        ratingDetailsInFlightKeyRef.current = null;
        if (mountedRef.current && trackedArticleKeyRef.current === reqKey) {
          setRatingDetailsLoading(false);
        }
      }
    }
  };

  const isBottomRefreshing =
    bottomRefreshing || bbsTailSyncing || loading || pullUp.state === 'refreshing';
  const isPullUpReady = !isBottomRefreshing && pullUp.state === 'ready';
  const isPullUpPulling = !isBottomRefreshing && !isPullUpReady && pullUp.pullDistance > 8;
  const pullUpOffset =
    !isBottomRefreshing && pullUp.pullDistance > 0
      ? Math.min(24, Math.round(pullUp.pullDistance * 0.32))
      : 0;
  const pullUpIconDeg = isPullUpReady
    ? 180
    : isPullUpPulling
      ? Math.round(Math.min(1, pullUp.pullDistance / PTR_THRESHOLD) * 180)
      : 0;

  const handleConfirmDeleteArticle = async () => {
    if (!article || !article.aid || deletingArticle) return;
    const reqKey = articleKey;
    const targetBoard = article.board;
    const targetId = article.id;
    setDeletingArticle(true);
    setDeleteArticleError(null);
    try {
      await pttBbsSession.deleteArticle(targetBoard, article.aid);
      if (mountedRef.current && trackedArticleKeyRef.current === reqKey) {
        setShowMoreMenu(false);
        setConfirmDeleteArticle(false);
        setDeleteArticleError(null);
      }
      onArticleDeleted?.(targetBoard, targetId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '刪除文章失敗，請稍後重試';
      if (mountedRef.current && trackedArticleKeyRef.current === reqKey) {
        setDeleteArticleError(msg);
      }
      onNotify?.('err', msg);
    } finally {
      if (mountedRef.current && trackedArticleKeyRef.current === reqKey) {
        setDeletingArticle(false);
      }
    }
  };

  return (
    <div ref={setReaderRootEl} className="relative h-full w-full overflow-hidden bg-[var(--bg-app)]">
      <div className="relative flex h-full flex-col bg-[var(--bg-app)]">
        {/* Sticky Top Reader Bar */}
        <div className="@container/reader relative z-30 flex items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-2.5 pt-[calc(max(var(--app-safe-top,env(safe-area-inset-top,0px)),var(--ios-duo-top-clearance,0px))+0.375rem)] pb-1.5 backdrop-blur-md sm:px-3 sm:pt-[calc(max(var(--app-safe-top,env(safe-area-inset-top,0px)),var(--ios-duo-top-clearance,0px))+0.5rem)] sm:pb-2">
          {/* Zero-shift hairline indeterminate progress bar during initial load & in-place refresh */}
          {!requiresOver18 && loading && <LoadingProgressBar label="載入文章中" />}
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            {showBackButton && (
              <button
                type="button"
                onClick={onBack}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-primary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
                title="返回列表"
                aria-label="返回列表"
              >
                <ArrowLeft className="h-4.5 w-4.5" />
              </button>
            )}
            {canToggleMasterPane && onToggleMasterPane && (
              <button
                type="button"
                data-testid="reader-toggle-master-pane"
                aria-pressed={masterPaneCollapsed}
                onClick={onToggleMasterPane}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title={masterPaneCollapsed ? '展開文章列表' : '收合文章列表（專注閱讀）'}
                aria-label={masterPaneCollapsed ? '展開文章列表' : '收合文章列表'}
              >
                {masterPaneCollapsed ? (
                  <PanelLeftOpen className="h-4 w-4" />
                ) : (
                  <PanelLeftClose className="h-4 w-4" />
                )}
              </button>
            )}
            {article && (
              <>
                <button
                  type="button"
                  onClick={() => onSelectBoard?.(article.board)}
                  title={`前往 ${article.board} 看板`}
                  className="inline-flex min-h-[2.125rem] shrink-0 items-center rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-semibold text-[var(--accent-strong)] transition active:scale-95 hover:bg-[var(--accent-soft)]"
                >
                  {article.board}
                </button>
                {article.aid && (
                  <button
                    type="button"
                    onClick={handleCopyAid}
                    title="複製文章代碼 (#AID)"
                    className="font-mono-num hidden items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.6875rem] text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] @[30rem]/reader:inline-flex"
                  >
                    {copiedAid ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {article.aid}
                  </button>
                )}
                {/* Tap empty header bar space to jump to top */}
                <button
                  type="button"
                  aria-label="回到頂部"
                  onClick={handleScrollTop}
                  className="h-8 flex-1"
                />
              </>
            )}
            {!article && !requiresOver18 && (loading || error) && (
              preview?.board ? (
                <button
                  type="button"
                  onClick={() => onSelectBoard?.(preview.board)}
                  title={`前往 ${preview.board} 看板`}
                  className="inline-flex min-h-[2.125rem] shrink-0 items-center rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-semibold text-[var(--accent-strong)] transition active:scale-95 hover:bg-[var(--accent-soft)]"
                >
                  {preview.board}
                </button>
              ) : loading ? (
                <div
                  aria-hidden="true"
                  className="minptt-skeleton h-[2.125rem] w-24 rounded-lg"
                />
              ) : null
            )}
          </div>

          {article && (
            <div className="relative flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={(e) => {
                  if (!bookmarked) triggerIconPop(e.currentTarget);
                  handleToggleBookmark();
                }}
                title={bookmarked ? '取消收藏' : '收藏文章'}
                aria-label={bookmarked ? '取消收藏' : '收藏文章'}
                className={`flex h-9 w-9 items-center justify-center rounded-xl transition active:scale-95 hover:bg-[var(--bg-hover)] ${
                  bookmarked ? 'text-amber-400' : 'text-[var(--text-secondary)]'
                }`}
              >
                <Bookmark className={`h-4 w-4 ${bookmarked ? 'fill-current' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => void handleShareArticle()}
                title={sharedToast ? '已複製文章連結' : '分享文章'}
                aria-label="分享文章"
                className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
              >
                {sharedToast ? (
                  <Check className="h-4 w-4 text-emerald-400" />
                ) : (
                  <Share2 className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                data-testid="reader-header-more"
                onClick={handleToggleHeaderMoreMenu}
                title="更多功能"
                aria-label="更多功能"
                aria-haspopup="dialog"
                aria-expanded={showMoreMenu}
                className={`hidden h-9 w-9 items-center justify-center rounded-xl transition active:scale-95 hover:bg-[var(--bg-hover)] ${
                  preferCompactDock ? '' : '@[30rem]/reader:flex'
                } ${
                  showMoreMenu
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                <MoreHorizontal className="h-4.5 w-4.5" />
              </button>
            </div>
          )}
        </div>

        {/* In-Article Search Bar (zero-network, content + push ID) */}
        {canSearchArticle && readerSearchOpen && (
          <ArticleSearchBar
            mode={readerSearchMode}
            draft={readerSearchDraft}
            inputRef={readerSearchInputRef}
            hasQuery={
              readerSearchMode === 'content'
                ? readerSearchQuery.trim().length > 0
                : Boolean(activeReaderSearchUser) ||
                  (readerSearchQuery.trim().length > 0 && rawReaderUserSuggestions.length === 0)
            }
            matchCount={
              readerSearchMode === 'content'
                ? readerContentMatchCount
                : activeReaderSearchUser
                  ? readerSearchUserMode === 'filter'
                    ? filteredPushes.length
                    : highlightCount
                  : 0
            }
            matchTruncated={readerSearchMode === 'content' && readerSearchIndex.truncated}
            activeIndex={
              readerSearchMode === 'content' ? safeReaderSearchCursor : safeHighlightCursor
            }
            boardMode={boardMode}
            userDisplayMode={readerSearchUserMode}
            hasActiveUser={Boolean(activeReaderSearchUser)}
            userSuggestions={readerUserSuggestions}
            historyItems={searchHistorySnapshot.reader}
            onChangeMode={handleChangeReaderSearchMode}
            onChangeDraft={setReaderSearchDraft}
            onClearDraft={handleClearReaderSearchDraft}
            onSubmit={handleSubmitReaderSearch}
            onPrev={() => handleStepReaderSearch(-1)}
            onNext={() => handleStepReaderSearch(1)}
            onClose={closeReaderSearch}
            onChangeUserDisplayMode={handleChangeReaderUserDisplayMode}
            onSelectUserSuggestion={handleSelectReaderUserSuggestion}
            onSelectHistory={handleSelectReaderSearchHistory}
            onRemoveHistory={(entry) => removeReaderSearchEntry(entry.query, entry.mode)}
            onClearHistory={() => clearReaderSearchHistory()}
            onSwitchToReadingMode={handleSwitchReaderSearchToReadingMode}
          />
        )}

        {/* Scrollable Content (Pull-to-Refresh for pushes) */}
        <ScrollAnchorContext.Provider value={scrollAnchorContextValue}>
        <ImageExpandObserverContext.Provider value={imageExpandObserver}>
        <div
          ref={setScrollEl}
          style={{ overflowAnchor: 'none' }}
          onScroll={(e) => handleScrollElScroll(e.currentTarget)}
          className="@container/reader flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain"
        >
          <PullToRefreshIndicator
            pullDistance={ptr.pullDistance}
            state={ptr.state}
            isDragging={ptr.isDragging}
          />

          {requiresOver18 && (
            <div
              data-testid="reader-over18-gate"
              className="flex h-full items-center justify-center p-6"
            >
              <div className="max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center shadow-xl">
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400">
                  <ShieldAlert className="h-6 w-6" />
                </div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">
                  此文章包含十八歲以上內容
                </h2>
                <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                  依 PTT 看板分級規定，閱讀本篇文章需確認您已年滿十八歲。確認後 MinPtt 會儲存在本機設定中，下次不再重複詢問。
                </p>
                <div className="mt-5 flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={onConfirmOver18}
                    className="w-full rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110"
                  >
                    我已年滿 18 歲，繼續閱讀
                  </button>
                  {showBackButton && onBack && (
                    <button
                      type="button"
                      onClick={onBack}
                      className="w-full rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      返回列表
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {!requiresOver18 && loading && !article && (
            <div
              ref={threadNav.loadingPreviewWrapRef}
              className={`mx-auto ${readerWidthClass} px-3 pt-3.5 pb-8 @[30rem]/reader:px-6 @[30rem]/reader:pt-5 @[30rem]/reader:pb-10`}
            >
              {preview?.title ? (
                <header
                  data-testid="reader-loading-preview"
                  className="border-b border-[var(--border-subtle)] pb-2.5"
                >
                  <div className="mb-2 flex min-h-[2.125rem] flex-wrap items-center gap-1.5">
                    {preview.category && (
                      <span className="inline-block rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--accent-strong)]">
                        {preview.category}
                      </span>
                    )}
                    {threadNav.previewChipLabel && (
                      <span className="font-mono-num inline-flex min-h-[1.875rem] max-w-full items-center gap-1 whitespace-nowrap rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
                        <Layers className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="truncate">{threadNav.previewChipLabel}</span>
                      </span>
                    )}
                  </div>
                  <h1 className={ARTICLE_TITLE_FONT_CLASS}>
                    {stripCategoryPrefix(preview.title, preview.category)}
                  </h1>
                  {(preview.author || preview.date) &&
                    (() => {
                      const previewAuthor = parsePttAuthorDisplay(preview.author);
                      const previewDate = formatPttArticleDate(preview.date);
                      return (
                        <div className="mt-1.5 flex min-h-[2rem] items-center justify-between gap-2.5 text-xs text-[var(--text-secondary)]">
                          {previewAuthor.id ? (
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                              <User className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]" />
                              <span className="max-w-[11rem] shrink-0 truncate font-semibold text-[var(--text-primary)] @[30rem]/reader:max-w-none">
                                {previewAuthor.id}
                              </span>
                              {previewAuthor.nickname && (
                                <span className="min-w-0 truncate text-[var(--text-muted)]">
                                  {previewAuthor.nickname}
                                </span>
                              )}
                            </span>
                          ) : (
                            <span aria-hidden="true" />
                          )}
                          {previewDate.short && (
                            <span className="shrink-0 whitespace-nowrap text-[0.6875rem] tabular-nums text-[var(--text-muted)]">
                              {previewDate.short}
                            </span>
                          )}
                        </div>
                      );
                    })()}
                </header>
              ) : (
                <div
                  aria-hidden="true"
                  data-testid="reader-loading-header-skeleton"
                  className="border-b border-[var(--border-subtle)] pb-4"
                >
                  <div className="mb-2.5 flex min-h-[1.875rem] items-center">
                    <div className="minptt-skeleton h-5 w-12 rounded-md" />
                  </div>
                  <div className="space-y-2">
                    <div className="minptt-skeleton h-6 w-[86%] rounded-lg" />
                    <div className="minptt-skeleton h-6 w-[52%] rounded-lg" />
                  </div>
                  <div className="mt-3.5 flex items-center justify-between gap-2">
                    <div className="minptt-skeleton h-8 w-28 rounded-lg" />
                    <div className="minptt-skeleton h-3.5 w-14 rounded" />
                  </div>
                </div>
              )}

              <div className="relative mt-6 min-h-[26rem]">
                <div
                  aria-hidden="true"
                  className="minptt-skeleton-fade space-y-6 select-none"
                >
                  <div className="space-y-3">
                    {READER_SKELETON_PARAGRAPH_1.map((width, i) => (
                      <div
                        key={`p1-${i}`}
                        style={{ width }}
                        className="minptt-skeleton h-[0.875rem] rounded-md"
                      />
                    ))}
                  </div>
                  <div className="space-y-3">
                    {READER_SKELETON_PARAGRAPH_2.map((width, i) => (
                      <div
                        key={`p2-${i}`}
                        style={{ width }}
                        className="minptt-skeleton h-[0.875rem] rounded-md"
                      />
                    ))}
                  </div>
                  <div className="space-y-4 border-t border-[var(--border-subtle)]/70 pt-4">
                    <div className="minptt-skeleton h-3 w-16 rounded" />
                    {READER_SKELETON_PUSHES.map((width, i) => (
                      <div key={`push-${i}`} className="space-y-2">
                        <div className="flex items-center gap-2">
                          <div className="minptt-skeleton h-4 w-5 rounded" />
                          <div className="minptt-skeleton h-3 w-20 rounded" />
                          <div className="minptt-skeleton ml-auto h-3 w-16 rounded" />
                        </div>
                        <div
                          style={{ width }}
                          className="minptt-skeleton h-[0.8125rem] rounded-md"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="pointer-events-none absolute inset-x-0 top-14 z-10 flex justify-center px-2 @[30rem]/reader:top-20">
                  <ProgressiveLoadingCard
                    active
                    testId="reader-loading-status"
                    resetKey={preview ? `${preview.board}:${preview.id}` : ''}
                    label="載入文章中…"
                    onRetry={onRefresh}
                    onBack={showBackButton ? onBack : undefined}
                  />
                </div>
              </div>
            </div>
          )}

          {!requiresOver18 && error && !article && (
            <div className="mx-auto max-w-md p-6 text-center">
              <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-5 text-xs text-rose-300">
                <p className="font-medium">{error}</p>
                <button
                  type="button"
                  onClick={onRefresh}
                  className="mt-3 rounded-lg bg-rose-500/20 px-4 py-1.5 font-semibold hover:bg-rose-500/30"
                >
                  重新載入
                </button>
              </div>
            </div>
          )}

          {!requiresOver18 && article && isCurrentArticleHidden && (
            <div
              data-testid="reader-hidden-article-notice"
              className="flex h-full items-center justify-center p-6"
            >
              <div className="max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center shadow-xl">
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
                  <EyeOff className="h-6 w-6" />
                </div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">
                  {isCurrentAuthorBlocked && !isCurrentArticleExplicitlyHidden
                    ? '已封鎖此文章作者'
                    : '已隱藏此篇文章'}
                </h2>
                <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                  {isCurrentAuthorBlocked && !isCurrentArticleExplicitlyHidden
                    ? `您已封鎖 ${article.authorId}，其文章與推文已立即隱藏。隨時可解除封鎖，或前往「設定 → 黑名單與關鍵字過濾」管理。`
                    : '您已將此文章標記為隱藏內容。隨時可點擊下方恢復顯示，或前往「設定 → 資料管理」管理已隱藏項目。'}
                </p>
                <div className="mt-5 flex flex-col gap-2">
                  {showBackButton && onBack && (
                    <button
                      type="button"
                      onClick={onBack}
                      className="w-full rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110"
                    >
                      返回文章列表
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (isCurrentArticleExplicitlyHidden) {
                        unhideArticle(article.board, article.id);
                      }
                      if (isCurrentAuthorBlocked && article.authorId) {
                        removeBlockedAuthor(article.authorId);
                      }
                    }}
                    className="w-full rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    {isCurrentAuthorBlocked && !isCurrentArticleExplicitlyHidden
                      ? `解除封鎖 ${article.authorId}`
                      : '暫時恢復顯示此文章'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {!requiresOver18 && article && !isCurrentArticleHidden && (
            <article
              ref={setArticleContentEl}
              style={{
                ...(pullUpOffset > 0
                  ? { transform: `translate3d(0, -${pullUpOffset}px, 0)` }
                  : {}),
                transition:
                  pullUp.isDragging || prefersReducedMotion()
                    ? 'none'
                    : 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
              className={`mx-auto ${readerWidthClass} px-3 pt-3.5 @[30rem]/reader:px-6 @[30rem]/reader:pt-5 ${
                threadNav.showCapsule ? 'pb-16' : 'pb-8 @[30rem]/reader:pb-10'
              }`}
            >
              {/* Inline error banner when a refresh or article switch fails while showing content */}
              {error && (
                <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-300">
                  <span>{error}</span>
                  <button
                    type="button"
                    onClick={() => {
                      resetArticleImageExpansion();
                      onRefresh();
                    }}
                    className="shrink-0 rounded-lg bg-rose-500/20 px-2.5 py-1 font-semibold hover:bg-rose-500/30"
                  >
                    重試
                  </button>
                </div>
              )}

              {/* New Pushes Jump Banner (when returning to an article with newly arrived pushes) */}
              {newPushCount > 0 && (
                <button
                  type="button"
                  onClick={handleJumpToNewPushes}
                  className="mb-4 flex w-full items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-left text-xs font-medium text-emerald-300 transition active:scale-[0.99] hover:bg-emerald-500/15"
                >
                  <span>
                    上次看到 {baselineFloor}F · 新增 <strong>{newPushCount}</strong> 則推文
                  </span>
                  <span className="shrink-0 font-bold text-emerald-400">跳至新推文 ↓</span>
                </button>
              )}

              {/* Non-blocking notice when opening an article from a hidden board (#79) */}
              {isBlockedBoard(article.board) && (
                <div
                  data-testid="reader-blocked-board-banner"
                  className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300"
                >
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      此文章位於已隱藏看板 <strong>{article.board}</strong>，仍可繼續閱讀
                    </span>
                  </span>
                  <button
                    type="button"
                    data-testid="reader-blocked-board-unblock"
                    onClick={() => removeBlockedBoard(article.board)}
                    className="shrink-0 rounded-lg bg-amber-500/20 px-2.5 py-1 text-[0.6875rem] font-semibold text-amber-200 transition hover:bg-amber-500/30 active:scale-95"
                  >
                    解除隱藏
                  </button>
                </div>
              )}

              {/* Article Header Card */}
              <header className="border-b border-[var(--border-subtle)] pb-2.5">
                <div className="mb-2 flex items-center justify-between gap-2">
                  {article.category || threadNav.chipVisible ? (
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      {article.category && (
                        <span className="inline-block rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--accent-strong)]">
                          {article.category}
                        </span>
                      )}
                      {threadNav.chipVisible && (
                        <button
                          type="button"
                          data-testid="reader-thread-chip"
                          disabled={isPushing || deletingArticle}
                          onClick={threadNav.openThreadSheet}
                          title="查看同標題討論串"
                          aria-haspopup="dialog"
                          aria-expanded={threadNav.showThreadSheet}
                          className="font-mono-num inline-flex min-h-[1.875rem] max-w-full items-center gap-1 whitespace-nowrap rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-300 transition-[background-color,opacity,transform] hover:bg-amber-500/20 active:scale-95 disabled:opacity-50"
                        >
                          <Layers className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="truncate">{threadNav.chipLabel}</span>
                        </button>
                      )}
                    </div>
                  ) : (
                    <span aria-hidden="true" />
                  )}
                  <div
                    role="group"
                    aria-label="閱讀模式切換"
                    data-testid="reader-mode-toggle"
                    className="no-touch-callout inline-flex shrink-0 select-none items-center rounded-lg bg-[var(--bg-segment-track)] p-0.5 text-xs font-medium ring-1 ring-[var(--border-subtle)]/70"
                  >
                    <button
                      type="button"
                      data-testid="reader-mode-reading"
                      aria-pressed={!boardMode}
                      onClick={() => {
                        if (boardMode) handleToggleBoardMode();
                      }}
                      className={`inline-flex min-h-[1.875rem] items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition ${
                        !boardMode
                          ? 'segment-active bg-[var(--bg-segment-active)] text-[var(--accent-strong)] shadow-xs'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      閱讀
                    </button>
                    <button
                      type="button"
                      data-testid="reader-mode-board"
                      aria-pressed={boardMode}
                      onClick={() => {
                        if (!boardMode) handleToggleBoardMode();
                      }}
                      className={`inline-flex min-h-[1.875rem] items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition ${
                        boardMode
                          ? 'segment-active bg-[var(--bg-segment-active)] text-[var(--accent-strong)] shadow-xs'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Monitor className="h-3 w-3 shrink-0" />
                      <span>看板</span>
                      {article.hasAnsiArt && !boardMode && (
                        <span
                          data-testid="reader-mode-ansi-dot"
                          title="偵測到 80 欄 ANSI 排版，建議切換看板模式"
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-strong)]"
                        />
                      )}
                    </button>
                  </div>
                </div>
                <h1 className={ARTICLE_TITLE_FONT_CLASS}>
                  {stripCategoryPrefix(article.title || '(無標題)', article.category)}
                </h1>

                {(article.author || article.authorId || article.date) &&
                  (() => {
                    const authorMeta = parsePttAuthorDisplay(article.author, article.authorId);
                    const dateMeta = formatPttArticleDate(article.date);
                    return (
                      <div className="mt-1.5 flex items-center justify-between gap-2.5 text-xs text-[var(--text-secondary)]">
                        {authorMeta.id ? (
                          <button
                            type="button"
                            data-testid="article-author-button"
                            disabled={!article.authorId}
                            onClick={() => {
                              if (article.authorId) setShowAuthorMenu((v) => !v);
                            }}
                            aria-haspopup={article.authorId ? 'dialog' : undefined}
                            aria-expanded={article.authorId ? showAuthorMenu : undefined}
                            className="group -ml-1.5 inline-flex min-h-[2rem] min-w-0 max-w-full items-center gap-1.5 rounded-lg px-1.5 py-1 text-left transition hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)] disabled:cursor-default disabled:hover:bg-transparent"
                          >
                            <User className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]" />
                            <span className="max-w-[11rem] shrink-0 truncate font-semibold text-[var(--text-primary)] @[30rem]/reader:max-w-none">
                              {authorMeta.id}
                            </span>
                            {authorMeta.nickname && (
                              <span
                                data-testid="article-author-nickname"
                                className="min-w-0 truncate font-normal text-[var(--text-muted)]"
                              >
                                {authorMeta.nickname}
                              </span>
                            )}
                            {article.authorId && (
                              <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)] opacity-75 transition group-hover:text-[var(--text-primary)] group-hover:opacity-100" />
                            )}
                          </button>
                        ) : (
                          <span aria-hidden="true" />
                        )}

                        {dateMeta.short && (
                          <time
                            data-testid="article-date"
                            title={dateMeta.full}
                            className="shrink-0 whitespace-nowrap text-[0.6875rem] tabular-nums text-[var(--text-muted)]"
                          >
                            {dateMeta.short}
                          </time>
                        )}
                      </div>
                    );
                  })()}
              </header>

              {/* Memoized Article Body (Modern Reader / 80-col ANSI Board Mode) */}
              <ArticleBody
                lines={article.lines}
                articleUrl={article.url}
                truncatedWarning={article.truncatedWarning}
                boardMode={boardMode}
                boardModeZoomed={boardModeZoomed}
                autoLoadImages={effectiveAutoLoadImages}
                showLinkPreviews={settings.showLinkPreviews}
                onToggleBoardZoom={handleToggleBoardZoom}
                onOpenLightbox={openLightboxByUrl}
                onJumpToFloor={handleJumpToFloor}
                onOpenLink={handleOpenArticleLink}
                searchQueryLower={
                  readerContentSearchActive && readerSearchIndex.matchedBodyLines.size > 0
                    ? readerSearchIndex.queryLower
                    : undefined
                }
                matchedBodyLines={
                  readerContentSearchActive && readerSearchIndex.matchedBodyLines.size > 0
                    ? readerSearchIndex.matchedBodyLines
                    : undefined
                }
                activeSearchLineIndex={
                  readerContentSearchActive && activeReaderSearchMatch?.kind === 'body'
                    ? activeReaderSearchMatch.lineIndex
                    : -1
                }
                activeSearchOccurrence={
                  readerContentSearchActive && activeReaderSearchMatch?.kind === 'body'
                    ? activeReaderSearchMatch.unitOccurrence
                    : -1
                }
              />

              {/* Clean Push / Comment Section */}
              <section
                ref={pushSectionRef}
                id="minptt-pushes"
                className="mt-5"
              >
                {/* Decoupled Article Rating Bar (Nest mode / rating-enabled boards) */}
                {showRatingBar && (
                  <div
                    data-testid="article-rating-bar"
                    className="mb-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="rating-upvote-btn"
                          aria-pressed={activeRating.myVote === 1}
                          disabled={ratingBusy}
                          onClick={(e) => {
                            if (
                              !ratingBusy &&
                              article?.aid &&
                              !isDemoMode() &&
                              isReaderSignedIn &&
                              activeRating.myVote !== 1
                            ) {
                              triggerIconPop(e.currentTarget);
                            }
                            void handleRateArticle(1);
                          }}
                          className={`inline-flex min-h-[2.25rem] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition active:scale-95 disabled:opacity-55 ${
                            activeRating.myVote === 1
                              ? 'bg-emerald-500/20 text-emerald-400 ring-1 ring-emerald-500/45'
                              : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-emerald-500/12 hover:text-emerald-400'
                          }`}
                        >
                          <ThumbsUp className="h-3.5 w-3.5" />
                          <span>推</span>
                          <span className="font-mono-num">{activeRating.upvotes}</span>
                        </button>
                        <button
                          type="button"
                          data-testid="rating-downvote-btn"
                          aria-pressed={activeRating.myVote === -1}
                          disabled={ratingBusy}
                          onClick={(e) => {
                            if (
                              !ratingBusy &&
                              article?.aid &&
                              !isDemoMode() &&
                              isReaderSignedIn &&
                              activeRating.myVote !== -1
                            ) {
                              triggerIconPop(e.currentTarget);
                            }
                            void handleRateArticle(-1);
                          }}
                          className={`inline-flex min-h-[2.25rem] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition active:scale-95 disabled:opacity-55 ${
                            activeRating.myVote === -1
                              ? 'bg-rose-500/20 text-rose-400 ring-1 ring-rose-500/45'
                              : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-rose-500/12 hover:text-rose-400'
                          }`}
                        >
                          <ThumbsDown className="h-3.5 w-3.5" />
                          <span>噓</span>
                          <span className="font-mono-num">{activeRating.downvotes}</span>
                        </button>
                        <span
                          data-testid="rating-score"
                          className={`font-mono-num ml-1 rounded-lg px-2 py-1 text-xs font-semibold ${
                            activeRating.score > 0
                              ? 'text-emerald-400'
                              : activeRating.score < 0
                                ? 'text-rose-400'
                                : 'text-[var(--text-muted)]'
                          }`}
                        >
                          淨分 {activeRating.score > 0 ? `+${activeRating.score}` : activeRating.score}
                        </span>
                      </div>

                      <button
                        type="button"
                        data-testid="rating-details-btn"
                        onClick={() => void handleOpenRatingDetails()}
                        className="inline-flex min-h-[2.25rem] items-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <BarChart3 className="h-3.5 w-3.5" />
                        <span>評分明細</span>
                      </button>
                    </div>

                    {ratingFeedback && (
                      <div
                        data-testid="rating-feedback"
                        role="status"
                        className={`mt-2 flex items-center justify-between gap-2 rounded-lg py-1 pr-1 pl-2.5 text-xs ${
                          ratingFeedback.kind === 'ok'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        <span>{ratingFeedback.text}</span>
                        <button
                          type="button"
                          aria-label="關閉評分提示"
                          onClick={() => setRatingFeedback(null)}
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition hover:bg-black/15"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Unified Seamless Push Surface (Plan A: single border + underline tabs) */}
                <div
                  data-testid="push-section-card"
                  className="-mx-3 rounded-none border-x-0 border-y border-[var(--border-subtle)] bg-[var(--bg-surface)] @[30rem]/reader:mx-0 @[30rem]/reader:overflow-clip @[30rem]/reader:rounded-2xl @[30rem]/reader:border"
                >
                  <div
                    className={`flex items-center justify-between gap-2 px-3 pt-3 @[30rem]/reader:px-3.5 ${
                      mergedPushes.length > 0
                        ? 'pb-1'
                        : 'border-b border-[var(--border-subtle)] pb-3'
                    }`}
                  >
                    <div className="flex min-w-0 items-baseline gap-2">
                      <h2 className="text-[0.9375rem] font-bold tracking-tight text-[var(--text-primary)]">
                        {isNestMode ? '留言' : '推文'}
                      </h2>
                      {mergedPushes.length > 0 && (
                        <span className="font-mono-num text-xs font-medium text-[var(--text-muted)]">
                          {mergedStats.total}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {filteredPushes.length > 0 && (
                        <button
                          type="button"
                          onClick={handleScrollToLatestPushes}
                          title="捲動至最新推文"
                          className="inline-flex min-h-[2rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-xs font-medium text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <ArrowDownToLine className="h-3.5 w-3.5" />
                          <span>到底</span>
                        </button>
                      )}
                      {/* Live 15s Auto-Refresh Toggle */}
                      <button
                        type="button"
                        onClick={handleToggleLiveMode}
                        aria-pressed={liveMode}
                        title="開啟後即時推播最新推文（適合 Live 賽事／盤中閒聊）"
                        className={`inline-flex min-h-[2rem] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-xs transition active:scale-95 ${
                          liveMode
                            ? 'border-emerald-500/35 bg-emerald-500/12 font-semibold text-emerald-400'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {liveMode ? (
                          <span className="relative flex h-2 w-2 shrink-0">
                            <span className="absolute inline-flex h-full w-full animate-ping motion-reduce:animate-none rounded-full bg-emerald-400 opacity-75" />
                            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                          </span>
                        ) : (
                          <Radio className="h-3.5 w-3.5 opacity-75" />
                        )}
                        <span>{liveMode ? 'Live 追文中' : 'Live'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Minimal Underline Filter Tabs (shown only when pushes exist) */}
                  {mergedPushes.length > 0 && (
                    <div
                      role="tablist"
                      aria-label="篩選推文"
                      className="no-scrollbar flex items-center gap-3.5 overflow-x-auto overflow-y-hidden overscroll-x-contain border-b border-[var(--border-subtle)] px-3 @[30rem]/reader:gap-4 @[30rem]/reader:px-3.5"
                    >
                      {(
                        [
                          {
                            id: 'all',
                            label: '全部',
                            count: mergedStats.total,
                            activeText: 'text-[var(--text-primary)]',
                            activeCountTone: 'text-[var(--text-secondary)]',
                            countTone: 'text-[var(--text-muted)]',
                            indicatorTone: 'bg-[var(--accent)]',
                          },
                          ...(!isNestMode || mergedStats.push > 0 || mergedStats.boo > 0
                            ? ([
                                {
                                  id: 'push',
                                  label: '推',
                                  count: mergedStats.push,
                                  activeText: 'text-emerald-400',
                                  activeCountTone: 'text-emerald-400',
                                  countTone: 'text-emerald-400',
                                  indicatorTone: 'bg-emerald-400',
                                },
                                {
                                  id: 'boo',
                                  label: '噓',
                                  count: mergedStats.boo,
                                  activeText: 'text-rose-400',
                                  activeCountTone: 'text-rose-400',
                                  countTone: 'text-rose-400',
                                  indicatorTone: 'bg-rose-400',
                                },
                              ] as const)
                            : []),
                          {
                            id: 'op',
                            label: '原PO',
                            count: opPushCount > 0 ? opPushCount : null,
                            activeText: 'text-[var(--text-primary)]',
                            activeCountTone: 'text-[var(--text-secondary)]',
                            countTone: 'text-[var(--text-muted)]',
                            indicatorTone: 'bg-[var(--accent)]',
                          },
                          ...(mediaPushCount > 0
                            ? ([
                                {
                                  id: 'media',
                                  label: '有圖',
                                  count: mediaPushCount,
                                  activeText: 'text-sky-400',
                                  activeCountTone: 'text-sky-400',
                                  countTone: 'text-sky-400',
                                  indicatorTone: 'bg-sky-400',
                                },
                              ] as const)
                            : []),
                        ] as const
                      ).map((tab) => {
                        const isActive = pushFilter === tab.id && !filterUserId && !filterIp;
                        const isZero = tab.id !== 'all' && tab.count === 0;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={isActive}
                            onClick={() => {
                              clearReaderSearchFilterOwnership();
                              setFilterUserId(null);
                              setFilterIp(null);
                              setPushFilter(tab.id);
                            }}
                            className={`relative inline-flex min-h-[2.5rem] shrink-0 items-center gap-1.5 whitespace-nowrap py-2 text-[0.8125rem] font-medium transition ${
                              isActive
                                ? tab.activeText
                                : isZero
                                  ? 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <span>{tab.label}</span>
                            {tab.count !== null && (
                              <span
                                className={`font-mono-num text-[0.6875rem] ${
                                  isActive
                                    ? tab.activeCountTone
                                    : isZero
                                      ? 'opacity-65'
                                      : tab.countTone
                                }`}
                              >
                                {tab.count}
                              </span>
                            )}
                            {isActive && (
                              <span
                                aria-hidden="true"
                                className={`absolute inset-x-0 bottom-0 h-0.5 rounded-full ${tab.indicatorTone}`}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {(filterUserId || filterIp || hiddenBlockedPushCount > 0) && (
                    <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 px-3 py-2 text-xs @[30rem]/reader:px-3.5">
                      {filterUserId && (
                        <button
                          type="button"
                          onClick={() => {
                            clearReaderSearchFilterOwnership();
                            setFilterUserId(null);
                          }}
                          className="inline-flex min-h-[1.75rem] items-center gap-1 rounded-lg bg-sky-500/20 px-2.5 py-1 text-xs font-semibold text-sky-300 transition active:scale-95"
                        >
                          <span>只看 {filterUserId}</span>
                          <X className="h-3 w-3" />
                        </button>
                      )}
                      {filterIp && (
                        <button
                          type="button"
                          data-testid="push-filter-ip-chip"
                          onClick={() => {
                            clearReaderSearchFilterOwnership(true);
                            setFilterIp(null);
                          }}
                          className="font-mono-num inline-flex min-h-[1.75rem] items-center gap-1 rounded-lg bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-300 transition active:scale-95"
                        >
                          <Globe className="h-3 w-3" aria-hidden="true" />
                          <span>只看 IP {filterIp}</span>
                          <X className="h-3 w-3" />
                        </button>
                      )}
                      {hiddenBlockedPushCount > 0 && (
                        <span className="text-[0.6875rem] text-[var(--text-muted)]">
                          已隱藏 {hiddenBlockedPushCount} 則黑名單推文
                        </span>
                      )}
                    </div>
                  )}

                  {highlightUserId && !(activeReaderSearchUser && readerSearchUserMode === 'highlight') && (
                    <div
                      role="status"
                      aria-live="polite"
                      data-testid="push-highlight-bar"
                      className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-[var(--accent)]/40 bg-[var(--bg-surface)]/95 px-3 py-2 text-xs shadow-sm backdrop-blur-md @[30rem]/reader:px-3.5"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Highlighter
                          className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]"
                          aria-hidden="true"
                        />
                        <span className="truncate font-semibold text-[var(--text-primary)]">
                          {highlightUserId}
                        </span>
                        <span
                          data-testid="push-highlight-count"
                          className="font-mono-num shrink-0 rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[0.6875rem] font-semibold text-[var(--accent-strong)]"
                        >
                          {highlightCount > 0 ? `${safeHighlightCursor + 1} / ${highlightCount}` : '0 則'}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          data-testid="push-highlight-only-btn"
                          onClick={() => {
                            const uid = highlightUserId;
                            clearReaderSearchOwnership();
                            setHighlightUserId(null);
                            setHighlightCursor(0);
                            setFilterIp(null);
                            setFilterUserId(uid);
                          }}
                          title="切換為只看此 ID 推文"
                          className="inline-flex h-8 items-center rounded-lg px-2 text-[0.6875rem] font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                          只看
                        </button>
                        <button
                          type="button"
                          data-testid="push-highlight-prev"
                          disabled={highlightCount <= 1}
                          onClick={() => handleStepHighlight(-1)}
                          aria-label="上一則凸顯推文"
                          title="上一則凸顯推文"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-35"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          data-testid="push-highlight-next"
                          disabled={highlightCount <= 1}
                          onClick={() => handleStepHighlight(1)}
                          aria-label="下一則凸顯推文"
                          title="下一則凸顯推文"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-35"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          data-testid="push-highlight-clear"
                          onClick={() => {
                            clearReaderSearchOwnership();
                            setHighlightUserId(null);
                            setHighlightCursor(0);
                          }}
                          aria-label="清除凸顯"
                          title="清除凸顯"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Memoized, Incrementally Rendered Push Items */}
                  <div
                    data-testid="push-list-container"
                    className="divide-y divide-[var(--border-subtle)]/75"
                  >
                  {filteredPushes.length === 0 ? (
                    <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                      {mergedPushes.length === 0
                        ? '目前尚無推文，來搶頭香吧！'
                        : '此篩選條件下沒有符合的推文'}
                    </div>
                  ) : (
                    <>
                      {renderedPushes.map((p, idx) => {
                        const prev = idx > 0 ? renderedPushes[idx - 1] : null;
                        const sameAsPrev = Boolean(
                          !mergeConsecutivePushes &&
                            prev &&
                            prev.userId === p.userId &&
                            !(prev.inlineReplies?.length),
                        );
                        const isNew = newPushCount > 0 && p.floor > baselineFloor;
                        const isFirstNew =
                          canShowNewPushDivider &&
                          p.floor > baselineFloor &&
                          (!prev || prev.floor <= baselineFloor);
                        const mergeMeta = pushMergeLayout[idx];

                        const isSelfPush = Boolean(
                          signedInUserLower &&
                            !isDemoMode() &&
                            p.userId.toLowerCase() === signedInUserLower &&
                            !p.isDeleted &&
                            !p.isRemoved,
                        );
                        const sameIpGroupIndex = sameIpGroupByFloor?.get(p.floor) ?? null;
                        const canManageOwnComment = Boolean(
                          isNestMode &&
                            !isDemoMode() &&
                            !p.isOptimistic &&
                            signedInUserLower &&
                            p.userId.toLowerCase() === signedInUserLower &&
                            !p.isDeleted &&
                            !p.isRemoved,
                        );

                        const rowKey = `${articleKey}-${p.floor}`;
                        const isOpHighlighted = Boolean(
                          highlightUserId &&
                            article.authorId &&
                            highlightUserId.toLowerCase() === article.authorId.toLowerCase(),
                        );
                        const hasInlineReplies = Boolean(p.inlineReplies?.length);
                        const rowHighlighted = highlightedPushIndexSet.has(idx);
                        const rowHighlightActive = idx === activeHighlightedPushIndex;
                        const pushLinkPreviews = pushLinkPreviewsByFloor.get(p.floor);
                        const pushSearchMatched =
                          readerContentSearchActive &&
                          readerSearchIndex.matchedFloors.has(p.floor);
                        return (
                          <PushRow
                            key={rowKey}
                            push={p}
                            pushIndex={idx}
                            pushKey={rowKey}
                            authorId={article.authorId}
                            commentMode={article.commentMode}
                            sameAsPrev={sameAsPrev}
                            mergedWithPrev={mergeMeta.mergedWithPrev}
                            mergedWithNext={mergeMeta.mergedWithNext}
                            groupEndFloor={mergeMeta.groupEndFloor}
                            groupTag={mergeMeta.groupTag}
                            groupVoteCount={mergeMeta.groupVoteCount}
                            isFirstNew={isFirstNew}
                            newCount={isFirstNew ? newPushCount : 0}
                            isNew={isNew}
                            isSelf={isSelfPush}
                            sameIpGroupIndex={sameIpGroupIndex}
                            isHighlighted={highlightedFloor === p.floor}
                            isUserHighlighted={rowHighlighted}
                            isUserHighlightActive={rowHighlightActive}
                            isOpInsertHighlighted={Boolean(
                              hasInlineReplies && isOpHighlighted && rowHighlighted,
                            )}
                            isOpInsertHighlightActive={Boolean(
                              hasInlineReplies && isOpHighlighted && rowHighlightActive,
                            )}
                            pushColorStyle={pushColorStyle}
                            canManageOwnComment={canManageOwnComment}
                            autoLoadImages={effectiveAutoLoadImages}
                            linkPreviewUrls={pushLinkPreviews?.body}
                            inlineReplyLinkPreviewUrls={pushLinkPreviews?.inlineReplies}
                            onSelectUser={handleSelectPushUser}
                            onFilterIp={handleToggleFilterIp}
                            onLongPressTouchEnd={handlePushLongPressTouchEnd}
                            onOpenLightbox={openLightboxByUrl}
                            onOpenLink={handleOpenArticleLink}
                            onJumpToFloor={handlePreviewFloorRef}
                            onQuoteFloor={handleQuoteFloor}
                            floorPreviewTarget={
                              floorPreview?.fromFloor === p.floor ? floorPreviewTargetPush : null
                            }
                            floorPreviewInInlineReply={Boolean(
                              floorPreview?.fromFloor === p.floor && floorPreview?.inInlineReply,
                            )}
                            onJumpFromFloorPreview={handleJumpFromFloorPreview}
                            onCloseFloorPreview={handleCloseFloorPreview}
                            onEditComment={handleEditComment}
                            onDeleteComment={handleDeleteComment}
                            searchQueryLower={
                              pushSearchMatched ? readerSearchIndex.queryLower : undefined
                            }
                            searchActiveOccurrence={
                              pushSearchMatched && activeReaderSearchMatch?.floor === p.floor
                                ? activeReaderSearchMatch.unitOccurrence
                                : -1
                            }
                          />
                        );
                      })}

                      {renderedPushes.length < filteredPushes.length && (
                        <div ref={pushMoreSentinelRef} className="p-3 text-center">
                          <button
                            type="button"
                            onClick={() => setVisiblePushLimit((n) => n + PUSH_BATCH_STEP)}
                            className="rounded-xl bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            載入更多推文（剩餘 {filteredPushes.length - renderedPushes.length} 則）
                          </button>
                        </div>
                      )}
                    </>
                  )}
                  </div>
                </div>

                {/* Single Unified Bottom Refresh & Live-Thread Card (tap or pull-up) */}
                <div
                  data-testid="live-bottom-footer"
                  data-pull-state={
                    isBottomRefreshing
                      ? 'refreshing'
                      : isPullUpReady
                        ? 'ready'
                        : isPullUpPulling
                          ? 'pulling'
                          : 'idle'
                  }
                  className={`no-touch-callout -mx-3 mt-3 flex select-none items-center justify-between gap-2 rounded-none border-x-0 border-y px-3 py-2 text-xs transition-colors duration-150 @[30rem]/reader:mx-0 @[30rem]/reader:rounded-xl @[30rem]/reader:border @[30rem]/reader:px-3.5 ${
                    isPullUpReady
                      ? 'border-emerald-500/45 bg-emerald-500/12 text-emerald-400'
                      : isPullUpPulling
                        ? 'border-emerald-500/30 bg-[var(--bg-surface)] text-[var(--text-primary)]'
                        : bbsSyncOfferActive
                          ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)]/30'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/80'
                  }`}
                >
                  <button
                    type="button"
                    onClick={handleFooterClick}
                    onPointerDown={handleFooterPointerDown}
                    onPointerMove={handleFooterPointerMove}
                    onPointerUp={handleFooterPointerEnd}
                    onPointerCancel={handleFooterPointerEnd}
                    onPointerLeave={handleFooterPointerEnd}
                    onContextMenu={(e) => {
                      if (canBbsTailSync) e.preventDefault();
                    }}
                    disabled={isBottomRefreshing}
                    aria-label="更新最新推文"
                    className="no-touch-callout flex min-h-[2.125rem] min-w-0 flex-1 select-none items-center gap-2 text-left transition active:scale-[0.99] disabled:opacity-75"
                  >
                    {bbsTailSyncing ? (
                      <>
                        <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" />
                        <span className="truncate font-medium text-[var(--text-secondary)]">
                          從 BBS 同步最新推文中…
                        </span>
                      </>
                    ) : isBottomRefreshing ? (
                      <>
                        <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-strong)]" />
                        <span className="truncate font-medium text-[var(--text-secondary)]">
                          更新推文中…
                        </span>
                      </>
                    ) : isPullUpReady ? (
                      <>
                        <RefreshCw
                          data-testid="bottom-refresh-icon"
                          style={{
                            transform: `rotate(${pullUpIconDeg}deg)`,
                            transition:
                              pullUp.isDragging || prefersReducedMotion()
                                ? 'none'
                                : 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
                          }}
                          className="h-3.5 w-3.5 shrink-0 text-emerald-400"
                        />
                        <span className="truncate font-semibold text-emerald-400">
                          放開載入最新推文
                        </span>
                      </>
                    ) : isPullUpPulling ? (
                      <>
                        <RefreshCw
                          data-testid="bottom-refresh-icon"
                          style={{
                            transform: `rotate(${pullUpIconDeg}deg)`,
                            transition:
                              pullUp.isDragging || prefersReducedMotion()
                                ? 'none'
                                : 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
                          }}
                          className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]"
                        />
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          繼續上拉更新推文
                        </span>
                      </>
                    ) : bbsSyncOfferActive ? (
                      <>
                        <RefreshCw
                          data-testid="bottom-refresh-icon"
                          className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]"
                        />
                        <span
                          data-testid="bbs-tail-sync-hint"
                          className="truncate font-medium text-[var(--accent-strong)]"
                        >
                          目前無新推文 · 再點或長按從 BBS 即時抓
                        </span>
                      </>
                    ) : bottomFeedback ? (
                      <>
                        {bottomFeedback.kind === 'new' ? (
                          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        ) : bottomFeedback.kind === 'error' ? (
                          <RefreshCw className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        )}
                        <span
                          className={`truncate ${
                            bottomFeedback.kind === 'new'
                              ? 'font-semibold text-emerald-400'
                              : bottomFeedback.kind === 'error'
                                ? 'font-medium text-rose-400'
                                : 'text-[var(--text-muted)]'
                          }`}
                        >
                          {bottomFeedback.text}
                        </span>
                      </>
                    ) : (
                      <>
                        <RefreshCw
                          data-testid="bottom-refresh-icon"
                          className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                        />
                        <span className="truncate text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                          點擊或上拉更新推文
                        </span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleToggleLiveMode();
                    }}
                    onTouchStart={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                    aria-pressed={liveMode}
                    aria-label={liveMode ? '關閉 Live 自動更新' : '開啟 Live 自動更新'}
                    title="開啟後即時推播最新推文"
                    className={`inline-flex min-h-[2.25rem] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition active:scale-95 ${
                      liveMode
                        ? 'bg-emerald-500/12 text-emerald-400'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {liveMode ? (
                      <span className="relative flex h-2 w-2 shrink-0">
                        <span className="absolute inline-flex h-full w-full animate-ping motion-reduce:animate-none rounded-full bg-emerald-400 opacity-75" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                      </span>
                    ) : (
                      <Radio className="h-3.5 w-3.5 opacity-75" />
                    )}
                    <span>Live</span>
                  </button>
                </div>
              </section>
            </article>
          )}
        </div>
        </ImageExpandObserverContext.Provider>
        </ScrollAnchorContext.Provider>

        {/* Floating Pills above QuickPushBar (Floor Return + Live-Mode New Pushes + Active Thread Capsule) */}
        {!requiresOver18 &&
          !isCurrentArticleHidden &&
          (threadNav.showCapsule ||
            (article && (floorJumpStack.length > 0 || (liveMode && livePausedNewCount > 0)))) && (
            <div className="pointer-events-none relative z-20 flex justify-center">
              <div
                className={`pointer-events-none absolute flex max-w-[calc(100%-1.5rem)] flex-col items-center gap-1.5 ${
                  article
                    ? 'bottom-2.5'
                    : 'bottom-[calc(3.375rem+1px+var(--safe-nav-pb,max(4px,env(safe-area-inset-bottom,0px))))]'
                }`}
              >
                {article && (floorJumpStack.length > 0 || (liveMode && livePausedNewCount > 0)) && (
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {floorJumpStack.length > 0 && (
                      <div
                        data-testid="floor-return-pill"
                        className="minptt-pill-in pointer-events-auto inline-flex min-h-[2.25rem] items-center overflow-hidden rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)]/95 text-xs font-semibold text-[var(--text-primary)] shadow-lg backdrop-blur-md"
                      >
                        <button
                          type="button"
                          data-testid="floor-return-btn"
                          onClick={handleReturnFromFloorJump}
                          className="inline-flex min-h-[2.25rem] items-center gap-1.5 whitespace-nowrap pl-3 pr-2 py-1.5 transition active:scale-95 hover:bg-[var(--bg-hover)]"
                        >
                          <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]" />
                          <span>返回 {floorJumpStack[floorJumpStack.length - 1]}F</span>
                        </button>
                        <button
                          type="button"
                          data-testid="floor-return-dismiss"
                          aria-label="關閉返回樓層提示"
                          onClick={() => {
                            floorJumpStackRef.current = [];
                            setFloorJumpStack([]);
                          }}
                          className="flex h-9 w-8 shrink-0 items-center justify-center border-l border-[var(--border-subtle)] text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                    {liveMode && livePausedNewCount > 0 && (
                      <button
                        type="button"
                        data-testid="live-paused-new-pushes-pill"
                        onClick={handleResumeLiveFollow}
                        className="minptt-pill-in pointer-events-auto inline-flex min-h-[2.25rem] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-500/40 bg-[var(--bg-surface)]/95 px-3.5 py-1.5 text-xs font-semibold text-emerald-400 shadow-lg backdrop-blur-md transition active:scale-95 hover:bg-emerald-500/15"
                      >
                        <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
                          <span className="absolute inline-flex h-full w-full animate-ping motion-reduce:animate-none rounded-full bg-emerald-400 opacity-75" />
                          <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                        </span>
                        <span>↓ {livePausedNewCount} 則新推文</span>
                      </button>
                    )}
                  </div>
                )}
                {threadNav.showCapsule && (
                  <div className="minptt-pill-in pointer-events-auto max-w-full">
                    <div
                      ref={threadNav.capsuleRef}
                      data-testid="thread-nav-capsule"
                      data-no-swipe="true"
                      className="inline-flex min-h-[2.25rem] max-w-full items-center overflow-hidden rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)]/95 text-xs font-semibold text-[var(--text-primary)] shadow-lg backdrop-blur-md"
                    >
                      <button
                        type="button"
                        data-testid="thread-capsule-prev"
                        disabled={
                          !threadNav.canStepPrev ||
                          threadNav.threadLoading ||
                          threadNav.threadLoadingPage !== null
                        }
                        onClick={() => threadNav.stepThread('prev')}
                        aria-label="同標題上一篇（較舊）"
                        title="上一篇（較舊） ["
                        className="flex h-9 w-9 shrink-0 items-center justify-center transition-[background-color,opacity,transform] hover:bg-[var(--bg-hover)] active:scale-95 disabled:opacity-35"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        data-testid="thread-capsule-open"
                        disabled={isPushing || deletingArticle}
                        onClick={threadNav.openThreadSheet}
                        aria-haspopup="dialog"
                        aria-expanded={threadNav.showThreadSheet}
                        className="inline-flex h-9 min-w-0 items-center gap-1.5 border-x border-[var(--border-subtle)] px-2.5 whitespace-nowrap transition-[background-color] hover:bg-[var(--bg-hover)] disabled:opacity-50"
                      >
                        {threadNav.threadLoading || threadNav.threadLoadingPage !== null ? (
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-strong)]" />
                        ) : (
                          <Layers className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                        )}
                        {threadNav.positionLabel && (
                          <span
                            ref={threadNav.capsuleCountRef}
                            data-testid="thread-capsule-count"
                            className="font-mono-num shrink-0 font-bold text-amber-300"
                          >
                            {threadNav.positionLabel}
                          </span>
                        )}
                        <span className="truncate">討論串</span>
                      </button>
                      <button
                        type="button"
                        data-testid="thread-capsule-next"
                        disabled={
                          !threadNav.canStepNext ||
                          threadNav.threadLoading ||
                          threadNav.threadLoadingPage !== null
                        }
                        onClick={() => threadNav.stepThread('next')}
                        aria-label="同標題下一篇（較新）"
                        title="下一篇（較新） ]"
                        className="flex h-9 w-9 shrink-0 items-center justify-center transition-[background-color,opacity,transform] hover:bg-[var(--bg-hover)] active:scale-95 disabled:opacity-35"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        data-testid="thread-capsule-dismiss"
                        aria-label="收起討論串導覽列"
                        onClick={threadNav.dismissCapsule}
                        className="flex h-9 w-8 shrink-0 items-center justify-center border-l border-[var(--border-subtle)] text-[var(--text-muted)] transition-[background-color,color] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

        {/* Sticky Bottom Memoized Quick Push & Auto-Split Action Bar */}
        {!requiresOver18 && article && !isCurrentArticleHidden && (
          <QuickPushBar
            ref={quickPushRef}
            key={articleKey}
            board={article.board}
            articleId={article.id}
            aid={article.aid}
            articleKey={articleKey}
            authorId={article.authorId}
            commentMode={article.commentMode}
            inferredPushShowIp={inferredPushShowIp}
            pushColorStyle={pushColorStyle}
            readerDockSide={readerDockSide}
            readerWidthClass={readerWidthClass}
            preferCompactDock={preferCompactDock}
            isVisible={
              isVisible &&
              lightboxIdx === null &&
              !pushUserSheet &&
              !showMoreMenu &&
              !showAuthorMenu &&
              !showRatingDetails &&
              !threadNav.showThreadSheet &&
              !reportTarget &&
              copyFallbackText === null
            }
            onOpenLogin={onOpenLogin}
            onScrollTop={handleScrollTop}
            onScrollToPushes={handleScrollToPushes}
            onScrollToLatest={handleScrollToLatestPushes}
            mobileRefreshLoading={loading || bottomRefreshing}
            mobileMoreOpen={showMoreMenu}
            mobileJump={mobileJump}
            onMobileRefresh={handleMobileRefresh}
            onMobileToggleMore={handleToggleBottomMoreMenu}
            onPushingChange={setIsPushing}
            onPushCommitted={handlePushCommitted}
          />
        )}
      </div>

      {/* Article More Actions Bottom Sheet (compact dock) / Anchored Popover Sheet (wide header) */}
      {article && showMoreMenu && (
        <ArticleMoreSheet
          article={article}
          anchor={moreMenuAnchor}
          swipe={moreMenuSwipe}
          deletingArticle={deletingArticle}
          confirmDeleteArticle={confirmDeleteArticle}
          deleteArticleError={deleteArticleError}
          isAuthenticated={bbs.isAuthenticated}
          loading={loading}
          bookmarked={bookmarked}
          boardMode={boardMode}
          isTracked={Boolean(currentTrackedThread)}
          trackedOwnerKey={trackedOwnerKey}
          trackedUserLower={trackedUserLower}
          articleOwnerId={articleOwnerId}
          myLastFloor={myLastFloor}
          canManageCurrentArticle={canManageCurrentArticle}
          signedInUserLower={signedInUserLower}
          isBlockedAuthor={isBlockedAuthor}
          onClose={closeMoreMenu}
          onComposeReply={onComposeReply}
          onEditArticle={onEditArticle}
          onJumpToFloor={handleJumpToFloor}
          onToggleBookmark={() => handleToggleBookmark(true)}
          onShareArticle={() => void handleShareArticle()}
          onSearchInArticle={canSearchArticle ? openReaderSearch : undefined}
          canSearchThread={Boolean(threadNav.threadTarget && !requiresOver18 && !isCurrentArticleHidden)}
          isPushing={isPushing}
          onOpenThreadSheet={
            threadNav.threadTarget && !requiresOver18 && !isCurrentArticleHidden
              ? threadNav.openThreadSheet
              : undefined
          }
          onSearchInBoard={onSearchInBoard}
          onOpenLightbox={() => setLightboxIdx(0)}
          onCollapseExpandedImages={
            !settings.autoLoadImages && expandImagesOverride && totalVisibleImageCount > 0
              ? resetArticleImageExpansion
              : undefined
          }
          onToggleBoardMode={handleToggleBoardMode}
          onRefresh={() => {
            clearPostPushTimers();
            resetArticleImageExpansion();
            onRefresh();
          }}
          onCopyAid={() => void handleCopyAid()}
          onToggleBlockAuthor={handleToggleBlockAuthor}
          onReportArticle={setReportTarget}
          onStartDeleteArticle={() => {
            setConfirmDeleteArticle(true);
            setDeleteArticleError(null);
          }}
          onCancelDeleteArticle={() => {
            setConfirmDeleteArticle(false);
            setDeleteArticleError(null);
          }}
          onConfirmDeleteArticle={() => void handleConfirmDeleteArticle()}
          onNotify={notifyReader}
        />
      )}

      {/* Zero-rerender right-edge peeking capsule for left-swipe thread menu */}
      <div
        ref={threadNav.peekPillRef}
        aria-hidden="true"
        data-testid="thread-swipe-peek-pill"
        data-armed="false"
        className="minptt-thread-peek-pill pointer-events-none absolute top-1/2 right-3 z-30 inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold shadow-lg backdrop-blur-md"
      >
        <Layers className="h-3.5 w-3.5 shrink-0" />
        <span>同標題討論串</span>
      </div>

      {/* In-Reader Same-Title Thread Navigation Sheet */}
      {!requiresOver18 &&
        !isCurrentArticleHidden &&
        threadNav.activeTarget &&
        threadNav.showThreadSheet && (
        <ThreadNavSheet
          target={threadNav.activeTarget}
          snapshot={threadNav.activeSnapshot}
          currentArticleId={threadNav.activeArticleId}
          currentAuthorId={threadNav.activeAuthorId}
          loading={threadNav.threadLoading}
          loadingPage={threadNav.threadLoadingPage}
          error={threadNav.threadError}
          swipe={threadSheetSwipe}
          isRead={isRead}
          onConfirmOver18={
            onConfirmOver18
              ? () => {
                  onConfirmOver18();
                  if (settings.over18Confirmed) {
                    threadNav.refreshThread();
                  }
                }
              : undefined
          }
          onClose={threadNav.closeThreadSheet}
          onRefresh={threadNav.refreshThread}
          onLoadPage={threadNav.loadMoreThreadPage}
          onSelectArticle={threadNav.selectThreadArticle}
          onStep={threadNav.stepThread}
          onSearchInBoard={onSearchInBoard}
        />
      )}

      {/* Author Action Bottom Sheet */}
      {article && showAuthorMenu && article.authorId && (
        <AuthorActionSheet
          article={article}
          swipe={authorMenuSwipe}
          signedInUserLower={signedInUserLower}
          isBlockedAuthor={isBlockedAuthor}
          onClose={closeAuthorMenu}
          onSearchInBoard={onSearchInBoard}
          onFilterAuthorPushes={(authorId) => {
            clearReaderSearchOwnership();
            setFilterIp(null);
            setFilterUserId(authorId);
            setHighlightUserId(null);
            setHighlightCursor(0);
            handleScrollToPushes();
          }}
          onSendMailToUser={onSendMailToUser}
          onToggleBlockAuthor={handleToggleBlockAuthor}
        />
      )}

      {/* Push User Action Bottom Sheet */}
      {article && pushUserSheet && (
        <PushUserActionSheet
          article={article}
          articleKey={articleKey}
          target={pushUserSheet}
          swipe={pushUserSwipe}
          signedInUserLower={signedInUserLower}
          stats={pushUserStats}
          highlightUserId={highlightUserId}
          filterUserId={filterUserId}
          filterIp={filterIp}
          sameIpGroups={sameIpGroups}
          mergedPushes={mergedPushes}
          mergedGroup={pushUserMergedGroup}
          isBlockedAuthor={isBlockedAuthor}
          onClose={closePushUserSheet}
          onToggleHighlightUser={handleToggleHighlightUser}
          onToggleFilterUser={(userId) => {
            const next = filterUserId === userId ? null : userId;
            clearReaderSearchOwnership();
            setFilterIp(null);
            setFilterUserId(next);
            if (next) {
              setHighlightUserId(null);
              setHighlightCursor(0);
            }
          }}
          onToggleFilterIp={handleToggleFilterIp}
          onScrollToPushes={handleScrollToPushes}
          onCopyPushGroup={(items) => void handleCopyPushGroup(items)}
          onCopyPush={(target) => void handleCopyPush(target)}
          onQuoteFloor={handleQuoteFloor}
          onSearchInBoard={onSearchInBoard}
          onSendMailToUser={onSendMailToUser}
          onReportPush={setReportTarget}
          onToggleBlockAuthor={handleToggleBlockAuthor}
        />
      )}

      {/* Article Rating Details Bottom Sheet / Modal */}
      {article && showRatingDetails && (
        <ArticleRatingDetailsSheet
          board={article.board}
          aid={article.aid}
          swipe={ratingDetailsSwipe}
          loading={ratingDetailsLoading}
          error={ratingDetailsError}
          data={ratingDetailsData}
          onClose={closeRatingDetails}
          onRetry={() => void handleOpenRatingDetails()}
        />
      )}

      {/* Full-Screen Media Album Lightbox */}
      {!requiresOver18 && article && lightboxIdx !== null && article.media.length > 0 && (
        <ImageLightbox
          key={articleKey}
          media={article.media}
          initialIndex={lightboxIdx}
          onClose={() => setLightboxIdx(null)}
          onJumpToFloor={handleJumpToFloor}
        />
      )}

      {/* Report / Hide Objectionable Content Modal (App Store Guideline 1.2) */}
      <ReportContentModal
        target={isVisible ? reportTarget : null}
        canBlockAuthor={Boolean(
          reportTarget?.authorId &&
            !(signedInUserLower && reportTarget.authorId.toLowerCase() === signedInUserLower),
        )}
        authorAlreadyBlocked={Boolean(
          reportTarget?.authorId && isBlockedAuthor(reportTarget.authorId),
        )}
        onConfirm={({ alsoBlockAuthor }) => {
          if (!reportTarget) return;
          if (reportTarget.kind === 'push' && reportTarget.floor) {
            hidePush(reportTarget.board, reportTarget.articleId, reportTarget.floor);
          } else {
            hideArticle(reportTarget.board, reportTarget.articleId);
          }
          if (alsoBlockAuthor && reportTarget.authorId) {
            blockAuthorAndClearFilters(reportTarget.authorId);
          }
        }}
        onClose={() => setReportTarget(null)}
      />

      {/* Standalone toast fallback when rendered outside app-level ToastProvider */}
      <ToastHost standaloneScope={readerToastScope} />

      {/* Manual-copy fallback dialog for non-HTTPS / clipboard-restricted browsers */}
      {copyFallbackText !== null && (
        <ManualCopySheet text={copyFallbackText} onClose={() => setCopyFallbackText(null)} />
      )}
    </div>
  );
});

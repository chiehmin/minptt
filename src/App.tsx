import React, { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  Flame,
  Loader2,
  Mail,
  Settings,
} from 'lucide-react';
import type {
  ArticleDetail,
  ArticleSummary,
  BoardInfo,
  HotArticlesMode,
} from '../shared/types';
import { HOT_ARTICLES_BOARD } from '../shared/types';
import {
  articleIdToAid,
  extractTitleParts,
  isValidArticleId,
} from '../shared/aid';
import { App as CapApp } from '@capacitor/app';
import { isNativeApp, isPttWebUrl, PttNative } from './native/pttNative';
import { dispatchBackButton } from './lib/backButton';
import {
  clearCssAnimation,
  getScrollBehavior,
  prefersReducedMotion,
  replayCssAnimation,
} from './lib/motion';
import { trackHeartbeat } from './lib/analytics';
import { pttBbsSession } from './backend';
import {
  clearHotFeedSwrCache,
  fetchHotArticles,
  fetchMissingFavoriteHotBoards,
  getStaleHotArticles,
} from './api/hotFeed';
import {
  fetchArticleDetail,
  fetchBoardPage,
  fetchHotBoards,
  getStaleHotBoards,
  invalidateArticleCache,
  invalidateBoardCache,
  pollArticlePushesOnce,
  syncCachedArticleDetail,
  type PollArticlePushesResult,
} from './api/pttApi';
import { isAbortError } from './api/http';
import { getCachedBoardPage } from './lib/boardPageCache';
import { mergeBbsTailPushes } from '../shared/bbsTailPushes';
import {
  getDetailPushScoreBucket,
  hasReliableDetailPushScore,
  normalizePushScoreBucket,
} from './store/appStorePersistence';
import {
  AppStoreProvider,
  readLastVisitedBoard,
  useAppFavorites,
  useAppSettings,
  useAppStoreActions,
  writeLastVisitedBoard,
} from './store/useAppStore';
import { useBbsSessionSelector } from './hooks/useBbsSession';
import { resolveBbsAccountState } from './lib/bbsAccountState';
import { computeDailyLoginJitterMs } from './lib/bbsDailyLogin';
import {
  SWIPE_BACK_SCRIM_MAX_OPACITY,
  type SwipeBackHost,
  type SwipeBackPhase,
} from './hooks/useMobileGestures';
import { BoardsPanel, type BoardTab } from './components/Boards/BoardsPanel';
import { ArticleList, type HotFeedMeta } from './components/Articles/ArticleList';
import { getArticleThreadKey } from './components/Articles/articleListUtils';
import { extractEditableBody } from './lib/articleEditUtils';
import type { MailComposePrefill, MailSubTab } from './components/Mail/MailPanel';
import type { OpenTrackedArticleHandler } from './components/Mail/TrackedThreadsView';
import {
  extractMaxPushFloor,
  resolveTrackedOwnerKey,
  type ArticleInitialJump,
} from './lib/trackedThreads';
import {
  TRACKED_RESUME_DELAY_MS,
  trackedThreadsStore,
  useTrackedBadge,
} from './lib/trackedThreadsStore';
import type {
  ArticlePreviewMeta,
  OptimisticPushEntry,
} from './components/Reader/ArticleReader';
import type {
  EditedArticleInfo,
  PostComposerTarget,
  PublishedArticleInfo,
} from './components/Composer/PostComposerModal';
import { PwaInstallPrompt } from './components/Layout/PwaInstallPrompt';
import { DemoBanner } from './components/Layout/DemoBanner';
import { ErrorBoundary } from './components/Layout/ErrorBoundary';
import { ToastHost, ToastProvider, toastStore } from './components/UI/ToastHost';
import {
  CAN_USE_DEMO_SNAPSHOT,
  DEMO_MAIL_INITIAL_UNREAD_COUNT,
  isDemoMode,
} from './lib/demoMode';
import {
  canUseTwoPaneLayout,
  resolveShellLayout,
  useIosLayoutTraits,
} from './lib/iosLayoutTraits';
import { CAN_USE_SELF_UPDATE, DISABLED_APP_UPDATE_RESULT } from './lib/update/enabled';
import type { UseAppUpdateResult } from './lib/update/types';

const EMPTY_SAME_THREAD_SEED: readonly ArticleSummary[] = [];

const AppUpdateHost = CAN_USE_SELF_UPDATE
  ? React.lazy(() => import('./components/Update/AppUpdateHost'))
  : null;

const loadArticleReader = () =>
  import('./components/Reader/ArticleReader').then((m) => ({ default: m.ArticleReader }));
const ArticleReader = React.lazy(loadArticleReader);
const LoginModal = React.lazy(() =>
  import('./components/Terminal/LoginModal').then((m) => ({ default: m.LoginModal })),
);
const MailPanel = React.lazy(() =>
  import('./components/Mail/MailPanel').then((m) => ({ default: m.MailPanel })),
);
const SettingsPanel = React.lazy(() =>
  import('./components/Settings/SettingsPanel').then((m) => ({ default: m.SettingsPanel })),
);
const PostComposerModal = React.lazy(() =>
  import('./components/Composer/PostComposerModal').then((m) => ({
    default: m.PostComposerModal,
  })),
);

function makeBoardFeedScope(board: string, query: string, over18: boolean): string | null {
  if (board === HOT_ARTICLES_BOARD) return null;
  return `${board.trim().toLowerCase()}:${query.trim()}:${over18 ? 1 : 0}`;
}

function mergeFreshBoardHead(
  existing: readonly ArticleSummary[],
  freshHead: readonly ArticleSummary[],
  boardLower: string,
  replacedHeadKeys?: ReadonlySet<string>,
): ArticleSummary[] {
  const freshKeys = new Set(freshHead.map((a) => `${a.board.toLowerCase()}:${a.id}`));
  return [
    ...freshHead,
    ...existing.filter((a) => {
      const aBoard = a.board.toLowerCase();
      const key = `${aBoard}:${a.id}`;
      if (freshKeys.has(key)) return false;
      if (replacedHeadKeys?.has(key)) return false;
      if (
        aBoard === boardLower &&
        (a.id.startsWith('optimistic-') || a.id.startsWith('deleted-latest-'))
      ) {
        return false;
      }
      return true;
    }),
  ];
}

function LazyPanelFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-[var(--bg-app)] text-[var(--text-muted)]">
      <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-strong)]" />
    </div>
  );
}

function LazyModalFallback() {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-xl">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-strong)]" />
      </div>
    </div>
  );
}
import {
  applyRecentlyDeletedSummaries,
  applyRecentlyEditedArticle,
  applyRecentlyEditedSummaries,
  applyRecentlyPushedArticle,
  BBS_AUTO_TAIL_SYNC_COOLDOWN_MS,
  buildDeletedTombstoneTitle,
  buildOptimisticEditedLines,
  buildOptimisticPublishedDetail,
  createOptimisticArticle,
  deleteFromArticleMap,
  formatOptimisticArticleDate,
  HOT_UPDATE_SCROLL_DEFER_THRESHOLD,
  isMeaningfulArticleTitle,
  loadRecentlyDeletedMap,
  markOptimisticArticleDeleted,
  OPTIMISTIC_ARTICLE_TTL_MS,
  persistRecentlyDeletedMap,
  preserveSyncedPushesOnRefresh,
  RECENTLY_DELETED_STORAGE_KEY,
  RECENTLY_DELETED_TTL_MS,
  RECENTLY_EDITED_TTL_MS,
  RECENTLY_PUSHED_TTL_MS,
  RECENTLY_RATED_MAX_ENTRIES,
  RECENTLY_RATED_TTL_MS,
  reconcileOptimisticArticles,
  resolveAnchoredAccountUsername,
  resolvePolledPushDelta,
  shouldDeferHotFeedUpdate,
  stripOptimisticTailPushes,
  type ArticleMetaHint,
  type OptimisticPublishedArticle,
  type RecentlyDeletedEntry,
  type RecentlyEditedArticleEntry,
  type RecentlyPushedRecord,
  type RecentlyRatedRecord,
  type ResolvePolledPushDeltaResult,
  type SelectedArticleRef,
} from './app/appOptimistic';
import {
  hasExplicitHashRoute,
  parseHashRoute,
  parsePttDeepLinkUrl,
  resolveInitialLaunch,
  type InitialLaunchState,
  type MobileView,
  type NavSection,
} from './app/appRouting';
import { useFavoriteBbsSync } from './app/useFavoriteBbsSync';
import { useLiveArticlePolling } from './app/useLiveArticlePolling';
import { useGlobalKeyboardShortcuts } from './app/useGlobalKeyboardShortcuts';
import { AppSideRail } from './app/AppSideRail';

export {
  applyRecentlyDeletedSummaries,
  applyRecentlyEditedArticle,
  applyRecentlyEditedSummaries,
  applyRecentlyPushedArticle,
  buildDeletedTombstoneTitle,
  buildOptimisticEditedLines,
  buildOptimisticPublishedDetail,
  createOptimisticArticle,
  formatOptimisticArticleDate,
  hasExplicitHashRoute,
  HOT_UPDATE_SCROLL_DEFER_THRESHOLD,
  isMeaningfulArticleTitle,
  loadRecentlyDeletedMap,
  markOptimisticArticleDeleted,
  parseHashRoute,
  parsePttDeepLinkUrl,
  persistRecentlyDeletedMap,
  preserveSyncedPushesOnRefresh,
  RECENTLY_DELETED_STORAGE_KEY,
  RECENTLY_DELETED_TTL_MS,
  RECENTLY_EDITED_TTL_MS,
  RECENTLY_PUSHED_TTL_MS,
  reconcileOptimisticArticles,
  resolveAnchoredAccountUsername,
  resolveInitialLaunch,
  resolvePolledPushDelta,
  shouldDeferHotFeedUpdate,
  stripOptimisticTailPushes,
};
export type {
  InitialLaunchState,
  OptimisticPublishedArticle,
  RecentlyDeletedEntry,
  RecentlyEditedArticleEntry,
  RecentlyPushedRecord,
  ResolvePolledPushDeltaResult,
};

export const EXIT_BACK_CONFIRM_WINDOW_MS = 2000;
export const EXIT_BACK_PROMPT_MESSAGE = '再返回一次即可退出';
const DESKTOP_MASTER_PANE_WIDTH_CLASS = 'w-[clamp(18.5rem,35vw,25rem)]';
const COMPACT_TWO_PANE_MASTER_WIDTH_CLASS = 'w-[clamp(16.75rem,40.5vw,19.5rem)]';

function MinPttAppShell() {
  const initialRoute = useMemo(() => parseHashRoute(), []);
  const settings = useAppSettings();
  const { favorites, pttFavoritesOwner } = useAppFavorites();
  const {
    updateSettings,
    recordArticleVisit,
    syncPttFavorites,
    clearPttFavorites,
    setFavoriteSyncDelegate,
    findSavedArticleMeta,
  } = useAppStoreActions();
  const initialLaunch = useMemo(
    () =>
      resolveInitialLaunch({
        initialRoute,
        hasExplicitHash: hasExplicitHashRoute(),
        startupPage: settings.startupPage,
        lastVisitedBoard: readLastVisitedBoard(),
        favorites,
      }),
    // Evaluate startup destination once on initial mount so changing settings doesn't jump away.
    [],
  );
  const deferInitialHotFetchRef = useRef<boolean>(initialLaunch.skipInitialBoardFetch);
  const bbs = useBbsSessionSelector((s) => ({
    accountState: resolveBbsAccountState(s),
    isAuthenticated: s.isAuthenticated,
    username: s.username,
    savedUsername: s.savedUsername,
    effectiveUsername: s.effectiveUsername,
  }));
  const [appUpdate, setAppUpdate] = useState<UseAppUpdateResult>(DISABLED_APP_UPDATE_RESULT);
  const demoMode = isDemoMode();
  const settingsAppUpdate = useMemo(
    () => ({
      enabled: appUpdate.enabled,
      status: appUpdate.status,
      update: appUpdate.update,
      currentVersion: appUpdate.currentVersion,
      checkNow: appUpdate.checkNow,
      openDownload: appUpdate.openDownload,
    }),
    [
      appUpdate.enabled,
      appUpdate.status,
      appUpdate.update,
      appUpdate.currentVersion,
      appUpdate.checkNow,
      appUpdate.openDownload,
    ],
  );

  // Hot boards (SWR instant hydrate from last session)
  const [hotBoards, setHotBoards] = useState<BoardInfo[]>(() => getStaleHotBoards());
  const [loadingHot, setLoadingHot] = useState(false);
  const [hotError, setHotError] = useState<string | null>(null);
  const [syncingFavorites, setSyncingFavorites] = useState(false);
  const [boardTab, setBoardTab] = useState<BoardTab>(initialLaunch.boardTab);

  // Active board & articles (SWR instant hydrate when launching into Hot Articles)
  const initialStaleHot = useMemo(
    () =>
      !initialLaunch.skipInitialBoardFetch && initialLaunch.board === HOT_ARTICLES_BOARD
        ? getStaleHotArticles(settings.over18Confirmed)
        : null,
    [],
  );
  const [selectedBoard, setSelectedBoard] = useState<string>(initialLaunch.board);
  const [hotMode, setHotMode] = useState<HotArticlesMode>(() =>
    favorites.length > 0 ? 'favorites' : 'all',
  );
  const [hotMeta, setHotMeta] = useState<HotFeedMeta | null>(() =>
    initialStaleHot
      ? {
          scannedCount: initialStaleHot.scannedBoards.length,
          scannedBoards: initialStaleHot.scannedBoards,
          skippedOver18Boards: initialStaleHot.skippedOver18Boards,
          updatedAt: initialStaleHot.updatedAt,
        }
      : null,
  );
  const hotMetaRef = useRef(hotMeta);
  hotMetaRef.current = hotMeta;
  const [hotFeedResetEpoch, setHotFeedResetEpoch] = useState(0);
  const [activeQuery, setActiveQuery] = useState<string>('');
  const [articles, setArticles] = useState<ArticleSummary[]>(() => initialStaleHot?.articles ?? []);
  const [pinnedArticles, setPinnedArticles] = useState<ArticleSummary[]>([]);
  const [prevPage, setPrevPage] = useState<number | null>(null);
  const [loadingBoard, setLoadingBoard] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [requiresOver18, setRequiresOver18] = useState(false);
  const [pendingHotUpdate, setPendingHotUpdate] = useState<{
    articles: ArticleSummary[];
    meta: HotFeedMeta;
  } | null>(null);
  const pendingHotUpdateRef = useRef(pendingHotUpdate);
  pendingHotUpdateRef.current = pendingHotUpdate;

  // Active article reader
  const [selectedArticle, setSelectedArticle] = useState<SelectedArticleRef | null>(
    initialRoute.article,
  );
  const [articleDetail, setArticleDetail] = useState<ArticleDetail | null>(null);
  const [loadingArticle, setLoadingArticle] = useState(false);
  const [articleError, setArticleError] = useState<string | null>(null);
  const [articleRequiresOver18, setArticleRequiresOver18] = useState(false);
  const [liveModeActive, setLiveModeActive] = useState(false);

  // Unified responsive 4-tab navigation & overlays
  const [activeSection, setActiveSection] = useState<NavSection>(initialLaunch.activeSection);
  const [mobileView, setMobileView] = useState<MobileView>(() =>
    initialRoute.article ? 'reader' : 'list',
  );
  const [boardDrillOpen, setBoardDrillOpen] = useState<boolean>(initialLaunch.boardDrillOpen);
  const [masterPaneCollapsed, setMasterPaneCollapsed] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginModalMode, setLoginModalMode] = useState<'default' | 'add_account'>('default');
  const [mailPrefill, setMailPrefill] = useState<MailComposePrefill | null>(null);
  const [unreadMailCount, setUnreadMailCount] = useState(() =>
    CAN_USE_DEMO_SNAPSHOT && demoMode && !isNativeApp() ? DEMO_MAIL_INITIAL_UNREAD_COUNT : 0,
  );
  const [composerTarget, setComposerTarget] = useState<PostComposerTarget | null>(null);
  const bbsAccountState = resolveBbsAccountState(bbs);
  const isDemoMailPreview =
    CAN_USE_DEMO_SNAPSHOT && demoMode && !isNativeApp() && bbsAccountState === 'logged_out';
  const anchoredAccountUser = resolveAnchoredAccountUsername({
    isAuthenticated: bbs.isAuthenticated,
    accountState: bbsAccountState,
    username: bbs.username,
    savedUsername: bbs.savedUsername,
  });
  const activeAccountKey =
    bbsAccountState === 'logged_out'
      ? 'logged_out'
      : (anchoredAccountUser || '').trim().toLowerCase() || 'guest';
  const trackedOwnerKey = resolveTrackedOwnerKey(bbs);
  const trackedBadge = useTrackedBadge(trackedOwnerKey);
  const [mailInitialTab, setMailInitialTab] = useState<MailSubTab>('inbox');
  const lastMailTabRef = useRef<MailSubTab>('inbox');
  const [pendingArticleJump, setPendingArticleJump] = useState<ArticleInitialJump | null>(null);
  const articleJumpNonceRef = useRef(0);
  const trackedOwnerKeyRef = useRef(trackedOwnerKey);
  trackedOwnerKeyRef.current = trackedOwnerKey;
  const over18ConfirmedRef = useRef(settings.over18Confirmed);
  over18ConfirmedRef.current = settings.over18Confirmed;
  const autoTrackPostsRef = useRef(settings.autoTrackPosts);
  autoTrackPostsRef.current = settings.autoTrackPosts;
  const autoTrackPushesRef = useRef(settings.autoTrackPushes);
  autoTrackPushesRef.current = settings.autoTrackPushes;
  const notifyTrackedUpdatesRef = useRef(settings.notifyTrackedUpdates);
  notifyTrackedUpdatesRef.current = settings.notifyTrackedUpdates;
  const dailyAutoLoginRef = useRef(settings.dailyAutoLogin);
  dailyAutoLoginRef.current = settings.dailyAutoLogin;
  const cancelDailyAutoLoginRef = useRef<(() => void) | null>(null);
  const [listScrollTopTick, setListScrollTopTick] = useState(0);
  const [isMdViewport, setIsMdViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 768px)').matches
      : false,
  );
  const iosLayoutTraits = useIosLayoutTraits();
  const canUseTwoPane = useMemo(
    () => canUseTwoPaneLayout({ isMdViewport, iosTraits: iosLayoutTraits }),
    [isMdViewport, iosLayoutTraits],
  );
  const shellLayout = useMemo(
    () =>
      resolveShellLayout({
        isMdViewport,
        iosTraits: iosLayoutTraits,
        layoutMode: settings.layoutMode,
      }),
    [isMdViewport, iosLayoutTraits, settings.layoutMode],
  );
  const isDesktopViewport = shellLayout.isTwoPane;
  const isDesktopViewportRef = useRef(isDesktopViewport);
  isDesktopViewportRef.current = isDesktopViewport;

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mdMq = window.matchMedia('(min-width: 768px)');
    const onMdChange = (e: MediaQueryListEvent) => setIsMdViewport(e.matches);
    setIsMdViewport(mdMq.matches);
    mdMq.addEventListener('change', onMdChange);
    return () => {
      mdMq.removeEventListener('change', onMdChange);
    };
  }, []);

  // Polite idle prefetch of the lazy ArticleReader chunk after initial mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let idleId: number | null = null;
    const prefetch = () => {
      if (cancelled) return;
      void loadArticleReader().catch(() => {});
    };
    const win = window as Window & {
      requestIdleCallback?: (cb: IdleRequestCallback, opts?: IdleRequestOptions) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      idleId = win.requestIdleCallback(prefetch, { timeout: 1500 });
    } else {
      timerId = setTimeout(prefetch, 1500);
    }
    return () => {
      cancelled = true;
      if (idleId !== null && typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(idleId);
      }
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    };
  }, []);

  const lastExitBackAtRef = useRef<number | null>(null);
  const publishReloadTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const editReloadTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const deleteReloadTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const publishArticleRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const optimisticArticlesRef = useRef<OptimisticPublishedArticle[]>([]);
  const recentlyPublishedDetailsRef = useRef<Map<string, OptimisticPublishedArticle>>(new Map());
  const [initialRecentlyDeleted] = useState<Map<string, RecentlyDeletedEntry>>(() =>
    loadRecentlyDeletedMap(),
  );
  const recentlyDeletedRef = useRef<Map<string, RecentlyDeletedEntry>>(initialRecentlyDeleted);
  const recentlyEditedRef = useRef<Map<string, RecentlyEditedArticleEntry>>(new Map());
  const recentlyPushedRef = useRef<Map<string, RecentlyPushedRecord>>(new Map());
  const recentlyRatedRef = useRef<Map<string, RecentlyRatedRecord>>(new Map());
  const bbsAutoTailSyncAtRef = useRef<Map<string, number>>(new Map());
  const loadBoardRef = useRef<
    | ((
        board: string,
        opts?: {
          query?: string;
          refresh?: boolean;
          silent?: boolean;
          over18Override?: boolean;
          signal?: AbortSignal;
        },
      ) => Promise<void>)
    | null
  >(null);
  const loadArticleRef = useRef<
    | ((
        board: string,
        articleId: string,
        opts?: {
          refresh?: boolean;
          silent?: boolean;
          allowShrink?: boolean;
          fromRefetch?: boolean;
          over18Override?: boolean;
          signal?: AbortSignal;
          publishRetryAttempt?: number;
        },
      ) => Promise<boolean | void>)
    | null
  >(null);
  const skipNextBoardEffectRef = useRef(false);
  const feedScrollTopRef = useRef(0);
  const mailContainerRef = useRef<HTMLDivElement | null>(null);
  const boardsContainerRef = useRef<HTMLElement | null>(null);
  const articleListPaneRef = useRef<HTMLElement | null>(null);
  const articleReaderPaneRef = useRef<HTMLElement | null>(null);
  const boardsScrimRef = useRef<HTMLDivElement | null>(null);
  const readerScrimRef = useRef<HTMLDivElement | null>(null);
  const [boardSwipePhase, setBoardSwipePhase] = useState<SwipeBackPhase>('idle');
  const [readerSwipePhase, setReaderSwipePhase] = useState<SwipeBackPhase>('idle');
  const [navTransition, setNavTransition] = useState<'idle' | 'board-push' | 'board-pop' | 'reader-push'>('idle');
  const navTransitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const navTransitionDurationRef = useRef<number>(230);
  const clearNavTransition = useCallback(() => {
    if (navTransitionTimerRef.current !== null) {
      clearTimeout(navTransitionTimerRef.current);
      navTransitionTimerRef.current = null;
    }
    setNavTransition('idle');
  }, []);
  const startNavTransition = useCallback(
    (next: 'board-push' | 'board-pop' | 'reader-push', durationMs: number) => {
      if (navTransitionTimerRef.current !== null) {
        clearTimeout(navTransitionTimerRef.current);
        navTransitionTimerRef.current = null;
      }
      navTransitionDurationRef.current = durationMs;
      setNavTransition(next);
    },
    [],
  );
  useEffect(() => {
    if (navTransition === 'idle') return;
    const el =
      navTransition === 'reader-push'
        ? articleReaderPaneRef.current
        : articleListPaneRef.current;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (navTransitionTimerRef.current !== null) {
        clearTimeout(navTransitionTimerRef.current);
        navTransitionTimerRef.current = null;
      }
      setNavTransition('idle');
    };
    const expectedAnim =
      navTransition === 'board-pop' ? 'minptt-page-pop-out' : 'minptt-page-push-in';
    const onAnimEnd = (ev: AnimationEvent) => {
      if (ev.target !== el) return;
      if (ev.animationName && ev.animationName !== expectedAnim) return;
      finish();
    };
    el?.addEventListener('animationend', onAnimEnd);
    el?.addEventListener('animationcancel', onAnimEnd);
    const animName =
      el && typeof getComputedStyle === 'function' ? getComputedStyle(el).animationName : '';
    const fallbackMs =
      animName && animName !== 'none'
        ? navTransitionDurationRef.current + 150
        : navTransitionDurationRef.current;
    navTransitionTimerRef.current = setTimeout(finish, fallbackMs);
    return () => {
      el?.removeEventListener('animationend', onAnimEnd);
      el?.removeEventListener('animationcancel', onAnimEnd);
      if (navTransitionTimerRef.current !== null) {
        clearTimeout(navTransitionTimerRef.current);
        navTransitionTimerRef.current = null;
      }
    };
  }, [navTransition]);
  const boardSwipeBackHost = useMemo<SwipeBackHost>(
    () => ({
      getSurface: () => articleListPaneRef.current,
      getUnderlay: () => boardsContainerRef.current,
      getScrim: () => boardsScrimRef.current,
      onPhaseChange: setBoardSwipePhase,
    }),
    [],
  );
  const readerSwipeBackHost = useMemo<SwipeBackHost>(
    () => ({
      getSurface: () => articleReaderPaneRef.current,
      getUnderlay: () =>
        activeSectionRef.current === 'mail'
          ? mailContainerRef.current
          : activeSectionRef.current === 'boards' && !boardDrillOpenRef.current
            ? boardsContainerRef.current
            : articleListPaneRef.current,
      getScrim: () => readerScrimRef.current,
      onPhaseChange: setReaderSwipePhase,
    }),
    [],
  );

  const handleFeedScrollTopChange = useCallback((scrollTop: number) => {
    feedScrollTopRef.current = scrollTop;
  }, []);

  const clearPublishReloadTimers = useCallback(() => {
    for (const timer of publishReloadTimersRef.current) {
      clearTimeout(timer);
    }
    publishReloadTimersRef.current = [];
  }, []);

  const clearPublishArticleRetryTimer = useCallback(() => {
    if (publishArticleRetryTimerRef.current) {
      clearTimeout(publishArticleRetryTimerRef.current);
      publishArticleRetryTimerRef.current = null;
    }
  }, []);

  const clearEditReloadTimers = useCallback(() => {
    for (const timer of editReloadTimersRef.current) {
      clearTimeout(timer);
    }
    editReloadTimersRef.current = [];
  }, []);

  const clearDeleteReloadTimers = useCallback(() => {
    for (const timer of deleteReloadTimersRef.current) {
      clearTimeout(timer);
    }
    deleteReloadTimersRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      clearPublishReloadTimers();
      clearPublishArticleRetryTimer();
      clearEditReloadTimers();
      clearDeleteReloadTimers();
    };
  }, [
    clearPublishReloadTimers,
    clearPublishArticleRetryTimer,
    clearEditReloadTimers,
    clearDeleteReloadTimers,
  ]);

  const showGlobalToast = useCallback(
    (msg: string, kind: 'ok' | 'err' | 'info' = 'ok', durationMs?: number) => {
      toastStore.show({ kind, text: msg, durationMs });
    },
    [],
  );

  const clearExitBackArm = useCallback(() => {
    if (lastExitBackAtRef.current === null) return;
    lastExitBackAtRef.current = null;
    toastStore.dismissByText(EXIT_BACK_PROMPT_MESSAGE);
  }, []);

  const handleNotify = useCallback(
    (kind: 'ok' | 'err', msg: string) => {
      showGlobalToast(msg, kind);
    },
    [showGlobalToast],
  );

  const openLoginModal = useCallback((mode: 'default' | 'add_account' = 'default') => {
    setLoginModalMode(mode);
    setLoginOpen(true);
  }, []);

  const closeLoginModal = useCallback(() => {
    setLoginOpen(false);
    setLoginModalMode('default');
  }, []);

  const isHotFeed = selectedBoard === HOT_ARTICLES_BOARD;
  const selectedArticleKey = selectedArticle
    ? `${selectedArticle.board}:${selectedArticle.id}`
    : null;

  const hotBoardsRef = useRef<BoardInfo[]>(hotBoards);
  hotBoardsRef.current = hotBoards;
  const favoritesRef = useRef<string[]>(favorites);
  favoritesRef.current = favorites;
  const articlesRef = useRef<ArticleSummary[]>(articles);
  articlesRef.current = articles;
  const pinnedArticlesRef = useRef<ArticleSummary[]>(pinnedArticles);
  pinnedArticlesRef.current = pinnedArticles;
  const articleDetailRef = useRef<ArticleDetail | null>(articleDetail);
  articleDetailRef.current = articleDetail;
  const selectedBoardRef = useRef(selectedBoard);
  selectedBoardRef.current = selectedBoard;
  const activeSectionRef = useRef(activeSection);
  activeSectionRef.current = activeSection;
  const boardDrillOpenRef = useRef(boardDrillOpen);
  boardDrillOpenRef.current = boardDrillOpen;
  const activeQueryRef = useRef(activeQuery);
  activeQueryRef.current = activeQuery;
  const selectedArticleRef = useRef(selectedArticle);
  selectedArticleRef.current = selectedArticle;
  const mobileViewRef = useRef(mobileView);
  mobileViewRef.current = mobileView;
  const articleMetaMapRef = useRef<Map<string, ArticleMetaHint>>(new Map());
  const favoritesKey = useMemo(() => favorites.join(','), [favorites]);

  const rememberArticleMeta = useCallback(
    (board: string, id: string, hint: ArticleMetaHint) => {
      const key = `${board.toLowerCase()}:${id}`;
      const existing = articleMetaMapRef.current.get(key);
      const cleanHintTitle = isMeaningfulArticleTitle(hint.title) ? hint.title!.trim() : undefined;
      const merged: ArticleMetaHint = {
        title: cleanHintTitle || existing?.title,
        author: hint.author?.trim() || existing?.author,
        date: hint.date?.trim() || existing?.date,
      };
      if (!merged.title && !merged.author && !merged.date) return;
      if (articleMetaMapRef.current.size >= 100 && !articleMetaMapRef.current.has(key)) {
        const oldest = articleMetaMapRef.current.keys().next().value;
        if (oldest) articleMetaMapRef.current.delete(oldest);
      }
      articleMetaMapRef.current.set(key, merged);
    },
    [],
  );

  const mergeArticleMetadata = useCallback(
    (detail: ArticleDetail): ArticleDetail => {
      const boardLower = detail.board.toLowerCase();
      const key = `${boardLower}:${detail.id}`;
      const remembered = articleMetaMapRef.current.get(key);
      const currentPrev =
        articleDetailRef.current &&
        articleDetailRef.current.board.toLowerCase() === boardLower &&
        articleDetailRef.current.id === detail.id
          ? articleDetailRef.current
          : null;
      const fromList =
        articlesRef.current.find(
          (a) => a.board.toLowerCase() === boardLower && a.id === detail.id,
        ) ??
        pinnedArticlesRef.current.find(
          (a) => a.board.toLowerCase() === boardLower && a.id === detail.id,
        );
      const savedMeta = findSavedArticleMeta(boardLower, detail.id);

      const pick = (...vals: Array<string | null | undefined>): string => {
        for (const v of vals) {
          if (v && v.trim()) return v.trim();
        }
        return '';
      };

      const pickTitle = (...vals: Array<string | null | undefined>): string => {
        for (const v of vals) {
          if (isMeaningfulArticleTitle(v)) return v!.trim();
        }
        return '';
      };

      const title = pickTitle(
        detail.title,
        remembered?.title,
        fromList?.title,
        savedMeta?.title,
        currentPrev?.title,
      );
      const author = pick(
        detail.author,
        remembered?.author,
        fromList?.author,
        savedMeta?.author,
        currentPrev?.author,
      );
      const authorId = pick(
        detail.authorId,
        author ? author.split(/\s+/)[0] : '',
        currentPrev?.authorId,
      );
      const date = pick(
        detail.date,
        remembered?.date,
        fromList?.date,
        savedMeta?.date,
        currentPrev?.date,
      );

      const catMatch = title.match(/^(?:(?:Re|Fw|R):\s*)?\[([^\]]+)\]\s*(.*)$/i);
      const category =
        detail.category ?? fromList?.category ?? (catMatch ? catMatch[1].trim() : null);
      const cleanTitle = pick(
        detail.cleanTitle,
        fromList?.cleanTitle,
        catMatch ? catMatch[2].trim() : title,
        title,
      );

      if (title || author || date) {
        rememberArticleMeta(detail.board, detail.id, { title, author, date });
      }

      return {
        ...detail,
        title,
        cleanTitle,
        category,
        author,
        authorId,
        date,
      };
    },
    [rememberArticleMeta],
  );

  // Sync URL hash (keep hash clean while launching straight into Boards without forcing #/_hot)
  useEffect(() => {
    if (selectedBoard !== HOT_ARTICLES_BOARD) {
      writeLastVisitedBoard(selectedBoard);
    }
    if (
      deferInitialHotFetchRef.current &&
      selectedBoard === HOT_ARTICLES_BOARD &&
      activeSection === 'boards' &&
      !boardDrillOpen &&
      !selectedArticle
    ) {
      if (window.location.hash) {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
      }
      return;
    }
    let nextHash: string;
    if (selectedBoard === HOT_ARTICLES_BOARD) {
      nextHash = selectedArticle
        ? `#/_hot/${encodeURIComponent(selectedArticle.board)}/${encodeURIComponent(selectedArticle.id)}`
        : '#/_hot';
    } else {
      nextHash = selectedArticle
        ? `#/${encodeURIComponent(selectedArticle.board)}/${encodeURIComponent(selectedArticle.id)}`
        : `#/${encodeURIComponent(selectedBoard)}`;
    }
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, '', nextHash);
    }
  }, [selectedBoard, selectedArticle, activeSection, boardDrillOpen]);

  const hotBoardsReqSeqRef = useRef(0);
  const hotBoardsAbortRef = useRef<AbortController | null>(null);
  const boardReqSeqRef = useRef(0);
  const boardFeedEpochRef = useRef(0);
  const boardFeedScopeRef = useRef<string | null>(null);
  const loadedOlderPagesEpochRef = useRef<number | null>(null);
  const boardAbortRef = useRef<AbortController | null>(null);
  const activeNonSilentBoardSeqRef = useRef<number | null>(null);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const loadingMoreRef = useRef(false);
  const articleReqSeqRef = useRef(0);
  const activeNonSilentArticleSeqRef = useRef<number | null>(null);
  const articleAbortRef = useRef<AbortController | null>(null);
  const titleRecoveryAbortRef = useRef<AbortController | null>(null);
  const articleBgPollAbortRef = useRef<AbortController | null>(null);
  const pendingOver18BoardRefreshRef = useRef(false);
  const pendingOver18ArticleRefreshRef = useRef(false);
  const pendingTrackedArticleRefreshRef = useRef(false);

  useEffect(() => {
    return () => {
      hotBoardsAbortRef.current?.abort();
      boardAbortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
      articleAbortRef.current?.abort();
      titleRecoveryAbortRef.current?.abort();
      articleBgPollAbortRef.current?.abort();
    };
  }, []);

  const loadHot = useCallback(async (refresh = false, signal?: AbortSignal) => {
    if (signal?.aborted) {
      return;
    }
    const seq = ++hotBoardsReqSeqRef.current;
    hotBoardsAbortRef.current?.abort();
    const controller = new AbortController();
    hotBoardsAbortRef.current = controller;
    const onExternalAbort = () => controller.abort();
    if (signal) {
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    setLoadingHot(true);
    setHotError(null);
    try {
      const list = await fetchHotBoards(refresh, controller.signal);
      if (seq !== hotBoardsReqSeqRef.current || controller.signal.aborted) return;
      setHotBoards(list);
    } catch (err) {
      if (seq !== hotBoardsReqSeqRef.current || controller.signal.aborted || isAbortError(err)) {
        return;
      }
      setHotError(err instanceof Error ? err.message : '無法載入熱門看板');
    } finally {
      signal?.removeEventListener('abort', onExternalAbort);
      if (hotBoardsAbortRef.current === controller) {
        hotBoardsAbortRef.current = null;
      }
      if (seq === hotBoardsReqSeqRef.current) {
        setLoadingHot(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadHot(false, controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadHot]);

  const getFreshRecentlyEdited = useCallback(
    (board: string, articleId: string): RecentlyEditedArticleEntry | undefined => {
      const key = `${board.toLowerCase()}:${articleId}`;
      const entry = recentlyEditedRef.current.get(key);
      if (!entry) return undefined;
      if (Date.now() - entry.editedAt > RECENTLY_EDITED_TTL_MS) {
        recentlyEditedRef.current.delete(key);
        return undefined;
      }
      return entry;
    },
    [],
  );

  const applyRecentArticleOverrides = useCallback(
    (items: ArticleSummary[], isHotFeedList: boolean): ArticleSummary[] => {
      const map = recentlyDeletedRef.current;
      if (map.size > 0) {
        const now = Date.now();
        let pruned = false;
        for (const [k, entry] of map.entries()) {
          if (now - entry.deletedAt > RECENTLY_DELETED_TTL_MS) {
            map.delete(k);
            pruned = true;
          }
        }
        if (pruned) {
          persistRecentlyDeletedMap(map, now);
        }
      }
      const edited = applyRecentlyEditedSummaries(items, recentlyEditedRef.current);
      return applyRecentlyDeletedSummaries(edited, map, { isHotFeed: isHotFeedList });
    },
    [],
  );

  const clearArticleSelection = useCallback(() => {
    clearPublishArticleRetryTimer();
    articleAbortRef.current?.abort();
    articleAbortRef.current = null;
    titleRecoveryAbortRef.current?.abort();
    titleRecoveryAbortRef.current = null;
    articleBgPollAbortRef.current?.abort();
    articleBgPollAbortRef.current = null;
    articleReqSeqRef.current++;
    activeNonSilentArticleSeqRef.current = null;
    setLiveModeActive(false);
    setSelectedArticle(null);
    setArticleDetail(null);
    setArticleError(null);
    setArticleRequiresOver18(false);
    setLoadingArticle(false);
    setMasterPaneCollapsed(false);
  }, [clearPublishArticleRetryTimer]);

  const resetBoardFeedState = useCallback(
    (nextBoard: string, nextQuery = '') => {
      boardAbortRef.current?.abort();
      boardAbortRef.current = null;
      activeNonSilentBoardSeqRef.current = null;
      boardReqSeqRef.current += 1;
      loadMoreAbortRef.current?.abort();
      loadMoreAbortRef.current = null;
      loadingMoreRef.current = false;
      boardFeedEpochRef.current += 1;
      boardFeedScopeRef.current = makeBoardFeedScope(
        nextBoard,
        nextQuery,
        settings.over18Confirmed,
      );
      loadedOlderPagesEpochRef.current = null;
      setLoadingMore(false);
      setLoadMoreError(null);
      setPendingHotUpdate(null);
      feedScrollTopRef.current = 0;
      if (nextBoard === HOT_ARTICLES_BOARD) {
        const staleHot = getStaleHotArticles(settings.over18Confirmed);
        setArticles(staleHot ? applyRecentArticleOverrides(staleHot.articles, true) : []);
        setPinnedArticles([]);
        setPrevPage(null);
        setHotMeta(
          staleHot
            ? {
                scannedCount: staleHot.scannedBoards.length,
                scannedBoards: staleHot.scannedBoards,
                skippedOver18Boards: staleHot.skippedOver18Boards,
                updatedAt: staleHot.updatedAt,
              }
            : null,
        );
      } else {
        const cachedPage = nextQuery.trim()
          ? null
          : getCachedBoardPage(nextBoard, settings.over18Confirmed);
        if (cachedPage && !cachedPage.response.requiresOver18) {
          const nextArticles = applyRecentArticleOverrides(cachedPage.response.articles, false);
          const { mergedArticles } = reconcileOptimisticArticles(
            nextArticles,
            optimisticArticlesRef.current,
            nextBoard,
          );
          setArticles(mergedArticles);
          setPinnedArticles(
            applyRecentArticleOverrides(cachedPage.response.pinnedArticles, false),
          );
          setPrevPage(cachedPage.response.prevPage);
          setLoadingBoard(false);
        } else {
          setArticles([]);
          setPinnedArticles([]);
          setPrevPage(null);
          setLoadingBoard(true);
        }
        setHotMeta(null);
      }
      setRequiresOver18(false);
      setBoardError(null);
    },
    [settings.over18Confirmed, applyRecentArticleOverrides],
  );

  // React to browser Back/Forward or manual hash edits
  useEffect(() => {
    const onHashChange = () => {
      const next = parseHashRoute();
      const explicit = hasExplicitHashRoute();
      const boardChanged = next.board.toLowerCase() !== selectedBoardRef.current.toLowerCase();
      if (boardChanged) {
        deferInitialHotFetchRef.current = false;
        resetBoardFeedState(next.board);
        setSelectedBoard(next.board);
        setActiveQuery('');
        if (next.board === HOT_ARTICLES_BOARD) {
          setActiveSection('hot');
          setBoardDrillOpen(false);
        } else {
          setActiveSection('boards');
          setBoardDrillOpen(true);
        }
      } else if (explicit && next.board === HOT_ARTICLES_BOARD && deferInitialHotFetchRef.current) {
        deferInitialHotFetchRef.current = false;
        resetBoardFeedState(HOT_ARTICLES_BOARD);
        setActiveSection('hot');
        setBoardDrillOpen(false);
        void loadBoardRef.current?.(HOT_ARTICLES_BOARD, { query: '', refresh: false });
      }
      const curArt = selectedArticleRef.current;
      const artChanged =
        (curArt?.board.toLowerCase() ?? null) !== (next.article?.board.toLowerCase() ?? null) ||
        (curArt?.id ?? null) !== (next.article?.id ?? null);
      if (artChanged) {
        if (next.article) {
          if (
            !boardChanged &&
            (activeSectionRef.current === 'mail' || activeSectionRef.current === 'settings')
          ) {
            if (next.board === HOT_ARTICLES_BOARD) {
              setActiveSection('hot');
              setBoardDrillOpen(false);
            } else {
              setActiveSection('boards');
              setBoardDrillOpen(true);
            }
          }
          const target = next.article;
          clearPublishArticleRetryTimer();
          setLiveModeActive(false);
          setPendingArticleJump(null);
          setArticleDetail((prev) =>
            prev &&
            prev.board.toLowerCase() === target.board.toLowerCase() &&
            prev.id === target.id
              ? prev
              : null,
          );
          setArticleError(null);
          setArticleRequiresOver18(false);
          setSelectedArticle(target);
          setMobileView('reader');
        } else {
          clearArticleSelection();
          if (mobileViewRef.current === 'reader') {
            setMobileView('list');
          }
        }
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [resetBoardFeedState, clearArticleSelection, clearPublishArticleRetryTimer]);

  const loadBoard = useCallback(
    async (
      board: string,
      opts: {
        query?: string;
        refresh?: boolean;
        silent?: boolean;
        over18Override?: boolean;
        signal?: AbortSignal;
      } = {},
    ) => {
      if (opts.signal?.aborted) {
        return;
      }
      if (
        opts.silent &&
        activeNonSilentBoardSeqRef.current !== null &&
        boardAbortRef.current !== null &&
        !boardAbortRef.current.signal.aborted
      ) {
        return;
      }
      const query = opts.query ?? '';
      const over18 = opts.over18Override ?? settings.over18Confirmed;
      const cachedBoardPage =
        board !== HOT_ARTICLES_BOARD && !query && !opts.refresh
          ? getCachedBoardPage(board, over18)
          : null;
      const hasSwrCachedBoard = Boolean(
        cachedBoardPage && !cachedBoardPage.response.requiresOver18,
      );
      const feedScope = makeBoardFeedScope(board, query, over18);
      // React runs child useEffects before parent useEffects: when resetBoardFeedState hydrates
      // a cached board synchronously, ArticleList's reversed auto-fill can kick off loadMoreArticles
      // for the same scope right before this effect runs. Preserve that in-flight loadMore instead
      // of aborting it and collapsing setLoadingMore(true -> false) inside the same flush.
      const preserveActiveSwrLoadMore =
        hasSwrCachedBoard &&
        !opts.silent &&
        feedScope !== null &&
        boardFeedScopeRef.current === feedScope;
      const seq = ++boardReqSeqRef.current;
      boardAbortRef.current?.abort();
      let abortedLoadMore = false;
      if (!preserveActiveSwrLoadMore) {
        abortedLoadMore = loadingMoreRef.current;
        loadMoreAbortRef.current?.abort();
        loadMoreAbortRef.current = null;
        loadingMoreRef.current = false;
        boardFeedEpochRef.current += 1;
        boardFeedScopeRef.current = feedScope;
        loadedOlderPagesEpochRef.current = null;
      }
      const feedEpoch = boardFeedEpochRef.current;
      const controller = new AbortController();
      boardAbortRef.current = controller;
      const onExternalAbort = () => controller.abort();
      if (opts.signal) {
        opts.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
      if (!opts.silent) {
        activeNonSilentBoardSeqRef.current = seq;
        setLoadingBoard(!hasSwrCachedBoard);
        if (!preserveActiveSwrLoadMore) {
          setLoadingMore(false);
          setLoadMoreError(null);
        }
        setBoardError(null);
        setRequiresOver18(false);
      } else if (abortedLoadMore) {
        setLoadingMore(false);
      }
      try {
        if (board === HOT_ARTICLES_BOARD) {
          const hadExistingHot =
            articlesRef.current.length > 0 && selectedBoardRef.current === HOT_ARTICLES_BOARD;
          const res = await fetchHotArticles({
            hotBoards: hotBoardsRef.current,
            favorites: favoritesRef.current,
            over18,
            refresh: Boolean(opts.refresh),
            signal: controller.signal,
            onProgress: (partial) => {
              if (
                seq !== boardReqSeqRef.current ||
                controller.signal.aborted ||
                selectedBoardRef.current !== HOT_ARTICLES_BOARD
              ) {
                return;
              }
              // Only progressively populate rows & metadata on a true empty cold start so existing
              // Hot Articles never reshuffle or drift out of sync with deferred pendingHotUpdate.
              if (!hadExistingHot) {
                setArticles(applyRecentArticleOverrides(partial.articles, true));
                setPinnedArticles([]);
                setPrevPage(null);
                setHotMeta({
                  scannedCount: partial.scannedBoards.length,
                  scannedBoards: partial.scannedBoards,
                  skippedOver18Boards: partial.skippedOver18Boards,
                  updatedAt: partial.updatedAt,
                });
              }
            },
          });
          if (seq !== boardReqSeqRef.current || controller.signal.aborted) return;
          const nextArticles = applyRecentArticleOverrides(res.articles, true);
          const nextMeta: HotFeedMeta = {
            scannedCount: res.scannedBoards.length,
            scannedBoards: res.scannedBoards,
            skippedOver18Boards: res.skippedOver18Boards,
            updatedAt: res.updatedAt,
          };
          if (
            !opts.refresh &&
            shouldDeferHotFeedUpdate(
              hadExistingHot,
              feedScrollTopRef.current,
              articlesRef.current,
              nextArticles,
            )
          ) {
            setPendingHotUpdate({ articles: nextArticles, meta: nextMeta });
          } else {
            setPendingHotUpdate(null);
            setArticles(nextArticles);
            setPinnedArticles([]);
            setPrevPage(null);
            setHotMeta(nextMeta);
          }
          return;
        }

        setPendingHotUpdate(null);
        setHotMeta(null);
        if (hasSwrCachedBoard && cachedBoardPage) {
          const cachedArticles = applyRecentArticleOverrides(
            cachedBoardPage.response.articles,
            false,
          );
          const cachedPinned = applyRecentArticleOverrides(
            cachedBoardPage.response.pinnedArticles,
            false,
          );
          const { mergedArticles, remainingOptimistic } = reconcileOptimisticArticles(
            cachedArticles,
            optimisticArticlesRef.current,
            board,
          );
          optimisticArticlesRef.current = remainingOptimistic;
          const hasLoadedOlder = loadedOlderPagesEpochRef.current === feedEpoch;
          if (hasLoadedOlder) {
            setArticles((prev) => mergeFreshBoardHead(prev, mergedArticles, board.toLowerCase()));
          } else {
            setArticles(mergedArticles);
            if (!loadingMoreRef.current) {
              setPrevPage(cachedBoardPage.response.prevPage);
            }
          }
          setPinnedArticles(cachedPinned);
          if (!loadingMoreRef.current) {
            setLoadMoreError(null);
          }
          if (cachedBoardPage.isFresh) {
            return;
          }
        }
        const res = await fetchBoardPage({
          board,
          query: query || null,
          over18,
          refresh: Boolean(opts.refresh || (hasSwrCachedBoard && !cachedBoardPage?.isFresh)),
          signal: controller.signal,
        });
        if (seq !== boardReqSeqRef.current || controller.signal.aborted) return;
        if (
          opts.silent &&
          (selectedBoardRef.current.toLowerCase() !== board.toLowerCase() ||
            activeQueryRef.current !== query)
        ) {
          return;
        }
        if (activeQueryRef.current !== query) return;
        if (res.requiresOver18) {
          loadMoreAbortRef.current?.abort();
          loadMoreAbortRef.current = null;
          loadingMoreRef.current = false;
          boardFeedEpochRef.current += 1;
          boardFeedScopeRef.current = null;
          loadedOlderPagesEpochRef.current = null;
          setLoadingMore(false);
          setRequiresOver18(true);
          setArticles([]);
          setPinnedArticles([]);
          setPrevPage(null);
          return;
        }
        const nextArticles = applyRecentArticleOverrides(res.articles, false);
        const nextPinned = applyRecentArticleOverrides(res.pinnedArticles, false);
        if (!query) {
          const { mergedArticles, remainingOptimistic } = reconcileOptimisticArticles(
            nextArticles,
            optimisticArticlesRef.current,
            board,
          );
          optimisticArticlesRef.current = remainingOptimistic;
          const hasLoadedOlder =
            hasSwrCachedBoard && !opts.refresh && loadedOlderPagesEpochRef.current === feedEpoch;
          const cachedPrevPage = cachedBoardPage?.response.prevPage ?? null;
          const didRollOverPage =
            hasSwrCachedBoard && !opts.refresh && res.prevPage !== cachedPrevPage;
          if (didRollOverPage && (hasLoadedOlder || loadingMoreRef.current)) {
            // Latest index page rolled over (e.g. index100 -> index101) while older pages were
            // loaded or in flight from the stale prevPage; reset to the fresh head so no page is dropped.
            loadMoreAbortRef.current?.abort();
            loadMoreAbortRef.current = null;
            loadingMoreRef.current = false;
            boardFeedEpochRef.current += 1;
            loadedOlderPagesEpochRef.current = null;
            setLoadingMore(false);
            setArticles(mergedArticles);
            setPrevPage(res.prevPage);
          } else {
            if (hasLoadedOlder) {
              const replacedHeadKeys = new Set(
                (cachedBoardPage?.response.articles ?? []).map(
                  (a) => `${a.board.toLowerCase()}:${a.id}`,
                ),
              );
              setArticles((prev) =>
                mergeFreshBoardHead(prev, mergedArticles, board.toLowerCase(), replacedHeadKeys),
              );
            } else {
              setArticles(mergedArticles);
            }
            if (!hasLoadedOlder && !(hasSwrCachedBoard && !opts.refresh && loadingMoreRef.current)) {
              setPrevPage(res.prevPage);
            }
          }
        } else {
          setArticles(nextArticles);
          setPrevPage(res.prevPage);
        }
        setPinnedArticles(nextPinned);
        if (!loadingMoreRef.current) {
          setLoadMoreError(null);
        }
      } catch (err) {
        if (seq !== boardReqSeqRef.current || controller.signal.aborted || isAbortError(err)) {
          return;
        }
        if (!opts.silent && (!hasSwrCachedBoard || opts.refresh)) {
          setBoardError(err instanceof Error ? err.message : '無法載入文章列表');
        }
      } finally {
        opts.signal?.removeEventListener('abort', onExternalAbort);
        if (boardAbortRef.current === controller) {
          boardAbortRef.current = null;
        }
        if (seq === boardReqSeqRef.current) {
          if (
            activeNonSilentBoardSeqRef.current !== null &&
            activeNonSilentBoardSeqRef.current <= seq
          ) {
            activeNonSilentBoardSeqRef.current = null;
          }
          setLoadingBoard(false);
          if (!loadingMoreRef.current) {
            setLoadingMore(false);
          }
        }
      }
    },
    [settings.over18Confirmed, applyRecentArticleOverrides],
  );
  loadBoardRef.current = loadBoard;

  useEffect(() => {
    if (skipNextBoardEffectRef.current) {
      skipNextBoardEffectRef.current = false;
      return;
    }
    if (deferInitialHotFetchRef.current && selectedBoard === HOT_ARTICLES_BOARD && !activeQuery) {
      return;
    }
    deferInitialHotFetchRef.current = false;
    const refresh = pendingOver18BoardRefreshRef.current;
    pendingOver18BoardRefreshRef.current = false;
    const controller = new AbortController();
    void loadBoard(selectedBoard, {
      query: activeQuery,
      refresh,
      signal: controller.signal,
    });
    return () => {
      controller.abort();
    };
  }, [selectedBoard, activeQuery, loadBoard, hotFeedResetEpoch]);

  // Fall back to 全站 cleanly if the user's favorites list becomes empty
  useEffect(() => {
    if (favorites.length === 0 && hotMode === 'favorites') {
      setHotMode('all');
    }
  }, [favorites.length, hotMode]);

  // Silently scan newly-synced active favorite boards not yet covered in the unified hot pool
  const prevFavKeyRef = useRef(favoritesKey);
  const pendingFavCoverageCheckRef = useRef(false);
  const favSupplementSeqRef = useRef(0);
  useEffect(() => {
    if (prevFavKeyRef.current !== favoritesKey) {
      prevFavKeyRef.current = favoritesKey;
      pendingFavCoverageCheckRef.current = true;
    }
    if (
      !pendingFavCoverageCheckRef.current ||
      selectedBoard !== HOT_ARTICLES_BOARD ||
      deferInitialHotFetchRef.current ||
      loadingBoard ||
      boardAbortRef.current !== null
    ) {
      return;
    }
    pendingFavCoverageCheckRef.current = false;

    const controller = new AbortController();
    let settled = false;
    const baseReqSeq = boardReqSeqRef.current;
    const suppSeq = ++favSupplementSeqRef.current;
    const baseArticles = pendingHotUpdateRef.current?.articles ?? articlesRef.current;
    const baseMeta = pendingHotUpdateRef.current?.meta ?? hotMetaRef.current;

    void fetchMissingFavoriteHotBoards({
      existingArticles: baseArticles,
      scannedBoards: baseMeta?.scannedBoards ?? [],
      skippedOver18Boards: baseMeta?.skippedOver18Boards ?? [],
      hotBoards: hotBoardsRef.current,
      favorites: favoritesRef.current,
      over18: settings.over18Confirmed,
      signal: controller.signal,
    })
      .then((merged) => {
        settled = true;
        if (
          !merged ||
          controller.signal.aborted ||
          suppSeq !== favSupplementSeqRef.current ||
          baseReqSeq !== boardReqSeqRef.current ||
          selectedBoardRef.current !== HOT_ARTICLES_BOARD
        ) {
          return;
        }
        const nextArticles = applyRecentArticleOverrides(merged.articles, true);
        const nextMeta: HotFeedMeta = {
          scannedCount: merged.scannedBoards.length,
          scannedBoards: merged.scannedBoards,
          skippedOver18Boards: merged.skippedOver18Boards,
          updatedAt: merged.updatedAt,
        };
        const hadExistingHot = articlesRef.current.length > 0;
        if (
          shouldDeferHotFeedUpdate(
            hadExistingHot,
            feedScrollTopRef.current,
            articlesRef.current,
            nextArticles,
          )
        ) {
          setPendingHotUpdate({ articles: nextArticles, meta: nextMeta });
        } else {
          setPendingHotUpdate(null);
          setArticles(nextArticles);
          setHotMeta(nextMeta);
        }
      })
      .catch(() => {
        settled = true;
        // Non-fatal: keep existing unified pool intact on background supplemental sync failure
      });

    return () => {
      controller.abort();
      if (!settled) {
        pendingFavCoverageCheckRef.current = true;
      }
    };
  }, [
    favoritesKey,
    selectedBoard,
    loadingBoard,
    settings.over18Confirmed,
    applyRecentArticleOverrides,
  ]);

  const loadMoreArticles = useCallback(async () => {
    if (selectedBoard === HOT_ARTICLES_BOARD || !prevPage || loadingMoreRef.current) return;
    const epoch = boardFeedEpochRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setLoadMoreError(null);
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    try {
      const res = await fetchBoardPage({
        board: selectedBoard,
        page: prevPage,
        query: activeQuery || null,
        over18: settings.over18Confirmed,
        signal: controller.signal,
      });
      if (epoch !== boardFeedEpochRef.current || controller.signal.aborted) return;
      loadedOlderPagesEpochRef.current = epoch;
      setArticles((prev) => {
        const seen = new Set(prev.map((a) => `${a.board.toLowerCase()}:${a.id}`));
        const next = applyRecentArticleOverrides(
          res.articles,
          selectedBoardRef.current === HOT_ARTICLES_BOARD,
        ).filter((a) => !seen.has(`${a.board.toLowerCase()}:${a.id}`));
        return [...prev, ...next];
      });
      setPrevPage(res.prevPage);
    } catch (err) {
      if (isAbortError(err)) return;
      if (epoch === boardFeedEpochRef.current) {
        setLoadMoreError(
          err instanceof Error && err.message.trim()
            ? err.message.trim()
            : '載入更舊文章失敗，請重試',
        );
      }
    } finally {
      if (loadMoreAbortRef.current === controller) {
        loadMoreAbortRef.current = null;
        loadingMoreRef.current = false;
      }
      if (epoch === boardFeedEpochRef.current && !loadingMoreRef.current) {
        setLoadingMore(false);
      }
    }
  }, [prevPage, selectedBoard, activeQuery, settings.over18Confirmed, applyRecentArticleOverrides]);

  const getFreshRecentlyPushed = useCallback(
    (board: string, articleId: string): RecentlyPushedRecord | undefined => {
      const key = `${board.toLowerCase()}:${articleId}`;
      const record = recentlyPushedRef.current.get(key);
      if (!record) return undefined;
      if (Date.now() - record.updatedAt > RECENTLY_PUSHED_TTL_MS) {
        recentlyPushedRef.current.delete(key);
        return undefined;
      }
      return record;
    },
    [],
  );

  const commitRemainingRecentlyPushed = useCallback(
    (
      board: string,
      articleId: string,
      record: RecentlyPushedRecord | undefined,
      remainingEntries: OptimisticPushEntry[],
    ) => {
      if (!record) return;
      const key = `${board.toLowerCase()}:${articleId}`;
      const current = recentlyPushedRef.current.get(key);
      if (!current || current !== record) return;
      if (remainingEntries.length === 0) {
        recentlyPushedRef.current.delete(key);
      } else if (remainingEntries.length !== record.entries.length) {
        recentlyPushedRef.current.set(key, {
          entries: remainingEntries,
          updatedAt: record.updatedAt,
        });
      }
    },
    [],
  );

  const handleArticlePushCommitted = useCallback(
    (board: string, articleId: string, entries: OptimisticPushEntry[]) => {
      if (entries.length === 0) return;
      invalidateArticleCache?.(board, articleId);
      const boardLower = board.toLowerCase();
      const key = `${boardLower}:${articleId}`;
      const now = Date.now();
      const existing = getFreshRecentlyPushed(board, articleId);
      const curSnap = articleDetailRef.current;
      const curMatches = Boolean(
        curSnap && curSnap.board.toLowerCase() === boardLower && curSnap.id === articleId,
      );
      const cleanSnap =
        curMatches && curSnap ? stripOptimisticTailPushes(curSnap, existing, now) : null;
      const maxBaseCount = cleanSnap ? cleanSnap.pushes.length : null;
      const normalizedEntries =
        maxBaseCount !== null
          ? entries.map((e) => ({ ...e, baseCount: Math.min(e.baseCount, maxBaseCount) }))
          : entries;
      const nextRecord: RecentlyPushedRecord = {
        entries: existing ? [...existing.entries, ...normalizedEntries] : [...normalizedEntries],
        updatedAt: now,
      };
      for (const [k, rec] of recentlyPushedRef.current) {
        if (now - rec.updatedAt > RECENTLY_PUSHED_TTL_MS) {
          recentlyPushedRef.current.delete(k);
        }
      }
      recentlyPushedRef.current.delete(key);
      recentlyPushedRef.current.set(key, nextRecord);
      while (recentlyPushedRef.current.size > 100) {
        const oldest = recentlyPushedRef.current.keys().next().value;
        if (oldest === undefined) break;
        recentlyPushedRef.current.delete(oldest);
      }

      const reconciledSnap = cleanSnap
        ? applyRecentlyPushedArticle(cleanSnap, nextRecord, now)
        : null;
      if (reconciledSnap) {
        commitRemainingRecentlyPushed(board, articleId, nextRecord, reconciledSnap.remainingEntries);
      }

      setArticleDetail((cur) => {
        if (!cur || cur.board.toLowerCase() !== boardLower || cur.id !== articleId) {
          return cur;
        }
        if (cur === curSnap && reconciledSnap) {
          return reconciledSnap.applied ? reconciledSnap.detail : cur;
        }
        const cleanCur = stripOptimisticTailPushes(cur, existing, now);
        const reconciled = applyRecentlyPushedArticle(cleanCur, nextRecord, now);
        return reconciled.applied ? reconciled.detail : cur;
      });

      if (!demoMode && autoTrackPushesRef.current && isValidArticleId(articleId)) {
        const meta =
          (curMatches && curSnap
            ? {
                title: curSnap.title,
                author: curSnap.authorId || curSnap.author,
                date: curSnap.date,
              }
            : null) ??
          articleMetaMapRef.current.get(key) ??
          articlesRef.current.find(
            (a) => a.board.toLowerCase() === boardLower && a.id === articleId,
          );
        const prevFloor = curMatches && curSnap ? extractMaxPushFloor(curSnap.pushes) : null;
        const nextFloor = reconciledSnap
          ? extractMaxPushFloor(reconciledSnap.detail.pushes)
          : null;
        const rawBase =
          normalizedEntries.length > 0
            ? normalizedEntries[0].baseCount
            : (maxBaseCount ?? 0);
        const priorPendingAtBase =
          !curMatches && existing
            ? existing.entries.filter((e) => e.baseCount === rawBase).length
            : 0;
        const committedBase =
          prevFloor !== null && nextFloor !== null && nextFloor > prevFloor
            ? Math.max(0, nextFloor - normalizedEntries.length)
            : rawBase + priorPendingAtBase;
        const committedFloors = normalizedEntries.map((_, idx) => committedBase + idx + 1);
        const currentMaxFloor = Math.max(
          nextFloor ?? 0,
          maxBaseCount ?? 0,
          committedBase + normalizedEntries.length,
        );
        trackedThreadsStore.recordOwnPush(
          trackedOwnerKeyRef.current,
          {
            board,
            articleId,
            title: meta?.title || '(無標題)',
            author: meta?.author || '',
            date: meta?.date || '',
            committedFloors,
            currentMaxFloor,
          },
          now,
        );
      }
    },
    [commitRemainingRecentlyPushed, getFreshRecentlyPushed],
  );

  const handleArticleRatingChanged = useCallback(
    (board: string, articleId: string, myVote: 1 | -1 | 0, ownerUserLower?: string) => {
      const snap = pttBbsSession.getSnapshot();
      const userLower = (
        ownerUserLower ??
        (snap.effectiveUsername || snap.username || '')
      )
        .trim()
        .toLowerCase();
      if (!userLower) return;
      const key = `${userLower}:${board.toLowerCase()}:${articleId}`;
      const map = recentlyRatedRef.current;
      const now = Date.now();
      map.delete(key);
      map.set(key, { myVote, updatedAt: now });
      for (const [k, entry] of map.entries()) {
        if (now - entry.updatedAt > RECENTLY_RATED_TTL_MS || map.size > RECENTLY_RATED_MAX_ENTRIES) {
          map.delete(k);
        } else {
          break;
        }
      }
    },
    [],
  );

  const applyPolledPushDelta = useCallback(
    (
      board: string,
      articleId: string,
      result: PollArticlePushesResult,
      fallbackBaseDetail?: ArticleDetail,
    ): { needsRefetch: boolean } => {
      if (result.status !== 'updated' || !result.pushes || result.pushes.length === 0) {
        return { needsRefetch: false };
      }
      const boardLower = board.toLowerCase();
      const curSnap =
        articleDetailRef.current &&
        articleDetailRef.current.board.toLowerCase() === boardLower &&
        articleDetailRef.current.id === articleId
          ? articleDetailRef.current
          : fallbackBaseDetail &&
              fallbackBaseDetail.board.toLowerCase() === boardLower &&
              fallbackBaseDetail.id === articleId
            ? fallbackBaseDetail
            : null;
      if (!curSnap) {
        return { needsRefetch: false };
      }
      const freshPushed = getFreshRecentlyPushed(board, articleId);
      const baseSnap = stripOptimisticTailPushes(curSnap, freshPushed);
      const resolvedSnap = resolvePolledPushDelta(baseSnap, result);
      if (resolvedSnap.needsRefetch) {
        return { needsRefetch: true };
      }
      if (resolvedSnap.detail !== baseSnap) {
        syncCachedArticleDetail?.(resolvedSnap.detail, settings.over18Confirmed, {
          fromBbsTail: false,
        });
      }
      const reconciledSnap = applyRecentlyPushedArticle(resolvedSnap.detail, freshPushed);
      commitRemainingRecentlyPushed(board, articleId, freshPushed, reconciledSnap.remainingEntries);

      setArticleDetail((cur) => {
        if (!cur || cur.board.toLowerCase() !== boardLower || cur.id !== articleId) {
          return cur;
        }
        if (cur === curSnap) {
          return reconciledSnap.detail;
        }
        const baseCur = stripOptimisticTailPushes(cur, freshPushed);
        const resolved = resolvePolledPushDelta(baseCur, result);
        if (resolved.needsRefetch) {
          return cur;
        }
        return applyRecentlyPushedArticle(resolved.detail, freshPushed).detail;
      });
      return { needsRefetch: false };
    },
    [commitRemainingRecentlyPushed, getFreshRecentlyPushed, settings.over18Confirmed],
  );

  const handleBbsTailSync = useCallback(
    async (
      board: string,
      articleId: string,
      fallbackDetail?: ArticleDetail,
    ): Promise<{ addedCount: number; updatedInlineReplies: number }> => {
      if (isDemoMode()) {
        return { addedCount: 0, updatedInlineReplies: 0 };
      }
      const boardLower = board.toLowerCase();
      const matchingFallback =
        fallbackDetail &&
        fallbackDetail.board.toLowerCase() === boardLower &&
        fallbackDetail.id === articleId
          ? fallbackDetail
          : null;
      const currentDetail =
        articleDetailRef.current &&
        articleDetailRef.current.board.toLowerCase() === boardLower &&
        articleDetailRef.current.id === articleId
          ? articleDetailRef.current
          : matchingFallback;
      if (currentDetail?.commentMode === 'nest') {
        return { addedCount: 0, updatedInlineReplies: 0 };
      }
      const aid = currentDetail?.aid?.trim() || articleIdToAid(articleId);
      if (!aid) {
        throw new Error('無法取得文章代碼');
      }

      const { pushes } = await pttBbsSession.fetchArticleTailPushes(
        board,
        aid,
        currentDetail?.authorId || undefined,
      );

      const selectedCur = selectedArticleRef.current;
      const stillSelected =
        selectedCur !== null &&
        selectedCur.board.toLowerCase() === boardLower &&
        selectedCur.id === articleId;
      const latest =
        articleDetailRef.current &&
        articleDetailRef.current.board.toLowerCase() === boardLower &&
        articleDetailRef.current.id === articleId
          ? articleDetailRef.current
          : stillSelected
            ? matchingFallback
            : null;
      if (!latest || latest.commentMode === 'nest') {
        return { addedCount: 0, updatedInlineReplies: 0 };
      }

      const freshPushed = getFreshRecentlyPushed(board, articleId);
      const cleanLatest = stripOptimisticTailPushes(latest, freshPushed);
      const preview = mergeBbsTailPushes(cleanLatest, pushes);
      const reconciledPreview = applyRecentlyPushedArticle(preview.detail, freshPushed);
      if (preview.addedCount > 0 || preview.updatedInlineReplies > 0) {
        syncCachedArticleDetail?.(preview.detail, settings.over18Confirmed, {
          fromBbsTail: true,
        });
        commitRemainingRecentlyPushed(
          board,
          articleId,
          freshPushed,
          reconciledPreview.remainingEntries,
        );
        setArticleDetail((cur) => {
          if (!cur || cur.board.toLowerCase() !== boardLower || cur.id !== articleId) {
            return cur;
          }
          if (cur === latest) {
            return reconciledPreview.detail;
          }
          const cleanCur = stripOptimisticTailPushes(cur, freshPushed);
          const merged = mergeBbsTailPushes(cleanCur, pushes);
          if (merged.addedCount === 0 && merged.updatedInlineReplies === 0) {
            return cur;
          }
          return applyRecentlyPushedArticle(merged.detail, freshPushed).detail;
        });
      }

      const netAdded = Math.max(0, reconciledPreview.detail.pushes.length - latest.pushes.length);
      return {
        addedCount: netAdded,
        updatedInlineReplies: preview.updatedInlineReplies,
      };
    },
    [commitRemainingRecentlyPushed, getFreshRecentlyPushed, settings.over18Confirmed],
  );

  const prevSelectedArticlePreviewRef = useRef<ArticlePreviewMeta | null>(null);
  const selectedArticlePreview = useMemo<ArticlePreviewMeta | null>(() => {
    if (!selectedArticle) {
      prevSelectedArticlePreviewRef.current = null;
      return null;
    }
    const boardLower = selectedArticle.board.toLowerCase();
    const key = `${boardLower}:${selectedArticle.id}`;
    const remembered = articleMetaMapRef.current.get(key);
    const fromList =
      articles.find(
        (a) => a.board.toLowerCase() === boardLower && a.id === selectedArticle.id,
      ) ??
      pinnedArticles.find(
        (a) => a.board.toLowerCase() === boardLower && a.id === selectedArticle.id,
      );
    const savedMeta = findSavedArticleMeta(selectedArticle.board, selectedArticle.id);
    const rawTitle =
      [remembered?.title, fromList?.title, savedMeta?.title]
        .find((t) => isMeaningfulArticleTitle(t))
        ?.trim() || undefined;
    const catMatch = rawTitle?.match(/^(?:(?:Re|Fw|R):\s*)?\[([^\]]+)\]\s*(.*)$/i);
    const category = fromList?.category?.trim() || catMatch?.[1]?.trim() || undefined;
    const author =
      [remembered?.author, fromList?.author, savedMeta?.author]
        .find((a) => a && a.trim() && a.trim() !== '-')
        ?.trim() || undefined;
    const date =
      [remembered?.date, fromList?.date, savedMeta?.date]
        .find((d) => d && d.trim())
        ?.trim() || undefined;
    const nextPreview: ArticlePreviewMeta = {
      board: fromList?.board || selectedArticle.board,
      id: selectedArticle.id,
      ...(rawTitle ? { title: rawTitle } : {}),
      ...(category ? { category } : {}),
      ...(author ? { author } : {}),
      ...(date ? { date } : {}),
    };
    const prev = prevSelectedArticlePreviewRef.current;
    if (
      prev &&
      prev.board === nextPreview.board &&
      prev.id === nextPreview.id &&
      prev.title === nextPreview.title &&
      prev.category === nextPreview.category &&
      prev.author === nextPreview.author &&
      prev.date === nextPreview.date
    ) {
      return prev;
    }
    prevSelectedArticlePreviewRef.current = nextPreview;
    return nextPreview;
  }, [selectedArticle, articles, pinnedArticles, findSavedArticleMeta]);

  const prevSameThreadSeedRef = useRef<{ key: string; list: readonly ArticleSummary[] }>({
    key: '',
    list: EMPTY_SAME_THREAD_SEED,
  });
  const sameThreadSeedArticles = useMemo<readonly ArticleSummary[]>(() => {
    const refBoard =
      articleDetail?.board ?? selectedArticlePreview?.board ?? selectedArticle?.board;
    const refTitle = articleDetail?.title ?? selectedArticlePreview?.title;
    const refClean = articleDetail?.cleanTitle ?? '';
    if (!refBoard || (!refTitle && !refClean)) return EMPTY_SAME_THREAD_SEED;
    const targetKey = getArticleThreadKey({
      board: refBoard,
      title: refTitle || refClean,
      cleanTitle: refClean,
      isDeleted: false,
    });
    if (!targetKey) return EMPTY_SAME_THREAD_SEED;
    const matches: ArticleSummary[] = [];
    const seen = new Set<string>();
    for (const source of [articles, pinnedArticles]) {
      for (let i = 0; i < source.length; i++) {
        const item = source[i];
        if (item.isDeleted || seen.has(item.id)) continue;
        if (getArticleThreadKey(item) === targetKey) {
          seen.add(item.id);
          matches.push(item);
        }
      }
    }
    if (matches.length === 0) return EMPTY_SAME_THREAD_SEED;
    const sig = `${targetKey}|${matches.map((m) => m.id).join(',')}`;
    if (prevSameThreadSeedRef.current.key === sig) {
      return prevSameThreadSeedRef.current.list;
    }
    prevSameThreadSeedRef.current = { key: sig, list: matches };
    return matches;
  }, [
    articleDetail?.board,
    articleDetail?.title,
    articleDetail?.cleanTitle,
    selectedArticlePreview?.board,
    selectedArticlePreview?.title,
    selectedArticle?.board,
    articles,
    pinnedArticles,
  ]);

  const isSelectedArticleNest = Boolean(
    selectedArticle &&
      articleDetail &&
      articleDetail.board.toLowerCase() === selectedArticle.board.toLowerCase() &&
      articleDetail.id === selectedArticle.id &&
      articleDetail.commentMode === 'nest',
  );
  const handleOpenDefaultLogin = useCallback(() => {
    openLoginModal('default');
  }, [openLoginModal]);

  const handleOpenAddAccount = useCallback(() => {
    openLoginModal('add_account');
  }, [openLoginModal]);

  const handleOpenBoardsDrawer = useCallback(() => {
    const leavingReader = !isDesktopViewportRef.current && mobileViewRef.current === 'reader';
    setActiveSection('boards');
    setBoardDrillOpen(false);
    setMobileView('list');
    if (leavingReader) {
      clearArticleSelection();
    }
  }, [clearArticleSelection]);

  const handleToggleMasterPane = useCallback(() => {
    setMasterPaneCollapsed((v) => !v);
  }, []);

  const handleComposePost = useCallback(
    (targetBoard: string) => {
      if (demoMode) {
        openLoginModal('default');
        return;
      }
      setComposerTarget({ kind: 'post', board: targetBoard });
    },
    [demoMode, openLoginModal],
  );

  const handleEditArticleFromList = useCallback(
    (art: ArticleSummary) => {
      if (demoMode) {
        openLoginModal('default');
        return;
      }
      const resolvedAid = art.aid?.trim() || articleIdToAid(art.id);
      if (!resolvedAid) return;
      const recent = getFreshRecentlyEdited(art.board, art.id);
      setComposerTarget({
        kind: 'edit',
        board: art.board,
        aid: resolvedAid,
        articleId: art.id,
        originalTitle: recent?.title ?? art.title,
        ...(recent?.body !== undefined ? { originalBody: recent.body } : {}),
      });
    },
    [demoMode, getFreshRecentlyEdited, openLoginModal],
  );

  const handleComposeReply = useCallback(
    (art: ArticleDetail) => {
      if (demoMode) {
        openLoginModal('default');
        return;
      }
      const resolvedAid = art.aid?.trim() || articleIdToAid(art.id);
      if (!resolvedAid) return;
      setComposerTarget({
        kind: 'reply',
        board: art.board,
        aid: resolvedAid,
        originalTitle: art.title,
      });
    },
    [demoMode, openLoginModal],
  );

  const handleEditArticleFromReader = useCallback(
    (art: ArticleDetail) => {
      if (demoMode) {
        openLoginModal('default');
        return;
      }
      const resolvedAid = art.aid?.trim() || articleIdToAid(art.id);
      if (!resolvedAid) return;
      const recent = getFreshRecentlyEdited(art.board, art.id);
      setComposerTarget({
        kind: 'edit',
        board: art.board,
        aid: resolvedAid,
        articleId: art.id,
        originalTitle: recent?.title ?? art.title,
        originalBody: recent?.body ?? extractEditableBody(art.lines),
      });
    },
    [demoMode, getFreshRecentlyEdited, openLoginModal],
  );

  const rememberedMyVote = useMemo(() => {
    if (!articleDetail) return undefined;
    const userLower = (bbs.effectiveUsername || bbs.username || '').trim().toLowerCase();
    if (!userLower) return undefined;
    const entry = recentlyRatedRef.current.get(
      `${userLower}:${articleDetail.board.toLowerCase()}:${articleDetail.id}`,
    );
    if (!entry) return undefined;
    if (Date.now() - entry.updatedAt > RECENTLY_RATED_TTL_MS) {
      return undefined;
    }
    return entry.myVote;
  }, [articleDetail, bbs.effectiveUsername, bbs.username]);

  const handleRefreshSelectedArticle = useCallback(() => {
    const cur = selectedArticleRef.current;
    if (cur) {
      void loadArticleRef.current?.(cur.board, cur.id, { refresh: true });
    }
  }, []);

  const handleCurrentArticleBbsTailSync = useMemo(() => {
    if (demoMode || !selectedArticle || isSelectedArticleNest) return undefined;
    const { board, id } = selectedArticle;
    return () => handleBbsTailSync(board, id);
  }, [demoMode, selectedArticle, isSelectedArticleNest, handleBbsTailSync]);

  const loadArticle = useCallback(
    async (
      board: string,
      articleId: string,
      opts: {
        refresh?: boolean;
        silent?: boolean;
        allowShrink?: boolean;
        fromRefetch?: boolean;
        over18Override?: boolean;
        signal?: AbortSignal;
        publishRetryAttempt?: number;
      } = {},
    ) => {
      const seq = ++articleReqSeqRef.current;
      const isSilent = Boolean(opts.silent);
      clearPublishArticleRetryTimer();
      articleAbortRef.current?.abort();
      titleRecoveryAbortRef.current?.abort();
      titleRecoveryAbortRef.current = null;
      articleBgPollAbortRef.current?.abort();
      articleBgPollAbortRef.current = null;
      const controller = new AbortController();
      articleAbortRef.current = controller;
      const onExternalAbort = () => controller.abort();
      if (opts.signal) {
        if (opts.signal.aborted) {
          controller.abort();
          if (
            activeNonSilentArticleSeqRef.current !== null &&
            activeNonSilentArticleSeqRef.current < seq
          ) {
            activeNonSilentArticleSeqRef.current = null;
            setLoadingArticle(false);
          }
          return;
        }
        opts.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
      if (!opts.refresh) {
        setArticleDetail((prev) =>
          prev &&
          prev.board.toLowerCase() === board.toLowerCase() &&
          prev.id === articleId
            ? prev
            : null,
        );
      }
      if (!isSilent) {
        activeNonSilentArticleSeqRef.current = seq;
        setLoadingArticle(true);
        setArticleError(null);
      }
      setArticleRequiresOver18(false);
      try {
        const effectiveOver18 = opts.over18Override ?? settings.over18Confirmed;
        const boardLower = board.toLowerCase();
        const summaryHint =
          articlesRef.current.find(
            (a) => a.board.toLowerCase() === boardLower && a.id === articleId,
          ) ??
          pinnedArticlesRef.current.find(
            (a) => a.board.toLowerCase() === boardLower && a.id === articleId,
          );
        const expectedPushScore =
          summaryHint && summaryHint.pushScore !== 0 ? summaryHint.pushScore : undefined;

        const detail = await fetchArticleDetail({
          board,
          articleId,
          over18: effectiveOver18,
          refresh: Boolean(opts.refresh),
          expectedPushScore,
          signal: controller.signal,
        });
        if (seq !== articleReqSeqRef.current || controller.signal.aborted) return;
        recentlyPublishedDetailsRef.current.delete(`${boardLower}:${articleId}`);
        if (detail.requiresOver18) {
          setArticleRequiresOver18(true);
          setArticleDetail(null);
          return;
        }
        const merged = applyRecentlyEditedArticle(
          mergeArticleMetadata(detail),
          getFreshRecentlyEdited(detail.board, detail.id),
        );
        const freshPushed = getFreshRecentlyPushed(merged.board, merged.id);
        const snapshotPrev = articleDetailRef.current;
        const cleanSnapshot = snapshotPrev
          ? stripOptimisticTailPushes(snapshotPrev, freshPushed)
          : null;
        const preservedSnapshot = opts.allowShrink
          ? { detail: merged, preserved: false }
          : preserveSyncedPushesOnRefresh(cleanSnapshot, merged);
        if (preservedSnapshot.preserved) {
          syncCachedArticleDetail?.(preservedSnapshot.detail, effectiveOver18, {
            fromBbsTail: true,
          });
        }
        const reconciledSnapshot = applyRecentlyPushedArticle(preservedSnapshot.detail, freshPushed);
        commitRemainingRecentlyPushed(
          merged.board,
          merged.id,
          freshPushed,
          reconciledSnapshot.remainingEntries,
        );
        setArticleDetail((prev) => {
          if (prev === snapshotPrev) {
            return reconciledSnapshot.detail;
          }
          const cleanPrev = prev ? stripOptimisticTailPushes(prev, freshPushed) : prev;
          const preserved = opts.allowShrink
            ? { detail: merged, preserved: false }
            : preserveSyncedPushesOnRefresh(cleanPrev, merged);
          return applyRecentlyPushedArticle(preserved.detail, freshPushed).detail;
        });
        setArticleError(null);
        const summaryBucket =
          summaryHint && Number.isFinite(summaryHint.pushScore)
            ? normalizePushScoreBucket(summaryHint.pushScore)
            : undefined;
        const seenPushScore = hasReliableDetailPushScore(reconciledSnapshot.detail)
          ? summaryBucket !== undefined
            ? Math.max(summaryBucket, getDetailPushScoreBucket(reconciledSnapshot.detail))
            : getDetailPushScoreBucket(reconciledSnapshot.detail)
          : summaryBucket;
        recordArticleVisit({
          id: merged.id,
          board: merged.board,
          title: merged.title || '(無標題)',
          author: merged.authorId || merged.author,
          date: merged.date,
          pushScore: seenPushScore,
        });

        // On initial open (`refresh: false`), immediately run a non-blocking delta poll
        // in the background so trailing pushes (e.g. `→` arrows or direct-link opens where
        // `expectedPushScore` wasn't stale) appear within ~300ms without delaying render.
        // If HTTP delta poll returns no update and the BBS socket is ALREADY authenticated
        // & idle (`status === 'logged_in'`), politely run a non-blocking BBS tail sync (10s
        // per-article cooldown) to cover www.ptt.cc's 1–15m static HTML blind window with 0 logins.
        if (!opts.refresh && !isDemoMode()) {
          const bgCtrl = new AbortController();
          articleBgPollAbortRef.current = bgCtrl;
          const artKey = `${merged.board.toLowerCase()}:${merged.id}`;
          void pollArticlePushesOnce?.({
            board: merged.board,
            articleId: merged.id,
            over18: effectiveOver18,
            longPoll: false,
            timeoutMs: 2_500,
            sincePushCount: preservedSnapshot.detail.pushes.length,
            signal: bgCtrl.signal,
          })
            ?.then((pollRes) => {
              if (!pollRes || seq !== articleReqSeqRef.current || bgCtrl.signal.aborted) return;
              if (pollRes.status === 'refetch') {
                if (!opts.fromRefetch) {
                  void loadArticleRef.current?.(merged.board, merged.id, {
                    refresh: true,
                    silent: true,
                    allowShrink: true,
                    fromRefetch: true,
                    over18Override: opts.over18Override,
                  });
                }
                return;
              }
              if (pollRes.status === 'updated') {
                const { needsRefetch } = applyPolledPushDelta(
                  merged.board,
                  merged.id,
                  pollRes,
                  reconciledSnapshot.detail,
                );
                if (needsRefetch && !opts.fromRefetch) {
                  void loadArticleRef.current?.(merged.board, merged.id, {
                    refresh: true,
                    silent: true,
                    fromRefetch: true,
                    over18Override: opts.over18Override,
                  });
                }
                return;
              }
              const bbsSnap = pttBbsSession.getSnapshot();
              const lastAutoSync = bbsAutoTailSyncAtRef.current.get(artKey) ?? 0;
              if (
                bbsSnap.isAuthenticated &&
                bbsSnap.status === 'logged_in' &&
                merged.commentMode !== 'nest' &&
                typeof pttBbsSession.fetchArticleTailPushes === 'function' &&
                Date.now() - lastAutoSync >= BBS_AUTO_TAIL_SYNC_COOLDOWN_MS
              ) {
                bbsAutoTailSyncAtRef.current.delete(artKey);
                bbsAutoTailSyncAtRef.current.set(artKey, Date.now());
                while (bbsAutoTailSyncAtRef.current.size > 200) {
                  const oldest = bbsAutoTailSyncAtRef.current.keys().next().value;
                  if (oldest === undefined) break;
                  bbsAutoTailSyncAtRef.current.delete(oldest);
                }
                void handleBbsTailSync(merged.board, merged.id, merged).catch(() => {});
              }
            })
            .catch(() => {
              // Non-fatal: keep rendered article intact
            })
            .finally(() => {
              if (articleBgPollAbortRef.current === bgCtrl) {
                articleBgPollAbortRef.current = null;
              }
            });
        }

        // Direct link / off-page-1 metaline-stripped post (e.g. NBA boxscore): recover real
        // title via a single lightweight author search on the board.
        if (!merged.title && merged.authorId) {
          const recoveryController = new AbortController();
          titleRecoveryAbortRef.current = recoveryController;
          void fetchBoardPage({
            board: merged.board,
            query: `author:${merged.authorId}`,
            over18: effectiveOver18,
            signal: recoveryController.signal,
          })
            .then((searchRes) => {
              if (titleRecoveryAbortRef.current === recoveryController) {
                titleRecoveryAbortRef.current = null;
              }
              if (seq !== articleReqSeqRef.current || recoveryController.signal.aborted) return;
              const match =
                searchRes.articles.find((a) => a.id === merged.id) ??
                searchRes.pinnedArticles.find((a) => a.id === merged.id);
              const recoveredTitle = match?.title?.trim();
              if (!match || !isMeaningfulArticleTitle(recoveredTitle)) return;
              rememberArticleMeta(merged.board, merged.id, {
                title: recoveredTitle,
                author: match.author,
                date: match.date,
              });
              const patched = mergeArticleMetadata({
                ...merged,
                title: recoveredTitle,
                cleanTitle: match.cleanTitle || merged.cleanTitle,
                category: match.category ?? merged.category,
                author: merged.author || match.author,
                date: merged.date || match.date,
              });
              if (!isMeaningfulArticleTitle(patched.title) || patched.title === merged.title) {
                return;
              }
              setArticleDetail((cur) => {
                if (
                  !cur ||
                  cur.board.toLowerCase() !== patched.board.toLowerCase() ||
                  cur.id !== patched.id ||
                  cur.title
                ) {
                  return cur;
                }
                return {
                  ...cur,
                  title: patched.title,
                  cleanTitle: patched.cleanTitle,
                  category: patched.category,
                  author: cur.author || patched.author,
                  authorId: cur.authorId || patched.authorId,
                  date: cur.date || patched.date,
                };
              });
              recordArticleVisit({
                id: patched.id,
                board: patched.board,
                title: patched.title,
                author: patched.authorId || patched.author,
                date: patched.date,
                ...(Number.isFinite(match.pushScore) ? { pushScore: match.pushScore } : {}),
              });
            })
            .catch(() => {
              // Non-fatal: keep rendered article intact if author lookup fails
            });
        }
      } catch (err) {
        if (seq !== articleReqSeqRef.current || controller.signal.aborted || isAbortError(err)) {
          return;
        }
        const msg = err instanceof Error ? err.message : '無法載入文章';
        const boardLower = board.toLowerCase();
        const recentKey = `${boardLower}:${articleId}`;
        const recentEntry = recentlyPublishedDetailsRef.current.get(recentKey);
        const isFreshPublished =
          Boolean(recentEntry) && Date.now() - recentEntry!.createdAt <= OPTIMISTIC_ARTICLE_TTL_MS;
        if (recentEntry && !isFreshPublished) {
          recentlyPublishedDetailsRef.current.delete(recentKey);
        }
        const isNotFound = msg.includes('文章不存在') || msg.includes('404');
        if (isNotFound && isFreshPublished && recentEntry) {
          const attempt = opts.publishRetryAttempt ?? 0;
          if (recentEntry.body !== undefined) {
            const seeded = applyRecentlyEditedArticle(
              buildOptimisticPublishedDetail(recentEntry),
              getFreshRecentlyEdited(board, articleId),
            );
            const freshPushed = getFreshRecentlyPushed(board, articleId);
            const reconciledSeeded = applyRecentlyPushedArticle(seeded, freshPushed);
            commitRemainingRecentlyPushed(
              board,
              articleId,
              freshPushed,
              reconciledSeeded.remainingEntries,
            );
            setArticleDetail((prev) =>
              prev && prev.board.toLowerCase() === boardLower && prev.id === articleId
                ? prev
                : reconciledSeeded.detail,
            );
            setArticleError(null);
            const retryDelays = [1_000, 2_500, 5_000];
            if (attempt < retryDelays.length) {
              publishArticleRetryTimerRef.current = setTimeout(() => {
                publishArticleRetryTimerRef.current = null;
                if (
                  articleReqSeqRef.current !== seq ||
                  selectedArticleRef.current?.board.toLowerCase() !== boardLower ||
                  selectedArticleRef.current?.id !== articleId
                ) {
                  return;
                }
                void loadArticleRef.current?.(board, articleId, {
                  refresh: true,
                  silent: true,
                  over18Override: opts.over18Override,
                  publishRetryAttempt: attempt + 1,
                });
              }, retryDelays[attempt]);
            }
            return;
          }
          if (attempt < 2) {
            setArticleError('文章剛發表，正在等待 PTT 網頁版同步…');
            publishArticleRetryTimerRef.current = setTimeout(() => {
              publishArticleRetryTimerRef.current = null;
              if (
                articleReqSeqRef.current !== seq ||
                selectedArticleRef.current?.board.toLowerCase() !== boardLower ||
                selectedArticleRef.current?.id !== articleId
              ) {
                return;
              }
              void loadArticleRef.current?.(board, articleId, {
                refresh: true,
                silent: false,
                over18Override: opts.over18Override,
                publishRetryAttempt: attempt + 1,
              });
            }, attempt === 0 ? 800 : 2_000);
            return;
          }
          setArticleError('文章剛發表，正在等待 PTT 網頁版同步，請稍後重試');
          return;
        }
        if (isNotFound) {
          invalidateArticleCache?.(board, articleId, { evictHotFeed: true });
        }
        if (!isSilent) {
          setArticleError(msg);
        }
        return false;
      } finally {
        opts.signal?.removeEventListener('abort', onExternalAbort);
        if (articleAbortRef.current === controller) {
          articleAbortRef.current = null;
        }
        if (
          seq === articleReqSeqRef.current &&
          ((!isSilent && activeNonSilentArticleSeqRef.current === seq) ||
            (activeNonSilentArticleSeqRef.current !== null &&
              activeNonSilentArticleSeqRef.current <= seq))
        ) {
          activeNonSilentArticleSeqRef.current = null;
          setLoadingArticle(false);
        }
      }
    },
    [
      clearPublishArticleRetryTimer,
      settings.over18Confirmed,
      mergeArticleMetadata,
      getFreshRecentlyEdited,
      getFreshRecentlyPushed,
      commitRemainingRecentlyPushed,
      rememberArticleMeta,
      recordArticleVisit,
      applyPolledPushDelta,
      handleBbsTailSync,
    ],
  );
  loadArticleRef.current = loadArticle;

  // Re-merge title/metadata when the board page finishes loading right after a direct-link article
  useEffect(() => {
    if (!articleDetail || articleDetail.title) return;
    const boardLower = articleDetail.board.toLowerCase();
    const match =
      articles.find((a) => a.board.toLowerCase() === boardLower && a.id === articleDetail.id) ??
      pinnedArticles.find(
        (a) => a.board.toLowerCase() === boardLower && a.id === articleDetail.id,
      );
    const recoveredTitle = match?.title?.trim();
    if (!match || !isMeaningfulArticleTitle(recoveredTitle)) return;
    rememberArticleMeta(articleDetail.board, articleDetail.id, {
      title: recoveredTitle,
      author: match.author,
      date: match.date,
    });
    const patched = mergeArticleMetadata({
      ...articleDetail,
      title: recoveredTitle,
      cleanTitle: match.cleanTitle || articleDetail.cleanTitle,
      category: match.category ?? articleDetail.category,
      author: articleDetail.author || match.author,
      date: articleDetail.date || match.date,
    });
    if (!isMeaningfulArticleTitle(patched.title) || patched.title === articleDetail.title) {
      return;
    }
    setArticleDetail(patched);
    recordArticleVisit({
      id: patched.id,
      board: patched.board,
      title: patched.title,
      author: patched.authorId || patched.author,
      date: patched.date,
      ...(Number.isFinite(match.pushScore) ? { pushScore: match.pushScore } : {}),
    });
  }, [
    articles,
    pinnedArticles,
    articleDetail,
    rememberArticleMeta,
    mergeArticleMetadata,
    recordArticleVisit,
  ]);

  useEffect(() => {
    if (!selectedArticle) return;
    const refresh =
      pendingOver18ArticleRefreshRef.current || pendingTrackedArticleRefreshRef.current;
    pendingOver18ArticleRefreshRef.current = false;
    pendingTrackedArticleRefreshRef.current = false;
    const controller = new AbortController();
    void loadArticle(selectedArticle.board, selectedArticle.id, {
      refresh,
      signal: controller.signal,
    });
    return () => {
      controller.abort();
    };
  }, [selectedArticle, loadArticle]);

  const handleSelectBoard = useCallback(
    (board: string) => {
      deferInitialHotFetchRef.current = false;
      if (
        board.toLowerCase() !== selectedBoardRef.current.toLowerCase() ||
        activeQueryRef.current !== ''
      ) {
        resetBoardFeedState(board);
      }
      clearArticleSelection();
      setSelectedBoard(board);
      setActiveQuery('');
      if (board === HOT_ARTICLES_BOARD) {
        setActiveSection('hot');
        setBoardDrillOpen(false);
      } else {
        setActiveSection('boards');
        setBoardDrillOpen(true);
      }
      setMobileView('list');
    },
    [resetBoardFeedState, clearArticleSelection],
  );

  const handleHotModeChange = useCallback((nextMode: HotArticlesMode) => {
    setHotMode((prev) => (prev === nextMode ? prev : nextMode));
  }, []);

  const handleApplyPendingHotUpdate = useCallback(() => {
    const pending = pendingHotUpdateRef.current;
    if (!pending) return;
    setArticles(applyRecentArticleOverrides(pending.articles, true));
    setHotMeta(pending.meta);
    setPendingHotUpdate(null);
    setListScrollTopTick((n) => n + 1);
  }, [applyRecentArticleOverrides]);

  const activateArticleReaderState = useCallback(
    (
      board: string,
      articleId: string,
      opts?: { preserveDetail?: boolean; keepPendingJump?: boolean },
    ) => {
      const boardLower = board.toLowerCase();
      if (
        !selectedArticleRef.current ||
        selectedArticleRef.current.board.toLowerCase() !== boardLower ||
        selectedArticleRef.current.id !== articleId
      ) {
        setLiveModeActive(false);
      }
      setArticleDetail((prev) =>
        opts?.preserveDetail !== false &&
        prev &&
        prev.board.toLowerCase() === boardLower &&
        prev.id === articleId
          ? prev
          : null,
      );
      setArticleError(null);
      setArticleRequiresOver18(false);
      if (!opts?.keepPendingJump) {
        setPendingArticleJump(null);
      }
      setSelectedArticle({ board, id: articleId });
      setMobileView('reader');
    },
    [],
  );

  const handleSelectArticle = useCallback(
    (article: ArticleSummary) => {
      if (article.id.startsWith('optimistic-') && !isValidArticleId(article.id)) {
        showGlobalToast('文章剛發表，正在同步文章編號，請稍候再開啟', 'ok');
        if (!activeQueryRef.current) {
          void loadBoard(article.board, { query: '', refresh: true, silent: true });
        }
        return;
      }
      rememberArticleMeta(article.board, article.id, {
        title: article.title,
        author: article.author,
        date: article.date,
      });
      activateArticleReaderState(article.board, article.id);
    },
    [showGlobalToast, loadBoard, rememberArticleMeta, activateArticleReaderState],
  );

  const handleArticleDeleted = useCallback(
    (board: string, articleId: string) => {
      const boardLower = board.toLowerCase();
      const articleIdUpper = articleId.toUpperCase();
      const rawKey = `${boardLower}:${articleId}`;
      const deleteKey = `${boardLower}:${articleIdUpper}`;
      const matchingSummary =
        articlesRef.current.find(
          (a) => a.board.toLowerCase() === boardLower && a.id.toUpperCase() === articleIdUpper,
        ) ??
        pinnedArticlesRef.current.find(
          (a) => a.board.toLowerCase() === boardLower && a.id.toUpperCase() === articleIdUpper,
        );
      const matchingDetail =
        articleDetailRef.current &&
        articleDetailRef.current.board.toLowerCase() === boardLower &&
        articleDetailRef.current.id.toUpperCase() === articleIdUpper
          ? articleDetailRef.current
          : null;
      const rememberedMeta =
        articleMetaMapRef.current.get(rawKey) ?? articleMetaMapRef.current.get(deleteKey);
      const pickAuthor = (...vals: Array<string | null | undefined>): string => {
        for (const v of vals) {
          const trimmed = v?.trim();
          if (trimmed && trimmed !== '-') return trimmed;
        }
        return '';
      };
      const author = pickAuthor(
        matchingSummary?.author,
        matchingDetail?.authorId,
        rememberedMeta?.author,
        bbs.username,
      );

      const nowMs = Date.now();
      recentlyDeletedRef.current.set(deleteKey, {
        deletedAt: nowMs,
        author,
      });
      persistRecentlyDeletedMap(recentlyDeletedRef.current, nowMs);
      deleteFromArticleMap(recentlyEditedRef.current, boardLower, articleId);
      deleteFromArticleMap(recentlyPublishedDetailsRef.current, boardLower, articleId);
      deleteFromArticleMap(recentlyPushedRef.current, boardLower, articleId);
      invalidateArticleCache?.(board, articleId, { evictHotFeed: true });
      optimisticArticlesRef.current = markOptimisticArticleDeleted(
        optimisticArticlesRef.current,
        articlesRef.current,
        board,
        articleId,
        author,
        nowMs,
      );
      const isViewingHotFeed = selectedBoardRef.current === HOT_ARTICLES_BOARD;
      setArticles((prev) =>
        applyRecentlyDeletedSummaries(prev, recentlyDeletedRef.current, {
          isHotFeed: isViewingHotFeed,
        }),
      );
      setPinnedArticles((prev) =>
        applyRecentlyDeletedSummaries(prev, recentlyDeletedRef.current, {
          isHotFeed: isViewingHotFeed,
        }),
      );
      setPendingHotUpdate((prev) =>
        prev
          ? {
              ...prev,
              articles: applyRecentlyDeletedSummaries(
                prev.articles,
                recentlyDeletedRef.current,
                { isHotFeed: true },
              ),
            }
          : null,
      );

      const curSelected = selectedArticleRef.current;
      if (
        curSelected &&
        curSelected.board.toLowerCase() === boardLower &&
        curSelected.id.toUpperCase() === articleIdUpper
      ) {
        clearArticleSelection();
        if (mobileViewRef.current === 'reader' || !isDesktopViewportRef.current) {
          setMobileView('list');
        }
      }

      if (selectedBoardRef.current.toLowerCase() === boardLower) {
        clearDeleteReloadTimers();
        const timer = setTimeout(() => {
          deleteReloadTimersRef.current = deleteReloadTimersRef.current.filter((t) => t !== timer);
          if (selectedBoardRef.current.toLowerCase() === boardLower) {
            void loadBoard(board, {
              query: activeQueryRef.current,
              refresh: true,
              silent: true,
            });
          }
        }, 1_500);
        deleteReloadTimersRef.current.push(timer);
      }

      trackedThreadsStore.markDeleted(trackedOwnerKeyRef.current, board, articleId);
      showGlobalToast('已刪除文章', 'ok');
    },
    [bbs.username, clearArticleSelection, clearDeleteReloadTimers, loadBoard, showGlobalToast],
  );

  const handleArticlePublished = useCallback(
    (info: PublishedArticleInfo) => {
      invalidateBoardCache?.(info.board);
      const optimisticSummary = createOptimisticArticle(info);
      if (isValidArticleId(optimisticSummary.id)) {
        rememberArticleMeta(optimisticSummary.board, optimisticSummary.id, {
          title: optimisticSummary.title,
          author: optimisticSummary.author,
          date: optimisticSummary.date,
        });
        if (!demoMode && autoTrackPostsRef.current) {
          trackedThreadsStore.recordOwnPost(trackedOwnerKeyRef.current, {
            board: optimisticSummary.board,
            articleId: optimisticSummary.id,
            title: optimisticSummary.title,
            author: optimisticSummary.author,
            date: optimisticSummary.date,
          });
        }
      }

      const nowMs = Date.now();
      const optimisticEntry: OptimisticPublishedArticle = {
        summary: optimisticSummary,
        ...(info.body !== undefined ? { body: info.body } : {}),
        createdAt: nowMs,
      };
      optimisticArticlesRef.current = [
        optimisticEntry,
        ...optimisticArticlesRef.current.filter(
          (entry) =>
            !(
              entry.summary.board.toLowerCase() === optimisticSummary.board.toLowerCase() &&
              entry.summary.id === optimisticSummary.id
            ),
        ),
      ].slice(0, 20);

      const optBoardLower = optimisticSummary.board.toLowerCase();
      const optId = optimisticSummary.id;
      if (isValidArticleId(optId)) {
        const recentMap = recentlyPublishedDetailsRef.current;
        for (const [key, entry] of recentMap) {
          if (nowMs - entry.createdAt > OPTIMISTIC_ARTICLE_TTL_MS) {
            recentMap.delete(key);
          }
        }
        const recentKey = `${optBoardLower}:${optId}`;
        recentMap.delete(recentKey);
        recentMap.set(recentKey, optimisticEntry);
        while (recentMap.size > 20) {
          const oldestKey = recentMap.keys().next().value;
          if (oldestKey === undefined) break;
          recentMap.delete(oldestKey);
        }
      }

      const isViewingBoard =
        selectedBoardRef.current.toLowerCase() === info.board.toLowerCase();

      if (isViewingBoard) {
        if (activeQueryRef.current) {
          skipNextBoardEffectRef.current = true;
          setActiveQuery('');
          setArticles([optimisticSummary]);
          setPinnedArticles([]);
          setPrevPage(null);
          void loadBoard(info.board, { query: '', refresh: true, silent: false });
        } else {
          setArticles((prev) => {
            const { mergedArticles } = reconcileOptimisticArticles(
              prev,
              optimisticArticlesRef.current,
              selectedBoardRef.current,
            );
            return mergedArticles;
          });
        }
        setListScrollTopTick((n) => n + 1);
      }

      showGlobalToast('文章已發表', 'ok');

      clearPublishReloadTimers();
      for (const delayMs of [500, 2000, 4500]) {
        const timer = setTimeout(() => {
          const stillPending = optimisticArticlesRef.current.some(
            (entry) =>
              !entry.summary.isDeleted &&
              entry.summary.board.toLowerCase() === optBoardLower &&
              entry.summary.id === optId,
          );
          if (!stillPending) return;
          if (
            selectedBoardRef.current.toLowerCase() === info.board.toLowerCase() &&
            !activeQueryRef.current
          ) {
            void loadBoard(info.board, {
              query: '',
              refresh: true,
              silent: true,
            });
          }
        }, delayMs);
        publishReloadTimersRef.current.push(timer);
      }
    },
    [rememberArticleMeta, showGlobalToast, clearPublishReloadTimers, loadBoard],
  );

  const handleArticleEdited = useCallback(
    (info: EditedArticleInfo) => {
      invalidateArticleCache?.(info.board, info.articleId);
      const boardLower = info.board.toLowerCase();
      const { category, cleanTitle, isReply } = extractTitleParts(info.title);

      const editKey = `${boardLower}:${info.articleId}`;
      const editNow = Date.now();
      const prevEntry = getFreshRecentlyEdited(info.board, info.articleId);
      for (const [k, entry] of recentlyEditedRef.current) {
        if (editNow - entry.editedAt > RECENTLY_EDITED_TTL_MS) {
          recentlyEditedRef.current.delete(k);
        }
      }
      recentlyEditedRef.current.delete(editKey);
      recentlyEditedRef.current.set(editKey, {
        ...(prevEntry?.title !== undefined ? { title: prevEntry.title } : {}),
        ...(prevEntry?.body !== undefined ? { body: prevEntry.body } : {}),
        ...(info.titleChanged ? { title: info.title } : {}),
        ...(info.bodyChanged && info.body !== undefined ? { body: info.body } : {}),
        editedAt: editNow,
      });
      while (recentlyEditedRef.current.size > 100) {
        const oldest = recentlyEditedRef.current.keys().next().value;
        if (oldest === undefined) break;
        recentlyEditedRef.current.delete(oldest);
      }

      if (info.titleChanged) {
        rememberArticleMeta(info.board, info.articleId, { title: info.title });
        const patchSummary = (list: ArticleSummary[]) =>
          list.map((item) =>
            item.board.toLowerCase() === boardLower && item.id === info.articleId
              ? { ...item, title: info.title, category, cleanTitle, isReply }
              : item,
          );
        setArticles(patchSummary);
        setPinnedArticles(patchSummary);
        setPendingHotUpdate((prev) =>
          prev
            ? {
                ...prev,
                articles: patchSummary(prev.articles),
              }
            : null,
        );
      }

      if (info.titleChanged || (info.bodyChanged && info.body !== undefined)) {
        setArticleDetail((prev) => {
          if (
            !prev ||
            prev.board.toLowerCase() !== boardLower ||
            prev.id !== info.articleId
          ) {
            return prev;
          }
          return {
            ...prev,
            ...(info.titleChanged ? { title: info.title, category, cleanTitle } : {}),
            ...(info.bodyChanged && info.body !== undefined
              ? { lines: buildOptimisticEditedLines(info.body, prev.lines) }
              : {}),
          };
        });
      }

      const toastText =
        info.titleChanged && info.bodyChanged
          ? '已更新文章'
          : info.titleChanged
            ? '已更新標題'
            : info.bodyChanged
              ? '已更新內文'
              : '已更新文章';
      showGlobalToast(toastText, 'ok');

      clearEditReloadTimers();
      const timer = setTimeout(() => {
        const curArticle = selectedArticleRef.current;
        if (
          curArticle &&
          curArticle.board.toLowerCase() === boardLower &&
          curArticle.id === info.articleId
        ) {
          void loadArticle(info.board, info.articleId, { refresh: true });
        }
        if (selectedBoardRef.current.toLowerCase() === boardLower) {
          void loadBoard(info.board, {
            query: activeQueryRef.current,
            refresh: true,
            silent: true,
          });
        }
      }, 900);
      editReloadTimersRef.current.push(timer);
    },
    [
      getFreshRecentlyEdited,
      rememberArticleMeta,
      showGlobalToast,
      clearEditReloadTimers,
      loadArticle,
      loadBoard,
    ],
  );

  const handleSelectBookmark = useCallback(
    (
      board: string,
      articleId: string,
      opts?: { preserveBoardsList?: boolean; keepPendingJump?: boolean },
    ) => {
      // When opened directly from BoardsPanel (收藏 / 紀錄 / #AID jump), keep BoardsPanel as
      // the active pane / live push & swipe-back underlay across both mobile and 2-pane without
      // mutating `selectedBoard` or triggering an unnecessary fetch for the target board.
      const stayInBoardsList = Boolean(
        opts?.preserveBoardsList &&
          board !== HOT_ARTICLES_BOARD &&
          activeSectionRef.current === 'boards' &&
          !boardDrillOpenRef.current,
      );
      const activateOpts = opts?.keepPendingJump ? { keepPendingJump: true } : undefined;
      if (stayInBoardsList) {
        setActiveSection('boards');
        activateArticleReaderState(board, articleId, activateOpts);
        return;
      }
      if (
        board.toLowerCase() !== selectedBoardRef.current.toLowerCase() ||
        activeQueryRef.current !== ''
      ) {
        resetBoardFeedState(board);
      }
      setSelectedBoard(board);
      setActiveQuery('');
      if (board === HOT_ARTICLES_BOARD) {
        setActiveSection('hot');
        setBoardDrillOpen(false);
      } else {
        setActiveSection('boards');
        setBoardDrillOpen(true);
      }
      activateArticleReaderState(board, articleId, activateOpts);
    },
    [resetBoardFeedState, activateArticleReaderState],
  );

  const handleOpenFromBoardsPanel = useCallback(
    (board: string, articleId: string) => {
      handleSelectBookmark(board, articleId, { preserveBoardsList: true });
    },
    [handleSelectBookmark],
  );

  const handleJumpToArticleFromReader = useCallback(
    (board: string, articleId: string) => {
      handleSelectBookmark(board, articleId, {
        preserveBoardsList: activeSectionRef.current === 'boards' && !boardDrillOpenRef.current,
      });
    },
    [handleSelectBookmark],
  );

  // Origin-preserving switch for in-reader same-title thread navigation so jumping between
  // replies never clobbers `熱門`, mobile `追蹤`, `收藏`/`紀錄`, or an active board search.
  const handleSwitchArticleInReader = useCallback(
    (
      board: string,
      articleId: string,
      meta?: { title?: string; author?: string; date?: string },
    ) => {
      if (meta) {
        rememberArticleMeta(board, articleId, meta);
      }
      const isSame =
        selectedArticleRef.current?.board.toLowerCase() === board.toLowerCase() &&
        selectedArticleRef.current?.id === articleId;
      if (!isSame) {
        setLoadingArticle(true);
      }
      activateArticleReaderState(board, articleId);
    },
    [rememberArticleMeta, activateArticleReaderState],
  );

  const handleOpenTrackedArticle = useCallback<OpenTrackedArticleHandler>(
    (board, articleId, meta, jump) => {
      rememberArticleMeta(board, articleId, meta);
      const thread = trackedThreadsStore.getThread(trackedOwnerKeyRef.current, board, articleId);
      const expectedMinFloor =
        jump?.kind === 'unread'
          ? (jump.baselineFloor ?? 0) + 1
          : jump?.kind === 'floor'
            ? (jump.floor ?? 0)
            : 0;
      const curDetail = articleDetailRef.current;
      const sameLoadedDetail = Boolean(
        curDetail &&
          curDetail.board.toLowerCase() === board.toLowerCase() &&
          curDetail.id === articleId,
      );
      const curMaxFloor = sameLoadedDetail && curDetail ? extractMaxPushFloor(curDetail.pushes) : 0;
      const detailLacksTarget =
        expectedMinFloor > 0 && sameLoadedDetail && curMaxFloor < expectedMinFloor;
      const hasUnreadBeyondLoaded = Boolean(
        thread && thread.unreadCount > 0 && (!sameLoadedDetail || curMaxFloor < thread.latestKnownFloor),
      );
      if (detailLacksTarget || hasUnreadBeyondLoaded) {
        pendingTrackedArticleRefreshRef.current = true;
      }
      if (jump) {
        const nonce = ++articleJumpNonceRef.current;
        setPendingArticleJump({ board, articleId, ...jump, nonce });
      } else {
        setPendingArticleJump(null);
      }
      if (!isDesktopViewportRef.current) {
        // Stay inside `activeSection === 'mail'` on mobile so MailPanel (追蹤 tab) remains mounted
        // directly underneath as the live push/swipe-back underlay with zero board fetch or flash.
        setMailInitialTab('tracked');
        lastMailTabRef.current = 'tracked';
        setActiveSection('mail');
        activateArticleReaderState(board, articleId, {
          preserveDetail: !detailLacksTarget && !(sameLoadedDetail && hasUnreadBeyondLoaded),
          keepPendingJump: true,
        });
        return;
      }
      handleSelectBookmark(board, articleId, { keepPendingJump: Boolean(jump) });
      if (detailLacksTarget || (sameLoadedDetail && hasUnreadBeyondLoaded)) {
        // Clear stale in-memory snapshot (e.g. desktop pane still holding pre-unread detail)
        // so `ArticleReader` waits for the refreshed article before consuming `initialJump`.
        setArticleDetail(null);
      }
    },
    [rememberArticleMeta, handleSelectBookmark, activateArticleReaderState],
  );

  const handleMailTabChange = useCallback((tab: MailSubTab) => {
    lastMailTabRef.current = tab;
  }, []);

  const handleConsumeInitialJump = useCallback((nonce: number) => {
    setPendingArticleJump((cur) => (cur && cur.nonce === nonce ? null : cur));
  }, []);

  const handleReaderBack = useCallback(() => {
    setMobileView('list');
    if (!isDesktopViewportRef.current) {
      clearArticleSelection();
    }
  }, [clearArticleSelection]);

  const handleConfirmOver18 = useCallback(() => {
    setRequiresOver18(false);
    setArticleRequiresOver18(false);
    const skipBoardReload = Boolean(
      selectedArticleRef.current &&
        ((selectedBoardRef.current === HOT_ARTICLES_BOARD && deferInitialHotFetchRef.current) ||
          (activeSectionRef.current === 'boards' &&
            !boardDrillOpenRef.current &&
            selectedBoardRef.current.toLowerCase() !==
              selectedArticleRef.current.board.toLowerCase())),
    );
    if (!settings.over18Confirmed) {
      // Flipping over18Confirmed -> true updates loadBoard/loadArticle callbacks and
      // triggers their effects once; flag refresh: true so we don't fire duplicate fetches.
      pendingOver18BoardRefreshRef.current = !skipBoardReload;
      if (selectedArticleRef.current) {
        pendingOver18ArticleRefreshRef.current = true;
      }
      updateSettings({ over18Confirmed: true });
      return;
    }
    if (!skipBoardReload) {
      void loadBoard(selectedBoardRef.current, {
        query: activeQueryRef.current,
        over18Override: true,
        refresh: true,
      });
    }
    if (selectedArticleRef.current) {
      void loadArticle(selectedArticleRef.current.board, selectedArticleRef.current.id, {
        over18Override: true,
        refresh: true,
      });
    }
  }, [settings.over18Confirmed, updateSettings, loadBoard, loadArticle]);

  const handleSearchInBoard = useCallback(
    (query: string, targetBoard?: string) => {
      setMasterPaneCollapsed(false);
      const effectiveBoard = targetBoard ?? selectedBoardRef.current;
      const boardChanged =
        Boolean(targetBoard) &&
        targetBoard!.toLowerCase() !== selectedBoardRef.current.toLowerCase();
      if (boardChanged || query !== activeQueryRef.current) {
        resetBoardFeedState(effectiveBoard, query);
      }
      if (targetBoard) {
        if (boardChanged) {
          setSelectedBoard(targetBoard);
        }
        if (targetBoard === HOT_ARTICLES_BOARD) {
          setActiveSection('hot');
          setBoardDrillOpen(false);
        } else {
          setActiveSection('boards');
          setBoardDrillOpen(true);
        }
      }
      setActiveQuery(query);
      setMobileView('list');
    },
    [resetBoardFeedState],
  );

  const handleSendMailToUser = useCallback(
    (userId: string, subjectHint?: string) => {
      if (demoMode) {
        openLoginModal('default');
        return;
      }
      setMobileView('list');
      if (!isDesktopViewportRef.current) {
        clearArticleSelection();
      }
      setMailPrefill({ to: userId, subject: subjectHint, nonce: Date.now() });
      setActiveSection('mail');
    },
    [demoMode, openLoginModal, clearArticleSelection],
  );

  const handleConsumeMailPrefill = useCallback(() => {
    setMailPrefill(null);
  }, []);

  const resetAccountFeedState = useCallback((opts?: { reloadHot?: boolean }) => {
    clearHotFeedSwrCache();
    boardsScrollTopByTabRef.current = {};
    favSupplementSeqRef.current += 1;
    pendingFavCoverageCheckRef.current = false;
    if (selectedBoardRef.current === HOT_ARTICLES_BOARD) {
      boardAbortRef.current?.abort();
      boardAbortRef.current = null;
      activeNonSilentBoardSeqRef.current = null;
      boardReqSeqRef.current += 1;
      boardFeedEpochRef.current += 1;
      boardFeedScopeRef.current = null;
      loadedOlderPagesEpochRef.current = null;
      articlesRef.current = [];
      hotMetaRef.current = null;
      pendingHotUpdateRef.current = null;
      setPendingHotUpdate(null);
      setHotMeta(null);
      setArticles([]);
      setLoadingBoard(false);
      if (opts?.reloadHot && !activeQueryRef.current && !deferInitialHotFetchRef.current) {
        pendingOver18BoardRefreshRef.current = true;
        setHotFeedResetEpoch((n) => n + 1);
      }
    }
  }, []);

  const { refreshFavorites, pttFavoritesOwnerRef } = useFavoriteBbsSync({
    bbs,
    pttFavoritesOwner,
    setFavoriteSyncDelegate,
    syncPttFavorites,
    clearPttFavorites,
    setSyncingFavorites,
    resetAccountFeedState,
    showGlobalToast,
  });

  // Reset transient cross-account UI state on account switch or logout (skip initial mount).
  // Keep composerTarget open across guest/logged_out <-> user transitions (inline login & passive
  // disconnects), closing it only when switching between two different signed-in accounts.
  const prevAccountKeyRef = useRef<string | null>(null);
  const composerOwnerKeyRef = useRef<string | null>(null);
  const isComposerOpen = composerTarget !== null;
  useEffect(() => {
    const isSignedInKey = (key: string) => key !== 'logged_out' && key !== 'guest';
    if (!isComposerOpen) {
      composerOwnerKeyRef.current = null;
    }
    const prevKey = prevAccountKeyRef.current;
    prevAccountKeyRef.current = activeAccountKey;
    if (prevKey === null) {
      if (isComposerOpen && isSignedInKey(activeAccountKey)) {
        composerOwnerKeyRef.current = activeAccountKey;
      }
      return;
    }
    const switchedSignedInAccount =
      isSignedInKey(activeAccountKey) &&
      ((isSignedInKey(prevKey) && prevKey !== activeAccountKey) ||
        (composerOwnerKeyRef.current !== null && composerOwnerKeyRef.current !== activeAccountKey));
    if (prevKey !== activeAccountKey) {
      setMailPrefill(null);
      setUnreadMailCount(0);
      lastMailTabRef.current = 'inbox';
      setMailInitialTab('inbox');
    }
    if (switchedSignedInAccount) {
      composerOwnerKeyRef.current = null;
      setComposerTarget(null);
      return;
    }
    if (isComposerOpen && isSignedInKey(activeAccountKey)) {
      composerOwnerKeyRef.current = activeAccountKey;
    }
  }, [activeAccountKey, isComposerOpen]);

  // Keep unread mail count synced with session cache even when MailPanel is unmounted (zero network calls)
  useEffect(() => {
    if (isDemoMailPreview) return;
    if (bbsAccountState === 'logged_out') {
      setUnreadMailCount(0);
      return;
    }
    const cached = pttBbsSession.getCachedMailList();
    if (cached.updatedAt > 0 || cached.mails.length > 0) {
      setUnreadMailCount(cached.mails.filter((m) => m.isUnread).length);
    }
  }, [bbs, bbsAccountState, activeAccountKey, isDemoMailPreview]);

  // Keep BBS enterBoard over-18 gate aligned with user setting
  useEffect(() => {
    pttBbsSession.setAllowOver18(settings.over18Confirmed);
  }, [settings.over18Confirmed]);

  // Cancel any pending jitter timer immediately when the user turns off daily auto-login.
  // Turning it on does NOT connect immediately; it takes effect on the next open/resume.
  useEffect(() => {
    if (!settings.dailyAutoLogin) {
      cancelDailyAutoLoginRef.current?.();
    }
  }, [settings.dailyAutoLogin]);

  // Hydrate saved OS Keychain / Keystore account metadata on cold boot WITHOUT eagerly
  // opening a BBS WebSocket (true lazy on-demand auth). Foreground resume is keepalive-only,
  // plus the optional opt-in daily-first-open check-in (guarded by a 2–5s foreground jitter).
  // Also send coarse anonymous heartbeat telemetry on mount & foreground resume.
  useEffect(() => {
    void trackHeartbeat();
    if (!isNativeApp()) {
      if (pttBbsSession.getSnapshot().accountState === 'logged_out') {
        const hadOwner = Boolean(pttFavoritesOwnerRef.current);
        clearPttFavorites();
        if (hadOwner) {
          resetAccountFeedState({ reloadHot: true });
        }
      }
      return;
    }

    let active = true;
    let initialHydrationDone = false;
    let isAppActive = typeof document === 'undefined' || document.visibilityState !== 'hidden';
    let dailyAutoLoginTimer: ReturnType<typeof setTimeout> | null = null;
    const isForeground = () =>
      active && isAppActive && (typeof document === 'undefined' || document.visibilityState !== 'hidden');
    const cancelDailyAutoLogin = () => {
      if (dailyAutoLoginTimer !== null) {
        clearTimeout(dailyAutoLoginTimer);
        dailyAutoLoginTimer = null;
      }
    };
    const scheduleDailyAutoLogin = () => {
      // Check `active && isAppActive` (not `document.visibilityState`) here because iOS
      // `didBecomeActive` can fire a frame before WKWebView flips `visibilityState` to visible;
      // the full `isForeground()` check still runs when the 2–5s jitter timer fires.
      if (!initialHydrationDone || !active || !isAppActive || demoMode || !dailyAutoLoginRef.current) {
        return;
      }
      if (dailyAutoLoginTimer !== null) return;
      const delayMs = computeDailyLoginJitterMs();
      dailyAutoLoginTimer = setTimeout(() => {
        dailyAutoLoginTimer = null;
        if (!isForeground() || demoMode || !dailyAutoLoginRef.current) return;
        void pttBbsSession
          .tryDailyAutoLogin({
            isForeground: () => isForeground() && !demoMode && dailyAutoLoginRef.current,
          })
          .catch(() => {});
      }, delayMs);
    };
    cancelDailyAutoLoginRef.current = cancelDailyAutoLogin;

    void pttBbsSession
      .refreshSavedAccounts()
      .then(() => {
        if (!active) return;
        initialHydrationDone = true;
        const snap = pttBbsSession.getSnapshot();
        if (snap.accountState === 'logged_out') {
          const hadOwner = Boolean(pttFavoritesOwnerRef.current);
          clearPttFavorites();
          if (hadOwner) {
            resetAccountFeedState({ reloadHot: true });
          }
          return;
        }
        scheduleDailyAutoLogin();
      })
      .catch(() => {
        initialHydrationDone = true;
      });

    let stateHandle: { remove: () => Promise<void> } | null = null;
    let resumeTrackedTimer: ReturnType<typeof setTimeout> | null = null;
    let resumeTrackedAbort: AbortController | null = null;
    const cancelResumeTrackedCheck = () => {
      if (resumeTrackedTimer !== null) {
        clearTimeout(resumeTrackedTimer);
        resumeTrackedTimer = null;
      }
      if (resumeTrackedAbort) {
        resumeTrackedAbort.abort();
        resumeTrackedAbort = null;
      }
    };
    CapApp.addListener('appStateChange', ({ isActive }) => {
      isAppActive = isActive;
      clearExitBackArm();
      if (isActive) {
        void pttBbsSession.handleAppResume();
        void trackHeartbeat();
        scheduleDailyAutoLogin();
        cancelResumeTrackedCheck();
        if (!demoMode && notifyTrackedUpdatesRef.current) {
          resumeTrackedTimer = setTimeout(() => {
            resumeTrackedTimer = null;
            if (!active || !notifyTrackedUpdatesRef.current) return;
            const ac = new AbortController();
            resumeTrackedAbort = ac;
            const curSel = selectedArticleRef.current;
            void trackedThreadsStore
              .checkForUpdates(trackedOwnerKeyRef.current, {
                over18Confirmed: over18ConfirmedRef.current,
                activeArticleKey: curSel ? `${curSel.board}:${curSel.id}` : null,
                signal: ac.signal,
              })
              .catch(() => {})
              .finally(() => {
                if (resumeTrackedAbort === ac) {
                  resumeTrackedAbort = null;
                }
              });
          }, TRACKED_RESUME_DELAY_MS);
        }
      } else {
        cancelDailyAutoLogin();
        cancelResumeTrackedCheck();
      }
    })
      .then((h) => {
        if (!active) {
          void h.remove().catch(() => {});
        } else {
          stateHandle = h;
        }
      })
      .catch(() => {});
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        cancelDailyAutoLogin();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    return () => {
      active = false;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      cancelDailyAutoLogin();
      if (cancelDailyAutoLoginRef.current === cancelDailyAutoLogin) {
        cancelDailyAutoLoginRef.current = null;
      }
      cancelResumeTrackedCheck();
      stateHandle?.remove().catch(() => {});
    };
  }, [clearPttFavorites, clearExitBackArm]);

  // Unified workspace visibility flags across Phone (< md) and Foldable/Tablet/Desktop (>= md 2-pane)
  const isBrowsing = activeSection === 'hot' || activeSection === 'boards';
  const isMailMobileReader =
    !isDesktopViewport &&
    activeSection === 'mail' &&
    mobileView === 'reader' &&
    selectedArticle !== null;
  const isMobileReader = !isDesktopViewport && mobileView === 'reader' && (isBrowsing || isMailMobileReader);
  const showMailPane = activeSection === 'mail' && !isMailMobileReader;
  const isMasterPaneCollapsed =
    isDesktopViewport &&
    masterPaneCollapsed &&
    isBrowsing &&
    (selectedArticle !== null || articleDetail !== null);
  const isMasterPaneCollapsedRef = useRef(false);
  isMasterPaneCollapsedRef.current = isMasterPaneCollapsed;
  const showBoardsPane =
    isBrowsing &&
    !isMasterPaneCollapsed &&
    activeSection === 'boards' &&
    !boardDrillOpen &&
    (isDesktopViewport || mobileView === 'list');
  const showArticleList =
    isBrowsing &&
    !isMasterPaneCollapsed &&
    (activeSection === 'hot' || boardDrillOpen) &&
    (isDesktopViewport || mobileView === 'list');
  const showArticleReader = (isBrowsing && isDesktopViewport) || isMobileReader;
  const isReaderPushing =
    !isDesktopViewport &&
    readerSwipePhase === 'idle' &&
    navTransition === 'reader-push' &&
    isMobileReader;
  const isBoardPushing =
    !isDesktopViewport &&
    boardSwipePhase === 'idle' &&
    navTransition === 'board-push' &&
    activeSection === 'boards' &&
    boardDrillOpen &&
    mobileView === 'list';
  const isBoardPopping =
    !isDesktopViewport &&
    boardSwipePhase === 'idle' &&
    navTransition === 'board-pop' &&
    activeSection === 'boards' &&
    !boardDrillOpen &&
    mobileView === 'list';
  const isReaderPeeking =
    !isDesktopViewport && (readerSwipePhase !== 'idle' || isReaderPushing) && isMobileReader;
  const isPeekingMailFromReader = isReaderPeeking && isMailMobileReader;
  const isPeekingBoardsFromReader =
    isReaderPeeking && activeSection === 'boards' && !boardDrillOpen;
  const isPeekingBoards =
    (!isDesktopViewport &&
      (boardSwipePhase !== 'idle' || isBoardPushing) &&
      activeSection === 'boards' &&
      boardDrillOpen &&
      mobileView === 'list') ||
    isPeekingBoardsFromReader;
  const isArticleListScope = isBrowsing && (activeSection === 'hot' || boardDrillOpen);
  const isPeekingArticleList =
    isReaderPeeking && !isPeekingBoardsFromReader && !isPeekingMailFromReader;
  // Keep BoardsPanel mounted (hidden) on mobile across the entire Boards section (including while
  // drilled into a board or reading an article inside it) so interactive swipe-back reveals it on
  // frame 0 and scroll position, open favorite folder, and search filter are never lost.
  const mountBoardsPane =
    showBoardsPane ||
    isPeekingBoards ||
    (!isDesktopViewport && activeSection === 'boards');
  const showMobileBottomNav =
    shellLayout.navPlacement === 'bottom' && (!isMobileReader || isReaderPeeking);
  const hasMobileBoardFilterDock =
    !isMdViewport &&
    !composerTarget &&
    showArticleList &&
    !isHotFeed &&
    !requiresOver18 &&
    (articles.length > 0 || Boolean(activeQuery));

  // If the user unfolds a foldable into 2-pane mode (false -> true transition) while reading
  // a tracked article inside 信箱, hand the open article off to the 2-pane workspace so it stays visible.
  const prevIsDesktopForUnfoldRef = useRef(isDesktopViewport);
  useEffect(() => {
    const wasDesktop = prevIsDesktopForUnfoldRef.current;
    prevIsDesktopForUnfoldRef.current = isDesktopViewport;
    if (!wasDesktop && isDesktopViewport && activeSection === 'mail' && mobileView === 'reader' && selectedArticle) {
      handleSelectBookmark(selectedArticle.board, selectedArticle.id, { keepPendingJump: true });
    }
  }, [isDesktopViewport, activeSection, mobileView, selectedArticle, handleSelectBookmark]);
  const prevNavRef = useRef<{
    isDesktopViewport: boolean;
    activeSection: typeof activeSection;
    boardDrillOpen: boolean;
    mobileView: typeof mobileView;
    isMasterPaneCollapsed: boolean;
    boardSwipePhase: SwipeBackPhase;
    readerSwipePhase: SwipeBackPhase;
  } | null>(null);

  useLayoutEffect(() => {
    const prev = prevNavRef.current;
    prevNavRef.current = {
      isDesktopViewport,
      activeSection,
      boardDrillOpen,
      mobileView,
      isMasterPaneCollapsed,
      boardSwipePhase,
      readerSwipePhase,
    };
    if (!prev) return;

    const swipeActive = boardSwipePhase !== 'idle' || readerSwipePhase !== 'idle';
    if (isDesktopViewport || swipeActive) {
      clearNavTransition();
      if (swipeActive) {
        clearCssAnimation(mailContainerRef.current, 'minptt-page-pop-reveal');
        clearCssAnimation(boardsContainerRef.current, 'minptt-page-pop-reveal');
        clearCssAnimation(articleListPaneRef.current, 'minptt-page-pop-reveal');
        clearCssAnimation(mailContainerRef.current, 'minptt-section-in');
        clearCssAnimation(boardsContainerRef.current, 'minptt-section-in');
        clearCssAnimation(articleListPaneRef.current, 'minptt-section-in');
      }
    }

    if (
      prev.isDesktopViewport &&
      isDesktopViewport &&
      prev.isMasterPaneCollapsed &&
      !isMasterPaneCollapsed &&
      prev.activeSection === activeSection
    ) {
      replayCssAnimation(
        showBoardsPane ? boardsContainerRef.current : articleListPaneRef.current,
        'minptt-sidebar-in',
      );
    }

    const wasBrowsing = prev.activeSection === 'hot' || prev.activeSection === 'boards';
    const isNowBrowsing = activeSection === 'hot' || activeSection === 'boards';
    const wasReaderSection = wasBrowsing || prev.activeSection === 'mail';
    const isNowReaderSection = isNowBrowsing || activeSection === 'mail';

    if (prev.activeSection !== activeSection) {
      clearNavTransition();
      if (isNowBrowsing && !swipeActive && (isDesktopViewport || mobileView === 'list')) {
        replayCssAnimation(
          showBoardsPane ? boardsContainerRef.current : articleListPaneRef.current,
          'minptt-section-in',
        );
      } else if (activeSection === 'mail' && !swipeActive && showMailPane) {
        replayCssAnimation(mailContainerRef.current, 'minptt-section-in');
      }
      return;
    }

    if (
      !isDesktopViewport &&
      !prev.isDesktopViewport &&
      wasReaderSection &&
      isNowReaderSection &&
      !swipeActive
    ) {
      if (prev.mobileView === 'list' && mobileView === 'reader') {
        if (!prefersReducedMotion()) {
          startNavTransition('reader-push', 230);
        }
        return;
      }
      if (prev.mobileView === 'reader' && mobileView === 'list') {
        clearNavTransition();
        if (prev.readerSwipePhase === 'idle') {
          replayCssAnimation(
            activeSection === 'mail'
              ? mailContainerRef.current
              : activeSection === 'boards' && !boardDrillOpen
                ? boardsContainerRef.current
                : articleListPaneRef.current,
            'minptt-page-pop-reveal',
          );
        }
        return;
      }
      if (
        activeSection === 'boards' &&
        prev.mobileView === 'list' &&
        mobileView === 'list' &&
        prev.boardDrillOpen !== boardDrillOpen
      ) {
        if (boardDrillOpen) {
          if (!prefersReducedMotion()) {
            startNavTransition('board-push', 230);
          }
        } else if (prev.boardSwipePhase === 'idle') {
          if (!prefersReducedMotion()) {
            startNavTransition('board-pop', 200);
          }
        } else {
          clearNavTransition();
        }
      }
    }
  }, [
    isDesktopViewport,
    activeSection,
    boardDrillOpen,
    mobileView,
    isMasterPaneCollapsed,
    boardSwipePhase,
    readerSwipePhase,
    showBoardsPane,
    showMailPane,
    clearNavTransition,
    startNavTransition,
  ]);
  const isSelectedArticleLoaded = Boolean(
    selectedArticle &&
      articleDetail &&
      articleDetail.board.toLowerCase() === selectedArticle.board.toLowerCase() &&
      articleDetail.id === selectedArticle.id,
  );

  useLiveArticlePolling({
    liveModeActive,
    selectedArticle,
    isSelectedArticleLoaded,
    showArticleReader,
    settings,
    articleBgPollAbortRef,
    articleDetailRef,
    applyPolledPushDelta,
    loadArticle,
  });

  // Reset pending double-back exit confirmation whenever the user navigates or changes view state.
  useEffect(() => {
    clearExitBackArm();
  }, [
    activeSection,
    selectedBoard,
    selectedArticle,
    boardDrillOpen,
    boardTab,
    hotMode,
    mobileView,
    activeQuery,
    masterPaneCollapsed,
    loginOpen,
    composerTarget,
    clearExitBackArm,
  ]);

  // Android hardware / gesture back button handling in Capacitor native shell.
  // Registered ONCE on mount via a ref so rapid back presses never hit an
  // unregister/re-register gap; at the root screen requires a second back press
  // within EXIT_BACK_CONFIRM_WINDOW_MS before calling CapApp.exitApp().
  const backHandlerRef = useRef<() => void>(() => {});
  backHandlerRef.current = () => {
    if (dispatchBackButton()) {
      clearExitBackArm();
      return;
    }

    const handleRootBackExit = () => {
      const now = Date.now();
      const last = lastExitBackAtRef.current;
      if (last !== null && now - last >= 0 && now - last < EXIT_BACK_CONFIRM_WINDOW_MS) {
        lastExitBackAtRef.current = null;
        toastStore.dismissByText(EXIT_BACK_PROMPT_MESSAGE);
        void CapApp.exitApp().catch(() => {});
        return;
      }
      lastExitBackAtRef.current = now;
      showGlobalToast(EXIT_BACK_PROMPT_MESSAGE, 'info', EXIT_BACK_CONFIRM_WINDOW_MS);
    };

    const isBoardsRoot = settings.startupPage !== 'hot';
    if (activeSection === 'mail' && !isDesktopViewportRef.current && mobileView === 'reader') {
      clearExitBackArm();
      handleReaderBack();
      return;
    }
    if (activeSection === 'mail' || activeSection === 'settings') {
      clearExitBackArm();
      if (selectedBoard === HOT_ARTICLES_BOARD) {
        if (isBoardsRoot && deferInitialHotFetchRef.current) {
          setActiveSection('boards');
          setBoardDrillOpen(false);
        } else {
          setActiveSection('hot');
          setBoardDrillOpen(false);
        }
      } else {
        setActiveSection('boards');
      }
      return;
    }
    if (isDesktopViewportRef.current) {
      if (isMasterPaneCollapsedRef.current) {
        clearExitBackArm();
        setMasterPaneCollapsed(false);
        return;
      }
      if (activeSection === 'boards') {
        if (boardDrillOpen) {
          clearExitBackArm();
          if (activeQuery) {
            handleSearchInBoard('');
          } else {
            setBoardDrillOpen(false);
          }
          return;
        }
        if (!isBoardsRoot) {
          clearExitBackArm();
          if (selectedBoard !== HOT_ARTICLES_BOARD || deferInitialHotFetchRef.current) {
            handleSelectBoard(HOT_ARTICLES_BOARD);
          } else {
            setActiveQuery('');
            setActiveSection('hot');
          }
          return;
        }
      } else if (activeQuery) {
        clearExitBackArm();
        handleSearchInBoard('');
        return;
      }
      handleRootBackExit();
      return;
    }
    if (mobileView === 'reader') {
      clearExitBackArm();
      handleReaderBack();
    } else if (activeSection === 'boards') {
      if (boardDrillOpen) {
        clearExitBackArm();
        if (activeQuery) {
          handleSearchInBoard('');
        } else {
          setBoardDrillOpen(false);
        }
      } else if (isBoardsRoot) {
        handleRootBackExit();
      } else if (selectedBoard !== HOT_ARTICLES_BOARD || deferInitialHotFetchRef.current) {
        clearExitBackArm();
        handleSelectBoard(HOT_ARTICLES_BOARD);
      } else {
        clearExitBackArm();
        setActiveQuery('');
        setActiveSection('hot');
      }
    } else if (activeQuery) {
      clearExitBackArm();
      handleSearchInBoard('');
    } else {
      handleRootBackExit();
    }
  };

  // Native deep links (Android web links for www.ptt.cc / ptt.cc):
  // Registered once on mount via a ref; deduplicates the cold-start overlap where Capacitor
  // can deliver the same launch URI through both getLaunchUrl() and a retained appUrlOpen event.
  const HANDLED_LAUNCH_URL_KEY = 'minptt_handled_launch_url';
  const lastHandledDeepLinkRef = useRef<{ url: string; at: number } | null>(null);
  const handleIncomingDeepLinkRef = useRef<(rawUrl: string | null | undefined) => void>(() => {});
  handleIncomingDeepLinkRef.current = (rawUrl) => {
    if (!rawUrl || typeof rawUrl !== 'string') return;
    const now = Date.now();
    const last = lastHandledDeepLinkRef.current;
    if (last && last.url === rawUrl && now - last.at < 1500) {
      return;
    }
    const parsed = parsePttDeepLinkUrl(rawUrl);
    if (!parsed) {
      // Unsupported PTT paths caught by the Android /bbs/ intent filter (e.g. search, hotboards)
      // are handed off to an external browser (scoped away from MinPtt) instead of being dropped.
      if (isPttWebUrl(rawUrl) && typeof PttNative.openBrowser === 'function') {
        lastHandledDeepLinkRef.current = { url: rawUrl, at: now };
        void PttNative.openBrowser({ url: rawUrl }).catch((err: unknown) => {
          const code =
            err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
              ? (err as { code: string }).code
              : undefined;
          showGlobalToast(
            code === 'NO_BROWSER'
              ? '此連結不支援於 MinPtt 內開啟，且找不到可用的外部瀏覽器'
              : '無法於外部瀏覽器開啟此連結',
            'info',
          );
        });
      }
      return;
    }
    lastHandledDeepLinkRef.current = { url: rawUrl, at: now };
    deferInitialHotFetchRef.current = false;
    clearExitBackArm();
    setLoginOpen(false);
    setMasterPaneCollapsed(false);
    if (parsed.article) {
      handleSelectBookmark(parsed.article.board, parsed.article.id);
    } else {
      handleSelectBoard(parsed.board);
    }
  };

  useEffect(() => {
    if (!isNativeApp()) return;
    let active = true;
    let receivedLiveAppUrl = false;
    let handle: { remove: () => Promise<void> } | null = null;
    CapApp.addListener('appUrlOpen', ({ url }) => {
      receivedLiveAppUrl = true;
      handleIncomingDeepLinkRef.current(url);
    })
      .then((h) => {
        if (!active) {
          void h.remove().catch(() => {});
        } else {
          handle = h;
        }
      })
      .catch(() => {});
    if (typeof CapApp.getLaunchUrl === 'function') {
      CapApp.getLaunchUrl()
        .then((res) => {
          const launchUrl = res?.url;
          if (!active || !launchUrl) return;
          let alreadyHandled = false;
          try {
            alreadyHandled = window.sessionStorage.getItem(HANDLED_LAUNCH_URL_KEY) === launchUrl;
            window.sessionStorage.setItem(HANDLED_LAUNCH_URL_KEY, launchUrl);
          } catch {
            // Ignore restricted sessionStorage
          }
          if (receivedLiveAppUrl || alreadyHandled) return;
          handleIncomingDeepLinkRef.current(launchUrl);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
      handle?.remove().catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!isNativeApp()) return;
    let active = true;
    let handle: { remove: () => Promise<void> } | null = null;
    CapApp.addListener('backButton', () => {
      backHandlerRef.current();
    })
      .then((h) => {
        if (!active) {
          void h.remove().catch(() => {});
        } else {
          handle = h;
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      handle?.remove().catch(() => {});
    };
  }, []);

  const [readerRefreshResetSeq, setReaderRefreshResetSeq] = useState(0);
  const handleShortcutRefreshArticle = useCallback(
    (board: string, articleId: string) => {
      setReaderRefreshResetSeq((n) => n + 1);
      return loadArticle(board, articleId, { refresh: true });
    },
    [loadArticle],
  );

  useGlobalKeyboardShortcuts({
    articles,
    selectedArticle,
    selectedArticleKey,
    selectedBoard,
    activeQuery,
    activeSection,
    boardDrillOpen,
    isMasterPaneCollapsed,
    showArticleList,
    showArticleReader,
    loginOpen,
    composerTarget,
    articleListPaneRef,
    handleSelectArticle,
    loadArticle,
    onRefreshArticle: handleShortcutRefreshArticle,
    loadBoard,
  });

  const activeBoardInfo = useMemo(
    () => hotBoards.find((b) => b.name.toLowerCase() === selectedBoard.toLowerCase()),
    [hotBoards, selectedBoard],
  );

  const handleRefreshHotBoards = useCallback(() => loadHot(true), [loadHot]);
  const handleRefreshCurrentBoard = useCallback(
    () => loadBoard(selectedBoardRef.current, { query: activeQueryRef.current, refresh: true }),
    [loadBoard],
  );
  const handleRefreshFavoritesForPanel = useCallback(
    async (opts?: { force?: boolean }) => {
      await refreshFavorites({ ...opts, userInitiated: true });
    },
    [refreshFavorites],
  );

  const boardsScrollTopByTabRef = useRef<Partial<Record<BoardTab, number>>>({});

  const boardsPanelProps = useMemo(
    () => ({
      hotBoards,
      loadingHot,
      hotError,
      syncingFavorites,
      selectedBoard,
      activeTab: boardTab,
      onTabChange: setBoardTab,
      scrollTopByTabRef: boardsScrollTopByTabRef,
      onSelectBoard: handleSelectBoard,
      onSelectBookmark: handleOpenFromBoardsPanel,
      onRefreshHot: handleRefreshHotBoards,
      onRefreshFavorites: handleRefreshFavoritesForPanel,
    }),
    [
      hotBoards,
      loadingHot,
      hotError,
      syncingFavorites,
      selectedBoard,
      boardTab,
      handleSelectBoard,
      handleOpenFromBoardsPanel,
      handleRefreshHotBoards,
      handleRefreshFavoritesForPanel,
    ],
  );

  const handleSelectHotNav = useCallback(() => {
    const wasCollapsed = isMasterPaneCollapsedRef.current;
    setMasterPaneCollapsed(false);
    const needsDeferredLoad =
      selectedBoard === HOT_ARTICLES_BOARD && deferInitialHotFetchRef.current;
    if (needsDeferredLoad) {
      deferInitialHotFetchRef.current = false;
      resetBoardFeedState(HOT_ARTICLES_BOARD);
      void loadBoard(HOT_ARTICLES_BOARD, { query: activeQueryRef.current, refresh: false });
    }
    if (activeSection === 'hot' && selectedBoard === HOT_ARTICLES_BOARD) {
      if (!isDesktopViewportRef.current && mobileViewRef.current === 'reader') {
        setMobileView('list');
        clearArticleSelection();
      } else if (!needsDeferredLoad && !wasCollapsed) {
        setListScrollTopTick((n) => n + 1);
      }
    } else if (selectedBoard !== HOT_ARTICLES_BOARD) {
      handleSelectBoard(HOT_ARTICLES_BOARD);
    } else {
      const leavingReader = !isDesktopViewportRef.current && mobileViewRef.current === 'reader';
      setActiveSection('hot');
      setBoardDrillOpen(false);
      setMobileView('list');
      if (leavingReader) {
        clearArticleSelection();
      }
    }
  }, [activeSection, selectedBoard, handleSelectBoard, resetBoardFeedState, loadBoard, clearArticleSelection]);

  const handleBrandClick = useCallback(() => {
    setMasterPaneCollapsed(false);
    if (selectedBoard === HOT_ARTICLES_BOARD && deferInitialHotFetchRef.current) {
      deferInitialHotFetchRef.current = false;
      resetBoardFeedState(HOT_ARTICLES_BOARD);
      void loadBoard(HOT_ARTICLES_BOARD, { query: activeQueryRef.current, refresh: false });
    }
    if (selectedBoard !== HOT_ARTICLES_BOARD) {
      handleSelectBoard(HOT_ARTICLES_BOARD);
    } else {
      const leavingReader = !isDesktopViewportRef.current && mobileViewRef.current === 'reader';
      setActiveSection('hot');
      setBoardDrillOpen(false);
      setMobileView('list');
      if (leavingReader) {
        clearArticleSelection();
      }
      setListScrollTopTick((n) => n + 1);
    }
  }, [selectedBoard, handleSelectBoard, resetBoardFeedState, loadBoard, clearArticleSelection]);

  const hasSettingsUpdateBadge =
    !demoMode && appUpdate.enabled && Boolean(appUpdate.hasUpdate ?? appUpdate.update);

  // ONE shared 4-tab navigation model driving Mobile Bottom Nav & Tablet/Desktop Left Rail
  const navItems = useMemo(
    () => [
      {
        id: 'hot' as const,
        label: '熱門',
        icon: Flame,
        active: activeSection === 'hot',
        dotClassName: undefined as string | undefined,
        dotLabel: undefined as string | undefined,
        onClick: handleSelectHotNav,
      },
      {
        id: 'boards' as const,
        label: '看板',
        icon: Compass,
        active: activeSection === 'boards',
        dotClassName: undefined as string | undefined,
        dotLabel: undefined as string | undefined,
        onClick: () => {
          const wasCollapsed = isMasterPaneCollapsedRef.current;
          setMasterPaneCollapsed(false);
          if (activeSection === 'boards' && !boardDrillOpen) {
            if (!isDesktopViewportRef.current && mobileViewRef.current === 'reader') {
              setMobileView('list');
              clearArticleSelection();
            } else if (!wasCollapsed) {
              boardsScrollTopByTabRef.current[boardTab] = 0;
              boardsContainerRef.current
                ?.querySelector('.overflow-y-auto')
                ?.scrollTo({ top: 0, behavior: getScrollBehavior() });
            }
          } else if (activeSection === 'boards' && wasCollapsed) {
            // Un-collapse back to the active drilled board instead of throwing away board context
          } else {
            const leavingReader = !isDesktopViewportRef.current && mobileViewRef.current === 'reader';
            setActiveSection('boards');
            setBoardDrillOpen(false);
            setMobileView('list');
            if (leavingReader) {
              clearArticleSelection();
            }
          }
        },
      },
      {
        id: 'mail' as const,
        label: '信箱',
        icon: Mail,
        active: activeSection === 'mail',
        dotClassName: (() => {
          const hasTracked = Boolean(
            settings.notifyTrackedUpdates &&
              (!demoMode || isDemoMailPreview) &&
              trackedBadge.unreadThreadCount > 0,
          );
          if (unreadMailCount > 0 || hasTracked) {
            return 'bg-rose-400 ring-2 ring-[var(--bg-surface)]';
          }
          return undefined;
        })(),
        dotLabel: (() => {
          const hasTracked = Boolean(
            settings.notifyTrackedUpdates &&
              (!demoMode || isDemoMailPreview) &&
              trackedBadge.unreadThreadCount > 0,
          );
          if (unreadMailCount > 0 && hasTracked) return '有未讀站內信與追蹤新推文';
          if (unreadMailCount > 0) return '有未讀站內信';
          if (hasTracked) return '追蹤的文章有新推文';
          return undefined;
        })(),
        onClick: () => {
          setMasterPaneCollapsed(false);
          if (!isDesktopViewportRef.current && mobileViewRef.current === 'reader') {
            setMobileView('list');
            clearArticleSelection();
          } else {
            setMobileView('list');
          }
          if (activeSection !== 'mail') {
            const hasTrackedUnread = Boolean(
              settings.notifyTrackedUpdates &&
                (!demoMode || isDemoMailPreview) &&
                trackedBadge.unreadThreadCount > 0,
            );
            const nextTab: MailSubTab =
              unreadMailCount > 0 ? 'inbox' : hasTrackedUnread ? 'tracked' : lastMailTabRef.current;
            setMailInitialTab(nextTab);
            lastMailTabRef.current = nextTab;
          }
          setActiveSection('mail');
        },
      },
      {
        id: 'settings' as const,
        label: '設定',
        icon: Settings,
        active: activeSection === 'settings',
        dotClassName: hasSettingsUpdateBadge
          ? 'bg-[var(--accent-strong)] ring-2 ring-[var(--bg-surface)]'
          : undefined,
        dotLabel: hasSettingsUpdateBadge ? '有新版本可更新' : undefined,
        onClick: () => {
          if (
            !isDesktopViewportRef.current &&
            activeSection === 'mail' &&
            mobileViewRef.current === 'reader'
          ) {
            setMobileView('list');
            clearArticleSelection();
          }
          setMasterPaneCollapsed(false);
          setActiveSection('settings');
        },
      },
    ],
    [
      activeSection,
      boardDrillOpen,
      boardTab,
      unreadMailCount,
      demoMode,
      isDemoMailPreview,
      settings.notifyTrackedUpdates,
      trackedBadge,
      hasSettingsUpdateBadge,
      handleSelectHotNav,
      clearArticleSelection,
    ],
  );

  const accountStatusLabel = demoMode
    ? '試用版 · 下載 App'
    : bbs.accountState === 'connected'
      ? `${bbs.effectiveUsername || 'PTT 帳號'}（已連線）`
      : bbs.accountState === 'reconnecting'
        ? 'PTT 自動重連中…'
        : bbs.accountState === 'offline_ready'
          ? `${bbs.effectiveUsername || 'PTT'} · 待機`
          : '登入 PTT 帳號';

  const isTrailingRail = shellLayout.navPlacement === 'trailing';
  const isLeftRail = shellLayout.navPlacement === 'left';
  const isNativeVerticalBar =
    iosLayoutTraits.verticalBarEdge === 'trailing' ||
    iosLayoutTraits.verticalBarEdge === 'leading';
  const masterPaneWidthClass = shellLayout.isCompactTwoPane
    ? COMPACT_TWO_PANE_MASTER_WIDTH_CLASS
    : DESKTOP_MASTER_PANE_WIDTH_CLASS;
  const sideRailBaseWidthRem = shellLayout.isSlimSideRail ? '3.5rem' : '4.5rem';
  const sideRailStyle: React.CSSProperties | undefined = isNativeVerticalBar
    ? undefined
    : {
        width: isTrailingRail
          ? `calc(${sideRailBaseWidthRem} + env(safe-area-inset-right, 0px))`
          : `calc(${sideRailBaseWidthRem} + env(safe-area-inset-left, 0px))`,
      };
  const useCompactRailChrome = shellLayout.isSlimSideRail && !isNativeVerticalBar;
  const sideRailNode = shellLayout.hasSideRail ? (
    <AppSideRail
      shellLayout={shellLayout}
      isNativeVerticalBar={isNativeVerticalBar}
      isTrailingRail={isTrailingRail}
      useCompactRailChrome={useCompactRailChrome}
      sideRailStyle={sideRailStyle}
      navItems={navItems}
      demoMode={demoMode}
      bbs={bbs}
      accountStatusLabel={accountStatusLabel}
      handleBrandClick={handleBrandClick}
      openLoginModal={openLoginModal}
    />
  ) : null;

  return (
    <div
      data-app-shell="true"
      className="flex h-full w-full flex-col overflow-hidden bg-[var(--bg-app)]"
    >
      {CAN_USE_DEMO_SNAPSHOT && <DemoBanner />}
      <PwaInstallPrompt />

      {/* Unified Shell (workspace + mobile bottom nav) so interactive reader swipe-back spans both */}
      <div
        data-app-workspace="true"
        className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
      {/* Main Unified Responsive Workspace */}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {/* Left Navigation Rail (Tablet / Desktop / Leading Split View) */}
        {isLeftRail && sideRailNode}

        {/* Panes Stage (isolated relative stacking context so swipe-back never overlaps side rails) */}
        <div
          className={`${
            isReaderPeeking && !shellLayout.hasSideRail
              ? 'overflow-visible'
              : 'relative overflow-hidden'
          } flex min-h-0 min-w-0 flex-1`}
        >

        {/* Single Inline Mail Workspace (shared across Phone, Foldable, Tablet & Desktop) */}
        {activeSection === 'mail' && (
          <div
            ref={mailContainerRef}
            data-testid="mail-pane"
            aria-hidden={!showMailPane ? true : undefined}
            className={
              showMailPane
                ? `${isTrailingRail ? 'pl-safe' : isLeftRail ? 'pr-safe' : 'pl-safe pr-safe'} flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden`
                : isPeekingMailFromReader
                  ? `${isTrailingRail ? 'pl-safe' : isLeftRail ? 'pr-safe' : 'pl-safe pr-safe'} pointer-events-none relative z-0 flex min-h-0 min-w-0 w-full flex-1 flex-col overflow-hidden bg-[var(--bg-app)]${isReaderPushing ? ' minptt-underlay-push' : ''}`
                  : 'hidden'
            }
          >
            <ErrorBoundary
              variant="panel"
              title="站內信箱載入失敗"
              resetKey={`mail-panel-${activeAccountKey}`}
            >
              <Suspense fallback={<LazyPanelFallback />}>
                <MailPanel
                  key={activeAccountKey}
                  onOpenLogin={handleOpenDefaultLogin}
                  onUnreadCountChange={setUnreadMailCount}
                  composePrefill={mailPrefill}
                  onConsumePrefill={handleConsumeMailPrefill}
                  initialTab={mailInitialTab}
                  onTabChange={handleMailTabChange}
                  over18Confirmed={settings.over18Confirmed}
                  activeArticleKey={showArticleReader ? selectedArticleKey : null}
                  isVisible={showMailPane}
                  isPeeking={isPeekingMailFromReader}
                  hasBottomNav={shellLayout.navPlacement === 'bottom'}
                  onOpenTrackedArticle={handleOpenTrackedArticle}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        )}

        {/* Single Inline Settings Workspace (shared across Phone, Foldable, Tablet & Desktop) */}
        {activeSection === 'settings' && (
          <div
            data-testid="settings-pane"
            className={`${isTrailingRail ? 'pl-safe' : isLeftRail ? 'pr-safe' : 'pl-safe pr-safe'} minptt-section-in flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden`}
          >
            <ErrorBoundary variant="panel" title="設定畫面載入失敗" resetKey="settings-panel">
              <Suspense fallback={<LazyPanelFallback />}>
                <SettingsPanel
                  onOpenLogin={handleOpenDefaultLogin}
                  onAddAccount={handleOpenAddAccount}
                  appUpdate={settingsAppUpdate}
                  canUseTwoPane={canUseTwoPane}
                  isTwoPane={isDesktopViewport}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        )}

        {/* Single Boards Panel (2-Pane: shared fluid master pane when browsing boards; Mobile: fullscreen) */}
        {mountBoardsPane && (
          <aside
            ref={boardsContainerRef}
            data-testid="boards-pane"
            aria-hidden={!showBoardsPane ? true : undefined}
            className={
              showBoardsPane
                ? `${
                    isDesktopViewport
                      ? isLeftRail
                        ? ''
                        : 'pl-safe '
                      : isTrailingRail
                        ? 'pl-safe '
                        : isLeftRail
                          ? 'pr-safe '
                          : 'pl-safe pr-safe '
                  }flex min-h-0 min-w-0 flex-col overflow-hidden border-[var(--border-subtle)] ${
                    isDesktopViewport
                      ? `${masterPaneWidthClass} shrink-0 border-r`
                      : `w-full flex-1${isBoardPopping ? ' minptt-underlay-pop' : ''}`
                  }`
                : isPeekingBoards
                  ? `${isTrailingRail ? 'pl-safe ' : isLeftRail ? 'pr-safe ' : 'pl-safe pr-safe '}pointer-events-none ${isPeekingBoardsFromReader ? 'relative z-0 flex-1' : 'absolute inset-0 z-0'} flex min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-app)]${isBoardPushing || (isReaderPushing && isPeekingBoardsFromReader) ? ' minptt-underlay-push' : ''}`
                  : 'hidden'
            }
          >
            <ErrorBoundary
              variant="panel"
              title="看板列表載入失敗"
              resetKey={`boards-panel-${selectedBoard}`}
              onReset={() => void boardsPanelProps.onRefreshHot()}
            >
              <BoardsPanel
                {...boardsPanelProps}
                isVisible={showBoardsPane}
                isPeeking={isPeekingBoards}
                isTwoPane={isDesktopViewport}
                hasBottomNav={shellLayout.navPlacement === 'bottom'}
              />
            </ErrorBoundary>
          </aside>
        )}
        {((isPeekingBoards && !isPeekingBoardsFromReader) || isBoardPopping) && (
          <div
            ref={boardsScrimRef}
            data-testid="boards-swipe-scrim"
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 z-10 bg-black ${
              isBoardPushing ? 'minptt-scrim-in' : isBoardPopping ? 'minptt-scrim-out' : ''
            }`}
            style={boardSwipePhase !== 'idle' ? { opacity: SWIPE_BACK_SCRIM_MAX_OPACITY } : undefined}
          />
        )}

        {/* Article List Pane (2-Pane: shared fluid master pane matching BoardsPanel; Mobile: full-width) */}
        <section
          ref={articleListPaneRef}
          data-testid="article-list-pane"
          aria-hidden={!showArticleList ? true : undefined}
          className={`${
            isDesktopViewport
              ? isLeftRail
                ? ''
                : 'pl-safe '
              : isTrailingRail
                ? 'pl-safe '
                : isLeftRail
                  ? 'pr-safe '
                  : 'pl-safe pr-safe '
          }h-full min-w-0 shrink-0 overflow-hidden border-[var(--border-subtle)] ${
            isDesktopViewport ? 'border-r' : ''
          } ${
            showArticleList
              ? isDesktopViewport
                ? `block ${masterPaneWidthClass}`
                : isPeekingBoards
                  ? `swipe-back-surface-active ${isBoardPushing ? 'minptt-page-push-in ' : ''}absolute inset-0 z-20 block w-full bg-[var(--bg-app)]`
                  : 'block w-full'
              : isPeekingArticleList
                ? `pointer-events-none relative z-0 block w-full bg-[var(--bg-app)]${isReaderPushing ? ' minptt-underlay-push' : ''}`
                : isBoardPopping
                  ? 'pointer-events-none swipe-back-surface-active minptt-page-pop-out absolute inset-0 z-20 block w-full bg-[var(--bg-app)]'
                  : 'hidden'
          }`}
        >
          <ErrorBoundary
            variant="panel"
            title="文章列表載入失敗"
            resetKey={`article-list-${selectedBoard}:${activeQuery}`}
            onReset={() => void loadBoard(selectedBoard, { query: activeQuery, refresh: true })}
          >
          <ArticleList
            board={selectedBoard}
            boardTitle={activeBoardInfo?.title}
            articles={articles}
            pinnedArticles={pinnedArticles}
            isTwoPane={isDesktopViewport}
            hasBottomNav={shellLayout.navPlacement === 'bottom'}
            selectedArticleKey={
              (isDesktopViewport && isArticleListScope) || isPeekingArticleList
                ? selectedArticleKey
                : null
            }
            activeReaderArticleKey={isMobileReader && isArticleListScope ? selectedArticleKey : null}
            loading={loadingBoard}
            loadingMore={loadingMore}
            loadMoreError={loadMoreError}
            error={boardError}
            requiresOver18={requiresOver18}
            activeQuery={activeQuery}
            hasMore={!isHotFeed && Boolean(prevPage)}
            showBackButton={!isHotFeed}
            isHotFeed={isHotFeed}
            hotMode={hotMode}
            hotMeta={hotMeta}
            hotBoards={hotBoards}
            hasPendingHotUpdate={isHotFeed && pendingHotUpdate !== null}
            isVisible={showArticleList}
            isPeeking={isPeekingArticleList || isBoardPopping}
            canSwipeBackToBoards={
              !isDesktopViewport && activeSection === 'boards' && boardDrillOpen && mobileView === 'list'
            }
            swipeBackHost={boardSwipeBackHost}
            scrollToTopSignal={listScrollTopTick}
            onHotModeChange={handleHotModeChange}
            onApplyPendingHotUpdate={handleApplyPendingHotUpdate}
            onScrollTopChange={handleFeedScrollTopChange}
            onOpenBoardsDrawer={handleOpenBoardsDrawer}
            onOpenBoard={handleSelectBoard}
            onSelectArticle={handleSelectArticle}
            onRefresh={handleRefreshCurrentBoard}
            onLoadMore={loadMoreArticles}
            onSearch={handleSearchInBoard}
            onConfirmOver18={handleConfirmOver18}
            onComposePost={handleComposePost}
            onEditArticle={handleEditArticleFromList}
            onJumpToArticle={handleSelectBookmark}
            onArticleDeleted={handleArticleDeleted}
            onNotify={handleNotify}
          />
          </ErrorBoundary>
        </section>

        {/* Article Reader Pane (Foldable/Tablet/Desktop: flex-1; Mobile: fullscreen when reader is active) */}
        <main
          ref={articleReaderPaneRef}
          data-testid="article-reader-pane"
          className={
            showArticleReader
              ? isReaderPeeking
                ? `${isTrailingRail ? 'pl-safe ' : isLeftRail ? 'pr-safe ' : 'pl-safe pr-safe '}swipe-back-surface-active ${isReaderPushing ? 'minptt-page-push-in ' : ''}absolute inset-0 z-30 block h-full w-full min-w-0 bg-[var(--bg-app)]`
                : `${
                    isDesktopViewport
                      ? isTrailingRail
                        ? isMasterPaneCollapsed
                          ? 'pl-safe '
                          : ''
                        : 'pr-safe '
                      : isTrailingRail
                        ? 'pl-safe '
                        : isLeftRail
                          ? 'pr-safe '
                          : 'pl-safe pr-safe '
                  }block h-full w-full min-w-0 flex-1`
              : 'hidden h-full min-w-0 flex-1'
          }
        >
          <ErrorBoundary
            variant="panel"
            title="文章內容顯示失敗"
            resetKey={selectedArticleKey ?? 'empty'}
            onBack={isMobileReader ? handleReaderBack : undefined}
            onReset={() => {
              setArticleDetail(null);
              setArticleError(null);
              if (selectedArticle) {
                void loadArticle(selectedArticle.board, selectedArticle.id, { refresh: true });
              }
            }}
          >
            {(showArticleReader || selectedArticle !== null) && (
              <Suspense fallback={<LazyPanelFallback />}>
                <ArticleReader
                  article={articleDetail}
                  preview={selectedArticlePreview}
                  loading={loadingArticle}
                  error={articleError}
                  requiresOver18={articleRequiresOver18}
                  onConfirmOver18={handleConfirmOver18}
                  showBackButton={isMobileReader}
                  preferCompactDock={!isDesktopViewport}
                  canToggleMasterPane={
                    isDesktopViewport && isBrowsing && Boolean(selectedArticle || articleDetail)
                  }
                  masterPaneCollapsed={isMasterPaneCollapsed}
                  onToggleMasterPane={handleToggleMasterPane}
                  isVisible={showArticleReader}
                  swipeBackHost={readerSwipeBackHost}
                  onBack={handleReaderBack}
                  initialJump={pendingArticleJump}
                  onConsumeInitialJump={handleConsumeInitialJump}
                  onRefresh={handleRefreshSelectedArticle}
                  refreshResetSeq={readerRefreshResetSeq}
                  onBbsTailSync={handleCurrentArticleBbsTailSync}
                  onLiveModeChange={setLiveModeActive}
                  onPushCommitted={handleArticlePushCommitted}
                  rememberedMyVote={rememberedMyVote}
                  onRatingChanged={handleArticleRatingChanged}
                  onSearchInBoard={handleSearchInBoard}
                  onSelectBoard={handleSelectBoard}
                  onJumpToArticle={handleJumpToArticleFromReader}
                  onSwitchArticleInReader={handleSwitchArticleInReader}
                  sameThreadArticles={sameThreadSeedArticles}
                  onComposeReply={handleComposeReply}
                  onEditArticle={handleEditArticleFromReader}
                  onSendMailToUser={handleSendMailToUser}
                  onArticleDeleted={handleArticleDeleted}
                  onNotify={handleNotify}
                  onOpenLogin={handleOpenDefaultLogin}
                />
              </Suspense>
            )}
          </ErrorBoundary>
        </main>
        {isReaderPeeking && shellLayout.hasSideRail && (
          <div
            ref={readerScrimRef}
            data-testid="reader-swipe-scrim"
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 z-20 bg-black ${
              isReaderPushing ? 'minptt-scrim-in' : ''
            }`}
            style={readerSwipePhase !== 'idle' ? { opacity: SWIPE_BACK_SCRIM_MAX_OPACITY } : undefined}
          />
        )}
        </div>

        {/* Trailing Right Navigation Rail (iPhone Duo vertical bar on right edge) */}
        {isTrailingRail && sideRailNode}
      </div>

      {isReaderPeeking && !shellLayout.hasSideRail && (
        <div
          ref={readerScrimRef}
          data-testid="reader-swipe-scrim"
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 z-20 bg-black ${
            isReaderPushing ? 'minptt-scrim-in' : ''
          }`}
          style={readerSwipePhase !== 'idle' ? { opacity: SWIPE_BACK_SCRIM_MAX_OPACITY } : undefined}
        />
      )}

      {/* Mobile Bottom Navigation Bar (< md, exact same 4 shared navItems) */}
      {showMobileBottomNav && (
        <nav
          aria-label="主導覽列"
          data-testid="mobile-bottom-nav"
          className={`pb-safe-nav pl-safe pr-safe grid grid-cols-4 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-md ${
            isReaderPeeking ? 'pointer-events-none relative z-10' : ''
          }`}
        >
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={item.active ? 'page' : undefined}
              aria-label={item.dotLabel ? `${item.label}（${item.dotLabel}）` : undefined}
              title={item.dotLabel ? `${item.label}（${item.dotLabel}）` : undefined}
              onClick={item.onClick}
              className={`relative flex flex-col items-center justify-center gap-0.5 pt-2 pb-1 text-[0.65625rem] font-medium transition active:scale-95 ${
                item.active ? 'text-[var(--accent-strong)]' : 'text-[var(--text-muted)]'
              }`}
            >
              <div className="relative">
                <item.icon className="h-5 w-5" />
                {item.dotClassName && (
                  <span
                    data-testid={`${item.id}-nav-dot`}
                    aria-hidden="true"
                    className={`absolute -right-1 -top-0.5 h-2 w-2 rounded-full ${item.dotClassName}`}
                  />
                )}
              </div>
              <span className="max-w-full truncate px-1">{item.label}</span>
            </button>
          ))}
        </nav>
      )}
      </div>

      {/* Dismissible Self-Update Notification Banner (DCE-stripped on Play Store / App Store / Demo) */}
      {AppUpdateHost && (
        <ErrorBoundary fallback={null}>
          <React.Suspense fallback={null}>
            <AppUpdateHost
              yieldOnMobile={isMobileReader || activeSection === 'settings'}
              navPlacement={shellLayout.navPlacement}
              isNativeVerticalBar={isNativeVerticalBar}
              isSlimSideRail={shellLayout.isSlimSideRail}
              extraBottomOffset={hasMobileBoardFilterDock}
              onStateChange={setAppUpdate}
            />
          </React.Suspense>
        </ErrorBoundary>
      )}

      {/* Unified Toast Host (single instance, isolated from shell re-renders) */}
      <ToastHost
        hasSideRail={shellLayout.hasSideRail}
        navPlacement={shellLayout.navPlacement}
        isNativeVerticalBar={isNativeVerticalBar}
        extraBottomOffset={hasMobileBoardFilterDock}
      />

      {/* Modals (code-split via React.lazy & isolated ErrorBoundary + Suspense boundaries) */}
      {composerTarget && (
        <ErrorBoundary
          variant="modal"
          title="發文編輯器載入失敗"
          onClose={() => setComposerTarget(null)}
        >
          <Suspense fallback={<LazyModalFallback />}>
            <PostComposerModal
              target={composerTarget}
              onClose={() => setComposerTarget(null)}
              onOpenLogin={() => openLoginModal('default')}
              onPublished={handleArticlePublished}
              onEdited={handleArticleEdited}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      {loginOpen && (
        <ErrorBoundary
          variant="modal"
          title="登入視窗載入失敗"
          onClose={closeLoginModal}
        >
          <Suspense fallback={<LazyModalFallback />}>
            <LoginModal
              open={loginOpen}
              initialMode={loginModalMode}
              onClose={closeLoginModal}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <AppStoreProvider>
        <MinPttAppShell />
      </AppStoreProvider>
    </ToastProvider>
  );
}
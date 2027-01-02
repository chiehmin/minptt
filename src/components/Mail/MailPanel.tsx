import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  CheckCheck,
  Download,
  Loader2,
  Mail,
  MailOpen,
  PenSquare,
  RefreshCw,
} from 'lucide-react';
import type { MailDetail, MailSummary } from '../../../shared/types';
import { pttBbsSession } from '../../backend';
import { useBbsSessionSelector } from '../../hooks/useBbsSession';
import { useAppModeration, useAppStoreActions } from '../../store/useAppStore';
import { parsePttAuthorDisplay } from '../../lib/formatArticleMeta';
import type { ReportContentTarget } from '../../lib/legalLinks';
import { ReportContentModal } from '../Moderation/ReportContentModal';
import { ToastHost, useScopedToast } from '../UI/ToastHost';
import { MultiSelectActionBar } from '../UI/MultiSelectActionBar';
import { resolveBbsAccountState } from '../../lib/bbsAccountState';
import {
  CAN_USE_DEMO_SNAPSHOT,
  DEMO_APP_DOWNLOAD_URL,
  DEMO_READONLY_NOTICE,
  isDemoMode,
} from '../../lib/demoMode';
import { getLoadedDemoSnapshot, subscribeDemoSnapshotMeta } from '../../lib/demoSnapshot';
import {
  createDemoMailFixtures,
  createDemoTrackedThreads,
  DEMO_MAIL_SAMPLE_COUNT,
} from '../../lib/demoMailSamples';
import { BACK_LAYER, useBackHandler } from '../../lib/backButton';
import { formatCooldownRemaining, useCooldownNow } from '../../lib/bbsCooldown';
import { clearCssAnimation, prefersReducedMotion, replayCssAnimation } from '../../lib/motion';
import { scheduleScrollRestore } from '../../lib/scrollRestore';
import {
  SWIPE_BACK_SCRIM_MAX_OPACITY,
  usePullToRefresh,
  useSwipeBack,
  type SwipeBackHost,
  type SwipeBackPhase,
} from '../../hooks/useMobileGestures';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { DEFAULT_LONG_PRESS_GHOST_CLICK_MS } from '../../hooks/useLongPress';
import { clearWindowSelection, useGhostClickGuard } from '../../hooks/useGhostClickGuard';
import { useMultiSelect } from '../../hooks/useMultiSelect';
import { PullToRefreshIndicator } from '../Layout/PullToRefreshIndicator';
import { isNativeApp } from '../../native/pttNative';
import { useHorizontalSwipe, useTabSlideAnimation } from '../../hooks/useHorizontalSwipe';
import { resolveTrackedOwnerKey } from '../../lib/trackedThreads';
import {
  formatTrackedManualCheckNotice,
  trackedThreadsStore,
  useTrackedThreads,
} from '../../lib/trackedThreadsStore';
import { TrackedThreadsView, type OpenTrackedArticleHandler } from './TrackedThreadsView';
import {
  clearMailDraft,
  isNonEmptyMailDraft,
  readMailDraft,
  writeMailDraft,
} from './mailPanelUtils';
import { MAIL_LONG_PRESS_DELAY_MS, MailListRow } from './MailListRow';
import { MailReaderView } from './MailReaderView';
import { MailComposeSheet } from './MailComposeSheet';

export { MAIL_LONG_PRESS_DELAY_MS };

export type MailSubTab = 'inbox' | 'tracked';

export interface MailComposePrefill {
  to: string;
  subject?: string;
  nonce: number;
}

interface MailPanelProps {
  onOpenLogin: () => void;
  onUnreadCountChange?: (count: number) => void;
  composePrefill?: MailComposePrefill | null;
  onConsumePrefill?: () => void;
  initialTab?: MailSubTab;
  onTabChange?: (tab: MailSubTab) => void;
  over18Confirmed?: boolean;
  activeArticleKey?: string | null;
  isVisible?: boolean;
  /** True while revealed underneath a sliding ArticleReader during interactive swipe-back/push. */
  isPeeking?: boolean;
  /** True when rendered alongside the mobile bottom navigation bar (adds safe-area inset when false). */
  hasBottomNav?: boolean;
  onOpenTrackedArticle?: OpenTrackedArticleHandler;
}

const MAIL_STALE_MS = 60_000;
const MAIL_PAGE_SIZE = 20;
const MAIL_LONG_PRESS_GHOST_CLICK_MS = DEFAULT_LONG_PRESS_GHOST_CLICK_MS;

export const MailPanel = React.memo(function MailPanel({
  onOpenLogin,
  onUnreadCountChange,
  composePrefill = null,
  onConsumePrefill,
  initialTab = 'inbox',
  onTabChange,
  over18Confirmed = false,
  activeArticleKey = null,
  isVisible = true,
  isPeeking = false,
  hasBottomNav = true,
  onOpenTrackedArticle,
}: MailPanelProps) {
  const bbs = useBbsSessionSelector((s) => ({
    accountState: resolveBbsAccountState(s),
    isAuthenticated: s.isAuthenticated,
    status: s.status,
    lastError: s.lastError,
    username: s.username,
    savedUsername: s.savedUsername,
    effectiveUsername: s.effectiveUsername,
    autoLoginBlockedUntil: s.autoLoginBlockedUntil ?? null,
    ddosBlockedUntil: s.ddosBlockedUntil ?? null,
  }));
  const ddosNowMs = useCooldownNow(bbs.ddosBlockedUntil);
  const isDdosBlocked = bbs.ddosBlockedUntil !== null && bbs.ddosBlockedUntil > ddosNowMs;
  const accountState = bbs.accountState;
  const isAuthenticated = bbs.isAuthenticated;
  const isSignedIn = accountState !== 'logged_out';
  const isDemoPreview =
    CAN_USE_DEMO_SNAPSHOT && isDemoMode() && !isNativeApp() && !isSignedIn;
  const canShowInbox = isSignedIn || isDemoPreview;
  const isReconnecting = accountState === 'reconnecting';
  const isOfflineReady = accountState === 'offline_ready';
  const inboxRefreshBlocked =
    isOfflineReady &&
    isDdosBlocked &&
    bbs.status !== 'needs_2fa' &&
    bbs.status !== 'needs_kick_confirm';
  const displayUsername = bbs.effectiveUsername || bbs.username;
  const currentOwner =
    accountState === 'logged_out'
      ? null
      : ((bbs.isAuthenticated ? bbs.username : bbs.savedUsername) || '').trim().toLowerCase() ||
        null;
  const trackedOwnerKey = resolveTrackedOwnerKey(bbs);
  const trackedSnap = useTrackedThreads(trackedOwnerKey);
  const [activeTab, setActiveTabState] = useState<MailSubTab>(initialTab);
  const [swipeContainerEl, setSwipeContainerEl] = useState<HTMLDivElement | null>(null);
  const trackedManualAbortRef = useRef<AbortController | null>(null);
  const setActiveTab = useCallback(
    (next: MailSubTab) => {
      setActiveTabState(next);
      onTabChange?.(next);
    },
    [onTabChange],
  );
  const isTrackedTab = activeTab === 'tracked';
  const isTrackedVisibleRef = useRef(isVisible && isTrackedTab);
  isTrackedVisibleRef.current = isVisible && isTrackedTab;
  const trackedAnyUnreadCount = useMemo(
    () => trackedSnap.threads.filter((t) => !t.deleted && t.unreadCount > 0).length,
    [trackedSnap.threads],
  );

  // Hydrate immediately from session cache (or static offline samples in Web Demo) with zero flash!
  const demoMailDetailsRef = useRef<Map<number, MailDetail>>(new Map());
  const didSeedDemoMailRef = useRef(false);
  const [mails, setMails] = useState<MailSummary[]>(() => {
    if (isSignedIn) return pttBbsSession.getCachedMailList().mails;
    if (CAN_USE_DEMO_SNAPSHOT && isDemoMode() && !isNativeApp()) {
      const fixtures = createDemoMailFixtures();
      demoMailDetailsRef.current = fixtures.details;
      didSeedDemoMailRef.current = true;
      return fixtures.mails;
    }
    return [];
  });
  const [loadingList, setLoadingList] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [olderError, setOlderError] = useState<string | null>(null);

  const [selectedMail, setSelectedMail] = useState<MailSummary | null>(null);
  const [mailDetail, setMailDetail] = useState<MailDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [reportMailTarget, setReportMailTarget] = useState<ReportContentTarget | null>(null);
  const { blockedAuthors, hiddenArticleKeys, isBlockedAuthor, isHiddenArticle } =
    useAppModeration();
  const { addBlockedAuthor, removeBlockedAuthor, hideArticle, unhideArticle } =
    useAppStoreActions();
  const mailHiddenId = useCallback(
    (mail: Pick<MailSummary, 'author' | 'date' | 'title'>) =>
      `${mail.author.trim().toLowerCase()}|${mail.date.trim()}|${mail.title.trim()}`,
    [],
  );
  const visibleMails = useMemo(
    () =>
      mails.filter((mail) => {
        const senderId = parsePttAuthorDisplay(mail.author).id;
        if (senderId && senderId !== '-' && isBlockedAuthor(senderId)) return false;
        return !isHiddenArticle('__mail__', mailHiddenId(mail));
      }),
    [mails, blockedAuthors, hiddenArticleKeys, isBlockedAuthor, isHiddenArticle, mailHiddenId],
  );

  // Batch multi-select & delete (shared `useMultiSelect` + docked `MultiSelectActionBar`)
  const loadedMailIndices = useMemo(() => visibleMails.map((m) => m.index), [visibleMails]);
  const mailMultiSelect = useMultiSelect<number>(loadedMailIndices);
  const {
    active: selectionMode,
    selectedKeys: selectedMailIndices,
    selectedCount,
    enter: enterMailSelect,
    exit: exitMailSelect,
    toggle: toggleMailSelect,
    deselect: deselectMail,
    toggleSelectAll: toggleSelectAllMails,
  } = mailMultiSelect;
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [batchDeleteStopping, setBatchDeleteStopping] = useState(false);
  const [batchDeleteProgress, setBatchDeleteProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);

  // Compose / Reply sheet
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeTo, setComposeTo] = useState('');
  const [composeSubject, setComposeSubject] = useState('');
  const [composeBody, setComposeBody] = useState('');
  const [composeInitialTo, setComposeInitialTo] = useState('');
  const [composeInitialSubject, setComposeInitialSubject] = useState('');
  const [pendingPrefill, setPendingPrefill] = useState<MailComposePrefill | null>(null);
  const [confirmDiscardMail, setConfirmDiscardMail] = useState(false);
  const [saveCopy, setSaveCopy] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [composeError, setComposeError] = useState<string | null>(null);
  const { scope: toastScope, show: showScopedToast, dismiss: dismissScopedToast } = useScopedToast();

  const [listScrollEl, setListScrollEl] = useState<HTMLDivElement | null>(null);
  const [readerEl, setReaderEl] = useState<HTMLDivElement | null>(null);
  const readerElRef = useRef<HTMLDivElement | null>(null);
  readerElRef.current = readerEl;
  const inboxPaneRef = useRef<HTMLDivElement | null>(null);
  const mailScrimRef = useRef<HTMLDivElement | null>(null);
  const inboxScrollTopRef = useRef(0);
  const pendingInboxRestoreTopRef = useRef<number | null>(null);
  const [mailSwipePhase, setMailSwipePhase] = useState<SwipeBackPhase>('idle');
  const [mailTransition, setMailTransition] = useState<'idle' | 'push'>('idle');
  const mailTransitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearMailTransition = useCallback(() => {
    if (mailTransitionTimerRef.current !== null) {
      clearTimeout(mailTransitionTimerRef.current);
      mailTransitionTimerRef.current = null;
    }
    setMailTransition('idle');
  }, []);
  const startMailPushTransition = useCallback(() => {
    if (mailTransitionTimerRef.current !== null) {
      clearTimeout(mailTransitionTimerRef.current);
      mailTransitionTimerRef.current = null;
    }
    setMailTransition('push');
  }, []);
  useEffect(() => {
    if (mailTransition === 'idle') return;
    const el = readerEl;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (mailTransitionTimerRef.current !== null) {
        clearTimeout(mailTransitionTimerRef.current);
        mailTransitionTimerRef.current = null;
      }
      setMailTransition('idle');
    };
    const onAnimEnd = (ev: AnimationEvent) => {
      if (ev.target !== el) return;
      if (ev.animationName && ev.animationName !== 'minptt-page-push-in') return;
      finish();
    };
    el?.addEventListener('animationend', onAnimEnd);
    el?.addEventListener('animationcancel', onAnimEnd);
    mailTransitionTimerRef.current = setTimeout(finish, 380);
    return () => {
      el?.removeEventListener('animationend', onAnimEnd);
      el?.removeEventListener('animationcancel', onAnimEnd);
      if (mailTransitionTimerRef.current !== null) {
        clearTimeout(mailTransitionTimerRef.current);
        mailTransitionTimerRef.current = null;
      }
    };
  }, [mailTransition, readerEl]);
  const prevMailNavRef = useRef<{ hasSelectedMail: boolean; mailSwipePhase: SwipeBackPhase } | null>(
    null,
  );
  const mailSwipeBackHost = useMemo<SwipeBackHost>(
    () => ({
      getSurface: () => readerElRef.current,
      getUnderlay: () => inboxPaneRef.current,
      getScrim: () => mailScrimRef.current,
      onPhaseChange: setMailSwipePhase,
    }),
    [],
  );
  const prevOwnerRef = useRef<string | null>(currentOwner);
  const ownerEpochRef = useRef(0);
  const inboxReqSeqRef = useRef(0);
  const olderReqSeqRef = useRef(0);
  const pendingShiftRefreshRef = useRef(false);
  const detailReqSeqRef = useRef(0);
  const didInitialEmptyConnectRef = useRef(false);
  const mailsCountRef = useRef(mails.length);
  mailsCountRef.current = mails.length;
  const composeOpenRef = useRef(composeOpen);
  composeOpenRef.current = composeOpen;
  const draftOwnerRef = useRef<string | null>(null);
  const composeDraftRef = useRef({
    to: '',
    subject: '',
    body: '',
    initialTo: '',
    initialSubject: '',
  });
  const lastHandledPrefillNonceRef = useRef<number | null>(null);
  const batchDeletingRef = useRef(batchDeleting);
  batchDeletingRef.current = batchDeleting;
  const batchDeleteCancelledRef = useRef(false);
  const mountedRef = useRef(true);
  const {
    arm: armGhostClickGuard,
    disarm: disarmGhostClickGuard,
    isSuppressed: isGhostClickSuppressed,
  } = useGhostClickGuard();
  const unreadCount = mails.filter((m) => m.isUnread).length;

  const clearSelectionState = useCallback(() => {
    exitMailSelect();
    setConfirmBatchDelete(false);
    setBatchDeleteStopping(false);
  }, [exitMailSelect]);

  const resetAllMailState = useCallback(() => {
    didInitialEmptyConnectRef.current = false;
    batchDeleteCancelledRef.current = true;
    ownerEpochRef.current++;
    inboxReqSeqRef.current++;
    olderReqSeqRef.current++;
    pendingShiftRefreshRef.current = false;
    detailReqSeqRef.current++;
    trackedManualAbortRef.current?.abort();
    trackedManualAbortRef.current = null;
    mailsCountRef.current = 0;
    inboxScrollTopRef.current = 0;
    draftOwnerRef.current = null;
    composeOpenRef.current = false;
    composeDraftRef.current = { to: '', subject: '', body: '', initialTo: '', initialSubject: '' };
    disarmGhostClickGuard();
    clearMailTransition();
    prevMailNavRef.current = { hasSelectedMail: false, mailSwipePhase: 'idle' };
    dismissScopedToast();
    setMails([]);
    setLoadingList(false);
    setLoadingOlder(false);
    setListError(null);
    setOlderError(null);
    setSelectedMail(null);
    setMailDetail(null);
    setLoadingDetail(false);
    setDetailError(null);
    setConfirmDelete(false);
    setDeleting(false);
    exitMailSelect();
    setConfirmBatchDelete(false);
    batchDeletingRef.current = false;
    setBatchDeleting(false);
    setBatchDeleteStopping(false);
    setBatchDeleteProgress(null);
    setComposeOpen(false);
    setComposeTo('');
    setComposeSubject('');
    setComposeBody('');
    setComposeInitialTo('');
    setComposeInitialSubject('');
    setPendingPrefill(null);
    setConfirmDiscardMail(false);
    setSaveCopy(false);
    sendingRef.current = false;
    setSending(false);
    setComposeError(null);
  }, [disarmGhostClickGuard, clearMailTransition, dismissScopedToast, exitMailSelect]);

  const resetDemoMailSamples = useCallback(() => {
    if (!CAN_USE_DEMO_SNAPSHOT) return;
    const fixtures = createDemoMailFixtures();
    demoMailDetailsRef.current = fixtures.details;
    didSeedDemoMailRef.current = true;
    clearSelectionState();
    setMails(fixtures.mails);
    setListError(null);
    setOlderError(null);
  }, [clearSelectionState]);

  // Seed sample tracked threads once per Web Demo session from the loaded snapshot so tapping
  // any row opens a real article inside the demo snapshot (falling back only if still unloaded).
  useEffect(() => {
    if (!CAN_USE_DEMO_SNAPSHOT || !isDemoPreview) return;
    const seedFromSnapshot = () => {
      const snap = getLoadedDemoSnapshot();
      if (!snap) return false;
      trackedThreadsStore.seedDemoThreads(trackedOwnerKey, createDemoTrackedThreads(snap));
      return true;
    };
    if (seedFromSnapshot()) return;
    return subscribeDemoSnapshotMeta((meta) => {
      if (meta) {
        seedFromSnapshot();
      }
    });
  }, [isDemoPreview, trackedOwnerKey]);

  useEffect(() => {
    onUnreadCountChange?.(unreadCount);
  }, [unreadCount, onUnreadCountChange]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      batchDeleteCancelledRef.current = true;
    };
  }, []);

  const showToast = useCallback(
    (msg: string) => {
      showScopedToast({ kind: 'ok', text: msg, showCheckIcon: true, durationMs: 2600 });
    },
    [showScopedToast],
  );

  const handleTrackedNotify = useCallback(
    (kind: 'ok' | 'err', msg: string) => {
      if (kind === 'ok') {
        showToast(msg);
        return;
      }
      showScopedToast({ kind: 'err', text: msg, durationMs: 3600 });
    },
    [showToast, showScopedToast],
  );

  const handleManualTrackedRefresh = useCallback(() => {
    trackedManualAbortRef.current?.abort();
    const ac = new AbortController();
    trackedManualAbortRef.current = ac;
    void trackedThreadsStore
      .checkForUpdates(trackedOwnerKey, {
        over18Confirmed,
        force: true,
        activeArticleKey,
        signal: ac.signal,
      })
      .then((res) => {
        if (ac.signal.aborted || !isTrackedVisibleRef.current) return;
        const notice = formatTrackedManualCheckNotice(res, 'active');
        if (notice) handleTrackedNotify(notice.kind, notice.message);
      })
      .finally(() => {
        if (trackedManualAbortRef.current === ac) {
          trackedManualAbortRef.current = null;
        }
      });
  }, [trackedOwnerKey, over18Confirmed, activeArticleKey, handleTrackedNotify]);

  useEffect(() => {
    return () => {
      trackedManualAbortRef.current?.abort();
      trackedManualAbortRef.current = null;
    };
  }, []);

  const loadInbox = useCallback(
    async (
      force = false,
      opts?: { preserveError?: boolean; preserveOlder?: boolean; pages?: number },
    ) => {
      const preserveError = Boolean(opts?.preserveError);
      const preserveOlder = Boolean(opts?.preserveOlder);
      const pages = Math.max(1, Math.min(5, opts?.pages ?? 1));
      const snap = pttBbsSession.getSnapshot();
      const snapState = resolveBbsAccountState(snap);
      if (snapState === 'logged_out') return;

      const cached = pttBbsSession.getCachedMailList();
      if (
        !force &&
        snap.isAuthenticated &&
        cached.mails.length > 0 &&
        Date.now() - cached.updatedAt < MAIL_STALE_MS
      ) {
        if (batchDeletingRef.current) return;
        pendingShiftRefreshRef.current = false;
        setMails(cached.mails);
        if (!preserveError) setListError(null);
        setOlderError(null);
        clearSelectionState();
        return;
      }

      const seq = ++inboxReqSeqRef.current;
      olderReqSeqRef.current++;
      setLoadingOlder(false);
      setOlderError(null);
      setLoadingList(true);
      if (!preserveError) setListError(null);
      try {
        if (snapState === 'offline_ready') {
          const ok = await pttBbsSession.reconnectNow();
          if (seq !== inboxReqSeqRef.current) return;
          if (!ok) {
            if (!preserveError) {
              const latest = pttBbsSession.getSnapshot();
              setListError(latest.lastError || '自動重連失敗，請稍後再試');
            }
            return;
          }
        }
        // Fast 1-page fetch (~350ms for latest 20 mails) by default; callers after delete may
        // request additional pages & preserve already-loaded older pages below the fetched range.
        const items = await pttBbsSession.fetchMailList(pages);
        if (seq !== inboxReqSeqRef.current || batchDeletingRef.current) return;
        if (preserveOlder && items.length > 0) {
          let minFetchedIdx = Infinity;
          const fetchedIndices = new Set<number>();
          for (const item of items) {
            fetchedIndices.add(item.index);
            if (item.index < minFetchedIdx) minFetchedIdx = item.index;
          }
          setMails((prev) => {
            const older = prev.filter(
              (m) => m.index < minFetchedIdx && !fetchedIndices.has(m.index),
            );
            return older.length > 0
              ? [...items, ...older].sort((a, b) => b.index - a.index)
              : items;
          });
        } else {
          pendingShiftRefreshRef.current = false;
          setMails(items);
        }
        if (!preserveError) setListError(null);
        clearSelectionState();
      } catch (err) {
        if (seq !== inboxReqSeqRef.current) return;
        if (!preserveError) {
          setListError(err instanceof Error ? err.message : '無法讀取站內信');
        }
      } finally {
        if (seq === inboxReqSeqRef.current) {
          setLoadingList(false);
        }
      }
    },
    [clearSelectionState],
  );

  const handleLoadOlder = async () => {
    if (
      loadingOlder ||
      loadingList ||
      batchDeletingRef.current ||
      mails.length === 0 ||
      inboxRefreshBlocked
    ) {
      return;
    }
    if (pendingShiftRefreshRef.current) {
      clearSelectionState();
      void loadInbox(true, { pages: 1 });
      return;
    }
    const minIndex = mails[mails.length - 1]?.index ?? 1;
    if (minIndex <= 1) return;
    const inboxSeq = inboxReqSeqRef.current;
    const olderSeq = ++olderReqSeqRef.current;
    const cachedBefore = pttBbsSession.getCachedMailList();
    const wasStaleBefore = cachedBefore.updatedAt === 0;
    const prevCachedMaxIdx = cachedBefore.mails[0]?.index ?? 0;
    const prevByIndex = new Map(mails.map((m) => [m.index, m]));
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const updated = await pttBbsSession.fetchOlderMails(minIndex);
      if (
        inboxSeq !== inboxReqSeqRef.current ||
        olderSeq !== olderReqSeqRef.current ||
        batchDeletingRef.current
      ) {
        return;
      }
      const cacheUpdatedAt = pttBbsSession.getCachedMailList().updatedAt;
      if (updated.length === 0 && cacheUpdatedAt === 0) {
        // Inbox became empty on server; clear list without claiming an index shift.
        pendingShiftRefreshRef.current = false;
        clearSelectionState();
        setMails([]);
        return;
      }
      const hasIndexConflict = updated.some((item) => {
        const existing = prevByIndex.get(item.index);
        return Boolean(
          existing &&
            (existing.title.trim() !== item.title.trim() ||
              existing.author !== item.author ||
              existing.date !== item.date),
        );
      });
      const droppedCachedHead =
        prevCachedMaxIdx >= minIndex && !updated.some((item) => item.index === prevCachedMaxIdx);
      const didShift =
        updated.length > 0 &&
        cacheUpdatedAt === 0 &&
        (!wasStaleBefore || hasIndexConflict || droppedCachedHead);
      if (didShift) {
        // Keep current visible rows until the fresh page 1 finishes loading so a failed
        // refresh never silently strands the user on an older slice without the newest mails.
        // Remember the pending shift so a subsequent tap after a failed refresh retries page 1
        // instead of merging stale pre-shift rows when cachedUpdatedAt is already 0.
        pendingShiftRefreshRef.current = true;
        clearSelectionState();
        showScopedToast({
          kind: 'ok',
          text: '信箱順序已變動，正在重新整理最新信件',
          durationMs: 2600,
        });
        void loadInbox(true, { pages: 1 });
        return;
      }
      setMails((prev) => {
        const byIndex = new Map<number, MailSummary>();
        for (const item of updated) {
          byIndex.set(item.index, item);
        }
        for (const existing of prev) {
          if (existing.index >= minIndex && !byIndex.has(existing.index)) {
            byIndex.set(existing.index, existing);
          }
        }
        return Array.from(byIndex.values()).sort((a, b) => b.index - a.index);
      });
    } catch (err) {
      if (
        inboxSeq !== inboxReqSeqRef.current ||
        olderSeq !== olderReqSeqRef.current ||
        batchDeletingRef.current
      ) {
        return;
      }
      setOlderError(err instanceof Error && err.message ? err.message : '無法載入更早信件');
    } finally {
      if (olderSeq === olderReqSeqRef.current) {
        setLoadingOlder(false);
      }
    }
  };

  // Load inbox once authenticated. On initial mount into an empty Mail tab while offline_ready
  // (no loaded/cached mails and no active error), connect on demand at most once.
  // NEVER auto-reconnect when cached/loaded mails are already present or after a background
  // connected -> offline_ready disconnect while parked on the Mail tab.
  // Clear mail & transient state strictly on explicit logged_out or account owner change
  // (NEVER during same-user reconnecting/offline_ready transitions).
  const awaitingInteractiveAuth =
    bbs.status === 'needs_2fa' || bbs.status === 'needs_kick_confirm';

  useEffect(() => {
    const prevOwner = prevOwnerRef.current;
    prevOwnerRef.current = currentOwner;
    const ownerChanged = prevOwner !== currentOwner;

    if (isDemoPreview) {
      if (!didSeedDemoMailRef.current) {
        resetDemoMailSamples();
      }
      return;
    }

    if (ownerChanged || accountState === 'logged_out') {
      didSeedDemoMailRef.current = false;
      demoMailDetailsRef.current.clear();
      resetAllMailState();
      if (accountState === 'logged_out') {
        return;
      }
    }

    // Never wake BBS or fetch inbox while the user is parked on the HTTPS-only 追蹤 tab.
    if (isTrackedTab) {
      return;
    }

    if (accountState === 'connected') {
      didInitialEmptyConnectRef.current = true;
      if (batchDeletingRef.current) return;
      const cached = pttBbsSession.getCachedMailList();
      if (cached.mails.length > 0) {
        setMails(cached.mails);
        setListError(null);
      }
      if (cached.mails.length === 0 || Date.now() - cached.updatedAt >= MAIL_STALE_MS) {
        void loadInbox(false);
      }
    } else if (accountState === 'reconnecting') {
      didInitialEmptyConnectRef.current = true;
    } else if (accountState === 'offline_ready') {
      const hasMails =
        mailsCountRef.current > 0 || pttBbsSession.getCachedMailList().mails.length > 0;
      if (!didInitialEmptyConnectRef.current) {
        didInitialEmptyConnectRef.current = true;
        const now = Date.now();
        const blockedByCooldown =
          (bbs.ddosBlockedUntil !== null && bbs.ddosBlockedUntil > now) ||
          (bbs.autoLoginBlockedUntil !== null && bbs.autoLoginBlockedUntil > now);
        if (!bbs.lastError && !hasMails && !awaitingInteractiveAuth && !blockedByCooldown) {
          void pttBbsSession.reconnectNow();
        }
      }
    }
  }, [isDemoPreview, resetDemoMailSamples, accountState, currentOwner, bbs.lastError, bbs.ddosBlockedUntil, bbs.autoLoginBlockedUntil, awaitingInteractiveAuth, loadInbox, resetAllMailState, isTrackedTab]);

  const setComposeFields = useCallback(
    (fields: { to: string; subject: string; body: string; initialTo: string; initialSubject: string }) => {
      composeDraftRef.current = { ...fields };
      setComposeTo(fields.to);
      setComposeSubject(fields.subject);
      setComposeBody(fields.body);
      setComposeInitialTo(fields.initialTo);
      setComposeInitialSubject(fields.initialSubject);
    },
    [],
  );

  const openComposeWithPrefill = useCallback(
    (prefill: MailComposePrefill) => {
      const savedDraft = currentOwner ? readMailDraft(currentOwner) : null;
      const cur = composeDraftRef.current;
      const hasOpenUnsaved =
        composeOpenRef.current &&
        (cur.body.trim().length > 0 ||
          cur.to.trim() !== cur.initialTo.trim() ||
          cur.subject.trim() !== cur.initialSubject.trim());

      if (hasOpenUnsaved || isNonEmptyMailDraft(savedDraft)) {
        if (!composeOpenRef.current && isNonEmptyMailDraft(savedDraft)) {
          draftOwnerRef.current = currentOwner;
          setComposeFields({
            to: savedDraft.to,
            subject: savedDraft.subject,
            body: savedDraft.body,
            initialTo: '',
            initialSubject: '',
          });
        }
        setPendingPrefill({
          to: prefill.to,
          subject: prefill.subject || '',
          nonce: prefill.nonce,
        });
        setConfirmDiscardMail(false);
        setComposeError(null);
        composeOpenRef.current = true;
        setComposeOpen(true);
        return;
      }

      draftOwnerRef.current = currentOwner;
      setComposeFields({
        to: prefill.to,
        subject: prefill.subject || '',
        body: '',
        initialTo: prefill.to,
        initialSubject: prefill.subject || '',
      });
      setPendingPrefill(null);
      setConfirmDiscardMail(false);
      setComposeError(null);
      composeOpenRef.current = true;
      setComposeOpen(true);
    },
    [currentOwner, setComposeFields],
  );

  // Open pre-filled compose sheet when triggered from Reader's Push User Bottom Sheet
  useEffect(() => {
    if (!composePrefill) {
      lastHandledPrefillNonceRef.current = null;
      return;
    }
    if (!isSignedIn) {
      lastHandledPrefillNonceRef.current = null;
      onConsumePrefill?.();
      onOpenLogin();
      return;
    }
    if (lastHandledPrefillNonceRef.current === composePrefill.nonce) return;
    lastHandledPrefillNonceRef.current = composePrefill.nonce;
    detailReqSeqRef.current++;
    if (!batchDeletingRef.current) {
      clearSelectionState();
    }
    setActiveTab('inbox');
    setSelectedMail(null);
    setMailDetail(null);
    setLoadingDetail(false);
    openComposeWithPrefill(composePrefill);
    onConsumePrefill?.();
  }, [composePrefill, isSignedIn, onConsumePrefill, onOpenLogin, clearSelectionState, openComposeWithPrefill, setActiveTab]);

  const ptr = usePullToRefresh({
    target: listScrollEl,
    onRefresh: () => loadInbox(true),
    refreshing: loadingList,
    enabled:
      isVisible &&
      !isTrackedTab &&
      isSignedIn &&
      !selectedMail &&
      !composeOpen &&
      !selectionMode &&
      !batchDeleting &&
      !inboxRefreshBlocked,
  });

  const tabSwipe = useHorizontalSwipe({
    target: swipeContainerEl,
    onSwipeLeft: () => setActiveTab('tracked'),
    onSwipeRight: () => setActiveTab('inbox'),
    canSwipeLeft: activeTab === 'inbox',
    canSwipeRight: activeTab === 'tracked',
    enabled: isVisible && !selectedMail && !composeOpen && !selectionMode && !batchDeleting,
  });
  const tabSlide = useTabSlideAnimation(isTrackedTab ? 1 : 0, isVisible && !selectionMode);
  const tabSlideElRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = tabSlideElRef.current;
    if (!el || tabSlide.slideKey === 0 || !tabSlide.className) return;
    clearCssAnimation(el, 'animate-tab-slide-left');
    clearCssAnimation(el, 'animate-tab-slide-right');
    replayCssAnimation(el, tabSlide.className);
  }, [tabSlide.slideKey, tabSlide.className]);

  const forceCloseReader = useCallback(() => {
    detailReqSeqRef.current++;
    setSelectedMail(null);
    setMailDetail(null);
    setLoadingDetail(false);
    setDetailError(null);
    setConfirmDelete(false);
  }, []);

  const handleCloseReader = useCallback(() => {
    if (deleting) return;
    forceCloseReader();
  }, [deleting, forceCloseReader]);

  const hasUnsavedComposeDraft =
    composeBody.trim().length > 0 ||
    composeTo.trim() !== composeInitialTo.trim() ||
    composeSubject.trim() !== composeInitialSubject.trim();

  const forceCloseCompose = useCallback(() => {
    draftOwnerRef.current = null;
    composeOpenRef.current = false;
    setComposeOpen(false);
    setPendingPrefill(null);
    setConfirmDiscardMail(false);
    setComposeError(null);
  }, []);

  const discardAndCloseCompose = useCallback(() => {
    if (currentOwner) {
      clearMailDraft(currentOwner);
    }
    setComposeFields({ to: '', subject: '', body: '', initialTo: '', initialSubject: '' });
    forceCloseCompose();
  }, [currentOwner, setComposeFields, forceCloseCompose]);

  const requestCloseCompose = useCallback(() => {
    if (sending) return;
    if (hasUnsavedComposeDraft) {
      setConfirmDiscardMail(true);
      return;
    }
    forceCloseCompose();
  }, [sending, hasUnsavedComposeDraft, forceCloseCompose]);

  const composeSwipe = useSheetSwipeDismiss({
    enabled: composeOpen && !sending,
    onClose: forceCloseCompose,
    handleOnly: hasUnsavedComposeDraft,
    canDismiss: () => {
      if (hasUnsavedComposeDraft) {
        setConfirmDiscardMail(true);
        return false;
      }
      return true;
    },
  });

  useEffect(() => {
    if (!isVisible || (!composeOpen && !selectedMail && !selectionMode)) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (composeOpen) {
        if (sending) return;
        e.preventDefault();
        if (confirmDiscardMail) setConfirmDiscardMail(false);
        else requestCloseCompose();
      } else if (selectedMail) {
        if (deleting) return;
        e.preventDefault();
        if (confirmDelete) setConfirmDelete(false);
        else handleCloseReader();
      } else if (selectionMode) {
        e.preventDefault();
        if (batchDeletingRef.current) {
          batchDeleteCancelledRef.current = true;
          setBatchDeleteStopping(true);
        } else if (confirmBatchDelete) {
          setConfirmBatchDelete(false);
        } else {
          clearSelectionState();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isVisible,
    composeOpen,
    confirmDiscardMail,
    selectedMail,
    confirmDelete,
    selectionMode,
    confirmBatchDelete,
    deleting,
    sending,
    handleCloseReader,
    requestCloseCompose,
    clearSelectionState,
  ]);

  const hasSelectedMail = Boolean(selectedMail);
  const isMailPushing = hasSelectedMail && mailSwipePhase === 'idle' && mailTransition === 'push';
  const isPeekingInbox = hasSelectedMail && (mailSwipePhase !== 'idle' || isMailPushing);

  useLayoutEffect(() => {
    const prev = prevMailNavRef.current;
    prevMailNavRef.current = { hasSelectedMail, mailSwipePhase };
    if (!prev) return;

    if (mailSwipePhase !== 'idle') {
      clearMailTransition();
      clearCssAnimation(inboxPaneRef.current, 'minptt-page-pop-reveal');
      return;
    }

    if (!prev.hasSelectedMail && hasSelectedMail) {
      if (!prefersReducedMotion()) {
        startMailPushTransition();
      }
      return;
    }

    if (prev.hasSelectedMail && !hasSelectedMail) {
      clearMailTransition();
      if (prev.mailSwipePhase === 'idle') {
        replayCssAnimation(inboxPaneRef.current, 'minptt-page-pop-reveal');
      }
    }
  }, [hasSelectedMail, mailSwipePhase, clearMailTransition, startMailPushTransition]);

  useLayoutEffect(() => {
    if ((selectedMail && !isPeekingInbox) || !listScrollEl) return;
    if (inboxScrollTopRef.current > 0) {
      return scheduleScrollRestore(
        listScrollEl,
        inboxScrollTopRef.current,
        pendingInboxRestoreTopRef,
      );
    }
    pendingInboxRestoreTopRef.current = null;
  }, [selectedMail, isPeekingInbox, listScrollEl]);

  useSwipeBack({
    target: readerEl,
    onBack: handleCloseReader,
    enabled: Boolean(selectedMail) && !composeOpen && !deleting,
    edgeOnly: false,
    mobileOnly: false,
    host: mailSwipeBackHost,
  });

  // Android back-button sub-views in priority order (compose > delete confirm > selection > mail detail)
  useBackHandler(
    isVisible && Boolean(selectedMail),
    () => {
      if (deleting) return;
      handleCloseReader();
    },
    BACK_LAYER.VIEW,
  );
  useBackHandler(
    isVisible && selectionMode && !selectedMail && !composeOpen,
    () => {
      if (batchDeletingRef.current) {
        batchDeleteCancelledRef.current = true;
        setBatchDeleteStopping(true);
        return;
      }
      if (confirmBatchDelete) {
        setConfirmBatchDelete(false);
      } else {
        clearSelectionState();
      }
    },
    BACK_LAYER.MODE,
  );
  useBackHandler(isVisible && confirmDelete, () => {
    if (deleting) return;
    setConfirmDelete(false);
  });
  useBackHandler(isVisible && composeOpen, () => {
    if (sending) return;
    if (confirmDiscardMail) {
      setConfirmDiscardMail(false);
    } else {
      requestCloseCompose();
    }
  });

  const handleOpenMail = useCallback(
    async (mail: MailSummary) => {
      if (batchDeletingRef.current) return;
      const reqSeq = ++detailReqSeqRef.current;
      setSelectedMail(mail);
      setDetailError(null);
      setConfirmDelete(false);

      if (isDemoPreview) {
        const detail = demoMailDetailsRef.current.get(mail.index) ?? null;
        setMailDetail(detail);
        setLoadingDetail(false);
        if (!detail) {
          setDetailError('找不到此範例信件');
        }
        if (mail.isUnread) {
          setMails((prev) =>
            prev.map((m) => (m.index === mail.index ? { ...m, isUnread: false } : m)),
          );
        }
        return;
      }

      // 0ms instant open if already cached
    const cached = pttBbsSession.getCachedMailDetail(mail.index);
    if (cached) {
      setMailDetail(cached);
      setLoadingDetail(false);
      if (mail.isUnread) {
        pttBbsSession.markCachedMailRead(mail.index);
      }
      setMails((prev) =>
        prev.map((m) => (m.index === mail.index ? { ...m, isUnread: false } : m)),
      );
      return;
    }

    setMailDetail(null);
    setLoadingDetail(true);
    try {
      const detail = await pttBbsSession.fetchMailDetail(
        mail.index,
        {
          author: mail.author,
          title: mail.title,
          date: mail.date,
        },
        false,
        { author: mail.author, title: mail.title },
      );
      if (reqSeq !== detailReqSeqRef.current) return;
      setMailDetail(detail);
      setMails((prev) =>
        prev.map((m) => (m.index === mail.index ? { ...m, isUnread: false } : m)),
      );
    } catch (err) {
      if (reqSeq !== detailReqSeqRef.current) return;
      setDetailError(err instanceof Error ? err.message : '讀取信件失敗');
    } finally {
      if (reqSeq === detailReqSeqRef.current) {
        setLoadingDetail(false);
      }
    }
    },
    [isDemoPreview],
  );

  const handleEnterSelect = useCallback(
    (index: number) => {
      if (batchDeletingRef.current) return;
      clearWindowSelection();
      setConfirmBatchDelete(false);
      enterMailSelect(index);
    },
    [enterMailSelect],
  );

  const handleToggleSelect = useCallback(
    (index: number) => {
      if (batchDeletingRef.current) return;
      setConfirmBatchDelete(false);
      toggleMailSelect(index);
    },
    [toggleMailSelect],
  );

  const handleLongPressTouchEnd = useCallback(() => {
    clearWindowSelection();
    armGhostClickGuard(MAIL_LONG_PRESS_GHOST_CLICK_MS);
  }, [armGhostClickGuard]);

  const handleToggleSelectAll = useCallback(() => {
    if (batchDeletingRef.current) return;
    setConfirmBatchDelete(false);
    toggleSelectAllMails(loadedMailIndices);
  }, [toggleSelectAllMails, loadedMailIndices]);

  useEffect(() => {
    if (selectionMode && !batchDeleting && (!isVisible || isTrackedTab || mails.length === 0)) {
      clearSelectionState();
    }
  }, [selectionMode, batchDeleting, isVisible, isTrackedTab, mails.length, clearSelectionState]);

  const handleExitSelectionMode = useCallback(() => {
    if (batchDeletingRef.current) {
      batchDeleteCancelledRef.current = true;
      setBatchDeleteStopping(true);
      return;
    }
    clearSelectionState();
  }, [clearSelectionState]);

  const handleBatchDelete = async () => {
    if (batchDeletingRef.current) return;
    // Delete strictly in descending index order so lower PTT .DIR indices never shift mid-batch.
    const targets = Array.from(selectedMailIndices)
      .filter((n) => Number.isInteger(n) && n > 0)
      .sort((a, b) => b - a);
    if (targets.length === 0) return;

    if (isDemoPreview) {
      const nextDetails = new Map<number, MailDetail>();
      const removeSet = new Set(targets);
      const sortedAsc = Array.from(demoMailDetailsRef.current.entries()).sort(([a], [b]) => a - b);
      let nextIdx = 1;
      for (const [idx, detail] of sortedAsc) {
        if (removeSet.has(idx)) continue;
        nextDetails.set(nextIdx, { ...detail, index: nextIdx });
        nextIdx++;
      }
      demoMailDetailsRef.current = nextDetails;
      setMails((prev) => {
        const kept = prev.filter((m) => !removeSet.has(m.index)).sort((a, b) => a.index - b.index);
        return kept.map((m, i) => ({ ...m, index: i + 1 })).reverse();
      });
      clearSelectionState();
      showToast(`已刪除 ${targets.length} 封範例信件（試用模式）`);
      return;
    }

    const initialMailCount = mailsCountRef.current;
    const mailByIndex = new Map(mails.map((m) => [m.index, m]));
    const opEpoch = ownerEpochRef.current;
    inboxReqSeqRef.current++;
    olderReqSeqRef.current++;
    setLoadingList(false);
    setLoadingOlder(false);
    batchDeleteCancelledRef.current = false;
    batchDeletingRef.current = true;
    setBatchDeleting(true);
    setBatchDeleteStopping(false);
    setConfirmBatchDelete(false);
    setListError(null);
    setBatchDeleteProgress({ current: 1, total: targets.length });

    let deletedCount = 0;
    let failedIndex: number | null = null;
    let failedReason: string | null = null;
    let wasCancelled = false;

    try {
      for (let i = 0; i < targets.length; i++) {
        if (batchDeleteCancelledRef.current || opEpoch !== ownerEpochRef.current || !mountedRef.current) {
          wasCancelled = batchDeleteCancelledRef.current;
          break;
        }
        const targetIndex = targets[i];
        const targetMail = mailByIndex.get(targetIndex);
        setBatchDeleteProgress({ current: i + 1, total: targets.length });
        try {
          await pttBbsSession.deleteMail(
            targetIndex,
            targetMail ? { author: targetMail.author, title: targetMail.title } : undefined,
          );
        } catch (err) {
          failedIndex = targetIndex;
          failedReason = err instanceof Error ? err.message : '刪除失敗';
          break;
        }
        if (opEpoch !== ownerEpochRef.current || !mountedRef.current) {
          return;
        }
        deletedCount++;
        setMails((prev) =>
          prev
            .filter((m) => m.index !== targetIndex)
            .map((m) => (m.index > targetIndex ? { ...m, index: m.index - 1 } : m)),
        );
        deselectMail(targetIndex);
      }
      if (!failedReason && batchDeleteCancelledRef.current && deletedCount < targets.length) {
        wasCancelled = true;
      }
    } finally {
      if (opEpoch === ownerEpochRef.current) {
        batchDeletingRef.current = false;
        if (mountedRef.current) {
          setBatchDeleting(false);
          setBatchDeleteStopping(false);
          setBatchDeleteProgress(null);
        }
      }
    }

    if (opEpoch !== ownerEpochRef.current || !mountedRef.current) return;

    clearSelectionState();
    const reloadPages = Math.min(
      5,
      Math.max(1, Math.ceil(Math.max(0, initialMailCount - deletedCount) / MAIL_PAGE_SIZE)),
    );
    if (failedReason && failedIndex !== null) {
      setListError(
        deletedCount > 0
          ? `已刪除 ${deletedCount} 封信件；刪除 #${failedIndex} 失敗：${failedReason}`
          : `刪除 #${failedIndex} 失敗：${failedReason}`,
      );
      if (deletedCount > 0) {
        void loadInbox(true, { preserveError: true, preserveOlder: true, pages: reloadPages });
      }
    } else if (wasCancelled) {
      const remaining = targets.length - deletedCount;
      showToast(
        deletedCount > 0
          ? `已刪除 ${deletedCount} 封信件，已取消其餘 ${remaining} 封`
          : '已取消批次刪除',
      );
      if (deletedCount > 0) {
        void loadInbox(true, { preserveOlder: true, pages: reloadPages });
      }
    } else {
      showToast(`已刪除 ${deletedCount} 封信件`);
      if (deletedCount > 0) {
        void loadInbox(true, { preserveOlder: true, pages: reloadPages });
      }
    }
  };

  const persistCurrentComposeDraft = () => {
    const owner = draftOwnerRef.current;
    if (!owner || owner !== currentOwner) return;
    const cur = composeDraftRef.current;
    const isDirty =
      cur.body.trim().length > 0 ||
      cur.to.trim() !== cur.initialTo.trim() ||
      cur.subject.trim() !== cur.initialSubject.trim();
    if (!isDirty) {
      clearMailDraft(owner);
      return;
    }
    writeMailDraft(owner, { to: cur.to, subject: cur.subject, body: cur.body });
  };

  const handleComposeToChange = (value: string) => {
    composeDraftRef.current.to = value;
    setComposeTo(value);
    persistCurrentComposeDraft();
  };

  const handleComposeSubjectChange = (value: string) => {
    composeDraftRef.current.subject = value;
    setComposeSubject(value);
    persistCurrentComposeDraft();
  };

  const handleComposeBodyChange = (value: string) => {
    composeDraftRef.current.body = value;
    setComposeBody(value);
    persistCurrentComposeDraft();
  };

  const handleOpenNewCompose = () => {
    if (isDemoPreview) {
      showToast('網頁試用版僅供瀏覽；寄信與回覆請下載 iOS / Android App');
      return;
    }
    const saved = currentOwner ? readMailDraft(currentOwner) : null;
    draftOwnerRef.current = currentOwner;
    if (isNonEmptyMailDraft(saved)) {
      setComposeFields({
        to: saved.to,
        subject: saved.subject,
        body: saved.body,
        initialTo: '',
        initialSubject: '',
      });
    } else {
      setComposeFields({ to: '', subject: '', body: '', initialTo: '', initialSubject: '' });
    }
    setPendingPrefill(null);
    setConfirmDiscardMail(false);
    setComposeError(null);
    composeOpenRef.current = true;
    setComposeOpen(true);
  };

  const handleReplyCurrent = () => {
    if (isDemoPreview) {
      showToast('網頁試用版僅供瀏覽；寄信與回覆請下載 iOS / Android App');
      return;
    }
    const targetAuthor = mailDetail?.authorId || selectedMail?.author || '';
    const rawTitle = mailDetail?.title || selectedMail?.title || '';
    const subject = /^Re:/i.test(rawTitle) ? rawTitle : `Re: ${rawTitle}`;
    openComposeWithPrefill({ to: targetAuthor, subject, nonce: Date.now() });
  };

  const handleConfirmOverwriteDraft = () => {
    if (!pendingPrefill) return;
    if (currentOwner) {
      clearMailDraft(currentOwner);
    }
    draftOwnerRef.current = currentOwner;
    setComposeFields({
      to: pendingPrefill.to,
      subject: pendingPrefill.subject || '',
      body: '',
      initialTo: pendingPrefill.to,
      initialSubject: pendingPrefill.subject || '',
    });
    setPendingPrefill(null);
    setConfirmDiscardMail(false);
    setComposeError(null);
  };

  const handleReconnectNow = useCallback(async () => {
    const snap = pttBbsSession.getSnapshot();
    if (snap.status === 'needs_2fa' || snap.status === 'needs_kick_confirm') {
      onOpenLogin();
      return;
    }
    const ok = await pttBbsSession.reconnectNow();
    if (!ok) {
      const latest = pttBbsSession.getSnapshot();
      if (latest.status === 'needs_2fa' || latest.status === 'needs_kick_confirm') {
        onOpenLogin();
      }
    }
  }, [onOpenLogin]);

  const handleSendMail = async (e: React.FormEvent) => {
    e.preventDefault();
    const recipient = composeTo.trim();
    if (sendingRef.current || !recipient || !composeSubject.trim()) return;
    const opEpoch = ownerEpochRef.current;
    const sendOwner = currentOwner;
    sendingRef.current = true;
    setComposeError(null);
    setSending(true);
    try {
      await pttBbsSession.sendMail({
        to: composeTo,
        subject: composeSubject,
        body: composeBody,
        saveCopy,
      });
      if (sendOwner) {
        clearMailDraft(sendOwner);
      }
      if (opEpoch !== ownerEpochRef.current) return;
      draftOwnerRef.current = null;
      composeOpenRef.current = false;
      setComposeFields({ to: '', subject: '', body: '', initialTo: '', initialSubject: '' });
      setPendingPrefill(null);
      setComposeOpen(false);
      showToast(`已寄出站內信給 ${recipient}`);
      if (saveCopy) {
        void loadInbox(true);
      }
    } catch (err) {
      if (opEpoch !== ownerEpochRef.current) return;
      setComposeError(err instanceof Error ? err.message : '寄信失敗');
    } finally {
      if (opEpoch === ownerEpochRef.current) {
        sendingRef.current = false;
        setSending(false);
      }
    }
  };

  const handleDeleteCurrent = async () => {
    if (!selectedMail || deleting) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    const targetIndex = selectedMail.index;
    if (isDemoPreview) {
      const nextDetails = new Map<number, MailDetail>();
      for (const [idx, detail] of demoMailDetailsRef.current.entries()) {
        if (idx === targetIndex) continue;
        const shifted = idx > targetIndex ? idx - 1 : idx;
        nextDetails.set(shifted, { ...detail, index: shifted });
      }
      demoMailDetailsRef.current = nextDetails;
      setMails((prev) =>
        prev
          .filter((m) => m.index !== targetIndex)
          .map((m) => (m.index > targetIndex ? { ...m, index: m.index - 1 } : m)),
      );
      forceCloseReader();
      showToast('已刪除範例信件（試用模式）');
      return;
    }
    const deleteSeq = detailReqSeqRef.current;
    const opEpoch = ownerEpochRef.current;
    setDeleting(true);
    try {
      await pttBbsSession.deleteMail(targetIndex, {
        author: selectedMail.author,
        title: selectedMail.title,
      });
      if (opEpoch !== ownerEpochRef.current) return;
      const reloadPages = Math.min(
        5,
        Math.max(1, Math.ceil(Math.max(0, mailsCountRef.current - 1) / MAIL_PAGE_SIZE)),
      );
      setMails((prev) =>
        prev
          .filter((m) => m.index !== targetIndex)
          .map((m) => (m.index > targetIndex ? { ...m, index: m.index - 1 } : m)),
      );
      if (deleteSeq === detailReqSeqRef.current) {
        forceCloseReader();
      }
      showToast('已刪除信件');
      void loadInbox(true, { preserveOlder: true, pages: reloadPages });
    } catch (err) {
      if (opEpoch === ownerEpochRef.current && deleteSeq === detailReqSeqRef.current) {
        setDetailError(err instanceof Error ? err.message : '刪除失敗');
      }
    } finally {
      if (opEpoch === ownerEpochRef.current) {
        setDeleting(false);
        setConfirmDelete(false);
      }
    }
  };

  const oldestIndex = mails.length > 0 ? mails[mails.length - 1].index : 1;
  const allLoadedSelected = mailMultiSelect.areAllSelected(loadedMailIndices);
  const selectedMarkedCount = selectionMode
    ? mails.filter((m) => selectedMailIndices.has(m.index) && m.isMarked).length
    : 0;

  const panelBody = (
    <div
      data-testid="mail-panel-root"
      className="relative flex min-h-0 flex-1 h-full w-full flex-col overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]"
    >
      {/* Standalone toast fallback when rendered outside app-level ToastProvider */}
      <ToastHost standaloneScope={toastScope} />

      {/* Reader View when a mail is open */}
      {selectedMail && (() => {
        const rawSender = mailDetail?.author || selectedMail.author;
        const senderId = parsePttAuthorDisplay(rawSender).id;
        const canModerateSender = Boolean(
          senderId &&
            senderId !== '-' &&
            senderId.toLowerCase() !== (displayUsername || '').trim().toLowerCase(),
        );
        const hiddenKeyId = mailHiddenId(selectedMail);
        return (
          <MailReaderView
            selectedMail={selectedMail}
            mailDetail={mailDetail}
            loadingDetail={loadingDetail}
            detailError={detailError}
            isPeekingInbox={isPeekingInbox}
            isMailPushing={isMailPushing}
            deleting={deleting}
            confirmDelete={confirmDelete}
            isAuthenticated={isAuthenticated || isDemoPreview}
            senderId={canModerateSender ? senderId : null}
            isSenderBlocked={canModerateSender && isBlockedAuthor(senderId)}
            isMailHidden={isHiddenArticle('__mail__', hiddenKeyId)}
            onToggleBlockSender={(id) => {
              if (isBlockedAuthor(id)) {
                removeBlockedAuthor(id);
                showScopedToast({ kind: 'ok', text: `已解除封鎖 ${id}`, durationMs: 2600 });
              } else {
                addBlockedAuthor(id);
                showScopedToast({
                  kind: 'ok',
                  text: `已封鎖 ${id} 並隱藏其信件`,
                  durationMs: 2600,
                });
              }
            }}
            onUnhideMail={() => {
              unhideArticle('__mail__', hiddenKeyId);
            }}
            onRequestReportMail={
              !isDemoPreview
                ? () => {
                    setReportMailTarget({
                      kind: 'mail',
                      board: '__mail__',
                      articleId: String(selectedMail.index),
                      title: mailDetail?.title || selectedMail.title,
                      authorId: canModerateSender ? senderId : undefined,
                      snippet: mailDetail?.lines?.slice(0, 6).join(' ').slice(0, 140),
                    });
                  }
                : undefined
            }
            setReaderEl={setReaderEl}
            setConfirmDelete={setConfirmDelete}
            handleCloseReader={handleCloseReader}
            handleReplyCurrent={handleReplyCurrent}
            handleDeleteCurrent={handleDeleteCurrent}
            handleOpenMail={handleOpenMail}
          />
        );
      })()}

      {isPeekingInbox && (
        <div
          ref={mailScrimRef}
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 z-10 bg-black ${
            isMailPushing ? 'minptt-scrim-in' : ''
          }`}
          style={mailSwipePhase !== 'idle' ? { opacity: SWIPE_BACK_SCRIM_MAX_OPACITY } : undefined}
        />
      )}

      {/* Inbox List View (kept hidden behind reader so swipe-back reveals it with preserved scroll) */}
      <div
        ref={inboxPaneRef}
        aria-hidden={selectedMail ? true : undefined}
        className={
          selectedMail
            ? isPeekingInbox
              ? `pointer-events-none absolute inset-0 z-0 flex min-h-0 flex-col bg-[var(--bg-app)]${isMailPushing ? ' minptt-underlay-push' : ''}`
              : 'hidden'
            : 'relative flex min-h-0 flex-1 flex-col overflow-hidden'
        }
      >
          <div className="pt-safe shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-3 backdrop-blur-md sm:px-4">
            <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-2 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                {isTrackedTab ? (
                  <Bell className="h-4.5 w-4.5 shrink-0 text-[var(--accent-strong)]" />
                ) : (
                  <Mail className="h-4.5 w-4.5 shrink-0 text-[var(--accent-strong)]" />
                )}
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <h1 className="truncate text-base font-bold">
                      {isTrackedTab ? '推文追蹤' : 'PTT 信箱'}
                    </h1>
                    {!isTrackedTab && !selectionMode && unreadCount > 0 && (
                      <span className="font-mono-num rounded-full bg-rose-500/18 px-2 py-0.5 text-[0.65625rem] font-bold text-rose-400">
                        {unreadCount} 未讀
                      </span>
                    )}
                    {isTrackedTab && trackedSnap.badge.unreadThreadCount > 0 && (
                      <span className="font-mono-num rounded-full bg-rose-500/18 px-2 py-0.5 text-[0.65625rem] font-bold text-rose-400">
                        {trackedSnap.badge.unreadThreadCount} 未讀
                      </span>
                    )}
                  </div>
                  {isTrackedTab ? (
                    <p className="truncate text-[0.6875rem] text-[var(--text-muted)]">
                      {isSignedIn && displayUsername ? `${displayUsername} · 本機追蹤` : '本機公開網頁追蹤'}
                    </p>
                  ) : selectionMode ? (
                    <p className="font-mono-num truncate text-[0.6875rem] text-[var(--text-secondary)]">
                      {batchDeleting
                        ? !isAuthenticated
                          ? '等待自動重連…'
                          : batchDeleteProgress
                            ? `刪除中 ${batchDeleteProgress.current}/${batchDeleteProgress.total}`
                            : '刪除中…'
                        : `已選取 ${selectedCount} / ${mails.length} 封`}
                    </p>
                  ) : isDemoPreview ? (
                    <p className="truncate text-[0.6875rem] text-[var(--text-muted)]">
                      試用範例 · 僅本機預覽
                    </p>
                  ) : (
                    isSignedIn &&
                    displayUsername && (
                      <p className="truncate text-[0.6875rem] text-[var(--text-muted)]">
                        {displayUsername}
                        {isReconnecting
                          ? ' · 自動重連中…'
                          : isOfflineReady
                            ? isDdosBlocked
                              ? ' · 冷卻保護中'
                              : bbs.lastError
                                ? ' · 已離線'
                                : ' · 待命中'
                            : ''}
                      </p>
                    )
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                {selectionMode ? (
                  <button
                    type="button"
                    data-testid="mail-select-cancel-btn"
                    onClick={handleExitSelectionMode}
                    aria-label={batchDeleting ? '停止批次刪除' : '取消多選'}
                    title={batchDeleting ? '停止批次刪除' : '取消多選'}
                    className="minptt-confirm-in inline-flex h-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 text-xs font-semibold text-[var(--text-primary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
                  >
                    {batchDeleting ? '停止' : '取消'}
                  </button>
                ) : isTrackedTab ? (
                  <>
                    {trackedAnyUnreadCount > 0 && (
                      <button
                        type="button"
                        data-testid="tracked-mark-all-read-btn"
                        onClick={() => {
                          trackedThreadsStore.markAllRead(trackedOwnerKey);
                          showToast('已全部標為已讀');
                        }}
                        className="inline-flex h-9 items-center gap-1 rounded-xl bg-[var(--bg-elevated)] px-2.5 text-xs font-semibold text-[var(--text-secondary)] transition active:scale-95 hover:text-[var(--text-primary)]"
                      >
                        <CheckCheck className="h-3.5 w-3.5" />
                        <span>全部已讀</span>
                      </button>
                    )}
                    {trackedSnap.threads.length > 0 && (isNativeApp() || !isDemoMode()) && (
                      <button
                        type="button"
                        data-testid="tracked-refresh-btn"
                        onClick={handleManualTrackedRefresh}
                        disabled={trackedSnap.checkingManual}
                        title="檢查追蹤文章更新"
                        aria-label="檢查追蹤文章更新"
                        className="hidden h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] sm:flex"
                      >
                        <RefreshCw className={`h-4 w-4 ${trackedSnap.checking ? 'animate-spin' : ''}`} />
                      </button>
                    )}
                  </>
                ) : isDemoPreview ? (
                  <>
                    {mails.length > 0 && (
                      <button
                        type="button"
                        data-testid="mail-select-mode-btn"
                        onClick={() => {
                          setConfirmBatchDelete(false);
                          enterMailSelect();
                        }}
                        title="批次選取信件"
                        aria-label="批次選取信件"
                        className="inline-flex h-9 shrink-0 items-center rounded-xl px-2.5 text-xs font-medium text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        選取
                      </button>
                    )}
                    <a
                      href={DEMO_APP_DOWNLOAD_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-9 items-center gap-1 rounded-xl bg-[var(--accent-soft)] px-3 text-xs font-semibold text-[var(--accent-strong)] transition active:scale-95 hover:brightness-110"
                    >
                      <Download className="h-3.5 w-3.5" />
                      下載 App
                    </a>
                  </>
                ) : (
                  isSignedIn && (
                    <>
                      {mails.length > 0 && (
                        <button
                          type="button"
                          data-testid="mail-select-mode-btn"
                          disabled={loadingList || isReconnecting}
                          onClick={() => {
                            setConfirmBatchDelete(false);
                            enterMailSelect();
                          }}
                          title="批次選取信件"
                          aria-label="批次選取信件"
                          className="inline-flex h-9 shrink-0 items-center rounded-xl px-2.5 text-xs font-medium text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                        >
                          選取
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleOpenNewCompose}
                        title="寫新信"
                        className="inline-flex h-9 items-center gap-1 rounded-xl bg-[var(--accent-soft)] px-3 text-xs font-semibold text-[var(--accent-strong)] transition active:scale-95"
                      >
                        <PenSquare className="h-3.5 w-3.5" />
                        寫信
                      </button>
                      <button
                        type="button"
                        onClick={() => void loadInbox(true)}
                        disabled={loadingList || isReconnecting || inboxRefreshBlocked}
                        title={inboxRefreshBlocked ? 'PTT 防護系統冷卻保護中' : '重新整理信箱'}
                        aria-label="重新整理信箱"
                        className="hidden h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] disabled:opacity-40 sm:flex"
                      >
                        <RefreshCw className={`h-4 w-4 ${loadingList || isReconnecting ? 'animate-spin' : ''}`} />
                      </button>
                    </>
                  )
                )}
              </div>
            </div>
            <div className="mx-auto w-full max-w-4xl pb-2.5">
                <div
                  role="tablist"
                  aria-label="信箱與推文追蹤"
                  className="relative grid grid-cols-2 rounded-xl bg-[var(--bg-segment-track)] p-1 text-xs font-medium sm:max-w-xs"
                >
                  <span
                    aria-hidden="true"
                    className="segment-active minptt-segment-indicator pointer-events-none absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/2)] rounded-lg bg-[var(--bg-segment-active)] shadow-xs"
                    style={{
                      transform: `translate3d(${isTrackedTab ? '100%' : '0%'}, 0, 0)`,
                    }}
                  />
                  <button
                    type="button"
                    role="tab"
                    data-testid="mail-subtab-inbox"
                    aria-selected={!isTrackedTab}
                    disabled={batchDeleting}
                    onClick={() => setActiveTab('inbox')}
                    className={`relative z-10 inline-flex min-h-[2rem] items-center justify-center gap-1.5 rounded-lg px-2 py-1 transition-colors disabled:opacity-50 ${
                      !isTrackedTab
                        ? 'font-semibold text-[var(--accent-strong)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span>站內信</span>
                    {unreadCount > 0 && (
                      <span
                        data-testid="mail-subtab-inbox-badge"
                        aria-hidden="true"
                        className="h-1.5 w-1.5 rounded-full bg-rose-400"
                      />
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    data-testid="mail-subtab-tracked"
                    aria-selected={isTrackedTab}
                    disabled={batchDeleting}
                    onClick={() => {
                      if (batchDeleting) return;
                      if (selectionMode) clearSelectionState();
                      setActiveTab('tracked');
                    }}
                    className={`relative z-10 inline-flex min-h-[2rem] items-center justify-center gap-1.5 rounded-lg px-2 py-1 transition-colors disabled:opacity-50 ${
                      isTrackedTab
                        ? 'font-semibold text-[var(--accent-strong)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span>追蹤</span>
                    {trackedSnap.badge.unreadThreadCount > 0 && (
                      <span
                        data-testid="mail-subtab-tracked-badge"
                        aria-hidden="true"
                        className="h-1.5 w-1.5 rounded-full bg-rose-400"
                      />
                    )}
                  </button>
                </div>
              </div>
          </div>

          <div
            ref={setSwipeContainerEl}
            data-testid="mail-panel-content"
            className="no-touch-callout flex min-h-0 flex-1 select-none flex-col overflow-hidden"
          >
          <div
            data-testid="mail-swipe-drag-container"
            data-swipe-drag-container="true"
            style={tabSwipe.swipeStyle}
            className="flex min-h-0 flex-1 flex-col"
          >
          <div
            ref={tabSlideElRef}
            data-mail-tab-slide={tabSlide.direction ?? 'none'}
            className="flex min-h-0 flex-1 flex-col"
          >
          {isTrackedTab ? (
            <TrackedThreadsView
              ownerKey={trackedOwnerKey}
              over18Confirmed={over18Confirmed}
              activeArticleKey={activeArticleKey}
              isVisible={isVisible}
              isPeeking={isPeeking}
              onOpenArticle={onOpenTrackedArticle ?? (() => {})}
              onNotify={handleTrackedNotify}
            />
          ) : !canShowInbox ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <div className="w-full max-w-xs rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center shadow-lg">
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-strong)]">
                  <Mail className="h-6 w-6" />
                </div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">PTT 站內信</h2>
                {isDemoMode() ? (
                  <>
                    <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                      {DEMO_READONLY_NOTICE}。
                    </p>
                    <a
                      href={DEMO_APP_DOWNLOAD_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-5 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110"
                    >
                      <Download className="h-4 w-4" />
                      下載 iOS / Android App
                    </a>
                  </>
                ) : (
                  <>
                    <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                      登入你的 PTT 帳號後，即可直接在 App 內閱讀、回覆與寄送站內信。
                    </p>
                    <button
                      type="button"
                      onClick={onOpenLogin}
                      className="mt-5 w-full rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110"
                    >
                      登入 PTT 帳號
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : isReconnecting && mails.length === 0 ? (
            <div
              role="status"
              data-testid="mail-reconnecting-state"
              className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-xs text-[var(--text-secondary)]"
            >
              <Loader2 className="h-6 w-6 animate-spin text-[var(--accent-strong)]" />
              <span className="font-medium text-[var(--text-primary)]">正在自動重連 PTT 信箱…</span>
              {displayUsername && (
                <span className="text-[0.6875rem] text-[var(--text-muted)]">{displayUsername}</span>
              )}
            </div>
          ) : isOfflineReady && mails.length === 0 ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <div
                data-testid="mail-offline-ready-state"
                className="w-full max-w-xs rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center shadow-lg"
              >
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400">
                  <Mail className="h-6 w-6" />
                </div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">
                  {isDdosBlocked
                    ? '已離線 · 冷卻保護中'
                    : bbs.lastError
                      ? '已離線 · 點擊立即重連'
                      : '待命中 · 點擊立即連線'}
                </h2>
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                  {bbs.lastError ||
                    (isDdosBlocked && bbs.ddosBlockedUntil !== null
                      ? `PTT 防護系統冷卻保護中（約剩 ${formatCooldownRemaining((bbs.ddosBlockedUntil - ddosNowMs) / 1000)}），請等冷卻結束後再重連。`
                      : displayUsername
                        ? `帳號 ${displayUsername} 已就緒，重連後即可讀取站內信。`
                        : '點擊立即重連即可讀取站內信。')}
                </p>
                <button
                  type="button"
                  disabled={!awaitingInteractiveAuth && isDdosBlocked}
                  title={
                    !awaitingInteractiveAuth && isDdosBlocked
                      ? 'PTT 防護系統冷卻保護中，請勿重複重連以免延長限制'
                      : undefined
                  }
                  onClick={() => void handleReconnectNow()}
                  className="mt-5 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110 disabled:opacity-50"
                >
                  <RefreshCw className="h-4 w-4" />
                  {awaitingInteractiveAuth
                    ? '前往驗證／確認'
                    : isDdosBlocked
                      ? '冷卻保護中'
                      : '立即重連'}
                </button>
              </div>
            </div>
          ) : (
            <div
              ref={setListScrollEl}
              data-testid="mail-panel-scroll"
              onScroll={(e) => {
                if (!selectedMail) {
                  const nextTop = e.currentTarget.scrollTop;
                  if (pendingInboxRestoreTopRef.current !== null && nextTop === 0) return;
                  inboxScrollTopRef.current = nextTop;
                }
              }}
              className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain"
            >
              <PullToRefreshIndicator
                pullDistance={ptr.pullDistance}
                state={ptr.state}
                isDragging={ptr.isDragging}
              />

              <div className={`mx-auto w-full max-w-4xl ${selectionMode ? 'pb-24' : ''}`}>
              {isDemoPreview && (
                <div
                  data-testid="mail-demo-banner"
                  className="mx-3 mt-2.5 mb-1 flex items-center justify-between gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[0.75rem] text-amber-300 sm:mx-4"
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span className="min-w-0 leading-snug">
                      以下為試用範例信件，可點擊閱讀或測試多選刪除（不會連線至 PTT）。
                    </span>
                  </span>
                  {mails.length < DEMO_MAIL_SAMPLE_COUNT && (
                    <button
                      type="button"
                      data-testid="mail-demo-reset-btn"
                      onClick={resetDemoMailSamples}
                      className="min-h-[1.875rem] shrink-0 rounded-lg bg-amber-500/20 px-2.5 py-1 text-xs font-semibold text-amber-200 transition active:scale-95 hover:bg-amber-500/30"
                    >
                      重設範例
                    </button>
                  )}
                </div>
              )}
              {isReconnecting && (
                <div
                  role="status"
                  data-testid="mail-reconnecting-banner"
                  className="mx-3 mt-2.5 flex items-center gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-300"
                >
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  <span className="min-w-0 truncate">正在自動重連 PTT 信箱…</span>
                </div>
              )}

              {isOfflineReady && (
                <div
                  role="status"
                  data-testid="mail-offline-ready-banner"
                  className="mx-3 mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-300"
                >
                  <span className="min-w-0 truncate font-medium">
                    {bbs.lastError
                      ? `已離線 · ${bbs.lastError}`
                      : isDdosBlocked && bbs.ddosBlockedUntil !== null
                        ? `已離線 · PTT 防護系統冷卻保護中（約剩 ${formatCooldownRemaining((bbs.ddosBlockedUntil - ddosNowMs) / 1000)}）`
                        : '待命中 · 操作時自動連線'}
                  </span>
                  <button
                    type="button"
                    disabled={!awaitingInteractiveAuth && isDdosBlocked}
                    title={
                      !awaitingInteractiveAuth && isDdosBlocked
                        ? 'PTT 防護系統冷卻保護中，請勿重複重連以免延長限制'
                        : undefined
                    }
                    onClick={() => void handleReconnectNow()}
                    className="inline-flex min-h-[2rem] shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[0.75rem] font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110 disabled:opacity-50"
                  >
                    <RefreshCw className="h-3 w-3" />
                    {awaitingInteractiveAuth
                      ? '前往驗證／確認'
                      : isDdosBlocked
                        ? '冷卻保護中'
                        : '立即重連'}
                  </button>
                </div>
              )}

              {listError && (
                <div className="m-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-center text-xs text-rose-300">
                  <p>{listError}</p>
                  <button
                    type="button"
                    disabled={inboxRefreshBlocked}
                    onClick={() => void loadInbox(true)}
                    className="mt-2 min-h-[2.25rem] rounded-lg bg-rose-500/20 px-3.5 py-1.5 font-medium disabled:opacity-40"
                  >
                    {inboxRefreshBlocked ? '冷卻保護中' : '重試'}
                  </button>
                </div>
              )}

              {loadingList && mails.length === 0 ? (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {Array.from({ length: 8 }).map((_, i) => (
                    <div key={i} className="space-y-2 px-3 py-3.5 sm:px-4">
                      <div className="h-4 w-3/4 animate-pulse rounded bg-[var(--bg-elevated)] motion-reduce:animate-none" />
                      <div className="h-3 w-1/3 animate-pulse rounded bg-[var(--bg-elevated)] motion-reduce:animate-none" />
                    </div>
                  ))}
                </div>
              ) : visibleMails.length === 0 ? (
                <div className="flex flex-col items-center justify-center px-6 py-16 text-center text-xs text-[var(--text-muted)]">
                  <MailOpen className="mb-2.5 h-8 w-8 opacity-40" />
                  <p>
                    {mails.length > 0
                      ? '目前所有信件皆已因封鎖或檢舉而隱藏'
                      : isDemoPreview
                        ? '已清空範例信件'
                        : '信箱目前沒有信件'}
                  </p>
                  {isDemoPreview && (
                    <button
                      type="button"
                      data-testid="mail-demo-empty-reset-btn"
                      onClick={resetDemoMailSamples}
                      className="mt-3 rounded-xl bg-[var(--bg-elevated)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
                    >
                      重設範例信件
                    </button>
                  )}
                </div>
              ) : (
                <>
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {visibleMails.map((mail) => (
                      <MailListRow
                        key={mail.index}
                        mail={mail}
                        selectionMode={selectionMode}
                        isSelected={selectedMailIndices.has(mail.index)}
                        disabled={batchDeleting}
                        onOpen={handleOpenMail}
                        onToggleSelect={handleToggleSelect}
                        onEnterSelect={handleEnterSelect}
                        onLongPressTouchEnd={handleLongPressTouchEnd}
                        isGhostClickSuppressed={isGhostClickSuppressed}
                      />
                    ))}
                  </div>

                  {oldestIndex > 1 && (
                    <div className="space-y-2 p-4 text-center">
                      {olderError && (
                        <div
                          role="alert"
                          data-testid="mail-older-error"
                          className="mx-auto flex max-w-md flex-wrap items-center justify-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
                        >
                          <span>{olderError}</span>
                          <button
                            type="button"
                            onClick={handleLoadOlder}
                            disabled={loadingOlder || loadingList || batchDeleting || inboxRefreshBlocked}
                            className="min-h-[2rem] rounded-lg bg-rose-500/20 px-3 py-1 font-medium transition active:scale-95 disabled:opacity-50"
                          >
                            {inboxRefreshBlocked ? '冷卻保護中' : '重試'}
                          </button>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={handleLoadOlder}
                        disabled={loadingOlder || loadingList || batchDeleting || inboxRefreshBlocked}
                        className="min-h-[2.5rem] w-full max-w-xs rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition active:scale-[0.98] hover:bg-[var(--bg-elevated)] disabled:opacity-50"
                      >
                        {loadingOlder || loadingList
                          ? '載入中…'
                          : inboxRefreshBlocked
                            ? '冷卻保護中'
                            : '載入更早信件'}
                      </button>
                    </div>
                  )}
                </>
              )}
              </div>
            </div>
          )}
          </div>
          </div>
          </div>

          {/* Docked Multi-Select Batch Action Bar (unified with BoardsPanel saved articles) */}
          {selectionMode && !isTrackedTab && (
            <MultiSelectActionBar
              testId="mail-multiselect-bar"
              selectAllTestId="mail-select-all-btn"
              countTestId="mail-select-count"
              deleteTestId="mail-batch-delete-btn"
              confirmBarTestId="mail-batch-delete-confirm-bar"
              confirmCancelTestId="mail-batch-delete-cancel"
              confirmSubmitTestId="mail-batch-delete-confirm"
              innerClassName="mx-auto w-full max-w-4xl"
              hasBottomNav={hasBottomNav}
              selectedCount={selectedCount}
              countLabel={`已選 ${selectedCount} 封`}
              allSelected={allLoadedSelected}
              selectAllDisabled={batchDeleting || mails.length === 0}
              deleteLabel={selectedCount > 0 ? `刪除 (${selectedCount})` : '刪除'}
              confirming={confirmBatchDelete}
              confirmMessage={`確定刪除已選取的 ${selectedCount} 封信件？此操作無法復原。${
                selectedMarkedCount > 0
                  ? `（含 ${selectedMarkedCount} 封已標記 m 的信件，PTT 可能無法刪除）`
                  : ''
              }`}
              confirmSubmitLabel="確認刪除"
              confirmAriaLabel="確認批次刪除信件"
              busy={
                batchDeleting
                  ? {
                      testId: 'mail-batch-delete-progress-bar',
                      text: !isAuthenticated
                        ? '等待自動重連 PTT 並刪除信件…'
                        : batchDeleteStopping
                          ? '正在完成目前這封並停止…'
                          : batchDeleteProgress
                            ? `正在刪除第 ${batchDeleteProgress.current}/${batchDeleteProgress.total} 封信件…`
                            : '正在刪除信件…',
                      ...(!batchDeleteStopping &&
                      batchDeleteProgress &&
                      batchDeleteProgress.current < batchDeleteProgress.total
                        ? {
                            actionLabel: '停止剩餘',
                            actionTestId: 'mail-batch-delete-stop',
                            onAction: () => {
                              batchDeleteCancelledRef.current = true;
                              setBatchDeleteStopping(true);
                            },
                          }
                        : {}),
                    }
                  : null
              }
              onToggleSelectAll={handleToggleSelectAll}
              onRequestDelete={() => setConfirmBatchDelete(true)}
              onCancelConfirm={() => setConfirmBatchDelete(false)}
              onConfirmDelete={() => void handleBatchDelete()}
            />
          )}
      </div>

      {/* Mail Report / Hide Modal */}
      <ReportContentModal
        target={isVisible ? reportMailTarget : null}
        canBlockAuthor
        authorAlreadyBlocked={Boolean(
          reportMailTarget?.authorId && isBlockedAuthor(reportMailTarget.authorId),
        )}
        onConfirm={({ alsoBlockAuthor }) => {
          if (selectedMail) {
            hideArticle('__mail__', mailHiddenId(selectedMail));
          }
          if (alsoBlockAuthor && reportMailTarget?.authorId) {
            addBlockedAuthor(reportMailTarget.authorId);
          }
        }}
        onClose={() => setReportMailTarget(null)}
      />

      {/* Compose / Reply Modal */}
      {isVisible && composeOpen && (
        <MailComposeSheet
          composeSwipe={composeSwipe}
          isSignedIn={isSignedIn}
          isAuthenticated={isAuthenticated}
          isReconnecting={isReconnecting}
          isOfflineReady={isOfflineReady}
          displayUsername={displayUsername}
          sending={sending}
          pendingPrefill={pendingPrefill}
          confirmDiscardMail={confirmDiscardMail}
          composeTo={composeTo}
          composeSubject={composeSubject}
          composeBody={composeBody}
          composeError={composeError}
          saveCopy={saveCopy}
          requestCloseCompose={requestCloseCompose}
          setPendingPrefill={setPendingPrefill}
          handleConfirmOverwriteDraft={handleConfirmOverwriteDraft}
          setConfirmDiscardMail={setConfirmDiscardMail}
          forceCloseCompose={forceCloseCompose}
          discardAndCloseCompose={discardAndCloseCompose}
          handleSendMail={handleSendMail}
          handleComposeToChange={handleComposeToChange}
          handleComposeSubjectChange={handleComposeSubjectChange}
          handleComposeBodyChange={handleComposeBodyChange}
          setSaveCopy={setSaveCopy}
        />
      )}
    </div>
  );

  return panelBody;
});

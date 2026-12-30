import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Check,
  CheckCheck,
  CheckSquare,
  Download,
  Loader2,
  Mail,
  MailOpen,
  PenSquare,
  RefreshCw,
  Reply,
  Send,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type { MailDetail, MailSummary } from '../../../shared/types';
import { pttBbsSession } from '../../bbs/session';
import { useBbsSession } from '../../hooks/useBbsSession';
import { resolveBbsAccountState } from '../../lib/bbsAccountState';
import { openExternalUrl } from '../../native/pttNative';
import {
  DEMO_APP_DOWNLOAD_URL,
  DEMO_READONLY_NOTICE,
  isDemoMode,
} from '../../lib/demoMode';
import { useBackHandler } from '../../lib/backButton';
import { clearCssAnimation, prefersReducedMotion, replayCssAnimation, tryVibrate } from '../../lib/motion';
import { formatPttArticleDate, parsePttAuthorDisplay } from '../../lib/formatArticleMeta';
import {
  SWIPE_BACK_SCRIM_MAX_OPACITY,
  usePullToRefresh,
  useSwipeBack,
  type SwipeBackHost,
  type SwipeBackPhase,
} from '../../hooks/useMobileGestures';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { clearWindowSelection, useGhostClickGuard } from '../../hooks/useGhostClickGuard';
import { PullToRefreshIndicator } from '../Layout/PullToRefreshIndicator';
import { safeHttpUrl } from '../../lib/safeUrl';
import { isNativeApp } from '../../native/pttNative';
import { useHorizontalSwipe, useTabSlideAnimation } from '../../hooks/useHorizontalSwipe';
import { resolveTrackedOwnerKey } from '../../lib/trackedThreads';
import { trackedThreadsStore, useTrackedThreads } from '../../lib/trackedThreadsStore';
import { TrackedThreadsView, type OpenTrackedArticleHandler } from './TrackedThreadsView';

export type MailSubTab = 'inbox' | 'tracked';

export interface MailComposePrefill {
  to: string;
  subject?: string;
  nonce: number;
}

interface MailPanelProps {
  onOpenLogin: () => void;
  onUnreadCountChange?: (count: number) => void;
  onClose?: () => void;
  composePrefill?: MailComposePrefill | null;
  onConsumePrefill?: () => void;
  initialTab?: MailSubTab;
  onTabChange?: (tab: MailSubTab) => void;
  over18Confirmed?: boolean;
  activeArticleKey?: string | null;
  isVisible?: boolean;
  /** True while revealed underneath a sliding ArticleReader during interactive swipe-back/push. */
  isPeeking?: boolean;
  onOpenTrackedArticle?: OpenTrackedArticleHandler;
}

const URL_SPLIT_RE = /(https?:\/\/[^\s<>"'()[\]{}]+)/gi;
const MAIL_STALE_MS = 60_000;
const MAIL_PAGE_SIZE = 20;
const MAIL_DRAFT_KEY_PREFIX = 'minptt_mail_draft_';
export const MAIL_LONG_PRESS_DELAY_MS = 450;
const MAIL_LONG_PRESS_MOVE_THRESHOLD_PX = 10;
const MAIL_LONG_PRESS_GHOST_CLICK_MS = 450;

interface MailDraft {
  to: string;
  subject: string;
  body: string;
}

function getMailDraftKey(owner: string): string {
  return `${MAIL_DRAFT_KEY_PREFIX}${owner}`;
}

function isNonEmptyMailDraft(draft: MailDraft | null | undefined): draft is MailDraft {
  return Boolean(draft && (draft.to.trim() || draft.subject.trim() || draft.body.trim()));
}

function readMailDraft(owner: string): MailDraft | null {
  try {
    const raw = window.localStorage.getItem(getMailDraftKey(owner));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MailDraft> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const draft: MailDraft = {
      to: typeof parsed.to === 'string' ? parsed.to : '',
      subject: typeof parsed.subject === 'string' ? parsed.subject : '',
      body: typeof parsed.body === 'string' ? parsed.body : '',
    };
    return isNonEmptyMailDraft(draft) ? draft : null;
  } catch {
    return null;
  }
}

function writeMailDraft(owner: string, draft: MailDraft): void {
  try {
    if (!isNonEmptyMailDraft(draft)) {
      window.localStorage.removeItem(getMailDraftKey(owner));
      return;
    }
    window.localStorage.setItem(getMailDraftKey(owner), JSON.stringify(draft));
  } catch {
    // ignore storage quota / private-mode errors
  }
}

function clearMailDraft(owner: string): void {
  try {
    window.localStorage.removeItem(getMailDraftKey(owner));
  } catch {
    // ignore storage errors
  }
}

interface MailListRowProps {
  mail: MailSummary;
  selectionMode: boolean;
  isSelected: boolean;
  disabled: boolean;
  onOpen: (mail: MailSummary) => void;
  onToggleSelect: (index: number) => void;
  onEnterSelect: (index: number) => void;
  onLongPressTouchEnd: () => void;
  isGhostClickSuppressed: () => boolean;
}

const MailListRow = React.memo(function MailListRow({
  mail,
  selectionMode,
  isSelected,
  disabled,
  onOpen,
  onToggleSelect,
  onEnterSelect,
  onLongPressTouchEnd,
  isGhostClickSuppressed,
}: MailListRowProps) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const touchActiveRef = useRef(false);
  const longPressFiredRef = useRef(false);
  const suppressClickUntilRef = useRef(0);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  useEffect(() => {
    if (disabled || selectionMode) {
      touchActiveRef.current = false;
      clearTimer();
      startPosRef.current = null;
    }
  }, [disabled, selectionMode, clearTimer]);

  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      suppressClickUntilRef.current = 0;
      if (disabled || selectionMode || e.touches.length !== 1) {
        touchActiveRef.current = false;
        clearTimer();
        startPosRef.current = null;
        return;
      }
      const touch = e.touches[0];
      touchActiveRef.current = true;
      startPosRef.current = { x: touch.clientX, y: touch.clientY };
      longPressFiredRef.current = false;
      clearTimer();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        longPressFiredRef.current = true;
        suppressClickUntilRef.current = Date.now() + 700;
        clearWindowSelection();
        tryVibrate(12);
        onEnterSelect(mail.index);
      }, MAIL_LONG_PRESS_DELAY_MS);
    },
    [disabled, selectionMode, clearTimer, onEnterSelect, mail.index],
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (timerRef.current === null || !startPosRef.current) return;
      if (e.touches.length !== 1) {
        clearTimer();
        startPosRef.current = null;
        return;
      }
      const dx = e.touches[0].clientX - startPosRef.current.x;
      const dy = e.touches[0].clientY - startPosRef.current.y;
      if (
        dx * dx + dy * dy >
        MAIL_LONG_PRESS_MOVE_THRESHOLD_PX * MAIL_LONG_PRESS_MOVE_THRESHOLD_PX
      ) {
        clearTimer();
        startPosRef.current = null;
      }
    },
    [clearTimer],
  );

  const handleTouchEndOrCancel = useCallback(
    (e: React.TouchEvent) => {
      touchActiveRef.current = false;
      clearTimer();
      startPosRef.current = null;
      if (longPressFiredRef.current) {
        if (e.cancelable) {
          e.preventDefault();
        }
        suppressClickUntilRef.current = Date.now() + MAIL_LONG_PRESS_GHOST_CLICK_MS;
        longPressFiredRef.current = false;
        onLongPressTouchEnd();
      }
    },
    [clearTimer, onLongPressTouchEnd],
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (disabled) return;
      const isTouch = touchActiveRef.current;
      const alreadyHandled =
        longPressFiredRef.current || Date.now() < suppressClickUntilRef.current;
      if (isTouch && !startPosRef.current && !alreadyHandled) {
        return;
      }
      e.preventDefault();
      clearTimer();
      startPosRef.current = null;
      if (alreadyHandled) return;
      if (selectionMode) {
        onToggleSelect(mail.index);
      } else {
        if (isTouch) {
          longPressFiredRef.current = true;
          suppressClickUntilRef.current = Date.now() + 700;
          clearWindowSelection();
        }
        onEnterSelect(mail.index);
      }
    },
    [disabled, clearTimer, selectionMode, onToggleSelect, onEnterSelect, mail.index],
  );

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      if (
        disabled ||
        longPressFiredRef.current ||
        Date.now() < suppressClickUntilRef.current ||
        isGhostClickSuppressed()
      ) {
        e.preventDefault();
        e.stopPropagation();
        longPressFiredRef.current = false;
        suppressClickUntilRef.current = 0;
        return;
      }
      if (selectionMode) {
        onToggleSelect(mail.index);
      } else {
        onOpen(mail);
      }
    },
    [disabled, isGhostClickSuppressed, selectionMode, onToggleSelect, onOpen, mail],
  );

  return (
    <button
      type="button"
      data-testid={`mail-row-${mail.index}`}
      data-selected={selectionMode && isSelected ? 'true' : undefined}
      aria-pressed={selectionMode ? isSelected : undefined}
      disabled={disabled}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEndOrCancel}
      onTouchCancel={handleTouchEndOrCancel}
      onContextMenu={handleContextMenu}
      onClick={handleClick}
      className={`no-touch-callout flex w-full select-none items-start gap-3 px-4 py-3 text-left transition-[background-color,opacity] active:bg-[var(--bg-active)] disabled:opacity-60 ${
        selectionMode && isSelected
          ? 'bg-[var(--accent-soft)]/55 hover:bg-[var(--accent-soft)]/70'
          : 'hover:bg-[var(--bg-hover)]'
      }`}
    >
      {selectionMode ? (
        <span
          aria-hidden="true"
          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
            isSelected
              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
              : 'border-[var(--border-strong)] bg-[var(--bg-surface)]'
          }`}
        >
          {isSelected && <Check className="h-3.5 w-3.5 stroke-[2.5]" />}
        </span>
      ) : (
        <div className="mt-1.5 flex w-2.5 shrink-0 justify-center">
          {mail.isUnread && (
            <span className="h-2 w-2 rounded-full bg-[var(--accent-strong)]" />
          )}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div
          className={`truncate text-[length:calc(0.90625rem*var(--list-font-scale,1))] leading-snug ${
            mail.isUnread
              ? 'font-bold text-[var(--text-primary)]'
              : 'font-medium text-[var(--text-secondary)]'
          }`}
        >
          {mail.title}
        </div>
        <div className="mt-1 flex items-center gap-2 text-[0.6875rem] text-[var(--text-muted)]">
          <span className="truncate font-medium text-[var(--text-secondary)]">
            {mail.author}
          </span>
          <span className="font-mono-num shrink-0">{mail.date}</span>
          {mail.isReplied && (
            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[0.625rem] text-sky-400">
              已回
            </span>
          )}
          {mail.isMarked && (
            <span
              title="已標記保護 (m)"
              className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[0.625rem] font-semibold text-amber-400"
            >
              m
            </span>
          )}
          <span className="font-mono-num ml-auto opacity-60">#{mail.index}</span>
        </div>
      </div>
    </button>
  );
});

function renderMailLine(line: string) {
  if (!line.trim()) return <div className="h-3" />;
  const parts = line.split(URL_SPLIT_RE);
  return (
    <div className="min-h-[1.35em] break-words">
      {parts.map((part, i) => {
        if (/^https?:\/\//i.test(part)) {
          const clean = part.replace(/[.,;:!?)]+$/, '');
          const trail = part.slice(clean.length);
          const safeUrl = safeHttpUrl(clean);
          if (!safeUrl) {
            return <React.Fragment key={i}>{part}</React.Fragment>;
          }
          return (
            <React.Fragment key={i}>
              <a
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => {
                  e.preventDefault();
                  void openExternalUrl(safeUrl);
                }}
                className="break-all text-sky-400 underline-offset-2 hover:underline"
              >
                {clean}
              </a>
              {trail}
            </React.Fragment>
          );
        }
        return <React.Fragment key={i}>{part}</React.Fragment>;
      })}
    </div>
  );
}

export function MailPanel({
  onOpenLogin,
  onUnreadCountChange,
  onClose,
  composePrefill = null,
  onConsumePrefill,
  initialTab = 'inbox',
  onTabChange,
  over18Confirmed = false,
  activeArticleKey = null,
  isVisible = true,
  isPeeking = false,
  onOpenTrackedArticle,
}: MailPanelProps) {
  const bbs = useBbsSession();
  const accountState = resolveBbsAccountState(bbs);
  const isAuthenticated = bbs.isAuthenticated;
  const isSignedIn = accountState !== 'logged_out';
  const isReconnecting = accountState === 'reconnecting';
  const isOfflineReady = accountState === 'offline_ready';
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
  const trackedAnyUnreadCount = useMemo(
    () => trackedSnap.threads.filter((t) => !t.deleted && t.unreadCount > 0).length,
    [trackedSnap.threads],
  );

  // Hydrate immediately from session cache so tab switch is 0ms with zero flash!
  const [mails, setMails] = useState<MailSummary[]>(() =>
    isSignedIn ? pttBbsSession.getCachedMailList().mails : [],
  );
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

  // Batch multi-select & delete
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedMailIndices, setSelectedMailIndices] = useState<Set<number>>(() => new Set());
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
  const [toast, setToast] = useState<string | null>(null);

  const [listScrollEl, setListScrollEl] = useState<HTMLDivElement | null>(null);
  const [readerEl, setReaderEl] = useState<HTMLDivElement | null>(null);
  const readerElRef = useRef<HTMLDivElement | null>(null);
  readerElRef.current = readerEl;
  const inboxPaneRef = useRef<HTMLDivElement | null>(null);
  const mailScrimRef = useRef<HTMLDivElement | null>(null);
  const inboxScrollTopRef = useRef(0);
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
    }
    setMailTransition('push');
    mailTransitionTimerRef.current = setTimeout(() => {
      mailTransitionTimerRef.current = null;
      setMailTransition('idle');
    }, 230);
  }, []);
  useEffect(() => clearMailTransition, [clearMailTransition]);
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
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unreadCount = mails.filter((m) => m.isUnread).length;

  const clearSelectionState = useCallback(() => {
    setSelectionMode(false);
    setSelectedMailIndices(new Set());
    setConfirmBatchDelete(false);
    setBatchDeleteStopping(false);
  }, []);

  const resetAllMailState = useCallback(() => {
    didInitialEmptyConnectRef.current = false;
    batchDeleteCancelledRef.current = true;
    ownerEpochRef.current++;
    inboxReqSeqRef.current++;
    olderReqSeqRef.current++;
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
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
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
    setSelectionMode(false);
    setSelectedMailIndices(new Set());
    setConfirmBatchDelete(false);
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
    setToast(null);
  }, [disarmGhostClickGuard, clearMailTransition]);

  useEffect(() => {
    onUnreadCountChange?.(unreadCount);
  }, [unreadCount, onUnreadCountChange]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      batchDeleteCancelledRef.current = true;
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2600);
  }, []);

  const handleTrackedNotify = useCallback(
    (_kind: 'ok' | 'err', msg: string) => {
      showToast(msg);
    },
    [showToast],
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
      .finally(() => {
        if (trackedManualAbortRef.current === ac) {
          trackedManualAbortRef.current = null;
        }
      });
  }, [trackedOwnerKey, over18Confirmed, activeArticleKey]);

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
        if (seq !== inboxReqSeqRef.current) return;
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
    if (loadingOlder || mails.length === 0) return;
    const minIndex = mails[mails.length - 1]?.index ?? 1;
    if (minIndex <= 1) return;
    const inboxSeq = inboxReqSeqRef.current;
    const olderSeq = ++olderReqSeqRef.current;
    setLoadingOlder(true);
    setOlderError(null);
    try {
      const updated = await pttBbsSession.fetchOlderMails(minIndex);
      if (inboxSeq !== inboxReqSeqRef.current || olderSeq !== olderReqSeqRef.current) return;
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
      if (inboxSeq !== inboxReqSeqRef.current || olderSeq !== olderReqSeqRef.current) return;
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

    if (ownerChanged || accountState === 'logged_out') {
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
        if (!bbs.lastError && !hasMails && !awaitingInteractiveAuth) {
          void pttBbsSession.reconnectNow();
        }
      }
    }
  }, [accountState, currentOwner, bbs.lastError, awaitingInteractiveAuth, loadInbox, resetAllMailState, isTrackedTab]);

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
      isVisible && !isTrackedTab && isSignedIn && !selectedMail && !composeOpen && !selectionMode && !batchDeleting,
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
      if (e.key !== 'Escape') return;
      if (composeOpen) {
        if (sending) return;
        if (confirmDiscardMail) setConfirmDiscardMail(false);
        else requestCloseCompose();
      } else if (selectedMail) {
        if (deleting) return;
        handleCloseReader();
      } else if (selectionMode) {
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
      listScrollEl.scrollTop = inboxScrollTopRef.current;
    }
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
  useBackHandler(isVisible && Boolean(selectedMail), () => {
    if (deleting) return;
    handleCloseReader();
  });
  useBackHandler(isVisible && selectionMode && !selectedMail && !composeOpen, () => {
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
  });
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

  const handleOpenMail = useCallback(async (mail: MailSummary) => {
    if (batchDeletingRef.current) return;
    const reqSeq = ++detailReqSeqRef.current;
    setSelectedMail(mail);
    setDetailError(null);
    setConfirmDelete(false);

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
  }, []);

  const handleEnterSelect = useCallback((index: number) => {
    if (batchDeletingRef.current) return;
    setSelectionMode(true);
    setConfirmBatchDelete(false);
    setSelectedMailIndices(new Set([index]));
  }, []);

  const handleToggleSelect = useCallback((index: number) => {
    if (batchDeletingRef.current) return;
    setConfirmBatchDelete(false);
    setSelectedMailIndices((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);

  const handleLongPressTouchEnd = useCallback(() => {
    armGhostClickGuard(MAIL_LONG_PRESS_GHOST_CLICK_MS);
  }, [armGhostClickGuard]);

  const handleToggleSelectAll = useCallback(() => {
    if (batchDeletingRef.current) return;
    setConfirmBatchDelete(false);
    setSelectedMailIndices((prev) => {
      if (mails.length > 0 && mails.every((m) => prev.has(m.index))) {
        return new Set();
      }
      return new Set(mails.map((m) => m.index));
    });
  }, [mails]);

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

    const initialMailCount = mailsCountRef.current;
    const mailByIndex = new Map(mails.map((m) => [m.index, m]));
    const opEpoch = ownerEpochRef.current;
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
        setSelectedMailIndices((prev) => {
          const next = new Set(prev);
          next.delete(targetIndex);
          return next;
        });
      }
      if (!failedReason && batchDeleteCancelledRef.current && deletedCount < targets.length) {
        wasCancelled = true;
      }
    } finally {
      batchDeletingRef.current = false;
      if (opEpoch === ownerEpochRef.current && mountedRef.current) {
        setBatchDeleting(false);
        setBatchDeleteStopping(false);
        setBatchDeleteProgress(null);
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
  const selectedCount = selectedMailIndices.size;
  const allLoadedSelected =
    mails.length > 0 && mails.every((m) => selectedMailIndices.has(m.index));
  const selectedMarkedCount = selectionMode
    ? mails.filter((m) => selectedMailIndices.has(m.index) && m.isMarked).length
    : 0;

  const panelBody = (
    <div
      data-testid="mail-panel-root"
      className="relative flex min-h-0 flex-1 h-full w-full flex-col overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]"
    >
      {/* Toast banner */}
      {toast && (
        <div
          role="status"
          className="minptt-fade-in pointer-events-none fixed left-1/2 top-[calc(env(safe-area-inset-top,0px)+3.75rem)] z-[60] max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-full border border-emerald-500/30 bg-[var(--bg-surface)]/95 px-4 py-1.5 text-center text-xs font-semibold text-emerald-400 shadow-lg backdrop-blur-md"
        >
          <span className="inline-flex items-center gap-1.5">
            <Check className="h-3.5 w-3.5 shrink-0" />
            <span>{toast}</span>
          </span>
        </div>
      )}

      {/* Reader View when a mail is open */}
      {selectedMail && (
        <div
          ref={setReaderEl}
          className={
            isPeekingInbox
              ? `swipe-back-surface-active ${isMailPushing ? 'minptt-page-push-in ' : ''}absolute inset-0 z-20 flex min-h-0 flex-col overflow-hidden bg-[var(--bg-app)]`
              : 'relative flex min-h-0 flex-1 h-full flex-col overflow-hidden bg-[var(--bg-app)]'
          }
        >
          <div className="flex min-h-0 flex-1 h-full flex-col bg-[var(--bg-app)]">
            {/* Mail Reader Header */}
            <div className="pt-safe shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-2.5 backdrop-blur-md">
              <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-2 py-2">
                <div className="flex min-w-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleCloseReader}
                  aria-label="返回收件匣"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-primary)] transition active:scale-95 hover:bg-[var(--bg-hover)] disabled:opacity-40"
                >
                  <ArrowLeft className="h-4.5 w-4.5" />
                </button>
                <span className="truncate text-sm font-bold">信件內容</span>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleReplyCurrent}
                  className="inline-flex h-9 items-center gap-1 rounded-xl bg-[var(--accent-soft)] px-3 text-xs font-semibold text-[var(--accent-strong)] transition active:scale-95 disabled:opacity-45"
                >
                  <Reply className="h-3.5 w-3.5" />
                  回覆
                </button>
                {confirmDelete && !deleting && (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="inline-flex h-9 items-center rounded-xl bg-[var(--bg-elevated)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition active:scale-95 hover:text-[var(--text-primary)]"
                  >
                    取消
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleDeleteCurrent}
                  disabled={deleting}
                  aria-label={confirmDelete ? '確認刪除此封信件' : '刪除信件'}
                  title={confirmDelete ? '確認刪除' : '刪除信件'}
                  className={`inline-flex h-9 items-center gap-1 rounded-xl px-2.5 text-xs font-semibold transition active:scale-95 ${
                    confirmDelete || deleting
                      ? 'bg-rose-600 text-white'
                      : 'text-[var(--text-secondary)] hover:bg-rose-500/12 hover:text-rose-400'
                  }`}
                >
                  {deleting ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>{!isAuthenticated ? '等待自動重連…' : '刪除中…'}</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="h-3.5 w-3.5" />
                      {confirmDelete && <span>確認刪除</span>}
                    </>
                  )}
                </button>
              </div>
              </div>
            </div>

            {/* Mail Reader Body */}
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 py-5 sm:px-6">
              {loadingDetail ? (
                <div className="mx-auto max-w-2xl space-y-3">
                  <div
                    role="status"
                    data-testid="mail-detail-loading-status"
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium ${
                      !isAuthenticated
                        ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                        : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400'
                    }`}
                  >
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                    <span>{!isAuthenticated ? '等待自動重連並讀取信件…' : '讀取信件內容中…'}</span>
                  </div>
                  <div aria-hidden="true" className="minptt-skeleton-fade space-y-3 select-none">
                    <div className="minptt-skeleton h-6 w-[76%] rounded-lg" />
                    <div className="minptt-skeleton h-4 w-[44%] rounded" />
                    <div className="mt-5 space-y-2.5">
                      {(['92%', '100%', '84%', '62%', '96%', '78%', '52%'] as const).map(
                        (width, i) => (
                          <div
                            key={i}
                            style={{ width }}
                            className="minptt-skeleton h-[0.875rem] rounded-md"
                          />
                        ),
                      )}
                    </div>
                  </div>
                </div>
              ) : detailError ? (
                <div className="mx-auto max-w-md rounded-2xl border border-rose-500/30 bg-rose-500/10 p-5 text-center text-xs text-rose-300">
                  <p>{detailError}</p>
                  <button
                    type="button"
                    onClick={() => handleOpenMail(selectedMail)}
                    className="mt-3 min-h-[2.25rem] rounded-lg bg-rose-500/20 px-4 py-1.5 font-semibold"
                  >
                    重試
                  </button>
                </div>
              ) : mailDetail ? (
                <article className="mx-auto max-w-2xl pb-8">
                  <header className="border-b border-[var(--border-subtle)] pb-4">
                    <h1 className="text-lg font-bold leading-snug text-[var(--text-primary)]">
                      {mailDetail.title}
                    </h1>
                    {(() => {
                      const authorMeta = parsePttAuthorDisplay(mailDetail.author);
                      const dateMeta = formatPttArticleDate(mailDetail.date);
                      return (
                        <div className="mt-2.5 flex items-center justify-between gap-2.5 text-xs text-[var(--text-secondary)]">
                          <span className="inline-flex min-w-0 items-center gap-1.5">
                            <User className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]" />
                            <span className="max-w-[11rem] shrink-0 truncate font-semibold text-[var(--text-primary)] sm:max-w-none">
                              {authorMeta.id}
                            </span>
                            {authorMeta.nickname && (
                              <span className="min-w-0 truncate text-[var(--text-muted)]">
                                {authorMeta.nickname}
                              </span>
                            )}
                          </span>
                          {dateMeta.short && (
                            <time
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
                  <div className="mt-4 space-y-0.5 text-[length:calc(0.9375rem*var(--article-font-scale,1))] leading-relaxed text-[var(--text-primary)]">
                    {mailDetail.lines.map((line, i) => (
                      <React.Fragment key={i}>{renderMailLine(line)}</React.Fragment>
                    ))}
                  </div>
                </article>
              ) : null}
            </div>
          </div>
        </div>
      )}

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
            : 'flex min-h-0 flex-1 flex-col'
        }
      >
          <div className="pt-safe shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-4 backdrop-blur-md">
            <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-2 py-2.5">
            {selectionMode ? (
              <>
                <div className="flex min-w-0 items-center gap-2">
                  <button
                    type="button"
                    data-testid="mail-select-cancel-btn"
                    onClick={handleExitSelectionMode}
                    aria-label={batchDeleting ? '停止批次刪除' : '取消多選'}
                    title={batchDeleting ? '停止' : '取消'}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-primary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
                  >
                    <X className="h-4.5 w-4.5" />
                  </button>
                  <span
                    data-testid="mail-select-count"
                    className="font-mono-num truncate text-sm font-bold"
                  >
                    {batchDeleting
                      ? !isAuthenticated
                        ? '等待自動重連…'
                        : batchDeleteProgress
                          ? `刪除中 ${batchDeleteProgress.current}/${batchDeleteProgress.total}`
                          : '刪除中…'
                      : `已選 ${selectedCount} 封`}
                  </span>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="mail-select-all-btn"
                    disabled={batchDeleting || mails.length === 0}
                    onClick={handleToggleSelectAll}
                    className="inline-flex h-9 items-center rounded-xl bg-[var(--bg-elevated)] px-3 text-xs font-semibold text-[var(--text-secondary)] transition active:scale-95 hover:text-[var(--text-primary)] disabled:opacity-40"
                  >
                    {allLoadedSelected ? '取消全選' : '全選'}
                  </button>
                  <button
                    type="button"
                    data-testid="mail-batch-delete-btn"
                    disabled={batchDeleting || selectedCount === 0}
                    onClick={() => setConfirmBatchDelete(true)}
                    className="inline-flex h-9 items-center gap-1 rounded-xl bg-rose-600 px-3 text-xs font-bold text-white transition active:scale-95 hover:brightness-110 disabled:opacity-40"
                  >
                    {batchDeleting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    <span>刪除</span>
                  </button>
                </div>
              </>
            ) : (
              <>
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
                      {!isTrackedTab && unreadCount > 0 && (
                        <span className="font-mono-num rounded-full bg-rose-500/18 px-2 py-0.5 text-[0.65625rem] font-bold text-rose-400">
                          {unreadCount} 未讀
                        </span>
                      )}
                      {isTrackedTab && trackedSnap.badge.unreadThreadCount > 0 && (
                        <span
                          className={`font-mono-num rounded-full px-2 py-0.5 text-[0.65625rem] font-bold ${
                            trackedSnap.badge.hasReplyToMe
                              ? 'bg-rose-500/18 text-rose-400'
                              : 'bg-[var(--accent-soft)] text-[var(--accent-strong)]'
                          }`}
                        >
                          {trackedSnap.badge.unreadThreadCount} 未讀
                        </span>
                      )}
                    </div>
                    {isTrackedTab ? (
                      <p className="truncate text-[0.6875rem] text-[var(--text-muted)]">
                        {isSignedIn && displayUsername ? `${displayUsername} · 本機追蹤` : '本機公開網頁追蹤'}
                      </p>
                    ) : (
                      isSignedIn &&
                      displayUsername && (
                        <p className="truncate text-[0.6875rem] text-[var(--text-muted)]">
                          {displayUsername}
                          {isReconnecting
                            ? ' · 自動重連中…'
                            : isOfflineReady
                              ? bbs.lastError
                                ? ' · 已離線'
                                : ' · 待命中'
                              : ''}
                        </p>
                      )
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {isTrackedTab ? (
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
                  ) : (
                    isSignedIn && (
                      <>
                        <button
                          type="button"
                          onClick={handleOpenNewCompose}
                          title="寫新信"
                          className="inline-flex h-9 items-center gap-1 rounded-xl bg-[var(--accent-soft)] px-3 text-xs font-semibold text-[var(--accent-strong)] transition active:scale-95"
                        >
                          <PenSquare className="h-3.5 w-3.5" />
                          寫信
                        </button>
                        {mails.length > 0 && (
                          <button
                            type="button"
                            data-testid="mail-select-mode-btn"
                            disabled={loadingList || isReconnecting}
                            onClick={() => {
                              setSelectionMode(true);
                              setSelectedMailIndices(new Set());
                              setConfirmBatchDelete(false);
                            }}
                            title="批次選取信件"
                            aria-label="批次選取信件"
                            className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                          >
                            <CheckSquare className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void loadInbox(true)}
                          disabled={loadingList || isReconnecting}
                          title="重新整理信箱"
                          aria-label="重新整理信箱"
                          className="hidden h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] sm:flex"
                        >
                          <RefreshCw className={`h-4 w-4 ${loadingList || isReconnecting ? 'animate-spin' : ''}`} />
                        </button>
                      </>
                    )
                  )}
                  {onClose && (
                    <button
                      type="button"
                      disabled={deleting || batchDeleting || sending}
                      onClick={() => {
                        if (!deleting && !batchDeleting && !sending) onClose();
                      }}
                      aria-label="關閉信箱"
                      className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] disabled:opacity-40"
                    >
                      <X className="h-4.5 w-4.5" />
                    </button>
                  )}
                </div>
              </>
            )}
            </div>
            {!selectionMode && (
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
                    onClick={() => setActiveTab('inbox')}
                    className={`relative z-10 inline-flex min-h-[2rem] items-center justify-center gap-1.5 rounded-lg px-2 py-1 transition-colors ${
                      !isTrackedTab
                        ? 'font-semibold text-[var(--accent-strong)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span>站內信</span>
                    {unreadCount > 0 && (
                      <span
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
                    onClick={() => setActiveTab('tracked')}
                    className={`relative z-10 inline-flex min-h-[2rem] items-center justify-center gap-1.5 rounded-lg px-2 py-1 transition-colors ${
                      isTrackedTab
                        ? 'font-semibold text-[var(--accent-strong)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span>追蹤</span>
                    {trackedSnap.badge.unreadThreadCount > 0 && (
                      <span
                        data-testid="mail-subtab-tracked-badge"
                        className={`font-mono-num inline-flex min-w-[1.125rem] items-center justify-center rounded-full px-1 py-0.5 text-[0.625rem] font-bold leading-none ${
                          trackedSnap.badge.hasReplyToMe
                            ? 'bg-rose-500 text-white'
                            : 'bg-[var(--accent)] text-[var(--accent-fg)]'
                        }`}
                      >
                        {trackedSnap.badge.unreadThreadCount > 99
                          ? '99+'
                          : trackedSnap.badge.unreadThreadCount}
                      </span>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>

          {selectionMode && batchDeleting && (
            <div
              role="status"
              data-testid="mail-batch-delete-progress-bar"
              className="shrink-0 border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300"
            >
              <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-2">
                <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  <span className="truncate">
                    {!isAuthenticated
                      ? '等待自動重連 PTT 並刪除信件…'
                      : batchDeleteStopping
                        ? '正在完成目前這封並停止…'
                        : batchDeleteProgress
                          ? `正在刪除第 ${batchDeleteProgress.current}/${batchDeleteProgress.total} 封信件…`
                          : '正在刪除信件…'}
                  </span>
                </span>
                {!batchDeleteStopping &&
                  batchDeleteProgress &&
                  batchDeleteProgress.current < batchDeleteProgress.total && (
                    <button
                      type="button"
                      data-testid="mail-batch-delete-stop"
                      onClick={() => {
                        batchDeleteCancelledRef.current = true;
                        setBatchDeleteStopping(true);
                      }}
                      className="shrink-0 rounded-lg border border-rose-400/40 bg-rose-500/15 px-2.5 py-1 text-xs font-semibold text-rose-200 transition active:scale-95"
                    >
                      停止剩餘
                    </button>
                  )}
              </div>
            </div>
          )}

          {selectionMode && !batchDeleting && confirmBatchDelete && selectedCount > 0 && (
            <div
              role="alertdialog"
              aria-label="確認批次刪除信件"
              data-testid="mail-batch-delete-confirm-bar"
              className="shrink-0 border-b border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300"
            >
              <div className="mx-auto flex w-full max-w-4xl flex-wrap items-center justify-between gap-2">
                <span className="font-medium">
                  確定刪除已選取的 {selectedCount} 封信件？此操作無法復原。
                  {selectedMarkedCount > 0
                    ? `（含 ${selectedMarkedCount} 封已標記 m 的信件，PTT 可能無法刪除）`
                    : ''}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="mail-batch-delete-cancel"
                    onClick={() => setConfirmBatchDelete(false)}
                    className="min-h-[2.125rem] rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    data-testid="mail-batch-delete-confirm"
                    onClick={() => void handleBatchDelete()}
                    className="min-h-[2.125rem] rounded-lg bg-rose-600 px-3 py-1 text-xs font-bold text-white transition active:scale-95"
                  >
                    確認刪除
                  </button>
                </div>
              </div>
            </div>
          )}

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
          ) : !isSignedIn ? (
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
                  {bbs.lastError ? '已離線 · 點擊立即重連' : '待命中 · 點擊立即連線'}
                </h2>
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                  {bbs.lastError ||
                    (displayUsername
                      ? `帳號 ${displayUsername} 已就緒，重連後即可讀取站內信。`
                      : '點擊立即重連即可讀取站內信。')}
                </p>
                <button
                  type="button"
                  onClick={() => void handleReconnectNow()}
                  className="mt-5 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110"
                >
                  <RefreshCw className="h-4 w-4" />
                  {awaitingInteractiveAuth ? '前往驗證／確認' : '立即重連'}
                </button>
              </div>
            </div>
          ) : (
            <div
              ref={setListScrollEl}
              data-testid="mail-panel-scroll"
              onScroll={(e) => {
                if (!selectedMail) {
                  inboxScrollTopRef.current = e.currentTarget.scrollTop;
                }
              }}
              className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain"
            >
              <PullToRefreshIndicator
                pullDistance={ptr.pullDistance}
                state={ptr.state}
                isDragging={ptr.isDragging}
              />

              <div className="mx-auto w-full max-w-4xl">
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
                    {bbs.lastError ? `已離線 · ${bbs.lastError}` : '待命中 · 操作時自動連線'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleReconnectNow()}
                    className="inline-flex min-h-[2rem] shrink-0 items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[0.75rem] font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110"
                  >
                    <RefreshCw className="h-3 w-3" />
                    {awaitingInteractiveAuth ? '前往驗證／確認' : '立即重連'}
                  </button>
                </div>
              )}

              {listError && (
                <div className="m-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-center text-xs text-rose-300">
                  <p>{listError}</p>
                  <button
                    type="button"
                    onClick={() => void loadInbox(true)}
                    className="mt-2 min-h-[2.25rem] rounded-lg bg-rose-500/20 px-3.5 py-1.5 font-medium"
                  >
                    重試
                  </button>
                </div>
              )}

              {loadingList && mails.length === 0 ? (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {Array.from({ length: 8 }).map((_, i) => (
                    <div key={i} className="space-y-2 px-4 py-3.5">
                      <div className="h-4 w-3/4 animate-pulse rounded bg-[var(--bg-elevated)]" />
                      <div className="h-3 w-1/3 animate-pulse rounded bg-[var(--bg-elevated)]" />
                    </div>
                  ))}
                </div>
              ) : mails.length === 0 ? (
                <div className="flex flex-col items-center justify-center px-6 py-16 text-center text-xs text-[var(--text-muted)]">
                  <MailOpen className="mb-2.5 h-8 w-8 opacity-40" />
                  <p>信箱目前沒有信件</p>
                </div>
              ) : (
                <>
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {mails.map((mail) => (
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
                            disabled={loadingOlder || batchDeleting}
                            className="min-h-[2rem] rounded-lg bg-rose-500/20 px-3 py-1 font-medium transition active:scale-95 disabled:opacity-50"
                          >
                            重試
                          </button>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={handleLoadOlder}
                        disabled={loadingOlder || batchDeleting}
                        className="min-h-[2.5rem] w-full max-w-xs rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-semibold text-[var(--text-primary)] transition active:scale-[0.98] hover:bg-[var(--bg-elevated)] disabled:opacity-50"
                      >
                        {loadingOlder ? '載入中…' : '載入更早信件'}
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
      </div>

      {/* Compose / Reply Modal */}
      {composeOpen && (
        <div
          className="fixed inset-x-0 top-0 keyboard-inset-overlay pt-safe pl-safe pr-safe z-50 flex items-end justify-center sm:items-center sm:pt-[max(1rem,env(safe-area-inset-top,0px))] sm:pb-[max(1rem,var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] sm:pl-[max(1rem,env(safe-area-inset-left,0px))] sm:pr-[max(1rem,env(safe-area-inset-right,0px))]"
          role="dialog"
          aria-modal="true"
          aria-label="撰寫站內信"
          onClick={requestCloseCompose}
        >
          <div
            aria-hidden="true"
            style={composeSwipe.backdropStyle}
            className="minptt-fade-in pointer-events-none absolute inset-0 bg-black/70 backdrop-blur-sm"
          />
          <div
            ref={composeSwipe.sheetRef}
            style={composeSwipe.sheetStyle}
            onClick={(e) => e.stopPropagation()}
            className="minptt-sheet-up pb-sheet-safe relative z-10 flex max-h-[min(90dvh,100%)] w-full flex-col overflow-hidden rounded-t-3xl border-t border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl sm:max-w-lg sm:rounded-2xl sm:border sm:pb-0"
          >
            <div
              {...composeSwipe.handleProps}
              data-sheet-grabber="true"
              className="flex w-full shrink-0 cursor-grab items-center justify-center py-3 touch-none active:cursor-grabbing sm:hidden"
            >
              <div className="h-1 w-10 rounded-full bg-[var(--border-strong)]" />
            </div>

            <div
              {...composeSwipe.handleProps}
              className="flex shrink-0 cursor-grab items-center justify-between border-b border-[var(--border-subtle)] px-4 pt-0.5 pb-3 select-none active:cursor-grabbing sm:py-3"
            >
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-[var(--text-primary)]">撰寫站內信</h2>
                {isSignedIn && (
                  <p className="truncate text-[0.6875rem] text-[var(--text-muted)]">
                    {isReconnecting
                      ? `以 ${displayUsername || 'PTT 帳號'} 身份寄送（自動重連中）`
                      : isOfflineReady
                        ? `以 ${displayUsername || 'PTT 帳號'} 身份寄送（送出時將自動重連）`
                        : displayUsername
                          ? `以 ${displayUsername} 身份寄送`
                          : ''}
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={sending}
                onClick={requestCloseCompose}
                aria-label="關閉撰寫站內信"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {pendingPrefill && (
              <div
                role="alertdialog"
                aria-label="確認覆蓋站內信草稿"
                data-testid="mail-prefill-confirm-bar"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-300"
              >
                <span className="font-medium">
                  {pendingPrefill.to.trim()
                    ? `尚有未寄出的草稿，要改為寄給 ${pendingPrefill.to.trim()} 嗎？`
                    : '尚有未寄出的草稿，要以新的信件內容覆蓋嗎？'}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="mail-prefill-keep"
                    onClick={() => setPendingPrefill(null)}
                    className="min-h-[2.125rem] rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                  >
                    保留草稿
                  </button>
                  <button
                    type="button"
                    data-testid="mail-prefill-overwrite"
                    onClick={handleConfirmOverwriteDraft}
                    className="min-h-[2.125rem] rounded-lg bg-[var(--accent)] px-2.5 py-1 text-xs font-bold text-[var(--accent-fg)] transition active:scale-95"
                  >
                    覆蓋草稿
                  </button>
                </div>
              </div>
            )}

            {confirmDiscardMail && (
              <div
                role="alertdialog"
                aria-label="放棄信件草稿確認"
                className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-300"
              >
                <span className="font-medium">尚有未寄出的信件內容，確定要放棄嗎？</span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setConfirmDiscardMail(false)}
                    className="min-h-[2.125rem] rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                  >
                    繼續編輯
                  </button>
                  <button
                    type="button"
                    onClick={forceCloseCompose}
                    className="min-h-[2.125rem] rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                  >
                    保留並離開
                  </button>
                  <button
                    type="button"
                    onClick={discardAndCloseCompose}
                    className="min-h-[2.125rem] rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-bold text-white transition active:scale-95"
                  >
                    放棄草稿
                  </button>
                </div>
              </div>
            )}

            <form
              ref={composeSwipe.scrollRef}
              onSubmit={handleSendMail}
              className="flex flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-4"
            >
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                  收件人 PTT ID
                </label>
                <input
                  type="text"
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={composeTo}
                  onChange={(e) => handleComposeToChange(e.target.value)}
                  placeholder="輸入對方 ID"
                  disabled={sending}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                  主旨
                </label>
                <input
                  type="text"
                  value={composeSubject}
                  onChange={(e) => handleComposeSubjectChange(e.target.value)}
                  placeholder="輸入信件標題"
                  disabled={sending}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              <div className="flex flex-1 flex-col">
                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                  內容
                </label>
                <textarea
                  rows={6}
                  value={composeBody}
                  onChange={(e) => handleComposeBodyChange(e.target.value)}
                  placeholder="輸入站內信內文..."
                  disabled={sending}
                  className="w-full flex-1 resize-none rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2.5 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>

              {composeError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {composeError}
                </div>
              )}

              <div className="flex items-center justify-between gap-3 pt-1">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={saveCopy}
                    disabled={sending}
                    onChange={(e) => setSaveCopy(e.target.checked)}
                    className="h-4 w-4 accent-emerald-500 disabled:opacity-50"
                  />
                  自存底稿
                </label>
                <button
                  type="submit"
                  disabled={sending || !composeTo.trim() || !composeSubject.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110 disabled:opacity-45"
                >
                  {sending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  {sending ? (!isAuthenticated ? '等待自動重連…' : '寄送中…') : '送出信件'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );

  return panelBody;
}

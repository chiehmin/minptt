import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  BellOff,
  CheckCheck,
  CornerDownRight,
  MessageSquare,
  MoreHorizontal,
  Pin,
  PinOff,
  Trash2,
  X,
} from 'lucide-react';
import { formatRelativeAge } from '../../../shared/hotRank';
import { useBackHandler } from '../../lib/backButton';
import { shouldUseDemoSnapshot } from '../../lib/demoMode';
import { LIST_META_FONT_CLASS, LIST_TITLE_FONT_CLASS } from '../../lib/pushColorClasses';
import { isNativeApp } from '../../native/pttNative';
import {
  getLastMyFloor,
  getTrackedThreadKey,
  type ArticleInitialJump,
  type TrackedThread,
  type TrackedThreadSource,
} from '../../lib/trackedThreads';
import {
  formatTrackedManualCheckNotice,
  isTrackedThreadInactiveOrMuted,
  trackedThreadsStore,
  useTrackedThreads,
  type TrackedCheckScope,
} from '../../lib/trackedThreadsStore';
import { usePullToRefresh } from '../../hooks/useMobileGestures';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import {
  DEFAULT_LONG_PRESS_DELAY_MS,
  DEFAULT_LONG_PRESS_GHOST_CLICK_MS,
  DEFAULT_LONG_PRESS_MOVE_THRESHOLD_PX,
  useLongPress,
} from '../../hooks/useLongPress';
import { clearWindowSelection, useGhostClickGuard } from '../../hooks/useGhostClickGuard';
import { PullToRefreshIndicator } from '../Layout/PullToRefreshIndicator';
import { BottomSheet } from '../UI/BottomSheet';

export type TrackedFilter = 'all' | 'unread' | 'auto_push' | 'auto_post';

export type OpenTrackedArticleHandler = (
  board: string,
  articleId: string,
  meta: { title: string; author: string; date: string },
  jump?: Omit<ArticleInitialJump, 'board' | 'articleId' | 'nonce'>,
) => void;

interface TrackedThreadsViewProps {
  ownerKey: string;
  over18Confirmed: boolean;
  activeArticleKey?: string | null;
  isVisible?: boolean;
  /** True while revealed underneath a sliding ArticleReader during interactive swipe-back/push. */
  isPeeking?: boolean;
  onOpenArticle: OpenTrackedArticleHandler;
  onNotify?: (kind: 'ok' | 'err', message: string) => void;
}

const LONG_PRESS_DELAY_MS = DEFAULT_LONG_PRESS_DELAY_MS;
const LONG_PRESS_MOVE_PX = DEFAULT_LONG_PRESS_MOVE_THRESHOLD_PX;
const LONG_PRESS_GHOST_MS = DEFAULT_LONG_PRESS_GHOST_CLICK_MS;

const SOURCE_META: Record<TrackedThreadSource, { label: string; className: string }> = {
  auto_post: {
    label: '已發',
    className: 'bg-emerald-500/15 text-emerald-300',
  },
  auto_push: {
    label: '已推',
    className: 'bg-sky-500/15 text-sky-300',
  },
  manual: {
    label: '追蹤',
    className: 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]',
  },
};

function formatCheckedAtLabel(ts: number): string {
  if (!ts) return '';
  const ageSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (ageSec < 45) return '剛剛更新';
  return `${formatRelativeAge(Math.floor(ts / 1000))}更新`;
}

type TrackedActionOpenSource = 'touch' | 'click' | 'contextmenu';

interface TrackedThreadRowProps {
  thread: TrackedThread;
  over18Confirmed: boolean;
  onOpen: (thread: TrackedThread) => void;
  onJumpFloor: (thread: TrackedThread, floor: number) => void;
  onOpenActions: (thread: TrackedThread, source: TrackedActionOpenSource) => void;
  onLongPressTouchEnd: () => void;
  isGhostClickSuppressed: () => boolean;
}

const TrackedThreadRow = React.memo(function TrackedThreadRow({
  thread,
  over18Confirmed,
  onOpen,
  onJumpFloor,
  onOpenActions,
  onLongPressTouchEnd,
  isGhostClickSuppressed,
}: TrackedThreadRowProps) {
  const {
    onTouchStart: handleTouchStart,
    onTouchMove: handleTouchMove,
    onTouchEnd: handleTouchEnd,
    onContextMenu: handleContextMenu,
    consumeSuppressedClick,
  } = useLongPress({
    delayMs: LONG_PRESS_DELAY_MS,
    moveThresholdPx: LONG_PRESS_MOVE_PX,
    ghostClickMs: LONG_PRESS_GHOST_MS,
    touchSkipSelector: '[data-tracked-inline-btn="true"]',
    resetSuppressOnTouchStart: true,
    handleTouchContextMenu: false,
    isExternalGhostClickSuppressed: isGhostClickSuppressed,
    onOpen: (source) => onOpenActions(thread, source),
    onLongPressTouchEnd,
  });

  const isUnread = thread.unreadCount > 0 && !thread.deleted;
  const isActiveUnread = isUnread && !thread.muted;
  const sourceMeta = SOURCE_META[thread.source];
  const lastMyFloor = getLastMyFloor(thread);
  const needsOver18 = Boolean(thread.requiresOver18 && !over18Confirmed && !thread.deleted);
  const key = getTrackedThreadKey(thread.board, thread.articleId);

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={`tracked-row-${key}`}
      data-tracked-unread={isUnread ? String(thread.unreadCount) : '0'}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      onContextMenu={handleContextMenu}
      onClick={() => {
        if (consumeSuppressedClick()) return;
        onOpen(thread);
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(thread);
        }
      }}
      style={{
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
        userSelect: 'none',
      }}
      className={`no-touch-callout group flex w-full cursor-pointer select-none flex-col gap-1 px-3 py-2.5 text-left transition-[background-color,opacity] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)] sm:px-4 ${
        thread.deleted ? 'opacity-55' : ''
      } ${isActiveUnread ? 'bg-[var(--accent)]/[0.035]' : ''}`}
    >
      {/* Top meta line: board, source, reply/OP badges, status icons, relative time */}
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-[0.6875rem]">
        {thread.pinned && (
          <Pin
            aria-label="已置頂"
            className="h-3 w-3 shrink-0 text-[var(--accent-strong)]"
          />
        )}
        <span className="min-w-0 max-w-[9.5rem] truncate font-semibold text-[var(--accent-strong)]">
          {thread.board}
        </span>
        <span
          className={`shrink-0 rounded px-1.5 py-0.5 text-[0.625rem] font-semibold leading-none ${sourceMeta.className}`}
        >
          {sourceMeta.label}
        </span>
        {isUnread && thread.hasReplyToMe && (
          <button
            type="button"
            data-tracked-inline-btn="true"
            data-testid={`tracked-reply-badge-${key}`}
            onClick={(e) => {
              e.stopPropagation();
              if (thread.firstReplyFloor !== null) {
                onJumpFloor(thread, thread.firstReplyFloor);
              } else {
                onOpen(thread);
              }
            }}
            className="inline-flex shrink-0 items-center gap-0.5 rounded bg-rose-500/18 px-1.5 py-0.5 text-[0.625rem] font-bold leading-none text-rose-300 transition-[background-color,transform] active:scale-95 hover:bg-rose-500/28"
          >
            <CornerDownRight className="h-2.5 w-2.5" aria-hidden="true" />
            回覆你
            {thread.firstReplyFloor !== null ? ` ${thread.firstReplyFloor}F` : ''}
          </button>
        )}
        {isUnread && thread.hasOpReply && (
          <button
            type="button"
            data-tracked-inline-btn="true"
            data-testid={`tracked-op-badge-${key}`}
            onClick={(e) => {
              e.stopPropagation();
              if (thread.firstOpReplyFloor !== null) {
                onJumpFloor(thread, thread.firstOpReplyFloor);
              } else {
                onOpen(thread);
              }
            }}
            className="inline-flex shrink-0 items-center rounded bg-emerald-500/15 px-1.5 py-0.5 text-[0.625rem] font-semibold leading-none text-emerald-300 transition-[background-color,transform] active:scale-95 hover:bg-emerald-500/25"
          >
            原PO
          </button>
        )}
        {thread.deleted && (
          <span className="shrink-0 rounded bg-rose-500/12 px-1.5 py-0.5 text-[0.625rem] font-semibold leading-none text-rose-300">
            已刪除
          </span>
        )}
        {needsOver18 && (
          <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[0.625rem] font-semibold leading-none text-amber-300">
            需確認 18+
          </span>
        )}
        {thread.muted && (
          <BellOff aria-label="已靜音" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
        )}
        <span className="font-mono-num ml-auto shrink-0 text-[var(--text-muted)]">
          {formatRelativeAge(Math.floor(thread.updatedAt / 1000))}
        </span>
      </div>

      {/* Title */}
      <div
        className={`line-clamp-2 ${LIST_TITLE_FONT_CLASS} leading-snug ${
          isActiveUnread
            ? 'font-semibold text-[var(--text-primary)]'
            : 'font-medium text-[var(--text-read)]'
        }`}
      >
        {thread.title}
      </div>

      {/* Bottom line: author, quick jump to my last floor, unread pill & action button */}
      <div className={`flex min-w-0 items-center gap-2 ${LIST_META_FONT_CLASS} text-[var(--text-muted)]`}>
        <span className="truncate font-medium text-[var(--text-secondary)]">
          {thread.author || '-'}
        </span>
        {lastMyFloor !== null && !thread.deleted && (
          <button
            type="button"
            data-tracked-inline-btn="true"
            data-testid={`tracked-my-last-${key}`}
            onClick={(e) => {
              e.stopPropagation();
              onJumpFloor(thread, lastMyFloor);
            }}
            className="font-mono-num inline-flex shrink-0 items-center rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[0.65625rem] font-semibold leading-none text-sky-300 transition-[background-color,transform] active:scale-95 hover:bg-sky-500/20"
          >
            我的 {lastMyFloor}F
          </button>
        )}
        <span className="ml-auto inline-flex shrink-0 items-center gap-1.5">
          {isUnread ? (
            <span
              data-testid={`tracked-unread-pill-${key}`}
              className={`font-mono-num inline-flex min-w-[1.625rem] items-center justify-center rounded-full px-1.5 py-0.5 text-[0.6875rem] font-bold leading-none ${
                thread.muted
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                  : thread.hasReplyToMe
                    ? 'bg-rose-500/18 text-rose-300'
                    : 'bg-[var(--accent-soft)] text-[var(--accent-strong)]'
              }`}
            >
              +{thread.unreadCount > 999 ? '999' : thread.unreadCount}
            </span>
          ) : (
            !thread.deleted && (
              <span className="font-mono-num text-[0.6875rem] text-[var(--text-muted)]">
                {thread.latestKnownFloor > 0 ? `已讀至 ${thread.latestKnownFloor}F` : '尚無推文'}
              </span>
            )
          )}
          <button
            type="button"
            data-tracked-inline-btn="true"
            data-testid={`tracked-actions-btn-${key}`}
            aria-label={`更多操作：${thread.title}`}
            onClick={(e) => {
              e.stopPropagation();
              onOpenActions(thread, 'click');
            }}
            className="-mr-1 flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] transition-[background-color,color] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>
        </span>
      </div>
    </div>
  );
});

export function TrackedThreadsView({
  ownerKey,
  over18Confirmed,
  activeArticleKey = null,
  isVisible = true,
  isPeeking = false,
  onOpenArticle,
  onNotify,
}: TrackedThreadsViewProps) {
  const { threads, checking, checkingManual, progress, lastCheckedAt } = useTrackedThreads(ownerKey);
  const [filter, setFilter] = useState<TrackedFilter>('all');
  const [actionThreadKey, setActionThreadKey] = useState<string | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const savedScrollTopRef = useRef(0);
  const pendingRestoreTopRef = useRef<number | null>(null);
  const prevOwnerKeyRef = useRef(ownerKey);
  const manualRefreshAbortRef = useRef<AbortController | null>(null);
  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;
  const demoReadOnly = shouldUseDemoSnapshot(isNativeApp());
  const ghostGuard = useGhostClickGuard();

  const handleScrollRef = setScrollEl;

  const actionThread = useMemo(() => {
    if (!actionThreadKey) return null;
    return (
      threads.find((t) => getTrackedThreadKey(t.board, t.articleId) === actionThreadKey) ?? null
    );
  }, [actionThreadKey, threads]);

  const closeActions = useCallback(() => setActionThreadKey(null), []);
  const sheetSwipe = useSheetSwipeDismiss({
    enabled: isVisible && Boolean(actionThread),
    onClose: closeActions,
  });
  useBackHandler(isVisible && Boolean(actionThread), closeActions);

  useEffect(() => {
    if (!isVisible) {
      setActionThreadKey(null);
    }
  }, [isVisible]);

  useEffect(() => {
    if (!isVisible || !actionThread) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        closeActions();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isVisible, actionThread, closeActions]);

  // Reset scroll/refresh state on owner switch and restore scrollTop after returning from `display: none`.
  useLayoutEffect(() => {
    if (prevOwnerKeyRef.current !== ownerKey) {
      prevOwnerKeyRef.current = ownerKey;
      manualRefreshAbortRef.current?.abort();
      manualRefreshAbortRef.current = null;
      savedScrollTopRef.current = 0;
      pendingRestoreTopRef.current = null;
      setActionThreadKey(null);
      if (scrollEl) {
        scrollEl.scrollTop = 0;
      }
      return;
    }
    if ((!isVisible && !isPeeking) || !scrollEl) return;
    if (savedScrollTopRef.current > 0) {
      const target = savedScrollTopRef.current;
      pendingRestoreTopRef.current = target;
      scrollEl.scrollTop = target;
      const rafId = requestAnimationFrame(() => {
        if (pendingRestoreTopRef.current === target) {
          pendingRestoreTopRef.current = null;
        }
      });
      return () => cancelAnimationFrame(rafId);
    }
    pendingRestoreTopRef.current = null;
  }, [ownerKey, isVisible, isPeeking, scrollEl]);

  useEffect(() => {
    return () => {
      manualRefreshAbortRef.current?.abort();
      manualRefreshAbortRef.current = null;
    };
  }, []);

  // Throttled auto-check when opening/viewing the tracked tab (respects 10m global / 5m thread cooldowns).
  const hasThreads = threads.length > 0;
  useEffect(() => {
    if (demoReadOnly || !hasThreads || !isVisible) return;
    const ac = new AbortController();
    void trackedThreadsStore.checkForUpdates(ownerKey, {
      over18Confirmed,
      activeArticleKey,
      signal: ac.signal,
    });
    return () => ac.abort();
  }, [ownerKey, over18Confirmed, demoReadOnly, activeArticleKey, hasThreads, isVisible]);

  const runManualCheck = useCallback(
    async (scope: TrackedCheckScope) => {
      if (demoReadOnly) {
        onNotify?.('ok', '試用版已停用自動檢查新推文');
        return;
      }
      if (threads.length === 0) return;
      manualRefreshAbortRef.current?.abort();
      const ac = new AbortController();
      manualRefreshAbortRef.current = ac;
      try {
        const res = await trackedThreadsStore.checkForUpdates(ownerKey, {
          over18Confirmed,
          force: true,
          scope,
          activeArticleKey,
          signal: ac.signal,
        });
        if (ac.signal.aborted || !isVisibleRef.current) return;
        const notice = formatTrackedManualCheckNotice(res, scope);
        if (notice) onNotify?.(notice.kind, notice.message);
      } finally {
        if (manualRefreshAbortRef.current === ac) {
          manualRefreshAbortRef.current = null;
        }
      }
    },
    [demoReadOnly, threads.length, ownerKey, over18Confirmed, activeArticleKey, onNotify],
  );

  const handleForceRefresh = useCallback(() => runManualCheck('active'), [runManualCheck]);

  const handleCheckInactive = useCallback(() => {
    void runManualCheck('inactive');
  }, [runManualCheck]);

  const ptr = usePullToRefresh({
    target: scrollEl,
    onRefresh: handleForceRefresh,
    refreshing: checkingManual,
    enabled: isVisible && !demoReadOnly && threads.length > 0 && !actionThread,
  });

  const handleOpenThread = useCallback(
    (t: TrackedThread) => {
      const meta = { title: t.title, author: t.author, date: t.date };
      if (!t.deleted && t.unreadCount > 0) {
        if (t.lastSeenFloor > 0) {
          onOpenArticle(t.board, t.articleId, meta, {
            kind: 'unread',
            baselineFloor: t.lastSeenFloor,
          });
          return;
        }
        onOpenArticle(t.board, t.articleId, meta, { kind: 'floor', floor: 1 });
        return;
      }
      onOpenArticle(t.board, t.articleId, meta);
    },
    [onOpenArticle],
  );

  const handleJumpFloor = useCallback(
    (t: TrackedThread, floor: number) => {
      onOpenArticle(
        t.board,
        t.articleId,
        { title: t.title, author: t.author, date: t.date },
        { kind: 'floor', floor },
      );
    },
    [onOpenArticle],
  );

  const handleOpenActions = useCallback(
    (t: TrackedThread, source: TrackedActionOpenSource) => {
      clearWindowSelection();
      if (source === 'touch') {
        ghostGuard.arm(2_000);
      }
      setActionThreadKey(getTrackedThreadKey(t.board, t.articleId));
    },
    [ghostGuard.arm],
  );

  const unreadAnyCount = useMemo(
    () => threads.filter((t) => !t.deleted && t.unreadCount > 0).length,
    [threads],
  );

  const visibleThreads = useMemo(() => {
    if (filter === 'unread') return threads.filter((t) => !t.deleted && t.unreadCount > 0);
    if (filter === 'auto_push') return threads.filter((t) => t.source === 'auto_push');
    if (filter === 'auto_post') return threads.filter((t) => t.source === 'auto_post');
    return threads;
  }, [threads, filter]);

  const inactiveOrMutedCount = useMemo(() => {
    if (demoReadOnly) return 0;
    const now = Date.now();
    const activeSep = activeArticleKey ? activeArticleKey.indexOf(':') : -1;
    const activeNormalized =
      activeArticleKey && activeSep > 0
        ? getTrackedThreadKey(activeArticleKey.slice(0, activeSep), activeArticleKey.slice(activeSep + 1))
        : null;
    let count = 0;
    for (let i = 0; i < threads.length; i++) {
      const t = threads[i];
      if (t.deleted) continue;
      if (t.requiresOver18 && !over18Confirmed) continue;
      if (activeNormalized && getTrackedThreadKey(t.board, t.articleId) === activeNormalized) continue;
      if (isTrackedThreadInactiveOrMuted(t, now)) count++;
    }
    return count;
  }, [threads, over18Confirmed, demoReadOnly, activeArticleKey, lastCheckedAt, isVisible, checking]);

  const checkedLabel = useMemo(() => formatCheckedAtLabel(lastCheckedAt), [lastCheckedAt, checking]);
  const handleLongPressTouchEnd = useCallback(() => {
    clearWindowSelection();
    ghostGuard.arm(LONG_PRESS_GHOST_MS);
  }, [ghostGuard.arm]);

  return (
    <>
      <div
        ref={handleScrollRef}
        data-testid="tracked-threads-scroll"
        onScroll={(e) => {
          if (!isVisible) return;
          const st = e.currentTarget.scrollTop;
          if (
            st === 0 &&
            pendingRestoreTopRef.current !== null &&
            pendingRestoreTopRef.current > 0
          ) {
            e.currentTarget.scrollTop = pendingRestoreTopRef.current;
            return;
          }
          if (st > 0) {
            pendingRestoreTopRef.current = null;
          }
          savedScrollTopRef.current = st;
        }}
        className="no-touch-callout min-h-0 flex-1 select-none overflow-x-hidden overflow-y-auto overscroll-y-contain"
      >
        <PullToRefreshIndicator
          pullDistance={ptr.pullDistance}
          state={ptr.state}
          isDragging={ptr.isDragging}
        />

        <div className="mx-auto w-full max-w-4xl pb-6">
          {demoReadOnly && (
            <div className="mx-3 mt-3 flex items-center gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[0.75rem] text-amber-300 sm:mx-4">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>網頁試用版已停用推文追蹤自動檢查；下載 App 後可於本機即時追蹤新推文。</span>
            </div>
          )}

          {threads.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-2 sm:px-4">
              <div
                role="group"
                aria-label="篩選追蹤文章"
                className="flex flex-wrap items-center gap-1.5"
              >
                {(
                  [
                    { id: 'all', label: `全部 ${threads.length}` },
                    { id: 'unread', label: unreadAnyCount > 0 ? `未讀 ${unreadAnyCount}` : '未讀' },
                    { id: 'auto_push', label: '已推文' },
                    { id: 'auto_post', label: '已發文' },
                  ] as readonly { id: TrackedFilter; label: string }[]
                ).map((chip) => {
                  const active = filter === chip.id;
                  return (
                    <button
                      key={chip.id}
                      type="button"
                      data-testid={`tracked-filter-${chip.id}`}
                      aria-pressed={active}
                      onClick={() => setFilter(chip.id)}
                      className={`font-mono-num rounded-full px-2.5 py-1 text-[0.71875rem] font-semibold transition-[background-color,color] ${
                        active
                          ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                          : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </div>
              {(checking || checkedLabel) && (
                <span
                  data-testid="tracked-check-status"
                  className="font-mono-num text-[0.6875rem] text-[var(--text-muted)]"
                >
                  {checking
                    ? progress?.phase === 'tail'
                      ? '同步即時推文…'
                      : progress && progress.total > 0
                        ? `檢查中 ${Math.min(progress.done, progress.total)}/${progress.total}…`
                        : '檢查新推文中…'
                    : checkedLabel}
                </span>
              )}
            </div>
          )}

          {threads.length === 0 ? (
            <div
              data-testid="tracked-threads-empty"
              className="flex flex-col items-center justify-center px-6 py-16 text-center"
            >
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-strong)]">
                <Bell className="h-6 w-6" />
              </div>
              <h2 className="text-base font-bold text-[var(--text-primary)]">尚無追蹤中的文章</h2>
              <p className="mt-1.5 max-w-xs text-xs leading-relaxed text-[var(--text-muted)]">
                發表、回覆或推文後會自動加入這裡；也可在文章「⋯」或文章列長按選單手動追蹤。所有資料僅存於裝置本機，透過公開網頁檢查，不經由伺服器也不會自動登入 BBS。
              </p>
            </div>
          ) : visibleThreads.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
              <MessageSquare className="mb-2.5 h-8 w-8 text-[var(--text-muted)] opacity-60" />
              <p className="text-sm font-medium text-[var(--text-secondary)]">
                {filter === 'unread'
                  ? '所有追蹤文章都已讀完'
                  : '目前沒有符合條件的追蹤文章'}
              </p>
              <button
                type="button"
                onClick={() => setFilter('all')}
                className="mt-3 rounded-xl bg-[var(--bg-elevated)] px-3.5 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
              >
                顯示全部
              </button>
            </div>
          ) : (
            <>
              <div className="divide-y divide-[var(--border-subtle)]">
                {visibleThreads.map((thread) => (
                  <TrackedThreadRow
                    key={getTrackedThreadKey(thread.board, thread.articleId)}
                    thread={thread}
                    over18Confirmed={over18Confirmed}
                    onOpen={handleOpenThread}
                    onJumpFloor={handleJumpFloor}
                    onOpenActions={handleOpenActions}
                    onLongPressTouchEnd={handleLongPressTouchEnd}
                    isGhostClickSuppressed={ghostGuard.isSuppressed}
                  />
                ))}
              </div>
              {filter === 'all' && !demoReadOnly && inactiveOrMutedCount > 0 && (
                <div className="mt-4 flex justify-center px-3 sm:px-4">
                  <button
                    type="button"
                    data-testid="tracked-check-inactive-btn"
                    disabled={checkingManual}
                    onClick={handleCheckInactive}
                    className="font-mono-num inline-flex min-h-[2.25rem] items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3.5 py-1.5 text-[0.75rem] font-medium text-[var(--text-secondary)] transition-[background-color,color,opacity,transform] active:scale-[0.98] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-50"
                  >
                    檢查較舊／已靜音（{inactiveOrMutedCount} 篇）
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {isVisible && actionThread && (
        <BottomSheet
          ariaLabel="追蹤文章選單"
          testId="tracked-thread-action-sheet"
          onClose={closeActions}
          swipe={sheetSwipe}
        >
          <div
            {...sheetSwipe.handleProps}
            className="flex shrink-0 cursor-grab items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 active:cursor-grabbing"
          >
            <div className="min-w-0 flex-1">
              <h2 className="line-clamp-2 text-sm font-bold leading-snug text-[var(--text-primary)]">
                {actionThread.title}
              </h2>
              <p className="mt-1 text-[0.75rem] text-[var(--text-muted)]">
                {actionThread.board} · {actionThread.author || '-'}
                {actionThread.latestKnownFloor > 0 ? ` · 共 ${actionThread.latestKnownFloor}F` : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={closeActions}
              aria-label="關閉追蹤選單"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div
            ref={sheetSwipe.scrollRef}
            className="mt-1.5 flex-1 space-y-0.5 overflow-y-auto overscroll-contain pb-2 sm:pb-0"
          >
            {!actionThread.deleted && actionThread.unreadCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  const target = actionThread;
                  closeActions();
                  handleOpenThread(target);
                }}
                className="flex min-h-[2.375rem] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-semibold text-[var(--accent-strong)] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)]"
              >
                <MessageSquare className="h-4 w-4 shrink-0" />
                跳至最新未讀（{actionThread.lastSeenFloor + 1}F）
              </button>
            )}
            {!actionThread.deleted && actionThread.firstReplyFloor !== null && (
              <button
                type="button"
                onClick={() => {
                  const target = actionThread;
                  const floor = actionThread.firstReplyFloor!;
                  closeActions();
                  handleJumpFloor(target, floor);
                }}
                className="flex min-h-[2.375rem] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)]"
              >
                <CornerDownRight className="h-4 w-4 shrink-0 text-rose-400" />
                跳至回覆樓層（{actionThread.firstReplyFloor}F）
              </button>
            )}
            {!actionThread.deleted && getLastMyFloor(actionThread) !== null && (
              <button
                type="button"
                onClick={() => {
                  const target = actionThread;
                  const floor = getLastMyFloor(actionThread)!;
                  closeActions();
                  handleJumpFloor(target, floor);
                }}
                className="flex min-h-[2.375rem] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)]"
              >
                <MessageSquare className="h-4 w-4 shrink-0 text-sky-400" />
                跳至我的最後留言（{getLastMyFloor(actionThread)}F）
              </button>
            )}
            {actionThread.unreadCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  trackedThreadsStore.markRead(ownerKey, actionThread.board, actionThread.articleId);
                  closeActions();
                }}
                className="flex min-h-[2.375rem] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)]"
              >
                <CheckCheck className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                標為已讀
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                trackedThreadsStore.togglePinned(ownerKey, actionThread.board, actionThread.articleId);
                closeActions();
              }}
              className="flex min-h-[2.375rem] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)]"
            >
              {actionThread.pinned ? (
                <>
                  <PinOff className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                  取消置頂
                </>
              ) : (
                <>
                  <Pin className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                  置頂此篇
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => {
                const wasMuted = Boolean(actionThread.muted);
                trackedThreadsStore.toggleMuted(ownerKey, actionThread.board, actionThread.articleId);
                closeActions();
                onNotify?.('ok', wasMuted ? '已恢復紅點提示' : '已靜音（不計入未讀紅點）');
              }}
              className="flex min-h-[2.375rem] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)]"
            >
              {actionThread.muted ? (
                <>
                  <Bell className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                  取消靜音
                </>
              ) : (
                <>
                  <BellOff className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                  靜音通知
                </>
              )}
            </button>
            <button
              type="button"
              data-testid="tracked-action-remove"
              onClick={() => {
                trackedThreadsStore.remove(ownerKey, actionThread.board, actionThread.articleId);
                closeActions();
                onNotify?.('ok', '已取消追蹤');
              }}
              className="flex min-h-[2.375rem] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-rose-400 hover:bg-rose-500/10 active:bg-rose-500/15"
            >
              <Trash2 className="h-4 w-4 shrink-0" />
              取消追蹤
            </button>
          </div>
        </BottomSheet>
      )}
    </>
  );
}

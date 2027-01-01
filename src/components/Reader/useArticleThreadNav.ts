import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { extractTitleParts } from '../../../shared/aid';
import type { ArticleDetail, ArticleSummary } from '../../../shared/types';
import { isAbortError } from '../../api/http';
import {
  HORIZONTAL_SWIPE_TRIGGER_DISTANCE,
  useHorizontalSwipe,
  type UseHorizontalSwipeOptions,
} from '../../hooks/useHorizontalSwipe';
import {
  clearCssAnimation,
  EASE_OUT_EXPO,
  prefersReducedMotion,
  replayCssAnimation,
  tryVibrate,
} from '../../lib/motion';
import { getBoardInvalidationEpoch } from '../../lib/boardPageCache';
import {
  buildSeededThreadSnapshot,
  doesArticleMatchThread,
  filterThreadSnapshot,
  findThreadEntryIndex,
  formatThreadPositionLabel,
  getCachedThreadSnapshot,
  isThreadSnapshotCurrent,
  loadThreadPage,
  resolveAdjacentThreadArticle,
  resolveThreadTarget,
  THREAD_AUTO_SCAN_MAX_PAGES,
  type ThreadSlideDirection,
  type ThreadSnapshot,
  type ThreadStepDirection,
  type ThreadTarget,
} from '../../lib/threadNav';
import type { ArticlePreviewMeta } from './readerUtils';

/** Right-edge exclusion in CSS px so Android edge-to-edge system Back is never intercepted. */
export const READER_THREAD_RIGHT_EDGE_EXCLUSION_PX = 36;
const PEEK_PILL_SETTLE_MS = 180;
const THREAD_ENTER_CLASSES = [
  'minptt-thread-enter-next',
  'minptt-thread-enter-prev',
  'minptt-thread-body-settle',
] as const;
const THREAD_NUDGE_CLASSES = ['minptt-thread-nudge-prev', 'minptt-thread-nudge-next'] as const;

export interface UseArticleThreadNavOptions {
  article: ArticleDetail | null;
  preview?: ArticlePreviewMeta | null;
  loading: boolean;
  isVisible: boolean;
  boardMode: boolean;
  requiresOver18: boolean;
  over18Confirmed?: boolean;
  isCurrentArticleHidden: boolean;
  isPushing: boolean;
  deletingArticle?: boolean;
  readerSearchOpen: boolean;
  hasOtherOverlay: boolean;
  hasExternalModal: boolean;
  scrollEl: HTMLDivElement | null;
  articleContentEl: HTMLElement | null;
  sameThreadArticles: readonly ArticleSummary[];
  isBlockedAuthor?: (authorId: string) => boolean;
  isHiddenArticle?: (board: string, articleId: string) => boolean;
  /** When false, return `swipeBinding` so the caller can attach `useHorizontalSwipe` after sibling gesture hooks. */
  attachSwipe?: boolean;
  onCloseOtherSheets: () => void;
  onSwitchArticle?: (
    board: string,
    articleId: string,
    meta?: { title?: string; author?: string; date?: string },
  ) => void;
  onNotify: (kind: 'ok' | 'err', text: string) => void;
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null;
  if (!el) return false;
  return Boolean(
    el.tagName === 'INPUT' ||
      el.tagName === 'TEXTAREA' ||
      el.tagName === 'SELECT' ||
      (el as HTMLElement).isContentEditable ||
      el.closest('[contenteditable="true"], [contenteditable=""]'),
  );
}

export function useArticleThreadNav({
  article,
  preview,
  loading,
  isVisible,
  boardMode,
  requiresOver18,
  over18Confirmed = false,
  isCurrentArticleHidden,
  isPushing,
  deletingArticle = false,
  readerSearchOpen,
  hasOtherOverlay,
  hasExternalModal,
  scrollEl,
  articleContentEl,
  sameThreadArticles,
  isBlockedAuthor,
  isHiddenArticle,
  attachSwipe = true,
  onCloseOtherSheets,
  onSwitchArticle,
  onNotify,
}: UseArticleThreadNavOptions) {
  const [showThreadSheet, setShowThreadSheet] = useState(false);
  const [threadSnapshot, setThreadSnapshot] = useState<ThreadSnapshot | null>(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadLoadingPage, setThreadLoadingPage] = useState<number | null>(null);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [threadCapsuleVisible, setThreadCapsuleVisible] = useState(false);

  const isEntryHidden = useCallback(
    (entry: ArticleSummary): boolean => {
      const author = entry.author?.trim() || '';
      return Boolean(
        (author && author !== '-' && isBlockedAuthor?.(author)) ||
          isHiddenArticle?.(entry.board, entry.id),
      );
    },
    [isBlockedAuthor, isHiddenArticle],
  );
  const visibleSameThreadArticles = useMemo(
    () =>
      isBlockedAuthor || isHiddenArticle
        ? sameThreadArticles.filter((entry) => !isEntryHidden(entry))
        : sameThreadArticles,
    [sameThreadArticles, isBlockedAuthor, isHiddenArticle, isEntryHidden],
  );

  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightThreadKeyRef = useRef<string | null>(null);
  const inFlightKindRef = useRef<'hydrate' | 'step' | null>(null);
  const inFlightEpochRef = useRef<number | null>(null);
  const snapshotRef = useRef<ThreadSnapshot | null>(null);
  snapshotRef.current = threadSnapshot;
  const showThreadSheetRef = useRef(showThreadSheet);
  showThreadSheetRef.current = showThreadSheet;
  const threadLoadingRef = useRef(threadLoading);
  threadLoadingRef.current = threadLoading;
  const threadLoadingPageRef = useRef(threadLoadingPage);
  threadLoadingPageRef.current = threadLoadingPage;
  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;
  const requiresOver18Ref = useRef(requiresOver18);
  requiresOver18Ref.current = requiresOver18;
  const isCurrentArticleHiddenRef = useRef(isCurrentArticleHidden);
  isCurrentArticleHiddenRef.current = isCurrentArticleHidden;
  const isPushingRef = useRef(isPushing);
  isPushingRef.current = isPushing;
  const deletingArticleRef = useRef(deletingArticle);
  deletingArticleRef.current = deletingArticle;
  const over18ConfirmedRef = useRef(over18Confirmed);
  over18ConfirmedRef.current = over18Confirmed;
  const isEntryHiddenRef = useRef(isEntryHidden);
  isEntryHiddenRef.current = isEntryHidden;
  const sameThreadArticlesRef = useRef(visibleSameThreadArticles);
  sameThreadArticlesRef.current = visibleSameThreadArticles;
  const articleContentElRef = useRef(articleContentEl);
  articleContentElRef.current = articleContentEl;
  const onCloseOtherSheetsRef = useRef(onCloseOtherSheets);
  onCloseOtherSheetsRef.current = onCloseOtherSheets;
  const onSwitchArticleRef = useRef(onSwitchArticle);
  onSwitchArticleRef.current = onSwitchArticle;
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const loadingPreviewWrapRef = useRef<HTMLDivElement | null>(null);
  const capsuleRef = useRef<HTMLDivElement | null>(null);
  const capsuleCountRef = useRef<HTMLSpanElement | null>(null);
  const prevCapsulePosRef = useRef('');
  const pendingSlideRef = useRef<{
    targetKey: string;
    direction: ThreadSlideDirection;
    slidOnPreview: boolean;
  } | null>(null);

  // Imperative DOM refs for the zero-rerender right-edge swipe peeking pill
  const peekPillRef = useRef<HTMLDivElement | null>(null);
  const peekArmedRef = useRef(false);
  const peekHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const articleThreadTarget = useMemo<ThreadTarget | null>(() => {
    if (!article) return null;
    return resolveThreadTarget({
      board: article.board,
      id: article.id,
      title: article.title,
      cleanTitle: article.cleanTitle,
    });
  }, [article?.board, article?.id, article?.title, article?.cleanTitle]);

  const previewThreadTarget = useMemo<ThreadTarget | null>(() => {
    if (!preview?.board || !preview?.title) return null;
    return resolveThreadTarget({
      board: preview.board,
      id: preview.id,
      title: preview.title,
    });
  }, [preview?.board, preview?.id, preview?.title]);

  const activeThreadSnapshot = useMemo<ThreadSnapshot | null>(() => {
    if (!threadSnapshot) return null;
    if (article) {
      return doesArticleMatchThread(
        threadSnapshot,
        article.board,
        article.id,
        articleThreadTarget?.threadKey ?? null,
      )
        ? threadSnapshot
        : null;
    }
    if (preview?.board && preview?.id) {
      return doesArticleMatchThread(
        threadSnapshot,
        preview.board,
        preview.id,
        previewThreadTarget?.threadKey ?? null,
      )
        ? threadSnapshot
        : null;
    }
    return null;
  }, [
    threadSnapshot,
    article?.board,
    article?.id,
    articleThreadTarget?.threadKey,
    preview?.board,
    preview?.id,
    previewThreadTarget?.threadKey,
  ]);

  const visibleThreadSnapshot = useMemo<ThreadSnapshot | null>(
    () =>
      activeThreadSnapshot ? filterThreadSnapshot(activeThreadSnapshot, isEntryHidden) : null,
    [activeThreadSnapshot, isEntryHidden],
  );

  const resolvedTarget = article ? articleThreadTarget : previewThreadTarget;
  const activeTarget = activeThreadSnapshot?.target ?? resolvedTarget;
  const currentThreadKey = resolvedTarget?.threadKey ?? null;
  const activeArticleId = !article && preview?.id ? preview.id : article?.id ?? '';
  const activeArticleKey = article
    ? `${article.board.toLowerCase()}:${article.id}`
    : preview?.board && preview?.id
      ? `${preview.board.toLowerCase()}:${preview.id}`
      : null;
  const activeArticleKeyRef = useRef<string | null>(activeArticleKey);
  activeArticleKeyRef.current = activeArticleKey;
  const activeAuthorId = article?.authorId ?? '';

  const cancelPendingFetch = useCallback(() => {
    reqSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    inFlightThreadKeyRef.current = null;
    inFlightKindRef.current = null;
    inFlightEpochRef.current = null;
  }, []);

  const hidePeekPillImmediate = useCallback(() => {
    if (peekHideTimerRef.current !== null) {
      clearTimeout(peekHideTimerRef.current);
      peekHideTimerRef.current = null;
    }
    peekArmedRef.current = false;
    const el = peekPillRef.current;
    if (!el) return;
    el.dataset.armed = 'false';
    el.style.transition = prefersReducedMotion() ? 'none' : '';
    el.style.opacity = '0';
    el.style.visibility = 'hidden';
    el.style.transform = 'translate3d(28px, -50%, 0) scale(0.86)';
    el.style.willChange = 'auto';
  }, []);

  const resetThreadSession = useCallback(() => {
    cancelPendingFetch();
    setShowThreadSheet(false);
    setThreadSnapshot(null);
    setThreadLoading(false);
    setThreadLoadingPage(null);
    setThreadError(null);
    setThreadCapsuleVisible(false);
    pendingSlideRef.current = null;
    prevCapsulePosRef.current = '';
  }, [cancelPendingFetch]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cancelPendingFetch();
      if (peekHideTimerRef.current !== null) {
        clearTimeout(peekHideTimerRef.current);
        peekHideTimerRef.current = null;
      }
    };
  }, [cancelPendingFetch]);

  // Reset entire thread session whenever the Reader pane closes so re-opening starts fresh.
  useLayoutEffect(() => {
    if (!isVisible) {
      resetThreadSession();
      hidePeekPillImmediate();
    }
  }, [isVisible, resetThreadSession, hidePeekPillImmediate]);

  // Immediately clear thread state and close the sheet when an 18+ gate or hidden/blocked article state becomes active.
  useLayoutEffect(() => {
    if (requiresOver18 || isCurrentArticleHidden) {
      resetThreadSession();
      hidePeekPillImmediate();
    }
  }, [requiresOver18, isCurrentArticleHidden, resetThreadSession, hidePeekPillImmediate]);

  // Keep the thread session intact across same-thread article switches (including keeping the
  // sheet open when `preview` resolves into the matching `article`), cancel stale in-flight
  // step requests on any article switch, and clear the session when leaving the thread.
  const prevActiveKeyRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const prevKey = prevActiveKeyRef.current;
    prevActiveKeyRef.current = activeArticleKey;
    const keyChanged = prevKey !== null && prevKey !== activeArticleKey;
    const snap = snapshotRef.current;
    const inFlightThreadKey = inFlightThreadKeyRef.current;

    if (!activeArticleKey) {
      if (snap || abortRef.current || showThreadSheetRef.current || prevKey !== null) {
        resetThreadSession();
      } else {
        setShowThreadSheet(false);
      }
      return;
    }

    const matchesSnap = snap
      ? article
        ? doesArticleMatchThread(
            snap,
            article.board,
            article.id,
            articleThreadTarget?.threadKey ?? null,
          )
        : Boolean(
            preview?.board &&
              preview?.id &&
              doesArticleMatchThread(
                snap,
                preview.board,
                preview.id,
                previewThreadTarget?.threadKey ?? null,
              ),
          )
      : true;

    const matchesInFlight =
      !inFlightThreadKey ||
      (currentThreadKey !== null && currentThreadKey === inFlightThreadKey) ||
      (snap !== null && snap.target.threadKey === inFlightThreadKey && matchesSnap);

    if (!matchesSnap || (!snap && !matchesInFlight)) {
      resetThreadSession();
      return;
    }

    if (keyChanged) {
      setShowThreadSheet(false);
      if (inFlightKindRef.current === 'step') {
        cancelPendingFetch();
        setThreadLoading(false);
        setThreadLoadingPage(null);
      }
    }
  }, [
    activeArticleKey,
    currentThreadKey,
    article?.board,
    article?.id,
    articleThreadTarget?.threadKey,
    preview?.board,
    preview?.id,
    previewThreadTarget?.threadKey,
    resetThreadSession,
    cancelPendingFetch,
  ]);

  // Play directional GPU slide-in on the preview wrapper or cached <article>, and a gentle
  // settle once the full article replaces an already-slid preview (no double-slide of the title).
  const articleKey = article ? `${article.board.toLowerCase()}:${article.id}` : '';
  useLayoutEffect(() => {
    const pending = pendingSlideRef.current;
    if (!pending) return;

    if (!article && loading && preview?.board && preview?.id) {
      const previewKey = `${preview.board.toLowerCase()}:${preview.id}`;
      if (pending.targetKey === previewKey && !pending.slidOnPreview && loadingPreviewWrapRef.current) {
        pending.slidOnPreview = true;
        for (const cls of THREAD_ENTER_CLASSES) {
          clearCssAnimation(loadingPreviewWrapRef.current, cls);
        }
        replayCssAnimation(
          loadingPreviewWrapRef.current,
          pending.direction === 'next' ? 'minptt-thread-enter-next' : 'minptt-thread-enter-prev',
        );
      }
      return;
    }

    if (article && articleContentEl) {
      if (pending.targetKey === articleKey) {
        pendingSlideRef.current = null;
        for (const cls of THREAD_ENTER_CLASSES) {
          clearCssAnimation(articleContentEl, cls);
        }
        replayCssAnimation(
          articleContentEl,
          pending.slidOnPreview
            ? 'minptt-thread-body-settle'
            : pending.direction === 'next'
              ? 'minptt-thread-enter-next'
              : 'minptt-thread-enter-prev',
        );
      } else {
        pendingSlideRef.current = null;
      }
    }
  }, [article, articleKey, articleContentEl, loading, preview?.board, preview?.id]);

  const beginRequest = useCallback(
    (board: string, threadKey: string, kind: 'hydrate' | 'step') => {
      cancelPendingFetch();
      const seq = reqSeqRef.current;
      const controller = new AbortController();
      abortRef.current = controller;
      inFlightThreadKeyRef.current = threadKey;
      inFlightKindRef.current = kind;
      inFlightEpochRef.current = getBoardInvalidationEpoch(board);
      return { seq, signal: controller.signal };
    },
    [cancelPendingFetch],
  );

  const clearInFlightIfCurrent = useCallback((seq: number) => {
    if (reqSeqRef.current === seq) {
      abortRef.current = null;
      inFlightThreadKeyRef.current = null;
      inFlightKindRef.current = null;
      inFlightEpochRef.current = null;
    }
  }, []);

  const isStale = useCallback(
    (seq: number) => !mountedRef.current || reqSeqRef.current !== seq,
    [],
  );

  const hydrateAndLocate = useCallback(
    async (
      target: ThreadTarget,
      locateArticleId: string,
      opts: {
        refresh?: boolean;
        base?: ThreadSnapshot | null;
        over18?: boolean;
        skipLocate?: boolean;
        budget?: { remaining: number };
        seq: number;
        signal: AbortSignal;
      },
    ): Promise<ThreadSnapshot | null> => {
      const over18 = opts.over18 ?? over18ConfirmedRef.current;
      const budget = opts.budget ?? { remaining: THREAD_AUTO_SCAN_MAX_PAGES };
      let snap = opts.refresh
        ? null
        : isThreadSnapshotCurrent(opts.base, target, over18)
          ? opts.base
          : getCachedThreadSnapshot(target.threadKey, over18) ?? null;
      if (!snap || !snap.pages.has(1)) {
        if (budget.remaining <= 0) return snap;
        budget.remaining -= 1;
        snap = await loadThreadPage({
          target,
          page: 1,
          base: snap,
          over18,
          refresh: Boolean(opts.refresh),
          signal: opts.signal,
        });
        if (isStale(opts.seq)) return null;
        // Retry page 1 once if a board cache invalidation landed mid-flight so we neither commit
        // stale pre-invalidation rows nor issue a doomed page-2 scan against an outdated epoch.
        if (!isThreadSnapshotCurrent(snap, target, over18, true) && budget.remaining > 0) {
          budget.remaining -= 1;
          inFlightEpochRef.current = getBoardInvalidationEpoch(target.board);
          snap = await loadThreadPage({
            target,
            page: 1,
            base: null,
            over18,
            refresh: Boolean(opts.refresh),
            signal: opts.signal,
          });
          if (isStale(opts.seq)) return null;
        }
        if (!isThreadSnapshotCurrent(snap, target, over18, true)) {
          setThreadSnapshot((prev) => (prev && !prev.hydrated ? null : prev));
          return null;
        }
        setThreadSnapshot(snap);
      }

      if (snap.requiresOver18 || opts.skipLocate) return snap;

      // Bounded scan so older bookmarked/#AID posts on page 2–3 are located automatically
      // without ever triggering unbounded pagination bursts against www.ptt.cc.
      while (
        locateArticleId &&
        findThreadEntryIndex(snap, locateArticleId) < 0 &&
        snap.hasUnloadedOlder &&
        snap.nextOlderPage !== null &&
        snap.pages.size < THREAD_AUTO_SCAN_MAX_PAGES &&
        budget.remaining > 0
      ) {
        if (!isThreadSnapshotCurrent(snap, target, over18, true)) {
          return null;
        }
        budget.remaining -= 1;
        const nextSnap = await loadThreadPage({
          target,
          page: snap.nextOlderPage,
          base: snap,
          over18,
          signal: opts.signal,
        });
        if (isStale(opts.seq)) return null;
        if (!isThreadSnapshotCurrent(nextSnap, target, over18, true)) {
          return null;
        }
        if (!nextSnap.requiresOver18 && !nextSnap.pages.has(1)) {
          return null;
        }
        snap = nextSnap;
        setThreadSnapshot(snap);
        if (snap.requiresOver18) return snap;
      }

      return snap;
    },
    [isStale],
  );

  const closeThreadSheet = useCallback(() => {
    setShowThreadSheet(false);
  }, []);

  const dismissCapsule = useCallback(() => {
    setThreadCapsuleVisible(false);
  }, []);

  const triggerBoundaryFeedback = useCallback((edge: 'oldest' | 'newest', message: string) => {
    const nudgeTarget = capsuleRef.current ?? articleContentElRef.current;
    for (const cls of THREAD_NUDGE_CLASSES) {
      clearCssAnimation(nudgeTarget, cls);
    }
    replayCssAnimation(
      nudgeTarget,
      edge === 'oldest' ? 'minptt-thread-nudge-prev' : 'minptt-thread-nudge-next',
    );
    onNotifyRef.current('ok', message);
  }, []);

  const selectThreadArticle = useCallback(
    (targetArticle: ArticleSummary, slide: ThreadSlideDirection) => {
      if (!onSwitchArticleRef.current || isPushingRef.current || deletingArticleRef.current) return;
      const targetKey = `${targetArticle.board.toLowerCase()}:${targetArticle.id}`;
      pendingSlideRef.current = { targetKey, direction: slide, slidOnPreview: false };
      setShowThreadSheet(false);
      setThreadCapsuleVisible(true);
      onSwitchArticleRef.current(targetArticle.board, targetArticle.id, {
        title: targetArticle.title,
        author: targetArticle.author,
        date: targetArticle.date,
      });
    },
    [],
  );

  const openThreadSheet = useCallback(() => {
    const target = activeTarget;
    if (
      !target ||
      !isVisibleRef.current ||
      requiresOver18Ref.current ||
      isCurrentArticleHiddenRef.current ||
      isPushingRef.current ||
      deletingArticleRef.current
    ) {
      return;
    }
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    onCloseOtherSheetsRef.current();
    setShowThreadSheet(true);
    setThreadError(null);

    const over18 = over18ConfirmedRef.current;
    const currentEpoch = getBoardInvalidationEpoch(target.board);
    const hasSameThreadInFlight =
      abortRef.current !== null && inFlightThreadKeyRef.current === target.threadKey;
    const hasSameThreadHydrateInFlight =
      hasSameThreadInFlight &&
      inFlightKindRef.current === 'hydrate' &&
      inFlightEpochRef.current === currentEpoch;

    const existing = isThreadSnapshotCurrent(activeThreadSnapshot, target, over18)
      ? activeThreadSnapshot
      : getCachedThreadSnapshot(target.threadKey, over18) ?? null;

    if (existing && existing.pages.has(1)) {
      setThreadSnapshot(existing);
      const needsLocate =
        Boolean(activeArticleId) &&
        findThreadEntryIndex(existing, activeArticleId) < 0 &&
        existing.hasUnloadedOlder &&
        existing.pages.size < THREAD_AUTO_SCAN_MAX_PAGES;
      if (!needsLocate) {
        if (hasSameThreadHydrateInFlight) return;
        if (hasSameThreadInFlight) {
          cancelPendingFetch();
        }
        setThreadLoading(false);
        setThreadLoadingPage(null);
        return;
      }
      if (hasSameThreadHydrateInFlight) return;
      const { seq, signal } = beginRequest(target.board, target.threadKey, 'hydrate');
      setThreadLoading(true);
      setThreadLoadingPage(null);
      void hydrateAndLocate(target, activeArticleId, { base: existing, over18, seq, signal })
        .catch((err) => {
          if (isStale(seq) || isAbortError(err)) return;
          setThreadError(err instanceof Error ? err.message : '載入同標題討論串失敗');
        })
        .finally(() => {
          clearInFlightIfCurrent(seq);
          if (!isStale(seq)) setThreadLoading(false);
        });
      return;
    }

    if (hasSameThreadHydrateInFlight) {
      if (!snapshotRef.current) {
        setThreadSnapshot(buildSeededThreadSnapshot(target, sameThreadArticlesRef.current));
      }
      return;
    }

    // Instant zero-network preview seed while fetching the canonical thread: search page.
    setThreadSnapshot(buildSeededThreadSnapshot(target, sameThreadArticlesRef.current));
    const { seq, signal } = beginRequest(target.board, target.threadKey, 'hydrate');
    setThreadLoading(true);
    setThreadLoadingPage(null);
    void hydrateAndLocate(target, activeArticleId, { over18, seq, signal })
      .catch((err) => {
        if (isStale(seq) || isAbortError(err)) return;
        setThreadError(err instanceof Error ? err.message : '載入同標題討論串失敗');
      })
      .finally(() => {
        clearInFlightIfCurrent(seq);
        if (!isStale(seq)) setThreadLoading(false);
      });
  }, [
    activeTarget,
    activeThreadSnapshot,
    activeArticleId,
    beginRequest,
    cancelPendingFetch,
    clearInFlightIfCurrent,
    hydrateAndLocate,
    isStale,
  ]);

  const refreshThread = useCallback(() => {
    const target = activeTarget;
    if (
      !target ||
      !isVisibleRef.current ||
      requiresOver18Ref.current ||
      isCurrentArticleHiddenRef.current ||
      isPushingRef.current ||
      deletingArticleRef.current
    ) {
      return;
    }
    const over18 = over18ConfirmedRef.current;
    const { seq, signal } = beginRequest(target.board, target.threadKey, 'hydrate');
    setThreadError(null);
    setThreadLoading(true);
    setThreadLoadingPage(null);
    void hydrateAndLocate(target, activeArticleId, {
      refresh: true,
      over18,
      seq,
      signal,
    })
      .then((snap) => {
        if (
          !snap ||
          isStale(seq) ||
          snap.requiresOver18 ||
          !isThreadSnapshotCurrent(snap, target, over18, true)
        ) {
          return;
        }
        const visible = filterThreadSnapshot(snap, isEntryHiddenRef.current);
        onNotifyRef.current(
          'ok',
          `已更新討論串（${visible.items.length}${visible.hasUnloadedOlder ? '+' : ''} 篇）`,
        );
      })
      .catch((err) => {
        if (isStale(seq) || isAbortError(err)) return;
        setThreadError(err instanceof Error ? err.message : '重新整理討論串失敗');
      })
      .finally(() => {
        clearInFlightIfCurrent(seq);
        if (!isStale(seq)) setThreadLoading(false);
      });
  }, [
    activeTarget,
    activeArticleId,
    beginRequest,
    clearInFlightIfCurrent,
    hydrateAndLocate,
    isStale,
  ]);

  const prevOver18Ref = useRef(over18Confirmed);
  useEffect(() => {
    const prev = prevOver18Ref.current;
    prevOver18Ref.current = over18Confirmed;
    if (!prev && over18Confirmed && activeTarget && !requiresOver18) {
      const snap = snapshotRef.current;
      const sameThreadInFlight =
        abortRef.current !== null && inFlightThreadKeyRef.current === activeTarget.threadKey;
      const openUngated = Boolean(
        showThreadSheetRef.current && snap?.hydrated && snap.over18 === false,
      );
      if (snap?.requiresOver18 || sameThreadInFlight || openUngated) {
        refreshThread();
      }
    } else if (prev && !over18Confirmed) {
      resetThreadSession();
    }
  }, [over18Confirmed, activeTarget, requiresOver18, refreshThread, resetThreadSession]);

  const loadMoreThreadPage = useCallback(
    (page: number) => {
      const target = activeTarget;
      if (
        !target ||
        page <= 0 ||
        !isVisibleRef.current ||
        requiresOver18Ref.current ||
        isCurrentArticleHiddenRef.current ||
        isPushingRef.current ||
        deletingArticleRef.current
      ) {
        return;
      }
      const over18 = over18ConfirmedRef.current;
      const currentBase = isThreadSnapshotCurrent(activeThreadSnapshot, target, over18)
        ? activeThreadSnapshot
        : null;
      if (!currentBase || !currentBase.pages.has(1)) {
        refreshThread();
        return;
      }
      const { seq, signal } = beginRequest(target.board, target.threadKey, 'hydrate');
      setThreadError(null);
      setThreadLoading(false);
      setThreadLoadingPage(page);
      let restartedRefresh = false;
      void loadThreadPage({
        target,
        page,
        base: currentBase,
        over18,
        signal,
      })
        .then((snap) => {
          if (isStale(seq)) return;
          if (
            !isThreadSnapshotCurrent(snap, target, over18, true) ||
            (!snap.requiresOver18 && !snap.pages.has(1))
          ) {
            // Board cache was invalidated mid-flight; re-hydrate cleanly from page 1.
            restartedRefresh = true;
            clearInFlightIfCurrent(seq);
            setThreadLoadingPage(null);
            refreshThread();
            return;
          }
          setThreadSnapshot(snap);
        })
        .catch((err) => {
          if (isStale(seq) || isAbortError(err)) return;
          setThreadError(err instanceof Error ? err.message : '載入討論串分頁失敗');
        })
        .finally(() => {
          if (!restartedRefresh) {
            clearInFlightIfCurrent(seq);
            if (!isStale(seq)) setThreadLoadingPage(null);
          }
        });
    },
    [
      activeTarget,
      activeThreadSnapshot,
      beginRequest,
      clearInFlightIfCurrent,
      isStale,
      refreshThread,
    ],
  );

  const stepThread = useCallback(
    (direction: ThreadStepDirection) => {
      const target = activeTarget;
      if (
        !target ||
        !activeArticleId ||
        !isVisibleRef.current ||
        requiresOver18Ref.current ||
        isCurrentArticleHiddenRef.current ||
        isPushingRef.current ||
        deletingArticleRef.current
      ) {
        return;
      }
      if (threadLoadingRef.current || threadLoadingPageRef.current !== null || abortRef.current !== null) {
        return;
      }

      const over18 = over18ConfirmedRef.current;
      const candidateSnap = isThreadSnapshotCurrent(activeThreadSnapshot, target, over18, true)
        ? activeThreadSnapshot
        : getCachedThreadSnapshot(target.threadKey, over18) ?? null;
      const currentSnap =
        candidateSnap && (candidateSnap.requiresOver18 || candidateSnap.pages.has(1))
          ? candidateSnap
          : null;

      if (currentSnap?.requiresOver18) {
        onCloseOtherSheetsRef.current();
        setShowThreadSheet(true);
        onNotifyRef.current('err', '請先確認已滿 18 歲後再查看討論串');
        return;
      }

      // Fast synchronous path when the adjacent article is already cached in memory.
      if (currentSnap) {
        const visibleCurrent = filterThreadSnapshot(currentSnap, isEntryHiddenRef.current);
        const quick = resolveAdjacentThreadArticle(visibleCurrent, activeArticleId, direction);
        if (quick.kind === 'article') {
          if (currentSnap !== threadSnapshot) {
            setThreadSnapshot(currentSnap);
          }
          selectThreadArticle(quick.article, quick.slide);
          return;
        }
        if (quick.kind === 'boundary') {
          const isSingle =
            visibleCurrent.reachedOldest &&
            !visibleCurrent.hasPageGap &&
            visibleCurrent.items.length <= 1;
          triggerBoundaryFeedback(
            quick.edge,
            isSingle
              ? '目前沒有其他同標題回文'
              : quick.edge === 'oldest'
                ? '已是此討論串第一篇（原文）'
                : '已是此討論串最新一篇',
          );
          return;
        }
      }

      const originKey = activeArticleKeyRef.current;
      const canCommitStep = (seq: number) =>
        !isStale(seq) &&
        isVisibleRef.current &&
        !requiresOver18Ref.current &&
        !isCurrentArticleHiddenRef.current &&
        activeArticleKeyRef.current === originKey &&
        !isPushingRef.current &&
        !deletingArticleRef.current;

      const { seq, signal } = beginRequest(target.board, target.threadKey, 'step');
      const budget = { remaining: THREAD_AUTO_SCAN_MAX_PAGES };
      setThreadError(null);
      setThreadLoading(true);
      setThreadLoadingPage(null);

      void (async () => {
        try {
          let snap = await hydrateAndLocate(target, activeArticleId, {
            base: currentSnap,
            over18,
            skipLocate: direction === 'first',
            budget,
            seq,
            signal,
          });
          if (!snap || !canCommitStep(seq)) return;

          if (snap.requiresOver18) {
            onCloseOtherSheetsRef.current();
            setShowThreadSheet(true);
            onNotifyRef.current('err', '請先確認已滿 18 歲後再查看討論串');
            return;
          }

          while (true) {
            const visibleSnap = filterThreadSnapshot(snap, isEntryHiddenRef.current);
            const res = resolveAdjacentThreadArticle(visibleSnap, activeArticleId, direction);
            if (res.kind === 'article') {
              selectThreadArticle(res.article, res.slide);
              return;
            }
            if (res.kind === 'boundary') {
              const isSingle =
                visibleSnap.reachedOldest &&
                !visibleSnap.hasPageGap &&
                visibleSnap.items.length <= 1;
              triggerBoundaryFeedback(
                res.edge,
                isSingle
                  ? '目前沒有其他同標題回文'
                  : res.edge === 'oldest'
                    ? '已是此討論串第一篇（原文）'
                    : '已是此討論串最新一篇',
              );
              return;
            }
            if (res.kind === 'need_page') {
              if (snap.pages.has(res.page) || budget.remaining <= 0) break;
              if (!isThreadSnapshotCurrent(snap, target, over18, true)) return;
              budget.remaining -= 1;
              setThreadLoadingPage(res.page);
              const nextSnap = await loadThreadPage({
                target,
                page: res.page,
                base: snap,
                over18,
                signal,
              });
              if (!canCommitStep(seq)) return;
              if (!isThreadSnapshotCurrent(nextSnap, target, over18, true)) return;
              if (!nextSnap.requiresOver18 && !nextSnap.pages.has(1)) return;
              snap = nextSnap;
              setThreadSnapshot(snap);
              if (snap.requiresOver18) {
                onCloseOtherSheetsRef.current();
                setShowThreadSheet(true);
                onNotifyRef.current('err', '請先確認已滿 18 歲後再查看討論串');
                return;
              }
              continue;
            }
            if (res.kind === 'scan_oldest') {
              if (!snap.hasUnloadedOlder || snap.nextOlderPage === null || budget.remaining <= 0) {
                break;
              }
              if (!isThreadSnapshotCurrent(snap, target, over18, true)) return;
              budget.remaining -= 1;
              setThreadLoadingPage(snap.nextOlderPage);
              const nextSnap = await loadThreadPage({
                target,
                page: snap.nextOlderPage,
                base: snap,
                over18,
                signal,
              });
              if (!canCommitStep(seq)) return;
              if (!isThreadSnapshotCurrent(nextSnap, target, over18, true)) return;
              if (!nextSnap.requiresOver18 && !nextSnap.pages.has(1)) return;
              snap = nextSnap;
              setThreadSnapshot(snap);
              if (snap.requiresOver18) {
                onCloseOtherSheetsRef.current();
                setShowThreadSheet(true);
                onNotifyRef.current('err', '請先確認已滿 18 歲後再查看討論串');
                return;
              }
              continue;
            }
            // not_found
            onCloseOtherSheetsRef.current();
            setShowThreadSheet(true);
            onNotifyRef.current('ok', '目前文章位於較舊分頁，已展開討論串清單');
            return;
          }

          if (!canCommitStep(seq)) return;
          onCloseOtherSheetsRef.current();
          setShowThreadSheet(true);
          onNotifyRef.current('ok', '討論串較長，請於清單繼續載入較舊頁面');
        } catch (err) {
          if (isStale(seq) || isAbortError(err)) return;
          const msg = err instanceof Error ? err.message : '載入同標題討論串失敗';
          setThreadError(msg);
          onNotifyRef.current('err', msg);
        } finally {
          clearInFlightIfCurrent(seq);
          if (!isStale(seq)) {
            setThreadLoading(false);
            setThreadLoadingPage(null);
          }
        }
      })();
    },
    [
      activeTarget,
      activeArticleId,
      activeThreadSnapshot,
      threadSnapshot,
      selectThreadArticle,
      triggerBoundaryFeedback,
      beginRequest,
      clearInFlightIfCurrent,
      hydrateAndLocate,
      isStale,
    ],
  );

  // Zero-rerender imperative peeking pill feedback for left-swipe gesture
  const handleSwipeDragMove = useCallback((dx: number, armed: boolean) => {
    const el = peekPillRef.current;
    if (!el) return;
    if (peekHideTimerRef.current !== null) {
      clearTimeout(peekHideTimerRef.current);
      peekHideTimerRef.current = null;
    }
    const reduced = prefersReducedMotion();
    const absDx = Math.abs(dx);
    const progress = Math.min(1, absDx / HORIZONTAL_SWIPE_TRIGGER_DISTANCE);
    const eased = 1 - (1 - progress) * (1 - progress);
    const overshoot =
      absDx > HORIZONTAL_SWIPE_TRIGGER_DISTANCE
        ? Math.min(10, (absDx - HORIZONTAL_SWIPE_TRIGGER_DISTANCE) * 0.16)
        : 0;
    const tx = reduced ? 0 : Math.round((1 - eased) * 28 - overshoot);
    const scale = reduced ? 1 : Number((0.88 + 0.12 * eased + (armed ? 0.04 : 0)).toFixed(3));

    if (!reduced) {
      el.style.willChange = 'transform, opacity';
    }
    el.style.visibility = 'visible';
    el.style.transition = reduced ? 'none' : '';
    el.style.opacity = String(Math.min(1, Number((progress * 1.25).toFixed(3))));
    el.style.transform = `translate3d(${tx}px, -50%, 0) scale(${scale})`;
    el.dataset.armed = armed ? 'true' : 'false';

    if (armed && !peekArmedRef.current) {
      tryVibrate(10);
    }
    peekArmedRef.current = armed;
  }, []);

  const handleSwipeDragEnd = useCallback((triggered: boolean) => {
    const el = peekPillRef.current;
    peekArmedRef.current = false;
    if (!el) return;
    el.dataset.armed = 'false';

    if (prefersReducedMotion()) {
      hidePeekPillImmediate();
      return;
    }
    el.style.transition = `transform ${PEEK_PILL_SETTLE_MS}ms ${EASE_OUT_EXPO}, opacity 140ms ease-out`;
    el.style.opacity = '0';
    el.style.transform = triggered
      ? 'translate3d(-10px, -50%, 0) scale(0.92)'
      : 'translate3d(28px, -50%, 0) scale(0.86)';
    if (peekHideTimerRef.current !== null) {
      clearTimeout(peekHideTimerRef.current);
    }
    peekHideTimerRef.current = setTimeout(() => {
      peekHideTimerRef.current = null;
      if (peekPillRef.current) {
        peekPillRef.current.style.visibility = 'hidden';
        peekPillRef.current.style.willChange = 'auto';
      }
    }, PEEK_PILL_SETTLE_MS + 16);
  }, [hidePeekPillImmediate]);

  const canSwipeOpenThread = Boolean(
    isVisible &&
      article &&
      articleThreadTarget &&
      !boardMode &&
      !requiresOver18 &&
      !isCurrentArticleHidden &&
      !isPushing &&
      !deletingArticle &&
      !readerSearchOpen &&
      !showThreadSheet &&
      !hasOtherOverlay,
  );

  const swipeBinding = useMemo<UseHorizontalSwipeOptions>(
    () => ({
      target: scrollEl,
      onSwipeLeft: openThreadSheet,
      canSwipeLeft: true,
      canSwipeRight: false,
      enabled: canSwipeOpenThread,
      rightEdgeExclusionPx: READER_THREAD_RIGHT_EDGE_EXCLUSION_PX,
      ignoreUnboundDirections: true,
      ignoreWhenTextSelected: true,
      trackReactState: false,
      onDragMove: handleSwipeDragMove,
      onDragEnd: handleSwipeDragEnd,
    }),
    [scrollEl, openThreadSheet, canSwipeOpenThread, handleSwipeDragMove, handleSwipeDragEnd],
  );

  useHorizontalSwipe({
    ...swipeBinding,
    target: attachSwipe ? scrollEl : null,
    enabled: attachSwipe && canSwipeOpenThread,
  });

  // Classic PTT desktop/hardware keyboard shortcuts: `[` (older), `]` (newer), `=` (first/oldest)
  useEffect(() => {
    if (
      !isVisible ||
      !activeTarget ||
      (!article && !activeThreadSnapshot) ||
      requiresOver18 ||
      isCurrentArticleHidden
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        (e.key !== '[' && e.key !== ']' && e.key !== '=') ||
        e.repeat ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.defaultPrevented ||
        isPushingRef.current ||
        deletingArticleRef.current ||
        hasExternalModal ||
        isEditableKeyboardTarget(e.target)
      ) {
        return;
      }
      const openDialogs = document.querySelectorAll('[role="dialog"]');
      for (let i = 0; i < openDialogs.length; i++) {
        if (openDialogs[i].getAttribute('data-testid') !== 'reader-thread-sheet') {
          return;
        }
      }
      e.preventDefault();
      if (e.key === '[') stepThread('prev');
      else if (e.key === ']') stepThread('next');
      else stepThread('first');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isVisible,
    activeTarget,
    article,
    activeThreadSnapshot,
    requiresOver18,
    isCurrentArticleHidden,
    hasExternalModal,
    stepThread,
  ]);

  const position = useMemo(
    () =>
      visibleThreadSnapshot && activeArticleId
        ? formatThreadPositionLabel(visibleThreadSnapshot, activeArticleId)
        : null,
    [visibleThreadSnapshot, activeArticleId],
  );

  const compactChipLabel = useMemo(() => {
    if (visibleThreadSnapshot?.hydrated && !visibleThreadSnapshot.requiresOver18 && position) {
      return `同標題 ${position.text.replace(/\s*\/\s*/g, '/')}`;
    }
    return '同標題';
  }, [visibleThreadSnapshot?.hydrated, visibleThreadSnapshot?.requiresOver18, position]);

  const hasMultiThread = Boolean(
    visibleThreadSnapshot &&
      !visibleThreadSnapshot.requiresOver18 &&
      (visibleThreadSnapshot.items.length >= 2 || visibleThreadSnapshot.hasUnloadedOlder),
  );
  const isArticleReply = Boolean(article?.title && extractTitleParts(article.title).isReply);
  const chipVisible = Boolean(
    article &&
      articleThreadTarget &&
      (isArticleReply || visibleSameThreadArticles.length >= 2 || hasMultiThread),
  );
  const previewChipLabel =
    !article && loading && visibleThreadSnapshot && !visibleThreadSnapshot.requiresOver18
      ? compactChipLabel
      : null;

  const showCapsule = Boolean(
    threadCapsuleVisible &&
      visibleThreadSnapshot &&
      hasMultiThread &&
      !showThreadSheet &&
      !isPushing &&
      !deletingArticle &&
      !readerSearchOpen &&
      !requiresOver18 &&
      !isCurrentArticleHidden,
  );

  const positionLabel = position?.text ?? '';
  useLayoutEffect(() => {
    if (!showCapsule || !positionLabel) {
      prevCapsulePosRef.current = '';
      return;
    }
    if (prevCapsulePosRef.current && prevCapsulePosRef.current !== positionLabel) {
      replayCssAnimation(capsuleCountRef.current, 'minptt-confirm-in');
    }
    prevCapsulePosRef.current = positionLabel;
  }, [showCapsule, positionLabel]);

  const prevStep =
    visibleThreadSnapshot?.hydrated && activeArticleId
      ? resolveAdjacentThreadArticle(visibleThreadSnapshot, activeArticleId, 'prev')
      : null;
  const nextStep =
    visibleThreadSnapshot?.hydrated && activeArticleId
      ? resolveAdjacentThreadArticle(visibleThreadSnapshot, activeArticleId, 'next')
      : null;

  return {
    threadTarget: articleThreadTarget,
    activeTarget,
    activeSnapshot: visibleThreadSnapshot,
    activeArticleId,
    activeAuthorId,
    showThreadSheet,
    threadLoading,
    threadLoadingPage,
    threadError,
    showCapsule,
    positionLabel,
    chipVisible,
    chipLabel: compactChipLabel,
    previewChipLabel,
    canStepPrev: !(
      visibleThreadSnapshot?.hydrated &&
      (prevStep?.kind === 'boundary' || prevStep?.kind === 'not_found')
    ),
    canStepNext: !(
      visibleThreadSnapshot?.hydrated &&
      (nextStep?.kind === 'boundary' || nextStep?.kind === 'not_found')
    ),
    swipeBinding,
    loadingPreviewWrapRef,
    capsuleRef,
    capsuleCountRef,
    peekPillRef,
    openThreadSheet,
    closeThreadSheet,
    dismissCapsule,
    refreshThread,
    loadMoreThreadPage,
    selectThreadArticle,
    stepThread,
  };
}

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { extractTitleParts } from '../../../shared/aid';
import type { ArticleDetail, ArticleSummary } from '../../../shared/types';
import { isAbortError } from '../../api/http';
import {
  HORIZONTAL_SWIPE_TRIGGER_DISTANCE,
  useHorizontalSwipe,
} from '../../hooks/useHorizontalSwipe';
import { EASE_OUT_EXPO, prefersReducedMotion, replayCssAnimation, tryVibrate } from '../../lib/motion';
import {
  buildSeededThreadSnapshot,
  doesArticleMatchThread,
  findThreadEntryIndex,
  formatThreadPositionLabel,
  getCachedThreadSnapshot,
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
const PEEK_PILL_COLOR_TRANSITION =
  'background-color 140ms ease, border-color 140ms ease, color 140ms ease';
const PEEK_PILL_SETTLE_MS = 180;

export interface UseArticleThreadNavOptions {
  article: ArticleDetail | null;
  preview?: ArticlePreviewMeta | null;
  loading: boolean;
  isVisible: boolean;
  boardMode: boolean;
  requiresOver18: boolean;
  isCurrentArticleHidden: boolean;
  isPushing: boolean;
  readerSearchOpen: boolean;
  hasOtherOverlay: boolean;
  hasExternalModal: boolean;
  scrollEl: HTMLDivElement | null;
  articleContentEl: HTMLElement | null;
  sameThreadArticles: readonly ArticleSummary[];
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
  isCurrentArticleHidden,
  isPushing,
  readerSearchOpen,
  hasOtherOverlay,
  hasExternalModal,
  scrollEl,
  articleContentEl,
  sameThreadArticles,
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

  const mountedRef = useRef(true);
  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const snapshotRef = useRef<ThreadSnapshot | null>(null);
  snapshotRef.current = threadSnapshot;
  const sameThreadArticlesRef = useRef(sameThreadArticles);
  sameThreadArticlesRef.current = sameThreadArticles;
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

  const activeTarget = activeThreadSnapshot?.target ?? articleThreadTarget ?? previewThreadTarget;
  const activeArticleId = !article && preview?.id ? preview.id : article?.id ?? '';
  const activeAuthorId = article?.authorId ?? '';

  const cancelPendingFetch = useCallback(() => {
    reqSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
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
    el.style.transition = PEEK_PILL_COLOR_TRANSITION;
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
      abortRef.current?.abort();
      abortRef.current = null;
      if (peekHideTimerRef.current !== null) {
        clearTimeout(peekHideTimerRef.current);
        peekHideTimerRef.current = null;
      }
    };
  }, []);

  // Reset entire thread session whenever the Reader pane closes so re-opening starts fresh.
  useEffect(() => {
    if (!isVisible) {
      resetThreadSession();
      hidePeekPillImmediate();
    }
  }, [isVisible, resetThreadSession, hidePeekPillImmediate]);

  // Keep the thread session intact across same-thread article switches (including the brief
  // `article === null && loading` preview window), and clear it when jumping to an unrelated post.
  const prevArticleIdRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    const nextKey = article ? `${article.board.toLowerCase()}:${article.id}` : null;
    const snap = snapshotRef.current;

    if (!article) {
      prevArticleIdRef.current = null;
      setShowThreadSheet(false);
      if (snap) {
        // Keep session across the pre-effect commit where `activateArticleReaderState` has already
        // cleared `articleDetail` to `null` and updated `preview`, before `loadArticle` sets `loading=true`.
        const matchesPreview = Boolean(
          preview?.board &&
            preview?.id &&
            doesArticleMatchThread(
              snap,
              preview.board,
              preview.id,
              previewThreadTarget?.threadKey ?? null,
            ),
        );
        if (!matchesPreview) {
          resetThreadSession();
        }
      }
      return;
    }

    if (prevArticleIdRef.current !== nextKey) {
      prevArticleIdRef.current = nextKey;
      setShowThreadSheet(false);
      if (
        snap &&
        !doesArticleMatchThread(snap, article.board, article.id, articleThreadTarget?.threadKey ?? null)
      ) {
        resetThreadSession();
      }
    }
  }, [
    article?.board,
    article?.id,
    articleThreadTarget?.threadKey,
    preview?.board,
    preview?.id,
    previewThreadTarget?.threadKey,
    resetThreadSession,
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

  const beginRequest = useCallback(() => {
    cancelPendingFetch();
    const seq = reqSeqRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    return { seq, signal: controller.signal };
  }, [cancelPendingFetch]);

  const isStale = useCallback(
    (seq: number) => !mountedRef.current || reqSeqRef.current !== seq,
    [],
  );

  const hydrateAndLocate = useCallback(
    async (
      target: ThreadTarget,
      locateArticleId: string,
      opts: { refresh?: boolean; base?: ThreadSnapshot | null; seq: number; signal: AbortSignal },
    ): Promise<ThreadSnapshot | null> => {
      let snap = opts.refresh ? null : opts.base?.hydrated ? opts.base : getCachedThreadSnapshot(target.threadKey, true) ?? null;
      if (!snap || !snap.pages.has(1)) {
        snap = await loadThreadPage({
          target,
          page: 1,
          base: snap,
          over18: true,
          refresh: Boolean(opts.refresh),
          signal: opts.signal,
        });
        if (isStale(opts.seq)) return null;
        setThreadSnapshot(snap);
      }

      if (snap.requiresOver18) return snap;

      // Bounded scan so older bookmarked/#AID posts on page 2–3 are located automatically
      // without ever triggering unbounded pagination bursts against www.ptt.cc.
      while (
        locateArticleId &&
        findThreadEntryIndex(snap, locateArticleId) < 0 &&
        snap.hasUnloadedOlder &&
        snap.nextOlderPage !== null &&
        snap.pages.size < THREAD_AUTO_SCAN_MAX_PAGES
      ) {
        snap = await loadThreadPage({
          target,
          page: snap.nextOlderPage,
          base: snap,
          over18: true,
          signal: opts.signal,
        });
        if (isStale(opts.seq)) return null;
        setThreadSnapshot(snap);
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
    replayCssAnimation(
      nudgeTarget,
      edge === 'oldest' ? 'minptt-thread-nudge-prev' : 'minptt-thread-nudge-next',
    );
    onNotifyRef.current('ok', message);
  }, []);

  const selectThreadArticle = useCallback(
    (targetArticle: ArticleSummary, slide: ThreadSlideDirection) => {
      if (!onSwitchArticleRef.current) return;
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
    if (!target) return;
    onCloseOtherSheetsRef.current();
    setShowThreadSheet(true);
    setThreadError(null);

    const existing =
      activeThreadSnapshot?.hydrated
        ? activeThreadSnapshot
        : getCachedThreadSnapshot(target.threadKey, true) ?? null;

    if (existing) {
      setThreadSnapshot(existing);
      const needsLocate =
        Boolean(activeArticleId) &&
        findThreadEntryIndex(existing, activeArticleId) < 0 &&
        existing.hasUnloadedOlder &&
        existing.pages.size < THREAD_AUTO_SCAN_MAX_PAGES;
      if (!needsLocate) {
        setThreadLoading(false);
        setThreadLoadingPage(null);
        return;
      }
      const { seq, signal } = beginRequest();
      setThreadLoading(true);
      void hydrateAndLocate(target, activeArticleId, { base: existing, seq, signal })
        .catch((err) => {
          if (isStale(seq) || isAbortError(err)) return;
          setThreadError(err instanceof Error ? err.message : '載入同標題討論串失敗');
        })
        .finally(() => {
          if (!isStale(seq)) setThreadLoading(false);
        });
      return;
    }

    // Instant zero-network preview seed while fetching the canonical thread: search page.
    setThreadSnapshot(buildSeededThreadSnapshot(target, sameThreadArticlesRef.current));
    const { seq, signal } = beginRequest();
    setThreadLoading(true);
    void hydrateAndLocate(target, activeArticleId, { seq, signal })
      .catch((err) => {
        if (isStale(seq) || isAbortError(err)) return;
        setThreadError(err instanceof Error ? err.message : '載入同標題討論串失敗');
      })
      .finally(() => {
        if (!isStale(seq)) setThreadLoading(false);
      });
  }, [activeTarget, activeThreadSnapshot, activeArticleId, beginRequest, hydrateAndLocate, isStale]);

  const refreshThread = useCallback(() => {
    const target = activeTarget;
    if (!target) return;
    const { seq, signal } = beginRequest();
    setThreadError(null);
    setThreadLoading(true);
    setThreadLoadingPage(null);
    void hydrateAndLocate(target, activeArticleId, { refresh: true, seq, signal })
      .then((snap) => {
        if (!snap || isStale(seq)) return;
        onNotifyRef.current(
          'ok',
          `已更新討論串（${snap.items.length}${snap.hasUnloadedOlder ? '+' : ''} 篇）`,
        );
      })
      .catch((err) => {
        if (isStale(seq) || isAbortError(err)) return;
        setThreadError(err instanceof Error ? err.message : '重新整理討論串失敗');
      })
      .finally(() => {
        if (!isStale(seq)) setThreadLoading(false);
      });
  }, [activeTarget, activeArticleId, beginRequest, hydrateAndLocate, isStale]);

  const loadMoreThreadPage = useCallback(
    (page: number) => {
      const target = activeTarget;
      if (!target || page <= 0) return;
      const { seq, signal } = beginRequest();
      setThreadError(null);
      setThreadLoadingPage(page);
      void loadThreadPage({
        target,
        page,
        base: activeThreadSnapshot?.hydrated ? activeThreadSnapshot : null,
        over18: true,
        signal,
      })
        .then((snap) => {
          if (isStale(seq)) return;
          setThreadSnapshot(snap);
        })
        .catch((err) => {
          if (isStale(seq) || isAbortError(err)) return;
          setThreadError(err instanceof Error ? err.message : '載入討論串分頁失敗');
        })
        .finally(() => {
          if (!isStale(seq)) setThreadLoadingPage(null);
        });
    },
    [activeTarget, activeThreadSnapshot, beginRequest, isStale],
  );

  const stepThread = useCallback(
    (direction: ThreadStepDirection) => {
      const target = activeTarget;
      if (!target || !activeArticleId) return;

      const currentSnap =
        activeThreadSnapshot?.hydrated
          ? activeThreadSnapshot
          : getCachedThreadSnapshot(target.threadKey, true) ?? null;

      // Fast synchronous path when the adjacent article is already cached in memory.
      if (currentSnap) {
        const quick = resolveAdjacentThreadArticle(currentSnap, activeArticleId, direction);
        if (quick.kind === 'article') {
          if (currentSnap !== threadSnapshot) {
            setThreadSnapshot(currentSnap);
          }
          selectThreadArticle(quick.article, quick.slide);
          return;
        }
        if (quick.kind === 'boundary') {
          const isSingle =
            currentSnap.reachedOldest && !currentSnap.hasPageGap && currentSnap.items.length <= 1;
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

      const { seq, signal } = beginRequest();
      setThreadError(null);
      setThreadLoading(true);

      void (async () => {
        try {
          let snap = await hydrateAndLocate(target, activeArticleId, {
            base: currentSnap,
            seq,
            signal,
          });
          if (!snap || isStale(seq)) return;

          if (snap.requiresOver18) {
            setShowThreadSheet(true);
            onNotifyRef.current('err', '請先確認已滿 18 歲後再查看討論串');
            return;
          }

          let extraFetches = 0;
          while (extraFetches < THREAD_AUTO_SCAN_MAX_PAGES) {
            const res = resolveAdjacentThreadArticle(snap, activeArticleId, direction);
            if (res.kind === 'article') {
              selectThreadArticle(res.article, res.slide);
              return;
            }
            if (res.kind === 'boundary') {
              const isSingle = snap.reachedOldest && !snap.hasPageGap && snap.items.length <= 1;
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
              if (snap.pages.has(res.page)) break;
              setThreadLoadingPage(res.page);
              snap = await loadThreadPage({
                target,
                page: res.page,
                base: snap,
                over18: true,
                signal,
              });
              if (isStale(seq)) return;
              setThreadSnapshot(snap);
              extraFetches += 1;
              continue;
            }
            if (res.kind === 'scan_oldest') {
              if (!snap.hasUnloadedOlder || snap.nextOlderPage === null) break;
              setThreadLoadingPage(snap.nextOlderPage);
              snap = await loadThreadPage({
                target,
                page: snap.nextOlderPage,
                base: snap,
                over18: true,
                signal,
              });
              if (isStale(seq)) return;
              setThreadSnapshot(snap);
              extraFetches += 1;
              continue;
            }
            // not_found
            onCloseOtherSheetsRef.current();
            setShowThreadSheet(true);
            onNotifyRef.current('ok', '目前文章位於較舊分頁，已展開討論串清單');
            return;
          }

          onCloseOtherSheetsRef.current();
          setShowThreadSheet(true);
          onNotifyRef.current('ok', '討論串較長，請於清單繼續載入較舊頁面');
        } catch (err) {
          if (isStale(seq) || isAbortError(err)) return;
          const msg = err instanceof Error ? err.message : '載入同標題討論串失敗';
          setThreadError(msg);
          onNotifyRef.current('err', msg);
        } finally {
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
    el.style.transition = PEEK_PILL_COLOR_TRANSITION;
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
      !readerSearchOpen &&
      !showThreadSheet &&
      !hasOtherOverlay,
  );

  useHorizontalSwipe({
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
  });

  // Classic PTT desktop/hardware keyboard shortcuts: `[` (older), `]` (newer), `=` (first/oldest)
  useEffect(() => {
    if (!isVisible || !activeTarget || requiresOver18 || isCurrentArticleHidden) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        (e.key !== '[' && e.key !== ']' && e.key !== '=') ||
        e.isComposing ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.defaultPrevented ||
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
    requiresOver18,
    isCurrentArticleHidden,
    hasExternalModal,
    stepThread,
  ]);

  const position = useMemo(
    () =>
      activeThreadSnapshot && activeArticleId
        ? formatThreadPositionLabel(activeThreadSnapshot, activeArticleId)
        : null,
    [activeThreadSnapshot, activeArticleId],
  );

  const compactChipLabel = useMemo(() => {
    if (activeThreadSnapshot?.hydrated && position) {
      return `同標題 ${position.text.replace(/\s*\/\s*/g, '/')}`;
    }
    return '同標題';
  }, [activeThreadSnapshot?.hydrated, position]);

  const hasMultiThread = Boolean(
    activeThreadSnapshot &&
      (activeThreadSnapshot.items.length >= 2 || activeThreadSnapshot.hasUnloadedOlder),
  );
  const isArticleReply = Boolean(article?.title && extractTitleParts(article.title).isReply);
  const chipVisible = Boolean(
    article &&
      articleThreadTarget &&
      (isArticleReply || sameThreadArticles.length >= 2 || hasMultiThread),
  );
  const previewChipLabel =
    !article && loading && activeThreadSnapshot ? compactChipLabel : null;

  const showCapsule = Boolean(
    threadCapsuleVisible &&
      activeThreadSnapshot &&
      hasMultiThread &&
      !showThreadSheet &&
      !isPushing &&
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
    activeThreadSnapshot?.hydrated && activeArticleId
      ? resolveAdjacentThreadArticle(activeThreadSnapshot, activeArticleId, 'prev')
      : null;
  const nextStep =
    activeThreadSnapshot?.hydrated && activeArticleId
      ? resolveAdjacentThreadArticle(activeThreadSnapshot, activeArticleId, 'next')
      : null;

  return {
    threadTarget: articleThreadTarget,
    activeTarget,
    activeSnapshot: activeThreadSnapshot,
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
      activeThreadSnapshot?.hydrated &&
      (prevStep?.kind === 'boundary' || prevStep?.kind === 'not_found')
    ),
    canStepNext: !(
      activeThreadSnapshot?.hydrated &&
      (nextStep?.kind === 'boundary' || nextStep?.kind === 'not_found')
    ),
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

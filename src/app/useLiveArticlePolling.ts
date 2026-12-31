import { useEffect, type MutableRefObject } from 'react';
import type { ArticleDetail } from '../../shared/types';
import { isPttRateLimitStatus, pttHttpCircuit } from '../../shared/pttHttpCircuit';
import { isAbortError } from '../api/http';
import { pollArticlePushesOnce, type PollArticlePushesResult } from '../api/pttApi';
import { isDemoMode } from '../lib/demoMode';
import { stripOptimisticTailPushes, type SelectedArticleRef } from './appOptimistic';

export interface UseLiveArticlePollingOptions {
  liveModeActive: boolean;
  selectedArticle: SelectedArticleRef | null;
  isSelectedArticleLoaded: boolean;
  showArticleReader: boolean;
  settings: { over18Confirmed: boolean };
  articleBgPollAbortRef: MutableRefObject<AbortController | null>;
  articleDetailRef: MutableRefObject<ArticleDetail | null>;
  applyPolledPushDelta: (
    board: string,
    articleId: string,
    result: PollArticlePushesResult,
    fallbackBaseDetail?: ArticleDetail,
  ) => { needsRefetch: boolean };
  loadArticle: (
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
  ) => Promise<boolean | void>;
}

export function useLiveArticlePolling({
  liveModeActive,
  selectedArticle,
  isSelectedArticleLoaded,
  showArticleReader,
  settings,
  articleBgPollAbortRef,
  articleDetailRef,
  applyPolledPushDelta,
  loadArticle,
}: UseLiveArticlePollingOptions): void {
  // True PTT `bbs.js` real-time long-polling loop when Live mode is active:
  // holds `/v1/longpoll` open (with If-Modified-Since + If-None-Match) so new pushes
  // stream in within ~300-600ms without re-downloading full article HTML.
  useEffect(() => {
    if (
      !liveModeActive ||
      !selectedArticle ||
      !isSelectedArticleLoaded ||
      !showArticleReader ||
      isDemoMode()
    ) {
      return;
    }

    // Cancel any in-flight initial-open background delta poll before starting Live stream
    articleBgPollAbortRef.current?.abort();
    articleBgPollAbortRef.current = null;

    const targetBoard = selectedArticle.board;
    const targetId = selectedArticle.id;
    let cancelled = false;
    let loopGen = 0;
    let activeCtrl: AbortController | null = null;
    let waitTimer: ReturnType<typeof setTimeout> | null = null;
    let waitResolve: (() => void) | null = null;

    const clearWait = () => {
      if (waitTimer !== null) {
        clearTimeout(waitTimer);
        waitTimer = null;
      }
      if (waitResolve !== null) {
        const resolve = waitResolve;
        waitResolve = null;
        resolve();
      }
    };

    const sleep = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        clearWait();
        waitResolve = resolve;
        waitTimer = setTimeout(() => {
          waitTimer = null;
          waitResolve = null;
          resolve();
        }, ms);
      });

    const stopLoop = () => {
      cancelled = true;
      loopGen++;
      clearWait();
      activeCtrl?.abort();
      activeCtrl = null;
    };

    const runLoop = async (myGen: number) => {
      let consecutiveErrors = 0;
      let consecutiveTimeouts = 0;
      let consecutiveIdles = 0;
      let consecutiveRefetches = 0;

      const isStale = () =>
        cancelled ||
        myGen !== loopGen ||
        (typeof document !== 'undefined' && document.hidden);

      const withCircuitBackoff = (baseMs: number) =>
        Math.min(300_000, Math.max(pttHttpCircuit.remainingMs(), baseMs));

      while (!isStale()) {
        if (pttHttpCircuit.isOpen()) {
          await sleep(Math.min(300_000, pttHttpCircuit.remainingMs()));
          continue;
        }
        const ctrl = new AbortController();
        activeCtrl = ctrl;
        try {
          const curDetail = articleDetailRef.current;
          const sincePushCount =
            curDetail &&
            curDetail.board.toLowerCase() === targetBoard.toLowerCase() &&
            curDetail.id === targetId
              ? stripOptimisticTailPushes(curDetail).pushes.length
              : undefined;
          const res = await pollArticlePushesOnce?.({
            board: targetBoard,
            articleId: targetId,
            over18: settings.over18Confirmed,
            longPoll: true,
            timeoutMs: 22_000,
            sincePushCount,
            signal: ctrl.signal,
          });
          if (isStale() || ctrl.signal.aborted) return;

          if (res?.status === 'updated') {
            consecutiveTimeouts = 0;
            consecutiveIdles = 0;
            const { needsRefetch } = applyPolledPushDelta(targetBoard, targetId, res);
            if (needsRefetch) {
              const ok = await loadArticle(targetBoard, targetId, {
                refresh: true,
                silent: true,
                fromRefetch: true,
                signal: ctrl.signal,
              });
              if (isStale() || ctrl.signal.aborted) return;
              if (ok === false) {
                consecutiveErrors++;
                consecutiveRefetches++;
                const backoffMs = withCircuitBackoff(
                  Math.min(15_000, 2_500 * 2 ** Math.min(consecutiveErrors - 1, 3)),
                );
                await sleep(backoffMs);
              } else {
                consecutiveErrors = 0;
                consecutiveRefetches++;
                const delayMs =
                  consecutiveRefetches === 1
                    ? 1_000
                    : Math.min(15_000, 2_000 * 2 ** Math.min(consecutiveRefetches - 2, 3));
                await sleep(delayMs);
              }
            } else {
              consecutiveErrors = 0;
              consecutiveRefetches = 0;
              await sleep(1_000);
            }
          } else if (res?.status === 'refetch') {
            consecutiveTimeouts = 0;
            consecutiveIdles = 0;
            const ok = await loadArticle(targetBoard, targetId, {
              refresh: true,
              silent: true,
              allowShrink: true,
              fromRefetch: true,
              signal: ctrl.signal,
            });
            if (isStale() || ctrl.signal.aborted) return;
            if (ok === false) {
              consecutiveErrors++;
              consecutiveRefetches++;
              const backoffMs = Math.min(15_000, 2_500 * 2 ** Math.min(consecutiveErrors - 1, 3));
              await sleep(backoffMs);
            } else {
              consecutiveErrors = 0;
              consecutiveRefetches++;
              const delayMs =
                consecutiveRefetches === 1
                  ? 1_000
                  : Math.min(15_000, 2_000 * 2 ** Math.min(consecutiveRefetches - 2, 3));
              await sleep(delayMs);
            }
          } else if (res?.status === 'timeout') {
            consecutiveIdles = 0;
            consecutiveRefetches = 0;
            consecutiveTimeouts++;
            if (consecutiveTimeouts >= 2) {
              consecutiveTimeouts = 0;
              const ok = await loadArticle(targetBoard, targetId, {
                refresh: true,
                silent: true,
                signal: ctrl.signal,
              });
              if (isStale() || ctrl.signal.aborted) return;
              if (ok === false) {
                consecutiveErrors++;
                const backoffMs = withCircuitBackoff(
                  Math.min(15_000, 2_500 * 2 ** Math.min(consecutiveErrors - 1, 3)),
                );
                await sleep(backoffMs);
                continue;
              }
            }
            consecutiveErrors = 0;
            await sleep(300);
          } else if (res?.status === 'error') {
            consecutiveErrors++;
            if (isPttRateLimitStatus(res.httpStatus)) {
              pttHttpCircuit.trip(res.httpStatus);
              const rateLimitBackoffMs = Math.min(
                300_000,
                Math.max(
                  60_000,
                  pttHttpCircuit.remainingMs(),
                  60_000 * 2 ** Math.min(consecutiveErrors - 1, 2),
                ),
              );
              await sleep(rateLimitBackoffMs);
            } else {
              const backoffMs = withCircuitBackoff(
                Math.min(15_000, 2_500 * 2 ** Math.min(consecutiveErrors - 1, 3)),
              );
              await sleep(backoffMs);
            }
          } else {
            // 'idle': e.g. 400 cursor reset or missing polling meta
            consecutiveRefetches = 0;
            consecutiveIdles++;
            if (consecutiveIdles >= 3) {
              consecutiveIdles = 0;
              const ok = await loadArticle(targetBoard, targetId, {
                refresh: true,
                silent: true,
                signal: ctrl.signal,
              });
              if (isStale() || ctrl.signal.aborted) return;
              if (ok === false) {
                consecutiveErrors++;
                const backoffMs = withCircuitBackoff(
                  Math.min(60_000, 10_000 * 2 ** Math.min(consecutiveErrors - 1, 3)),
                );
                await sleep(backoffMs);
                continue;
              }
              await sleep(10_000);
            } else {
              await sleep(1_200);
            }
          }
        } catch (err) {
          // Only exit without backoff when our own AbortController or loop lifecycle cancelled it.
          // An unexpected external/proxy AbortError while `!ctrl.signal.aborted` must back off
          // instead of spinning in `startIfVisible().finally()`.
          if (isStale() || ctrl.signal.aborted) return;
          if (isAbortError(err) && (typeof document !== 'undefined' && document.hidden)) return;
          consecutiveErrors++;
          const backoffMs = withCircuitBackoff(
            Math.min(15_000, 2_500 * 2 ** Math.min(consecutiveErrors - 1, 3)),
          );
          await sleep(backoffMs);
        } finally {
          if (activeCtrl === ctrl) {
            activeCtrl = null;
          }
        }
      }
    };

    let running = false;
    const startIfVisible = () => {
      if (cancelled || running) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      running = true;
      const myGen = ++loopGen;
      void runLoop(myGen).finally(() => {
        running = false;
        if (!cancelled && (typeof document === 'undefined' || !document.hidden)) {
          startIfVisible();
        }
      });
    };

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        loopGen++;
        clearWait();
        activeCtrl?.abort();
        activeCtrl = null;
      } else {
        startIfVisible();
      }
    };

    startIfVisible();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      stopLoop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [
    liveModeActive,
    selectedArticle,
    isSelectedArticleLoaded,
    showArticleReader,
    settings.over18Confirmed,
    applyPolledPushDelta,
    loadArticle,
  ]);
}

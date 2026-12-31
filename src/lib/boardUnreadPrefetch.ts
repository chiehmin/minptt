import { isValidBoardName } from '../../shared/aid';
import {
  extractHttpStatus,
  isPttRateLimitError,
  pttHttpCircuit,
} from '../../shared/pttHttpCircuit';
import { isAbortError } from '../api/http';
import { fetchBoardPage } from '../api/pttApi';
import { isNativeApp } from '../native/pttNative';
import { shouldUseDemoSnapshot } from './demoMode';
import {
  getBoardLatestMeta,
  isBoardOver18Skipped,
  markBoardOver18Skipped,
} from './boardPageCache';

export const BOARD_PREFETCH_CONCURRENCY = 2;
export const BOARD_PREFETCH_START_DELAY_MS = 600;
export const BOARD_PREFETCH_INITIAL_VISIBLE_FALLBACK = 12;
export const BOARD_PREFETCH_STEP_DELAY_MS = 200;
export const BOARD_PREFETCH_CHECK_TTL_MS = 120_000;
export const BOARD_PREFETCH_FORCE_MIN_INTERVAL_MS = 15_000;
export const BOARD_PREFETCH_MAX_BOARDS_PER_PASS = 24;
export const BOARD_PREFETCH_CIRCUIT_BREAKER_MS = 5 * 60_000;
export const BOARD_PREFETCH_MAX_CONSECUTIVE_ERRORS = 3;

let circuitOpenUntil = 0;
let consecutiveErrors = 0;

interface NavigatorWithConnection {
  onLine?: boolean;
  connection?: {
    saveData?: boolean;
  };
}

export function isRateLimitOrOverloadError(err: unknown): boolean {
  return isPttRateLimitError(err);
}

export function isBoardPrefetchCircuitOpen(now = Date.now()): boolean {
  return now < circuitOpenUntil || pttHttpCircuit.isOpen(now);
}

export function shouldSkipBackgroundBoardPrefetch(now = Date.now()): boolean {
  if (shouldUseDemoSnapshot(isNativeApp())) return true;
  if (isBoardPrefetchCircuitOpen(now)) return true;
  if (typeof navigator !== 'undefined') {
    const nav = navigator as NavigatorWithConnection;
    if (nav.onLine === false) return true;
    if (nav.connection?.saveData === true) return true;
  }
  return false;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    const onAbort = () => {
      clearTimeout(timer);
      finish();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface PrefetchBoardsUnreadOptions {
  boards: readonly string[];
  over18: boolean;
  force?: boolean;
  maxBoards?: number;
  concurrency?: number;
  stepDelayMs?: number;
  checkTtlMs?: number;
  forceMinIntervalMs?: number;
  signal?: AbortSignal;
  now?: () => number;
  fetcher?: typeof fetchBoardPage;
}

export interface PrefetchBoardsUnreadResult {
  checked: number;
  skipped: number;
  aborted: boolean;
  circuitTripped: boolean;
}

/**
 * Politely checks favorite boards' first pages in the background to populate:
 * 1) unread new-article indicators on the board list, and
 * 2) the unified SWR board page cache so tapping a board opens instantaneously.
 *
 * Strictly stateless HTTPS (`www.ptt.cc/bbs/<Board>/index.html`), low concurrency (2),
 * paced between requests, bounded per pass, immediately abortable on navigation/hide,
 * and protected by a 429/503 + consecutive-error circuit breaker.
 */
export async function prefetchBoardsUnread(
  options: PrefetchBoardsUnreadOptions,
): Promise<PrefetchBoardsUnreadResult> {
  const {
    boards,
    over18,
    force = false,
    maxBoards = BOARD_PREFETCH_MAX_BOARDS_PER_PASS,
    concurrency = BOARD_PREFETCH_CONCURRENCY,
    stepDelayMs = BOARD_PREFETCH_STEP_DELAY_MS,
    checkTtlMs = BOARD_PREFETCH_CHECK_TTL_MS,
    forceMinIntervalMs = BOARD_PREFETCH_FORCE_MIN_INTERVAL_MS,
    signal,
    now = () => Date.now(),
    fetcher = fetchBoardPage,
  } = options;

  if (signal?.aborted) {
    return { checked: 0, skipped: boards.length, aborted: true, circuitTripped: false };
  }

  const startTs = now();
  if (shouldSkipBackgroundBoardPrefetch(startTs)) {
    return {
      checked: 0,
      skipped: boards.length,
      aborted: false,
      circuitTripped: isBoardPrefetchCircuitOpen(startTs),
    };
  }
  if (circuitOpenUntil > 0 && startTs >= circuitOpenUntil) {
    circuitOpenUntil = 0;
    consecutiveErrors = 0;
  }

  const minFreshInterval = force ? forceMinIntervalMs : checkTtlMs;
  const seen = new Set<string>();
  const queue: string[] = [];
  let skipped = 0;

  for (const raw of boards) {
    const clean = raw.trim();
    if (!clean || !isValidBoardName(clean)) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);

    if (!over18 && isBoardOver18Skipped(lower)) {
      skipped++;
      continue;
    }

    const meta = getBoardLatestMeta(lower);
    if (meta && meta.checkedAt > 0 && meta.over18 === over18) {
      if (startTs - meta.checkedAt < minFreshInterval) {
        skipped++;
        continue;
      }
    }

    queue.push(clean);
    if (queue.length >= maxBoards) break;
  }

  if (queue.length === 0) {
    return { checked: 0, skipped, aborted: false, circuitTripped: false };
  }

  let cursor = 0;
  let checked = 0;
  let circuitTripped = false;
  const passController = new AbortController();
  const onExternalAbort = () => passController.abort();
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  const worker = async () => {
    while (!passController.signal.aborted && cursor < queue.length) {
      if (isBoardPrefetchCircuitOpen(now())) {
        circuitTripped = true;
        passController.abort();
        break;
      }
      const board = queue[cursor++];
      try {
        const res = await fetcher({
          board,
          over18,
          refresh: force,
          signal: passController.signal,
        });
        consecutiveErrors = 0;
        if (res.requiresOver18 && !over18) {
          markBoardOver18Skipped(board);
        }
        checked++;
      } catch (err) {
        if (passController.signal.aborted || isAbortError(err)) {
          break;
        }
        const status = extractHttpStatus(err);
        if (status === 404) {
          // A deleted/missing board should not penalize remaining favorites or trip the breaker.
          continue;
        }
        consecutiveErrors += 1;
        const rateLimited = isRateLimitOrOverloadError(err);
        if (rateLimited || consecutiveErrors >= BOARD_PREFETCH_MAX_CONSECUTIVE_ERRORS) {
          const ts = now();
          circuitOpenUntil = ts + BOARD_PREFETCH_CIRCUIT_BREAKER_MS;
          if (rateLimited) {
            pttHttpCircuit.trip(status, undefined, ts);
          }
          circuitTripped = true;
          passController.abort();
          break;
        }
      }

      if (!passController.signal.aborted && cursor < queue.length && stepDelayMs > 0) {
        await sleepAbortable(stepDelayMs, passController.signal);
      }
    }
  };

  try {
    const workerCount = Math.max(1, Math.min(concurrency, queue.length));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
  } finally {
    signal?.removeEventListener('abort', onExternalAbort);
  }

  return {
    checked,
    skipped,
    aborted: Boolean(signal?.aborted),
    circuitTripped,
  };
}

export function resetBoardUnreadPrefetchStateForTests(): void {
  circuitOpenUntil = 0;
  consecutiveErrors = 0;
  pttHttpCircuit.reset();
}

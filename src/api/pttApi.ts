import type {
  ArticleDetail,
  BoardClassResponse,
  BoardInfo,
  BoardPageResponse,
  PushItem,
} from '../../shared/types';
import { isValidArticleId, isValidBoardName } from '../../shared/aid';
import { isOver18Html, isValidClassId, PTT_ROOT_CLASS_ID } from '../../shared/pttParserCore';
import { isHardOver18Html } from '../../shared/pttHtmlParser';
import { withTransientHttpRetry } from '../../shared/httpRetry';
import { LruTtlCache } from '../../shared/ttlCache';
import {
  isPttRateLimitStatus,
  pttHttpCircuit,
} from '../../shared/pttHttpCircuit';
import {
  appendCacheBuster,
  appendPushesToArticleDetail,
  ARTICLE_PREVIEW_MAX_BYTES,
  buildLongPollHeaders,
  extractArticlePollingMeta,
  extractPollOffsetSig,
  isArticleLikelyStale,
  isNestCommentArticle,
  isSafePttRelativePath,
  splicePollingContentHtml,
  type LongPollPayload,
} from '../../shared/polling';
import {
  createPttPollingClient,
  type PollArticlePushesResult,
} from '../../shared/pttPollingClient';
import { cancelNativeHttpRequest, isNativeApp, PttNative } from '../native/pttNative';
import { CAN_RUN_EXTENSION_BUILD, isExtensionApp } from '../native/extensionEnv';
import { CAN_USE_DEMO_SNAPSHOT, shouldUseDemoSnapshot } from '../lib/demoMode';
import {
  getDemoArticleDetail,
  getDemoArticlePreviewDetail,
  getDemoBoardClass,
  getDemoBoardPage,
  getDemoHotBoards,
} from '../lib/demoSnapshot';
import {
  parseArticleDom,
  parseBoardClassDom,
  parseBoardPageDom,
  parseHotBoardsDom,
  parsePushDeltaDom,
} from '../lib/pttHtmlParser';
import { createAbortError, fetchJson, isAbortError, raceWithSignal, throwIfAborted } from './http';
import { readSwrCache, writeSwrCache } from '../lib/safeStorage';
import { invalidateHotFeedArticle } from './hotFeedCache';
import {
  clearBoardPageCacheForTests,
  getCachedBoardPage,
  invalidateBoardPageCache,
  markBoardOver18Skipped,
  recordBoardPageSnapshot,
} from '../lib/boardPageCache';

export { extractArticlePollingMeta, splicePollingContentHtml };
export type { PollArticlePushesResult };

const PTT_BASE = 'https://www.ptt.cc';
const NATIVE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MinPtt';
const SWR_HOT_BOARDS_KEY = 'minptt_swr_hotboards_v1';
const SWR_MAX_AGE_MS = 24 * 60 * 60_000;
let nextNativeHttpRequestId = 0;

function swrRead<T>(key: string): T | null {
  return readSwrCache<T>(key, SWR_MAX_AGE_MS);
}

function swrWrite<T>(key: string, data: T): void {
  writeSwrCache(key, data);
}

function isDirectTransport(): boolean {
  return isNativeApp() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp());
}

export function getStaleHotBoards(): BoardInfo[] {
  if (CAN_USE_DEMO_SNAPSHOT && shouldUseDemoSnapshot(isNativeApp())) return [];
  const stale = swrRead<BoardInfo[]>(SWR_HOT_BOARDS_KEY);
  return Array.isArray(stale) ? stale : [];
}

const nativeCache = new LruTtlCache<string, unknown>({ maxEntries: 120 });
const MAX_NATIVE_POLLING_SESSIONS = 120;

function isLikelyTimeoutError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /timeout|timed out|逾時|aborted/i.test(msg);
}

const nativePolling = createPttPollingClient({
  maxSessions: MAX_NATIVE_POLLING_SESSIONS,
  fetch: (path, over18, opts) =>
    nativeFetchHtml(path, over18, {
      noCache: false,
      cacheBust: false,
      headers: opts.headers,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    }),
  classifyPollError: (err) =>
    isAbortError(err) ? 'idle' : isLikelyTimeoutError(err) ? 'timeout' : 'error',
  rethrowHydrateError: isAbortError,
  parsePushDelta: parsePushDeltaDom,
  onDetailUpdated: (board, cleanId, over18, detail) => {
    cacheSet(getNativeArticleCacheKey(board, cleanId, over18), detail, 15_000);
  },
  onInvalidateArticleCache: (board, cleanId) => {
    nativeCache.delete(getNativeArticleCacheKey(board, cleanId, true));
    nativeCache.delete(getNativeArticleCacheKey(board, cleanId, false));
  },
});

function getNativeBoardCacheKey(board: string, suffix: string, over18: boolean): string {
  return `native:board:/bbs/${encodeURIComponent(board.trim().toLowerCase())}/${suffix}:over18=${over18 ? 1 : 0}`;
}

function getNativeArticleCacheKey(board: string, cleanId: string, over18: boolean): string {
  return `native:article:/bbs/${encodeURIComponent(board.trim().toLowerCase())}/${encodeURIComponent(cleanId.trim().toLowerCase())}.html:over18=${over18 ? 1 : 0}`;
}

function evictNativeArticleEntry(board: string, cleanId: string, evictHotFeed: boolean): void {
  const trimmedBoard = board.trim();
  const normalizedId = cleanId.replace(/\.html$/i, '').trim();
  if (!trimmedBoard || !normalizedId) return;

  const key1 = getNativeArticleCacheKey(trimmedBoard, normalizedId, true);
  const key0 = getNativeArticleCacheKey(trimmedBoard, normalizedId, false);
  nativeCache.delete(key1);
  nativeCache.delete(key0);

  const encodedBoardLower = encodeURIComponent(trimmedBoard.toLowerCase());
  const encodedIdLower = encodeURIComponent(normalizedId.toLowerCase());
  const articlePrefix = `native:article:/bbs/${encodedBoardLower}/${encodedIdLower}.html`;
  nativeCache.deleteWhere((key) => {
    const keyLower = key.toLowerCase();
    return keyLower === articlePrefix || keyLower.startsWith(`${articlePrefix}:`);
  });

  nativePolling.evictArticle(trimmedBoard, normalizedId);

  if (evictHotFeed) {
    invalidateHotFeedArticle(trimmedBoard, normalizedId);
  }
}

export function hasNativePollingSession(
  board: string,
  articleId: string,
  over18?: boolean,
): boolean {
  if (!isDirectTransport()) return false;
  const cleanId = articleId.replace(/\.html$/i, '').trim();
  if (!isValidBoardName(board) || !isValidArticleId(cleanId)) return false;
  if (over18 !== undefined) {
    return Boolean(nativePolling.getSession(nativePolling.getSessionKey(board, cleanId, over18)));
  }
  return Boolean(
    nativePolling.getSession(nativePolling.getSessionKey(board, cleanId, true)) ||
      nativePolling.getSession(nativePolling.getSessionKey(board, cleanId, false)),
  );
}

/**
 * Returns the static HTML `#article-polling` offset & signature from an active native polling
 * session when `pollUrl` still references `htmlOffset` (not a refollowed delta offset).
 */
export function getNativePollingHtmlStamp(
  board: string,
  articleId: string,
  over18?: boolean,
): { offset: number; offsetSig: string } | null {
  if (!isDirectTransport()) return null;
  const cleanId = articleId.replace(/\.html$/i, '').trim();
  if (!isValidBoardName(board) || !isValidArticleId(cleanId)) return null;
  const session =
    over18 !== undefined
      ? nativePolling.getSession(nativePolling.getSessionKey(board, cleanId, over18))
      : (() => {
          const s1 = nativePolling.getSession(nativePolling.getSessionKey(board, cleanId, true));
          const s0 = nativePolling.getSession(nativePolling.getSessionKey(board, cleanId, false));
          if (s1 && s0) return s1.updatedAt >= s0.updatedAt ? s1 : s0;
          return s1 || s0;
        })();
  if (!session || session.htmlOffset < 0 || session.pendingRefetch || !session.hydratedDetail) {
    return null;
  }
  const urlOffsetMatch = /(?:[?&])offset=(\d+)/i.exec(session.pollUrl);
  if (!urlOffsetMatch || Number(urlOffsetMatch[1]) !== session.htmlOffset) return null;
  const offsetSig = extractPollOffsetSig(session.pollUrl);
  if (!offsetSig) return null;
  return { offset: session.htmlOffset, offsetSig };
}

interface InFlightBoardPageEntry {
  promise: Promise<BoardPageResponse>;
  controller: AbortController;
  waiters: number;
}

const inFlightBoardPages = new Map<string, InFlightBoardPageEntry>();

function runCoalescedBoardPage(
  flightKey: string,
  factory: (signal: AbortSignal) => Promise<BoardPageResponse>,
  signal?: AbortSignal,
): Promise<BoardPageResponse> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  let entry = inFlightBoardPages.get(flightKey);
  if (!entry) {
    const controller = new AbortController();
    const created: InFlightBoardPageEntry = {
      controller,
      waiters: 0,
      promise: Promise.resolve(null as unknown as BoardPageResponse),
    };
    inFlightBoardPages.set(flightKey, created);
    created.promise = factory(controller.signal).finally(() => {
      if (inFlightBoardPages.get(flightKey) === created) {
        inFlightBoardPages.delete(flightKey);
      }
    });
    // Prevent unhandled rejection if every waiter aborts before the underlying promise rejects
    created.promise.catch(() => {});
    entry = created;
  }

  const activeEntry = entry;
  activeEntry.waiters += 1;

  return new Promise<BoardPageResponse>((resolve, reject) => {
    let settled = false;
    const detach = (fromAbort: boolean): boolean => {
      if (settled) return false;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
      if (fromAbort && activeEntry.waiters === 0 && !activeEntry.controller.signal.aborted) {
        if (inFlightBoardPages.get(flightKey) === activeEntry) {
          inFlightBoardPages.delete(flightKey);
        }
        activeEntry.controller.abort();
      }
      return true;
    };
    const onAbort = () => {
      if (detach(true)) reject(createAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    activeEntry.promise.then(
      (value) => {
        if (detach(false)) resolve(value);
      },
      (err) => {
        if (detach(false)) reject(err);
      },
    );
  });
}

export function clearPttApiCacheForTests(): void {
  nativeCache.clear();
  nativePolling.clearAll();
  pttHttpCircuit.reset();
  for (const entry of inFlightBoardPages.values()) {
    entry.controller.abort();
  }
  inFlightBoardPages.clear();
  inflightHotBoards = null;
  inflightBoardClass.clear();
  clearBoardPageCacheForTests();
}

/**
 * Evicts cached native board pages (index and search) matching `board` and, when
 * `articleId` is provided, the cached article entry and active polling session.
 * Pass `{ evictHotFeed: true }` when an article is deleted or returns 404 so it is
 * also dropped from the `hotFeed` memory & 24h `localStorage` SWR caches.
 * Matching is case-insensitive on both `board` and `articleId`.
 */
export function invalidateArticleCache(
  board: string,
  articleId?: string,
  opts?: { evictHotFeed?: boolean },
): void {
  const trimmedBoard = board.trim();
  if (!trimmedBoard) return;

  const encodedBoardLower = encodeURIComponent(trimmedBoard.toLowerCase());
  const boardIndexPrefix = `native:board:/bbs/${encodedBoardLower}/index`;
  const boardSearchPrefix = `native:board:/bbs/${encodedBoardLower}/search`;

  nativeCache.deleteWhere((key) => {
    const keyLower = key.toLowerCase();
    return keyLower.startsWith(boardIndexPrefix) || keyLower.startsWith(boardSearchPrefix);
  });
  invalidateBoardPageCache(trimmedBoard);

  const cleanId = articleId?.replace(/\.html$/i, '').trim() || '';
  if (cleanId) {
    evictNativeArticleEntry(trimmedBoard, cleanId, Boolean(opts?.evictHotFeed));
  }
}

/**
 * Evicts cached native board index and search pages matching `board` (case-insensitive)
 * without evicting individual cached articles.
 */
export function invalidateBoardCache(board: string): void {
  invalidateArticleCache(board);
}

function cacheGet<T>(key: string): T | null {
  const value = nativeCache.get(key);
  return value === undefined ? null : (value as T);
}

function cacheSet<T>(key: string, value: T, ttlMs: number): void {
  nativeCache.set(key, value, ttlMs);
}

function countArticleInlineReplies(detail: ArticleDetail): number {
  let total = 0;
  for (const p of detail.pushes) {
    if (p.inlineReplies?.length) {
      total += p.inlineReplies.length;
    }
  }
  return total;
}

function isArticleDetailAtLeastAsFresh(
  candidate: ArticleDetail,
  cached: ArticleDetail | null | undefined,
): boolean {
  if (!cached) return true;
  if (candidate.pushes.length > cached.pushes.length) return true;
  if (candidate.pushes.length < cached.pushes.length) return false;
  return countArticleInlineReplies(candidate) >= countArticleInlineReplies(cached);
}

function stripOptimisticFromDetail(detail: ArticleDetail): ArticleDetail {
  if (!detail.pushes.some((p) => p.isOptimistic)) return detail;
  let remPush = 0;
  let remBoo = 0;
  let remArrow = 0;
  const pushes: PushItem[] = [];
  for (const p of detail.pushes) {
    if (p.isOptimistic) {
      if (p.tag === '推') remPush++;
      else if (p.tag === '噓') remBoo++;
      else remArrow++;
    } else {
      pushes.push(p);
    }
  }
  const removed = detail.pushes.length - pushes.length;
  return {
    ...detail,
    pushes,
    stats: {
      total: Math.max(0, detail.stats.total - removed),
      push: Math.max(0, detail.stats.push - remPush),
      boo: Math.max(0, detail.stats.boo - remBoo),
      arrow: Math.max(0, detail.stats.arrow - remArrow),
      score: detail.stats.score - remPush + remBoo,
    },
  };
}

/**
 * Syncs locally merged pushes/inline replies (e.g. from BBS tail sync) into
 * the 15s native article cache and active polling session snapshot so reopening
 * within 15s or refreshing stale HTML does not regress newly synced pushes.
 * When `fromBbsTail` is `true` (default) and `detail` advances past the session's
 * current `hydratedDetail` push count on a non-Nest article, sets `hasAheadBbsTail`
 * so subsequent `/poll` deltas deduplicate overlaps until HTTP catches up.
 */
export function syncCachedArticleDetail(
  detail: ArticleDetail,
  over18: boolean,
  opts: { fromBbsTail?: boolean } = {},
): void {
  const { fromBbsTail = true } = opts;
  const cleanDetail = stripOptimisticFromDetail(detail);
  const cleanId = cleanDetail.id.replace(/\.html$/i, '').trim();
  if (!isValidBoardName(cleanDetail.board) || !isValidArticleId(cleanId)) return;

  const key = getNativeArticleCacheKey(cleanDetail.board, cleanId, over18);
  const existingCached = cacheGet<ArticleDetail>(key);
  if (isArticleDetailAtLeastAsFresh(cleanDetail, existingCached)) {
    cacheSet(key, cleanDetail, 15_000);
  }

  const sessionKey = nativePolling.getSessionKey(cleanDetail.board, cleanId, over18);
  const session = nativePolling.getSession(sessionKey);
  if (session && isArticleDetailAtLeastAsFresh(cleanDetail, session.hydratedDetail)) {
    const prevCount = session.hydratedDetail?.pushes.length ?? 0;
    const isAheadByPushes = cleanDetail.pushes.length > prevCount;
    session.hydratedDetail = cleanDetail;
    if (fromBbsTail && isAheadByPushes && !isNestCommentArticle(cleanDetail)) {
      session.hasAheadBbsTail = true;
    } else if (!fromBbsTail && !session.hasAheadBbsTail) {
      session.httpPushCount = Math.max(session.httpPushCount, cleanDetail.pushes.length);
    }
    nativePolling.touchSession(sessionKey, session);
  }
}

async function nativeFetchHtml(
  path: string,
  over18: boolean,
  opts: {
    maxBytes?: number;
    noCache?: boolean;
    cacheBust?: boolean;
    headers?: Record<string, string>;
    timeoutMs?: number;
    signal?: AbortSignal;
    retryOnTransient5xx?: boolean;
  } = {},
): Promise<{ status: number; body: string; lastModified: string | null; etag: string | null }> {
  const {
    maxBytes,
    noCache = false,
    cacheBust = noCache,
    headers: extraHeaders,
    timeoutMs = 12_000,
    signal,
    retryOnTransient5xx = false,
  } = opts;
  const runOnce = async () => {
    throwIfAborted(signal);
    const headers: Record<string, string> = {
      'User-Agent': NATIVE_UA,
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
      ...extraHeaders,
    };
    if (over18) {
      headers.Cookie = 'over18=1';
    }
    if (noCache) {
      headers['Cache-Control'] = 'no-cache';
      headers.Pragma = 'no-cache';
    }
    const targetPath = cacheBust ? appendCacheBuster(path) : path;
    const requestId = `http-${++nextNativeHttpRequestId}`;
    let onAbort: (() => void) | null = null;
    if (signal) {
      onAbort = () => {
        cancelNativeHttpRequest(requestId);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    let res: Awaited<ReturnType<typeof PttNative.httpGet>>;
    try {
      res = await raceWithSignal(
        PttNative.httpGet({
          url: `${PTT_BASE}${targetPath}`,
          headers,
          timeoutMs,
          requestId,
          ...(maxBytes ? { maxBytes } : {}),
        }),
        signal,
      );
    } finally {
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    }
    throwIfAborted(signal);
    return {
      status: res.status,
      body: res.body,
      lastModified: res.lastModified ?? null,
      etag: res.etag ?? null,
    };
  };
  return retryOnTransient5xx ? withTransientHttpRetry(runOnce, { signal }) : runOnce();
}

let inflightHotBoards: Promise<BoardInfo[]> | null = null;

export async function fetchHotBoards(refresh = false, signal?: AbortSignal): Promise<BoardInfo[]> {
  throwIfAborted(signal);
  if (CAN_USE_DEMO_SNAPSHOT && shouldUseDemoSnapshot(isNativeApp())) {
    return getDemoHotBoards();
  }

  if (isDirectTransport()) {
    const key = 'native:hotboards';
    if (!refresh) {
      const cached = cacheGet<BoardInfo[]>(key);
      if (cached) return cached;
      if (inflightHotBoards) return raceWithSignal(inflightHotBoards, signal);
    }
    const req = (async () => {
      const { status, body } = await nativeFetchHtml('/bbs/hotboards.html', true, {
        noCache: refresh,
        signal: refresh ? signal : undefined,
        retryOnTransient5xx: true,
      });
      if (status >= 400) {
        if (isPttRateLimitStatus(status)) pttHttpCircuit.trip(status);
        const err = new Error(`PTT 回傳錯誤狀態碼 (${status})`) as Error & { status?: number };
        err.status = status;
        throw err;
      }
      const boards = parseHotBoardsDom(body);
      if (boards.length > 0) {
        cacheSet(key, boards, 30_000);
        swrWrite(SWR_HOT_BOARDS_KEY, boards);
      }
      return boards;
    })();
    if (!refresh) {
      const tracked = req.finally(() => {
        if (inflightHotBoards === tracked) inflightHotBoards = null;
      });
      inflightHotBoards = tracked;
      return raceWithSignal(tracked, signal);
    }
    return raceWithSignal(req, signal);
  }

  const qs = refresh ? `?refresh=1&_t=${Date.now()}` : '';
  const data = await fetchJson<{ boards: BoardInfo[] }>(`/api/boards/hot${qs}`, refresh, signal);
  if (data.boards.length > 0) swrWrite(SWR_HOT_BOARDS_KEY, data.boards);
  return data.boards;
}

const BOARD_CLASS_CACHE_TTL_MS = 20 * 60_000;
const inflightBoardClass = new Map<string, Promise<BoardClassResponse>>();

export async function fetchBoardClass(
  classId: number = PTT_ROOT_CLASS_ID,
  refresh = false,
  signal?: AbortSignal,
): Promise<BoardClassResponse> {
  throwIfAborted(signal);
  if (!isValidClassId(classId)) {
    throw new Error('無效的分類代碼');
  }
  if (CAN_USE_DEMO_SNAPSHOT && shouldUseDemoSnapshot(isNativeApp())) {
    return getDemoBoardClass(classId);
  }

  const nativeMode = isDirectTransport();
  const cacheKey = `${nativeMode ? 'native' : 'web'}:cls:${classId}`;
  if (!refresh) {
    const cached = cacheGet<BoardClassResponse>(cacheKey);
    if (cached) return cached;
    const inflight = inflightBoardClass.get(cacheKey);
    if (inflight) return raceWithSignal(inflight, signal);
  }

  const req = nativeMode
    ? (async () => {
        const { status, body } = await nativeFetchHtml(`/cls/${classId}`, true, {
          noCache: refresh,
          signal: refresh ? signal : undefined,
          retryOnTransient5xx: true,
        });
        if (status === 404) {
          nativeCache.delete(cacheKey);
          const err = new Error(`找不到分類目錄 (#${classId})`) as Error & { status?: number };
          err.status = 404;
          throw err;
        }
        if (status >= 400) {
          const err = new Error(`PTT 回傳錯誤狀態碼 (${status})`) as Error & { status?: number };
          err.status = status;
          throw err;
        }
        const parsed = parseBoardClassDom(body, classId);
        cacheSet(cacheKey, parsed, parsed.entries.length > 0 ? BOARD_CLASS_CACHE_TTL_MS : 60_000);
        return parsed;
      })()
    : (async () => {
        const qs = refresh ? `?refresh=1&_t=${Date.now()}` : '';
        try {
          const parsed = await fetchJson<BoardClassResponse>(
            `/api/boards/cls/${classId}${qs}`,
            refresh,
            refresh ? signal : undefined,
          );
          cacheSet(cacheKey, parsed, parsed.entries.length > 0 ? BOARD_CLASS_CACHE_TTL_MS : 60_000);
          return parsed;
        } catch (err) {
          if ((err as { status?: unknown })?.status === 404) {
            nativeCache.delete(cacheKey);
          }
          throw err;
        }
      })();

  if (!refresh) {
    const tracked = req.finally(() => {
      if (inflightBoardClass.get(cacheKey) === tracked) {
        inflightBoardClass.delete(cacheKey);
      }
    });
    inflightBoardClass.set(cacheKey, tracked);
    return raceWithSignal(tracked, signal);
  }
  return raceWithSignal(req, signal);
}

export async function fetchBoardPage(params: {
  board: string;
  page?: number | null;
  query?: string | null;
  over18?: boolean;
  refresh?: boolean;
  signal?: AbortSignal;
}): Promise<BoardPageResponse> {
  const { board, page = null, query = null, over18 = true, refresh = false, signal } = params;
  throwIfAborted(signal);

  if (CAN_USE_DEMO_SNAPSHOT && shouldUseDemoSnapshot(isNativeApp())) {
    if (!isValidBoardName(board)) throw new Error('無效的看板名稱');
    return getDemoBoardPage({ board, page, query });
  }

  const trimmedQuery = query?.trim() || null;
  const isFirstIndexPage = !trimmedQuery && !(page && page > 0);
  const nativeMode = isDirectTransport();

  if (isFirstIndexPage && !refresh) {
    const cachedPage = getCachedBoardPage(board, over18);
    if (cachedPage?.isFresh) {
      return cachedPage.response;
    }
  }

  if (nativeMode) {
    if (!isValidBoardName(board)) throw new Error('無效的看板名稱');
    let suffix: string;
    if (trimmedQuery) {
      const qs = new URLSearchParams({ q: trimmedQuery });
      if (page && page > 0) qs.set('page', String(page));
      suffix = `search?${qs.toString()}`;
    } else if (page && page > 0) {
      suffix = `index${page}.html`;
    } else {
      suffix = 'index.html';
    }

    const path = `/bbs/${encodeURIComponent(board)}/${suffix}`;
    const key = getNativeBoardCacheKey(board, suffix, over18);
    if (!refresh && !isFirstIndexPage) {
      const cached = cacheGet<BoardPageResponse>(key);
      if (cached) return cached;
    }

    const executeNative = async (reqSignal?: AbortSignal): Promise<BoardPageResponse> => {
      const reqTripSeq = pttHttpCircuit.getTripSeq();
      const { status, body } = await nativeFetchHtml(path, over18, {
        noCache: refresh,
        signal: reqSignal,
        retryOnTransient5xx: true,
      });
      if (status === 404) {
        nativeCache.delete(key);
        if (isFirstIndexPage) invalidateBoardPageCache(board);
        const err = new Error(`找不到看板「${board}」或該頁不存在`) as Error & { status?: number };
        err.status = 404;
        throw err;
      }
      if (status >= 400) {
        if (isPttRateLimitStatus(status)) pttHttpCircuit.trip(status);
        const err = new Error(`PTT 回傳錯誤狀態碼 (${status})`) as Error & { status?: number };
        err.status = status;
        throw err;
      }
      const data = parseBoardPageDom(body, board, trimmedQuery, page, over18);
      if (data.requiresOver18) {
        if (pttHttpCircuit.isOpen() && reqTripSeq === pttHttpCircuit.getTripSeq()) {
          pttHttpCircuit.reset();
        }
        if (isFirstIndexPage && !over18) {
          markBoardOver18Skipped(board);
        }
      } else if (body.includes('r-list-container')) {
        if (pttHttpCircuit.isOpen() && reqTripSeq === pttHttpCircuit.getTripSeq()) {
          pttHttpCircuit.reset();
        }
        const isRecommendFirstPage = Boolean(
          trimmedQuery && /^recommend:\d+$/i.test(trimmedQuery) && !(page && page > 0),
        );
        cacheSet(key, data, isRecommendFirstPage ? 30_000 : 10_000);
        if (isFirstIndexPage) {
          recordBoardPageSnapshot(board, over18, data);
        }
      }
      return data;
    };

    if (isFirstIndexPage && !refresh) {
      const flightKey = `native:${board.trim().toLowerCase()}:over18=${over18 ? 1 : 0}`;
      return runCoalescedBoardPage(flightKey, executeNative, signal);
    }
    return executeNative(signal);
  }

  const executeWeb = async (reqSignal?: AbortSignal): Promise<BoardPageResponse> => {
    const qs = new URLSearchParams();
    if (page && page > 0) qs.set('page', String(page));
    if (trimmedQuery) qs.set('q', trimmedQuery);
    qs.set('over18', over18 ? '1' : '0');
    if (refresh) {
      qs.set('refresh', '1');
      qs.set('_t', String(Date.now()));
    }

    let data: BoardPageResponse;
    try {
      data = await fetchJson<BoardPageResponse>(
        `/api/boards/${encodeURIComponent(board)}/articles?${qs.toString()}`,
        refresh,
        reqSignal,
      );
    } catch (err) {
      if (
        isFirstIndexPage &&
        err &&
        typeof err === 'object' &&
        (err as { status?: number }).status === 404
      ) {
        invalidateBoardPageCache(board);
      }
      throw err;
    }
    if (isFirstIndexPage) {
      if (data.requiresOver18 && !over18) {
        markBoardOver18Skipped(board);
      } else if (!data.requiresOver18) {
        recordBoardPageSnapshot(board, over18, data);
      }
    }
    return data;
  };

  if (isFirstIndexPage && !refresh) {
    const flightKey = `web:${board.trim().toLowerCase()}:over18=${over18 ? 1 : 0}`;
    return runCoalescedBoardPage(flightKey, executeWeb, signal);
  }
  return executeWeb(signal);
}

export async function fetchArticleDetail(params: {
  board: string;
  articleId: string;
  over18?: boolean;
  refresh?: boolean;
  expectedPushScore?: number;
  timeoutMs?: number;
  retryOnTransient5xx?: boolean;
  signal?: AbortSignal;
}): Promise<ArticleDetail> {
  const {
    board,
    articleId,
    over18 = true,
    refresh = false,
    expectedPushScore,
    timeoutMs,
    retryOnTransient5xx = true,
    signal,
  } = params;
  throwIfAborted(signal);

  if (CAN_USE_DEMO_SNAPSHOT && shouldUseDemoSnapshot(isNativeApp())) {
    if (!isValidBoardName(board)) throw new Error('無效的看板名稱');
    const cleanId = articleId.replace(/\.html$/i, '').trim();
    if (!isValidArticleId(cleanId)) throw new Error('無效的文章編號');
    return getDemoArticleDetail({ board, articleId: cleanId });
  }

  if (isDirectTransport()) {
    if (!isValidBoardName(board)) throw new Error('無效的看板名稱');
    const cleanId = articleId.replace(/\.html$/i, '').trim();
    if (!isValidArticleId(cleanId)) throw new Error('無效的文章編號');

    const path = `/bbs/${encodeURIComponent(board)}/${encodeURIComponent(cleanId)}.html`;
    const key = getNativeArticleCacheKey(board, cleanId, over18);
    const sessionKey = nativePolling.getSessionKey(board, cleanId, over18);
    if (!refresh) {
      const cached = cacheGet<ArticleDetail>(key);
      if (cached && !isArticleLikelyStale(cached, expectedPushScore)) {
        return cached;
      }
    }
    const startGen = nativePolling.getSessionGen(sessionKey);
    const { status, body } = await nativeFetchHtml(path, over18, {
      noCache: refresh,
      signal,
      retryOnTransient5xx,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });
    if (status === 404) {
      invalidateArticleCache(board, cleanId, { evictHotFeed: true });
      const err = new Error('文章不存在或已被刪除') as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    if (status >= 400) {
      if (isPttRateLimitStatus(status)) pttHttpCircuit.trip(status);
      const err = new Error(`PTT 回傳錯誤狀態碼 (${status})`) as Error & { status?: number };
      err.status = status;
      throw err;
    }

    if (isHardOver18Html(body) || (!over18 && isOver18Html(body))) {
      return parseArticleDom(body, board, cleanId, over18);
    }

    const hasMainContent = body.includes('main-content');
    if (!hasMainContent) {
      return parseArticleDom(body, board, cleanId, over18);
    }

    let detail: ArticleDetail;
    let pollUrl: string | null = null;
    let longPollUrl: string | null = null;
    let offset = 0;
    let htmlOffset = 0;
    let hydratedLiveSize: number | null = null;
    let hydratedRewritten = false;
    let lastModified: string | null = null;
    let etag: string | null = null;

    if (refresh) {
      // Hydrate before parsing on explicit refresh so large articles only run `DOMParser` once.
      const hydrated = await nativePolling.hydrateArticleHtml(body, over18, {
        timeoutMs: 2_500,
        signal,
      });
      if (isPttRateLimitStatus(hydrated.httpStatus)) {
        pttHttpCircuit.trip(hydrated.httpStatus);
      }
      detail = parseArticleDom(hydrated.html, board, cleanId, over18);
      pollUrl = hydrated.pollUrl;
      longPollUrl = hydrated.longPollUrl;
      offset = hydrated.offset;
      htmlOffset = hydrated.htmlOffset;
      hydratedLiveSize = hydrated.liveSize;
      hydratedRewritten = hydrated.rewritten;
      lastModified = hydrated.lastModified;
      etag = hydrated.etag;
    } else {
      const preParsed = parseArticleDom(body, board, cleanId, over18);
      if (isArticleLikelyStale(preParsed, expectedPushScore)) {
        const hydrated = await nativePolling.hydrateArticleHtml(body, over18, {
          timeoutMs: 2_500,
          signal,
        });
        if (isPttRateLimitStatus(hydrated.httpStatus)) {
          pttHttpCircuit.trip(hydrated.httpStatus);
        }
        if (hydrated.html === body) {
          detail = preParsed;
        } else {
          const rawDelta = hydrated.deltaContentHtml;
          const canIncremental =
            !hydrated.rewritten &&
            !isNestCommentArticle(preParsed) &&
            typeof rawDelta === 'string' &&
            /^<div\s+class="(?:[^"]*\s)?push(?:\s[^"]*)?"/i.test(rawDelta.trimStart()) &&
            !/※\s*(?:編輯|轉錄者|發信站|文章網址):|轉錄至看板/.test(rawDelta);
          const parsedDelta = canIncremental
            ? parsePushDeltaDom(
                rawDelta,
                preParsed.authorId,
                preParsed.pushes.length > 0
                  ? preParsed.pushes[preParsed.pushes.length - 1].floor
                  : 0,
              )
            : null;
          detail =
            parsedDelta &&
            parsedDelta.pushes.length > 0 &&
            !parsedDelta.pushes.some((p) => p.mode === 'nest')
              ? appendPushesToArticleDetail(preParsed, parsedDelta.pushes, parsedDelta.media)
              : parseArticleDom(hydrated.html, board, cleanId, over18);
        }
        pollUrl = hydrated.pollUrl;
        longPollUrl = hydrated.longPollUrl;
        offset = hydrated.offset;
        htmlOffset = hydrated.htmlOffset;
        hydratedLiveSize = hydrated.liveSize;
        hydratedRewritten = hydrated.rewritten;
        lastModified = hydrated.lastModified;
        etag = hydrated.etag;
      } else {
        detail = preParsed;
        const meta = extractArticlePollingMeta(body);
        if (meta) {
          pollUrl = meta.pollUrl;
          longPollUrl = meta.longPollUrl;
          offset = meta.offset;
          htmlOffset = meta.offset;
        }
      }
    }

    if (nativePolling.getSessionGen(sessionKey) !== startGen) {
      return detail;
    }

    detail = nativePolling.reconcileAndStoreSession({
      sessionKey,
      detail,
      pollUrl,
      longPollUrl,
      offset,
      htmlOffset,
      liveSize: hydratedLiveSize,
      rewritten: hydratedRewritten,
      lastModified,
      etag,
      refresh,
    });

    cacheSet(key, detail, 15_000);
    return detail;
  }

  const qs = new URLSearchParams();
  qs.set('over18', over18 ? '1' : '0');
  if (expectedPushScore !== undefined && Number.isFinite(expectedPushScore) && expectedPushScore !== 0) {
    qs.set('expectedPushScore', String(expectedPushScore));
  }
  if (refresh) {
    qs.set('refresh', '1');
    qs.set('_t', String(Date.now()));
  }

  const timeoutController =
    timeoutMs !== undefined && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? new AbortController()
      : null;
  let timedOut = false;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let onOuterAbort: (() => void) | null = null;
  if (timeoutController) {
    if (signal) {
      onOuterAbort = () => timeoutController.abort();
      signal.addEventListener('abort', onOuterAbort, { once: true });
    }
    timeoutTimer = setTimeout(() => {
      timedOut = true;
      timeoutController.abort();
    }, timeoutMs);
  }

  try {
    return await fetchJson<ArticleDetail>(
      `/api/boards/${encodeURIComponent(board)}/articles/${encodeURIComponent(articleId)}?${qs.toString()}`,
      refresh,
      timeoutController ? timeoutController.signal : signal,
    );
  } catch (err) {
    if (timedOut && isAbortError(err) && !signal?.aborted) {
      throw new Error('請求逾時');
    }
    if (!isAbortError(err)) {
      const errStatus = (err as { status?: unknown })?.status;
      const msg = err instanceof Error ? err.message : '';
      if (errStatus === 404 || msg.includes('文章不存在')) {
        invalidateArticleCache(board, articleId, { evictHotFeed: true });
      }
    }
    throw err;
  } finally {
    if (timeoutTimer !== null) clearTimeout(timeoutTimer);
    if (signal && onOuterAbort) signal.removeEventListener('abort', onOuterAbort);
  }
}

export type TrackedArticleHtmlCheckResult =
  | { status: 'over18' }
  | {
      status: 'unchanged';
      htmlOffset: number;
      htmlOffsetSig: string;
      longPollUrl: string;
      pollOffset: number;
    }
  | {
      status: 'detail';
      detail: ArticleDetail;
      htmlOffset?: number;
      htmlOffsetSig?: string;
      longPollUrl?: string;
      pollOffset?: number;
    };

export type ProbeArticleLongPollResult =
  | { status: 'idle' }
  | { status: 'timeout' }
  | { status: 'changed'; size: number }
  | { status: 'error'; httpStatus?: number };

/**
 * Lightweight article HTML check for tracked-thread refresh passes.
 * Because `www.ptt.cc` omits `Last-Modified`/`ETag` on `.html` (no `304`), compares the
 * `#article-polling` `data-offset` + `offset-sig` token via a single regex before invoking
 * `DOMParser`, skipping parsing and object allocation entirely when the static HTML is unchanged.
 */
export async function fetchTrackedArticleHtml(params: {
  board: string;
  articleId: string;
  over18?: boolean;
  knownHtmlOffset?: number;
  knownHtmlOffsetSig?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<TrackedArticleHtmlCheckResult> {
  const {
    board,
    articleId,
    over18 = true,
    knownHtmlOffset,
    knownHtmlOffsetSig,
    timeoutMs = 5_000,
    signal,
  } = params;
  throwIfAborted(signal);

  if (CAN_USE_DEMO_SNAPSHOT && shouldUseDemoSnapshot(isNativeApp())) {
    const detail = await fetchArticleDetail({ board, articleId, over18, signal });
    return detail.requiresOver18 ? { status: 'over18' } : { status: 'detail', detail };
  }

  if (!isDirectTransport()) {
    const detail = await fetchArticleDetail({
      board,
      articleId,
      over18,
      refresh: true,
      timeoutMs,
      retryOnTransient5xx: false,
      signal,
    });
    return detail.requiresOver18 ? { status: 'over18' } : { status: 'detail', detail };
  }

  if (!isValidBoardName(board)) throw new Error('無效的看板名稱');
  const cleanId = articleId.replace(/\.html$/i, '').trim();
  if (!isValidArticleId(cleanId)) throw new Error('無效的文章編號');

  const path = `/bbs/${encodeURIComponent(board)}/${encodeURIComponent(cleanId)}.html`;
  const key = getNativeArticleCacheKey(board, cleanId, over18);
  const sessionKey = nativePolling.getSessionKey(board, cleanId, over18);
  const startGen = nativePolling.getSessionGen(sessionKey);

  const { status, body } = await nativeFetchHtml(path, over18, {
    noCache: false,
    cacheBust: false,
    timeoutMs,
    retryOnTransient5xx: false,
    signal,
  });
  if (status === 404) {
    invalidateArticleCache(board, cleanId, { evictHotFeed: true });
    const err = new Error('文章不存在或已被刪除') as Error & { status?: number };
    err.status = 404;
    throw err;
  }
  if (status >= 400) {
    const err = new Error(`PTT 回傳錯誤狀態碼 (${status})`) as Error & { status?: number };
    err.status = status;
    throw err;
  }
  if (isHardOver18Html(body) || (!over18 && isOver18Html(body))) {
    return { status: 'over18' };
  }

  const meta = extractArticlePollingMeta(body);
  const offsetSig = meta ? extractPollOffsetSig(meta.pollUrl) : null;
  if (
    meta &&
    offsetSig &&
    knownHtmlOffset !== undefined &&
    knownHtmlOffsetSig &&
    meta.offset === knownHtmlOffset &&
    offsetSig === knownHtmlOffsetSig
  ) {
    const existing = nativePolling.getSession(sessionKey);
    if (existing) {
      nativePolling.touchSession(sessionKey, existing);
    }
    return {
      status: 'unchanged',
      htmlOffset: meta.offset,
      htmlOffsetSig: offsetSig,
      longPollUrl: meta.longPollUrl,
      pollOffset: Math.max(meta.offset, existing?.offset ?? 0),
    };
  }

  let detail = parseArticleDom(body, board, cleanId, over18);
  const hasMainContent = body.includes('main-content');
  if (!hasMainContent && !detail.requiresOver18) {
    throw new Error('PTT 回傳異常頁面內容，請稍後再試');
  }
  const isFreshGen = nativePolling.getSessionGen(sessionKey) === startGen;
  if (isFreshGen && hasMainContent) {
    detail = nativePolling.reconcileAndStoreSession({
      sessionKey,
      detail,
      pollUrl: meta?.pollUrl ?? null,
      longPollUrl: meta?.longPollUrl ?? null,
      offset: meta?.offset ?? 0,
      htmlOffset: meta?.offset ?? 0,
      liveSize: null,
      rewritten: false,
      lastModified: null,
      etag: null,
      refresh: false,
    });
    cacheSet(key, detail, 15_000);
  }
  const effectivePollOffset =
    (isFreshGen && hasMainContent ? nativePolling.getSession(sessionKey)?.offset : undefined) ??
    meta?.offset;
  return {
    status: 'detail',
    detail,
    ...(meta
      ? {
          longPollUrl: meta.longPollUrl,
          pollOffset: effectivePollOffset ?? meta.offset,
          ...(isFreshGen ? { htmlOffset: meta.offset } : {}),
        }
      : {}),
    ...(isFreshGen && offsetSig ? { htmlOffsetSig: offsetSig } : {}),
  };
}

/**
 * Single non-blocking `/v1/longpoll` probe without requiring a full parsed `ArticleDetail`
 * session. Used after `fetchTrackedArticleHtml` returns `'unchanged'` on cold start:
 * - Responds in ~150ms when nchan holds a push from the last ~2–3 minutes.
 * - Times out cleanly at `timeoutMs` (min 1,000ms) when the channel is dormant.
 */
export async function probeArticleLongPollOnce(params: {
  longPollUrl: string;
  offset: number;
  over18?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<ProbeArticleLongPollResult> {
  const { longPollUrl, offset, over18 = true, timeoutMs = 1_000, signal } = params;
  throwIfAborted(signal);
  if (!isDirectTransport() || !isSafePttRelativePath(longPollUrl)) {
    return { status: 'idle' };
  }
  const safeTimeout = Number.isFinite(timeoutMs) ? timeoutMs : 1_000;
  const clampedTimeoutMs = Math.max(1_000, Math.min(safeTimeout, 10_000));
  try {
    const res = await nativeFetchHtml(longPollUrl, over18, {
      noCache: false,
      cacheBust: false,
      headers: buildLongPollHeaders(),
      timeoutMs: clampedTimeoutMs,
      retryOnTransient5xx: false,
      signal,
    });
    if (
      res.status === 403 ||
      res.status === 429 ||
      res.status === 503 ||
      (res.status >= 520 && res.status <= 526)
    ) {
      return { status: 'error', httpStatus: res.status };
    }
    if (res.status >= 500) {
      return { status: 'error' };
    }
    if (res.status !== 200) {
      return { status: 'idle' };
    }
    let lp: LongPollPayload;
    try {
      lp = JSON.parse(res.body) as LongPollPayload;
    } catch {
      return { status: 'idle' };
    }
    if (!lp || typeof lp !== 'object' || typeof lp.size !== 'number' || !Number.isFinite(lp.size)) {
      return { status: 'idle' };
    }
    if (lp.size !== offset) {
      return { status: 'changed', size: lp.size };
    }
    return { status: 'idle' };
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw err;
    return isLikelyTimeoutError(err) ? { status: 'timeout' } : { status: 'error' };
  }
}

/**
 * Performs a single incremental push-poll cycle using PTT's `#article-polling` protocol
 * (`/v1/longpoll` + `/poll/...`).
 * - `longPoll: false`: fast background check for recent trailing pushes immediately after article open.
 * - `longPoll: true`: true `bbs.js` long-poll using `If-Modified-Since` + `If-None-Match` that wakes
 *   within ~300ms whenever a new push lands on PTT without re-downloading the article HTML.
 */
export async function pollArticlePushesOnce(params: {
  board: string;
  articleId: string;
  over18?: boolean;
  longPoll?: boolean;
  timeoutMs?: number;
  sincePushCount?: number;
  signal?: AbortSignal;
}): Promise<PollArticlePushesResult> {
  const {
    board,
    articleId,
    over18 = true,
    longPoll = false,
    timeoutMs = longPoll ? 22_000 : 2_500,
    sincePushCount: rawSincePushCount,
    signal,
  } = params;
  throwIfAborted(signal);

  if (CAN_USE_DEMO_SNAPSHOT && shouldUseDemoSnapshot(isNativeApp())) {
    return { status: 'idle' };
  }

  if (!isValidBoardName(board)) return { status: 'idle' };
  const cleanId = articleId.replace(/\.html$/i, '').trim();
  if (!isValidArticleId(cleanId)) return { status: 'idle' };

  const sincePushCount =
    rawSincePushCount !== undefined &&
    Number.isInteger(rawSincePushCount) &&
    rawSincePushCount >= 0
      ? rawSincePushCount
      : undefined;

  const clampedTimeoutMs = Number.isFinite(timeoutMs)
    ? Math.max(1_000, Math.min(timeoutMs, 28_000))
    : 20_000;
  if (isDirectTransport()) {
    return nativePolling.pollSession({
      board,
      cleanId,
      over18,
      longPoll,
      timeoutMs: clampedTimeoutMs,
      sincePushCount,
      signal,
    });
  }

  const qs = new URLSearchParams();
  qs.set('over18', over18 ? '1' : '0');
  if (longPoll) qs.set('long', '1');
  qs.set('waitMs', String(clampedTimeoutMs));
  if (sincePushCount !== undefined) {
    qs.set('sincePushCount', String(sincePushCount));
  }
  try {
    return await fetchJson<PollArticlePushesResult>(
      `/api/boards/${encodeURIComponent(board)}/articles/${encodeURIComponent(cleanId)}/poll?${qs.toString()}`,
      true,
      signal,
    );
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw err;
    const errStatus = (err as { status?: unknown })?.status;
    if (
      errStatus === 403 ||
      errStatus === 429 ||
      errStatus === 503 ||
      (typeof errStatus === 'number' && errStatus >= 520 && errStatus <= 526)
    ) {
      return { status: 'error', httpStatus: errStatus };
    }
    return isLikelyTimeoutError(err) ? { status: 'timeout' } : { status: 'error' };
  }
}

/**
 * Bandwidth-saving preview fetch for Hot Articles thumbnails:
 * Caps the HTTP response stream to 48 KB on both native Android/iOS (`maxBytes`) and
 * Web/PWA relay (`preview=1&maxBytes=49152`), skipping hundreds of KB of trailing pushes.
 */
export async function fetchArticlePreviewDetail(params: {
  board: string;
  articleId: string;
  over18?: boolean;
  signal?: AbortSignal;
}): Promise<ArticleDetail> {
  const { board, articleId, over18 = true, signal } = params;
  throwIfAborted(signal);
  if (CAN_USE_DEMO_SNAPSHOT && shouldUseDemoSnapshot(isNativeApp())) {
    if (!isValidBoardName(board)) throw new Error('無效的看板名稱');
    const cleanId = articleId.replace(/\.html$/i, '').trim();
    if (!isValidArticleId(cleanId)) throw new Error('無效的文章編號');
    return getDemoArticlePreviewDetail({ board, articleId: cleanId });
  }
  if (!isValidBoardName(board)) throw new Error('無效的看板名稱');
  const cleanId = articleId.replace(/\.html$/i, '').trim();
  if (!isValidArticleId(cleanId)) throw new Error('無效的文章編號');

  if (isDirectTransport()) {
    const path = `/bbs/${encodeURIComponent(board)}/${encodeURIComponent(cleanId)}.html`;
    const fullCached = cacheGet<ArticleDetail>(getNativeArticleCacheKey(board, cleanId, over18));
    if (fullCached) return fullCached;

    const { status, body } = await nativeFetchHtml(path, over18, {
      maxBytes: ARTICLE_PREVIEW_MAX_BYTES,
      signal,
    });
    if (status === 404) {
      evictNativeArticleEntry(board, cleanId, true);
      const err = new Error('HTTP 404') as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    if (status >= 400) {
      if (isPttRateLimitStatus(status)) pttHttpCircuit.trip(status);
      const err = new Error(`HTTP ${status}`) as Error & { status?: number };
      err.status = status;
      throw err;
    }
    if (isHardOver18Html(body) || (!over18 && isOver18Html(body))) {
      return parseArticleDom(body, board, cleanId, over18);
    }
    if (!body.includes('main-content')) {
      throw new Error('Degraded preview HTML missing main-content');
    }
    return parseArticleDom(body, board, cleanId, over18);
  }
  const qs = new URLSearchParams();
  qs.set('over18', over18 ? '1' : '0');
  qs.set('preview', '1');
  qs.set('maxBytes', String(ARTICLE_PREVIEW_MAX_BYTES));
  return fetchJson<ArticleDetail>(
    `/api/boards/${encodeURIComponent(board)}/articles/${encodeURIComponent(cleanId)}?${qs.toString()}`,
    false,
    signal,
  );
}

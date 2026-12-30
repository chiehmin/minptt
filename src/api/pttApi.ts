import type {
  ArticleDetail,
  BoardClassResponse,
  BoardInfo,
  BoardPageResponse,
  MediaItem,
  PushItem,
} from '../../shared/types';
import { isValidArticleId, isValidBoardName } from '../../shared/aid';
import { isValidClassId, PTT_ROOT_CLASS_ID } from '../../shared/pttParserCore';
import { withTransientHttpRetry } from '../../shared/httpRetry';
import { LruTtlCache } from '../../shared/ttlCache';
import {
  appendCacheBuster,
  appendPushesToArticleDetail,
  ARTICLE_PREVIEW_MAX_BYTES,
  awaitCoalescedPoll,
  buildLongPollHeaders,
  buildPollingDeltaCandidates,
  buildRefollowPollUrl,
  dedupeNestPushesByFloor,
  extractArticlePollingMeta,
  isArticleLikelyStale,
  isNestCommentArticle,
  isSafePttRelativePath,
  shouldReloadArticleOnPollDelta,
  slicePolledDeltaFromDetail,
  splicePollingContentHtml,
  type CoalescedPollEntry,
  type LongPollPayload,
  type PollDeltaPayload,
} from '../../shared/polling';
import { mergeBbsTailPushes } from '../../shared/bbsTailPushes';
import { cancelNativeHttpRequest, isNativeApp, PttNative } from '../native/pttNative';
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
import { invalidateHotFeedArticle } from './hotFeed';
import {
  clearBoardPageCacheForTests,
  getCachedBoardPage,
  invalidateBoardPageCache,
  markBoardOver18Skipped,
  recordBoardPageSnapshot,
} from '../lib/boardPageCache';

export { extractArticlePollingMeta, splicePollingContentHtml };

export {
  clearHotFeedSwrCache,
  fetchHotArticles,
  fetchMissingFavoriteHotBoards,
  getStaleHotArticles,
} from './hotFeed';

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

export function getStaleHotBoards(): BoardInfo[] {
  if (CAN_USE_DEMO_SNAPSHOT && shouldUseDemoSnapshot(isNativeApp())) return [];
  const stale = swrRead<BoardInfo[]>(SWR_HOT_BOARDS_KEY);
  return Array.isArray(stale) ? stale : [];
}

interface NativeArticlePollingSession {
  pollUrl: string;
  longPollUrl: string;
  offset: number;
  htmlOffset: number;
  httpPushCount: number;
  lastModified: string | null;
  etag: string | null;
  authorId: string;
  hydratedDetail: ArticleDetail | null;
  hasAheadBbsTail: boolean;
  pendingRefetch: boolean;
  replacedAfterRefetch: boolean;
  updatedAt: number;
}

const nativeCache = new LruTtlCache<string, unknown>({ maxEntries: 120 });
const MAX_NATIVE_POLLING_SESSIONS = 120;
const NATIVE_POLLING_SESSION_IDLE_TTL_MS = 20 * 60_000;
const nativePollingSessions = new LruTtlCache<string, NativeArticlePollingSession>({
  maxEntries: MAX_NATIVE_POLLING_SESSIONS,
  defaultTtlMs: NATIVE_POLLING_SESSION_IDLE_TTL_MS,
});
let nextNativePollingGen = 1;
let nativePollingEpoch = 0;
const nativePollingSessionGen = new LruTtlCache<string, number>({ maxEntries: 512 });
const inFlightNativePolls = new Map<
  string,
  CoalescedPollEntry<NativeArticlePollingSession, PollArticlePushesResult>
>();

function getNativePollingSessionGen(key: string): number {
  return nativePollingSessionGen.get(key) ?? nativePollingEpoch;
}

function bumpNativePollingSessionGen(key: string): void {
  nativePollingSessionGen.set(key, nextNativePollingGen++);
}

function getNativeBoardCacheKey(board: string, suffix: string, over18: boolean): string {
  return `native:board:/bbs/${encodeURIComponent(board.trim().toLowerCase())}/${suffix}:over18=${over18 ? 1 : 0}`;
}

function getNativeArticleCacheKey(board: string, cleanId: string, over18: boolean): string {
  return `native:article:/bbs/${encodeURIComponent(board.trim().toLowerCase())}/${encodeURIComponent(cleanId.trim().toLowerCase())}.html:over18=${over18 ? 1 : 0}`;
}

function getNativePollingKey(board: string, cleanId: string, over18: boolean): string {
  return `${board.trim().toLowerCase()}:${cleanId.trim().toLowerCase()}:over18=${over18 ? 1 : 0}`;
}

function getNativePollingSession(key: string): NativeArticlePollingSession | undefined {
  const session = nativePollingSessions.get(key);
  if (!session) return undefined;
  if (Date.now() - session.updatedAt > NATIVE_POLLING_SESSION_IDLE_TTL_MS) {
    nativePollingSessions.delete(key);
    return undefined;
  }
  return session;
}

function touchNativePollingSession(key: string, session: NativeArticlePollingSession): void {
  session.updatedAt = Date.now();
  nativePollingSessions.set(key, session, NATIVE_POLLING_SESSION_IDLE_TTL_MS);
}

function setNativePollingSession(key: string, session: NativeArticlePollingSession): void {
  bumpNativePollingSessionGen(key);
  nativePollingSessions.set(key, session, NATIVE_POLLING_SESSION_IDLE_TTL_MS);
}

function deleteNativePollingSession(key: string): void {
  bumpNativePollingSessionGen(key);
  nativePollingSessions.delete(key);
}

function clearInFlightNativePollsForSession(sessionKey: string): void {
  const entry = inFlightNativePolls.get(sessionKey);
  if (entry) {
    inFlightNativePolls.delete(sessionKey);
    entry.controller.abort();
  }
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

  for (const over18 of [true, false]) {
    const sessionKey = getNativePollingKey(trimmedBoard, normalizedId, over18);
    deleteNativePollingSession(sessionKey);
    clearInFlightNativePollsForSession(sessionKey);
  }

  if (evictHotFeed) {
    invalidateHotFeedArticle(trimmedBoard, normalizedId);
  }
}

export function hasNativePollingSession(
  board: string,
  articleId: string,
  over18?: boolean,
): boolean {
  if (!isNativeApp()) return false;
  const cleanId = articleId.replace(/\.html$/i, '').trim();
  if (!isValidBoardName(board) || !isValidArticleId(cleanId)) return false;
  if (over18 !== undefined) {
    return Boolean(getNativePollingSession(getNativePollingKey(board, cleanId, over18)));
  }
  return Boolean(
    getNativePollingSession(getNativePollingKey(board, cleanId, true)) ||
      getNativePollingSession(getNativePollingKey(board, cleanId, false)),
  );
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
  nativePollingSessions.clear();
  nativePollingSessionGen.clear();
  nativePollingEpoch = nextNativePollingGen++;
  for (const entry of inFlightNativePolls.values()) {
    entry.controller.abort();
  }
  inFlightNativePolls.clear();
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

  const sessionKey = getNativePollingKey(cleanDetail.board, cleanId, over18);
  const session = getNativePollingSession(sessionKey);
  if (session && isArticleDetailAtLeastAsFresh(cleanDetail, session.hydratedDetail)) {
    const prevCount = session.hydratedDetail?.pushes.length ?? 0;
    const isAheadByPushes = cleanDetail.pushes.length > prevCount;
    session.hydratedDetail = cleanDetail;
    if (fromBbsTail && isAheadByPushes && !isNestCommentArticle(cleanDetail)) {
      session.hasAheadBbsTail = true;
    } else if (!fromBbsTail && !session.hasAheadBbsTail) {
      session.httpPushCount = Math.max(session.httpPushCount, cleanDetail.pushes.length);
    }
    touchNativePollingSession(sessionKey, session);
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

async function fetchNativePollingDeltaPayload(
  pollUrl: string,
  size: number,
  sig: string,
  over18: boolean,
  longPollCacheKey?: string,
  signal?: AbortSignal,
): Promise<{ payload: PollDeltaPayload | null; serverError: boolean }> {
  const candidates = buildPollingDeltaCandidates(pollUrl, size, sig, longPollCacheKey);
  let serverError = false;
  for (const deltaPath of candidates) {
    const pollRes = await nativeFetchHtml(deltaPath, over18, {
      noCache: false,
      cacheBust: false,
      headers: { Accept: 'application/json, */*' },
      timeoutMs: 4_000,
      signal,
    });
    if (pollRes.status >= 500) {
      serverError = true;
      continue;
    }
    if (pollRes.status !== 200) continue;
    try {
      const parsed = JSON.parse(pollRes.body) as PollDeltaPayload;
      if (parsed && typeof parsed === 'object') {
        return { payload: parsed, serverError: false };
      }
    } catch {
      // Try next candidate
    }
  }
  return { payload: null, serverError };
}

/**
 * Hydrate trailing real-time pushes via PTT's `#article-polling` endpoints
 * (`/v1/longpoll` + `/poll/...`) so opened & refreshed articles bypass www.ptt.cc's 900s static HTML cache.
 */
async function hydrateNativeArticlePushes(
  html: string,
  over18: boolean,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{
  html: string;
  pollUrl: string | null;
  longPollUrl: string | null;
  offset: number;
  htmlOffset: number;
  liveSize: number | null;
  rewritten: boolean;
  lastModified: string | null;
  etag: string | null;
}> {
  const { timeoutMs = 2_500, signal } = opts;
  const meta = extractArticlePollingMeta(html);
  if (!meta) {
    return {
      html,
      pollUrl: null,
      longPollUrl: null,
      offset: 0,
      htmlOffset: 0,
      liveSize: null,
      rewritten: false,
      lastModified: null,
      etag: null,
    };
  }

  let nextPollUrl = meta.pollUrl;
  let nextOffset = meta.offset;
  let liveSize: number | null = null;
  let rewritten = false;
  let lastModified: string | null = null;
  let etag: string | null = null;

  try {
    const lpRes = await nativeFetchHtml(meta.longPollUrl, over18, {
      noCache: false,
      cacheBust: false,
      headers: buildLongPollHeaders(),
      timeoutMs,
      signal,
    });
    if (lpRes.status === 200) {
      const lp = JSON.parse(lpRes.body) as LongPollPayload;
      if (typeof lp.size === 'number' && Number.isFinite(lp.size)) {
        liveSize = lp.size;
      }
      if (typeof lp.size === 'number' && lp.size > meta.offset && lp.sig) {
        const { payload } = await fetchNativePollingDeltaPayload(
          meta.pollUrl,
          lp.size,
          lp.sig,
          over18,
          lp.cacheKey,
          signal,
        );
        if (payload?.success === false) {
          rewritten = true;
          lastModified = lpRes.lastModified;
          etag = lpRes.etag;
        } else if (payload?.success && typeof payload.contentHtml === 'string' && payload.contentHtml.trim()) {
          if (payload.pollUrl && isSafePttRelativePath(payload.pollUrl)) {
            nextPollUrl = payload.pollUrl;
          }
          nextOffset = lp.size;
          lastModified = lpRes.lastModified;
          etag = lpRes.etag;
          return {
            html: splicePollingContentHtml(html, meta.tagStart, payload.contentHtml),
            pollUrl: nextPollUrl,
            longPollUrl: meta.longPollUrl,
            offset: nextOffset,
            htmlOffset: meta.offset,
            liveSize,
            rewritten: false,
            lastModified,
            etag,
          };
        }
      } else {
        if (typeof lp.size === 'number' && lp.size < meta.offset) {
          rewritten = true;
        }
        lastModified = lpRes.lastModified;
        etag = lpRes.etag;
      }
    }
  } catch (err) {
    if (isAbortError(err)) throw err;
    // Graceful fallback: return static HTML if longpoll is dormant or times out
  }

  return {
    html,
    pollUrl: nextPollUrl,
    longPollUrl: meta.longPollUrl,
    offset: nextOffset,
    htmlOffset: meta.offset,
    liveSize,
    rewritten,
    lastModified,
    etag,
  };
}

let inflightHotBoards: Promise<BoardInfo[]> | null = null;

export async function fetchHotBoards(refresh = false, signal?: AbortSignal): Promise<BoardInfo[]> {
  throwIfAborted(signal);
  if (CAN_USE_DEMO_SNAPSHOT && shouldUseDemoSnapshot(isNativeApp())) {
    return getDemoHotBoards();
  }

  if (isNativeApp()) {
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
        const err = new Error(`PTT 回傳錯誤狀態碼 (${status})`) as Error & { status?: number };
        err.status = status;
        throw err;
      }
      const boards = parseHotBoardsDom(body);
      cacheSet(key, boards, 30_000);
      if (boards.length > 0) swrWrite(SWR_HOT_BOARDS_KEY, boards);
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

  const nativeMode = isNativeApp();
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
        const parsed = await fetchJson<BoardClassResponse>(
          `/api/boards/cls/${classId}${qs}`,
          refresh,
          refresh ? signal : undefined,
        );
        cacheSet(cacheKey, parsed, parsed.entries.length > 0 ? BOARD_CLASS_CACHE_TTL_MS : 60_000);
        return parsed;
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
  const nativeMode = isNativeApp();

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
        const err = new Error(`PTT 回傳錯誤狀態碼 (${status})`) as Error & { status?: number };
        err.status = status;
        throw err;
      }
      const data = parseBoardPageDom(body, board, trimmedQuery, page, over18);
      if (data.requiresOver18) {
        if (isFirstIndexPage && !over18) {
          markBoardOver18Skipped(board);
        }
      } else {
        cacheSet(key, data, 10_000);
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

    const data = await fetchJson<BoardPageResponse>(
      `/api/boards/${encodeURIComponent(board)}/articles?${qs.toString()}`,
      refresh,
      reqSignal,
    );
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
  signal?: AbortSignal;
}): Promise<ArticleDetail> {
  const { board, articleId, over18 = true, refresh = false, expectedPushScore, signal } = params;
  throwIfAborted(signal);

  if (CAN_USE_DEMO_SNAPSHOT && shouldUseDemoSnapshot(isNativeApp())) {
    if (!isValidBoardName(board)) throw new Error('無效的看板名稱');
    const cleanId = articleId.replace(/\.html$/i, '').trim();
    if (!isValidArticleId(cleanId)) throw new Error('無效的文章編號');
    return getDemoArticleDetail({ board, articleId: cleanId });
  }

  if (isNativeApp()) {
    if (!isValidBoardName(board)) throw new Error('無效的看板名稱');
    const cleanId = articleId.replace(/\.html$/i, '').trim();
    if (!isValidArticleId(cleanId)) throw new Error('無效的文章編號');

    const path = `/bbs/${encodeURIComponent(board)}/${encodeURIComponent(cleanId)}.html`;
    const key = getNativeArticleCacheKey(board, cleanId, over18);
    const sessionKey = getNativePollingKey(board, cleanId, over18);
    if (!refresh) {
      const cached = cacheGet<ArticleDetail>(key);
      if (cached && !isArticleLikelyStale(cached, expectedPushScore)) {
        return cached;
      }
    }
    const startGen = getNativePollingSessionGen(sessionKey);
    const { status, body } = await nativeFetchHtml(path, over18, {
      noCache: refresh,
      signal,
      retryOnTransient5xx: true,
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

    const preParsed = parseArticleDom(body, board, cleanId, over18);
    if (preParsed.requiresOver18) {
      return preParsed;
    }

    const needsInlineHydration =
      refresh || isArticleLikelyStale(preParsed, expectedPushScore);

    let detail = preParsed;
    let pollUrl: string | null = null;
    let longPollUrl: string | null = null;
    let offset = 0;
    let htmlOffset = 0;
    let hydratedLiveSize: number | null = null;
    let hydratedRewritten = false;
    let lastModified: string | null = null;
    let etag: string | null = null;

    if (needsInlineHydration) {
      const hydrated = await hydrateNativeArticlePushes(body, over18, {
        timeoutMs: 2_500,
        signal,
      });
      detail =
        hydrated.html !== body ? parseArticleDom(hydrated.html, board, cleanId, over18) : preParsed;
      pollUrl = hydrated.pollUrl;
      longPollUrl = hydrated.longPollUrl;
      offset = hydrated.offset;
      htmlOffset = hydrated.htmlOffset;
      hydratedLiveSize = hydrated.liveSize;
      hydratedRewritten = hydrated.rewritten;
      lastModified = hydrated.lastModified;
      etag = hydrated.etag;
    } else {
      const meta = extractArticlePollingMeta(body);
      if (meta) {
        pollUrl = meta.pollUrl;
        longPollUrl = meta.longPollUrl;
        offset = meta.offset;
        htmlOffset = meta.offset;
      }
    }

    if (getNativePollingSessionGen(sessionKey) !== startGen) {
      return detail;
    }

    const prevSession = getNativePollingSession(sessionKey);
    const isNestArticle =
      detail.commentMode === 'nest' || prevSession?.hydratedDetail?.commentMode === 'nest';
    const hasConfirmedShrinkOrRewrite =
      Boolean(prevSession?.pendingRefetch) ||
      hydratedRewritten ||
      (hydratedLiveSize !== null &&
        prevSession !== undefined &&
        hydratedLiveSize < prevSession.offset) ||
      (refresh &&
        prevSession !== undefined &&
        prevSession.htmlOffset > 0 &&
        htmlOffset > 0 &&
        htmlOffset < prevSession.htmlOffset);

    let shrinkGuarded = false;
    // Prevent push regression when PTT's static HTML is still 900s-stale and nchan's ~3m buffer
    // expired, while skipping Nest articles and genuine shrinkage / explicit refetch rewrites.
    if (
      !isNestArticle &&
      !hasConfirmedShrinkOrRewrite &&
      prevSession &&
      prevSession.hydratedDetail &&
      htmlOffset <= prevSession.offset &&
      (offset < prevSession.offset ||
        (offset === prevSession.offset && prevSession.hasAheadBbsTail)) &&
      prevSession.hydratedDetail.pushes.length > detail.pushes.length
    ) {
      const tailSlice = prevSession.hydratedDetail.pushes.slice(
        Math.max(0, detail.pushes.length - 20),
      );
      detail = mergeBbsTailPushes(detail, tailSlice).detail;
      pollUrl = prevSession.pollUrl;
      offset = prevSession.offset;
      lastModified = lastModified ?? prevSession.lastModified;
      etag = etag ?? prevSession.etag;
      shrinkGuarded = true;
    }

    if (pollUrl && longPollUrl) {
      setNativePollingSession(sessionKey, {
        pollUrl,
        longPollUrl,
        offset,
        htmlOffset,
        httpPushCount: shrinkGuarded
          ? Math.min(prevSession!.httpPushCount, detail.pushes.length)
          : detail.pushes.length,
        lastModified,
        etag,
        authorId: detail.authorId,
        hydratedDetail: detail,
        hasAheadBbsTail: shrinkGuarded ? prevSession!.hasAheadBbsTail : false,
        pendingRefetch: false,
        replacedAfterRefetch: Boolean(
          hasConfirmedShrinkOrRewrite ||
            (isNestArticle &&
              prevSession?.hydratedDetail &&
              detail.pushes.length < prevSession.hydratedDetail.pushes.length),
        ),
        updatedAt: Date.now(),
      });
      if (prevSession) {
        clearInFlightNativePollsForSession(sessionKey);
      }
    } else if (prevSession) {
      deleteNativePollingSession(sessionKey);
      clearInFlightNativePollsForSession(sessionKey);
    }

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

  try {
    return await fetchJson<ArticleDetail>(
      `/api/boards/${encodeURIComponent(board)}/articles/${encodeURIComponent(articleId)}?${qs.toString()}`,
      refresh,
      signal,
    );
  } catch (err) {
    if (!isAbortError(err)) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('文章不存在') || msg.includes('404')) {
        invalidateArticleCache(board, articleId, { evictHotFeed: true });
      }
    }
    throw err;
  }
}

export interface PollArticlePushesResult {
  status: 'updated' | 'idle' | 'timeout' | 'refetch' | 'error';
  basePushCount?: number;
  pushes?: PushItem[];
  media?: MediaItem[];
  totalPushes?: number;
}

function isLikelyTimeoutError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /timeout|timed out|逾時|aborted/i.test(msg);
}

function markNativeSessionPendingRefetch(
  board: string,
  cleanId: string,
  session: NativeArticlePollingSession,
  lpRes: { lastModified: string | null; etag: string | null },
  lp: LongPollPayload,
): void {
  session.hydratedDetail = null;
  session.hasAheadBbsTail = false;
  session.pendingRefetch = true;
  session.httpPushCount = 0;
  if (lpRes.lastModified) {
    session.lastModified = lpRes.lastModified;
    session.etag = lpRes.etag;
  }
  if (typeof lp.size === 'number' && Number.isFinite(lp.size)) {
    if (lp.sig && lp.cacheKey) {
      const refollow = buildRefollowPollUrl(session.pollUrl, lp.size, lp.sig, lp.cacheKey);
      if (refollow) {
        session.pollUrl = refollow;
      }
    }
    session.offset = lp.size;
  }
  const key1 = getNativeArticleCacheKey(board, cleanId, true);
  const key0 = getNativeArticleCacheKey(board, cleanId, false);
  nativeCache.delete(key1);
  nativeCache.delete(key0);
}

async function runNativeUpstreamPoll(params: {
  board: string;
  cleanId: string;
  sessionKey: string;
  session: NativeArticlePollingSession;
  over18: boolean;
  longPoll: boolean;
  timeoutMs: number;
  signal: AbortSignal;
}): Promise<PollArticlePushesResult> {
  const { board, cleanId, sessionKey, session, over18, longPoll, timeoutMs, signal } = params;
  touchNativePollingSession(sessionKey, session);

  const useCursor = longPoll && Boolean(session.lastModified);
  let lpRes: { status: number; body: string; lastModified: string | null; etag: string | null };
  try {
    lpRes = await nativeFetchHtml(session.longPollUrl, over18, {
      noCache: false,
      cacheBust: false,
      headers: buildLongPollHeaders(
        useCursor ? { lastModified: session.lastModified, etag: session.etag } : undefined,
      ),
      timeoutMs,
      signal,
    });
  } catch (err) {
    if (isAbortError(err) || signal.aborted) return { status: 'idle' };
    return isLikelyTimeoutError(err) ? { status: 'timeout' } : { status: 'error' };
  }

  if (getNativePollingSession(sessionKey) !== session) {
    return { status: 'idle' };
  }

  if (lpRes.status === 400 && useCursor) {
    session.lastModified = null;
    session.etag = null;
    return { status: 'idle' };
  }
  if (lpRes.status >= 500) {
    return { status: 'error' };
  }
  if (lpRes.status !== 200) {
    return { status: 'idle' };
  }

  let lp: LongPollPayload;
  try {
    lp = JSON.parse(lpRes.body) as LongPollPayload;
  } catch {
    return { status: 'idle' };
  }

  const pollStartOffset = session.offset;
  if (typeof lp.size !== 'number' || !Number.isFinite(lp.size)) {
    return { status: 'idle' };
  }
  if (shouldReloadArticleOnPollDelta(null, pollStartOffset, lp.size)) {
    markNativeSessionPendingRefetch(board, cleanId, session, lpRes, lp);
    touchNativePollingSession(sessionKey, session);
    return { status: 'refetch' };
  }
  if (lp.size <= pollStartOffset || !lp.sig) {
    if (lpRes.lastModified) {
      session.lastModified = lpRes.lastModified;
      session.etag = lpRes.etag;
    }
    return { status: 'idle' };
  }

  let payload: PollDeltaPayload | null;
  let deltaServerError = false;
  try {
    const deltaRes = await fetchNativePollingDeltaPayload(
      session.pollUrl,
      lp.size,
      lp.sig,
      over18,
      lp.cacheKey,
      signal,
    );
    payload = deltaRes.payload;
    deltaServerError = deltaRes.serverError;
  } catch (err) {
    if (isAbortError(err) || signal.aborted) return { status: 'idle' };
    return isLikelyTimeoutError(err) ? { status: 'timeout' } : { status: 'error' };
  }

  if (
    getNativePollingSession(sessionKey) !== session ||
    lp.size <= session.offset ||
    session.offset !== pollStartOffset
  ) {
    return { status: 'idle' };
  }

  if (!payload) {
    return { status: deltaServerError ? 'error' : 'idle' };
  }
  if (payload.success === false) {
    markNativeSessionPendingRefetch(board, cleanId, session, lpRes, lp);
    touchNativePollingSession(sessionKey, session);
    return { status: 'refetch' };
  }

  // Only advance nchan cursor headers AFTER the `/poll` delta fetch succeeds
  if (lpRes.lastModified) {
    session.lastModified = lpRes.lastModified;
    session.etag = lpRes.etag;
  }
  if (payload.pollUrl && isSafePttRelativePath(payload.pollUrl)) {
    session.pollUrl = payload.pollUrl;
  }
  session.offset = lp.size;
  session.pendingRefetch = false;
  session.replacedAfterRefetch = false;
  touchNativePollingSession(sessionKey, session);

  const contentHtml = typeof payload.contentHtml === 'string' ? payload.contentHtml : '';
  if (!contentHtml.trim()) {
    return { status: 'idle' };
  }

  const prevDetail = session.hydratedDetail;
  const basePushCount = prevDetail?.pushes.length ?? 0;
  const existingMediaUrls = new Set(prevDetail?.media.map((m) => m.url) ?? []);
  const { pushes, media } = parsePushDeltaDom(
    contentHtml,
    session.authorId,
    basePushCount,
    existingMediaUrls,
    prevDetail?.media.length ?? 0,
  );
  if (pushes.length === 0) {
    return { status: 'idle' };
  }

  let addedPushes = pushes;
  let addedMedia = media;
  let totalPushes = basePushCount + pushes.length;

  if (prevDetail) {
    let updatedDetail: ArticleDetail;
    let updatedInlineReplies = 0;
    if (isNestCommentArticle(prevDetail, pushes)) {
      const deduped = dedupeNestPushesByFloor(
        prevDetail.pushes,
        pushes,
        media,
        prevDetail.commentMode === 'nest',
      );
      if (deduped.pushes.length === 0) {
        return { status: 'idle' };
      }
      updatedDetail = appendPushesToArticleDetail(prevDetail, deduped.pushes, deduped.media);
      addedPushes = updatedDetail.pushes.slice(basePushCount);
      addedMedia = updatedDetail.media.slice(prevDetail.media.length);
      session.httpPushCount = updatedDetail.pushes.length;
      session.hasAheadBbsTail = false;
    } else if (session.hasAheadBbsTail && prevDetail.pushes.length > 0) {
      const merged = mergeBbsTailPushes(prevDetail, pushes);
      updatedDetail = merged.detail;
      updatedInlineReplies = merged.updatedInlineReplies;
      addedPushes = merged.addedCount > 0 ? updatedDetail.pushes.slice(basePushCount) : [];
      addedMedia = updatedDetail.media.slice(prevDetail.media.length);
      session.httpPushCount += pushes.length;
      if (merged.addedCount > 0 || session.httpPushCount >= updatedDetail.pushes.length) {
        session.hasAheadBbsTail = false;
        session.httpPushCount = updatedDetail.pushes.length;
      }
    } else {
      // Strict new byte-offset delta with no ahead BBS tail: preserve identical same-minute pushes!
      updatedDetail = appendPushesToArticleDetail(prevDetail, pushes, media);
      addedPushes = updatedDetail.pushes.slice(basePushCount);
      addedMedia = updatedDetail.media.slice(prevDetail.media.length);
      session.httpPushCount = updatedDetail.pushes.length;
    }
    session.hydratedDetail = updatedDetail;
    cacheSet(getNativeArticleCacheKey(board, cleanId, over18), updatedDetail, 15_000);
    totalPushes = updatedDetail.pushes.length;
    if (addedPushes.length === 0) {
      return updatedInlineReplies > 0 ? { status: 'refetch' } : { status: 'idle' };
    }
  }

  return {
    status: 'updated',
    basePushCount,
    pushes: addedPushes,
    media: addedMedia,
    totalPushes,
  };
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

  const clampedTimeoutMs = Math.max(1_000, Math.min(timeoutMs, 28_000));
  if (isNativeApp()) {
    const sessionKey = getNativePollingKey(board, cleanId, over18);
    const session = getNativePollingSession(sessionKey);
    if (!session) {
      return { status: 'idle' };
    }
    touchNativePollingSession(sessionKey, session);

    if (session.pendingRefetch) {
      return { status: 'refetch' };
    }

    if (sincePushCount !== undefined) {
      if (session.hydratedDetail) {
        const immediate = slicePolledDeltaFromDetail(session.hydratedDetail, sincePushCount);
        if (immediate) {
          return immediate;
        }
        if (
          sincePushCount > session.hydratedDetail.pushes.length &&
          (session.hydratedDetail.commentMode === 'nest' || session.replacedAfterRefetch)
        ) {
          return { status: 'refetch' };
        }
      } else if (sincePushCount > 0 || session.offset > session.htmlOffset) {
        return { status: 'refetch' };
      }
    }

    const flightKey = sessionKey;
    const existing = inFlightNativePolls.get(flightKey);
    let entry: CoalescedPollEntry<NativeArticlePollingSession, PollArticlePushesResult>;
    if (existing && existing.session === session) {
      entry = existing;
    } else {
      if (existing) {
        inFlightNativePolls.delete(flightKey);
        existing.controller.abort();
      }
      const controller = new AbortController();
      const created: CoalescedPollEntry<NativeArticlePollingSession, PollArticlePushesResult> = {
        session,
        controller,
        timeoutMs: clampedTimeoutMs,
        waiters: 0,
        promise: Promise.resolve({ status: 'idle' }),
      };
      inFlightNativePolls.set(flightKey, created);
      created.promise = runNativeUpstreamPoll({
        board,
        cleanId,
        sessionKey,
        session,
        over18,
        longPoll,
        timeoutMs: clampedTimeoutMs,
        signal: controller.signal,
      }).finally(() => {
        if (inFlightNativePolls.get(flightKey) === created) {
          inFlightNativePolls.delete(flightKey);
        }
      });
      entry = created;
    }

    const upstream = await awaitCoalescedPoll(entry, clampedTimeoutMs, signal, { status: 'timeout' });

    if (sincePushCount === undefined) {
      return upstream;
    }

    const latest = getNativePollingSession(sessionKey);
    if (latest?.pendingRefetch || upstream.status === 'refetch') {
      return { status: 'refetch' };
    }
    if (latest?.hydratedDetail) {
      const delta = slicePolledDeltaFromDetail(latest.hydratedDetail, sincePushCount);
      if (delta) {
        return delta;
      }
      if (latest !== session && (latest.replacedAfterRefetch || sincePushCount > latest.hydratedDetail.pushes.length)) {
        return { status: 'refetch' };
      }
      if (sincePushCount > latest.hydratedDetail.pushes.length && latest.hydratedDetail.commentMode === 'nest') {
        return { status: 'refetch' };
      }
      if (upstream.status === 'error' || upstream.status === 'timeout') {
        return upstream;
      }
      if (sincePushCount > latest.hydratedDetail.pushes.length && upstream.status === 'updated') {
        return upstream;
      }
      return { status: 'idle' };
    }
    if (upstream.status === 'error' || upstream.status === 'timeout') {
      return upstream;
    }
    if (upstream.status === 'updated' && (upstream.basePushCount ?? 0) > sincePushCount) {
      return { status: 'refetch' };
    }
    if (latest && !latest.hydratedDetail && latest.offset > latest.htmlOffset) {
      return { status: 'refetch' };
    }
    return upstream;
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

  if (isNativeApp()) {
    const path = `/bbs/${encodeURIComponent(board)}/${encodeURIComponent(cleanId)}.html`;
    const fullCached = cacheGet<ArticleDetail>(getNativeArticleCacheKey(board, cleanId, over18));
    if (fullCached) return fullCached;

    const { status, body } = await nativeFetchHtml(path, over18, {
      maxBytes: ARTICLE_PREVIEW_MAX_BYTES,
      signal,
    });
    if (status === 404) {
      evictNativeArticleEntry(board, cleanId, true);
      throw new Error('HTTP 404');
    }
    if (status >= 400) throw new Error(`HTTP ${status}`);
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

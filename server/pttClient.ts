import { createAbortError, isAbortError } from '../shared/abort.js';
import { isValidArticleId, isValidBoardName } from '../shared/aid.js';
import { isOver18Html, isValidClassId, PTT_ROOT_CLASS_ID } from '../shared/pttParserCore.js';
import { isHardOver18Html } from '../shared/pttHtmlParser.js';
import { extractHttpStatus, isPttRateLimitStatus } from '../shared/pttHttpCircuit.js';
import { withTransientHttpRetry } from '../shared/httpRetry.js';
import { LruTtlCache } from '../shared/ttlCache.js';
import {
  getBoardHotSearchQuery,
  prioritizeFavoriteBoards,
  rankHotArticles,
  selectHotScanBoards,
  type HotScanMode,
} from '../shared/hotRank.js';
import {
  appendCacheBuster,
  ARTICLE_PREVIEW_MAX_BYTES,
  extractArticlePollingMeta,
  isArticleLikelyStale,
} from '../shared/polling.js';
import {
  createPttPollingClient,
  type PollArticlePushesResult,
} from '../shared/pttPollingClient.js';
import type {
  ArticleDetail,
  ArticleSummary,
  BoardClassResponse,
  BoardInfo,
  BoardPageResponse,
  HotArticlesMode,
  HotArticlesResponse,
} from '../shared/types.js';
import {
  parseArticle,
  parseBoardClass,
  parseBoardPage,
  parseHotBoards,
  parsePushDelta,
} from './pttParser.js';

const PTT_BASE = 'https://www.ptt.cc';
const MAX_HTTP_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

export function isAllowedPttUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'www.ptt.cc' &&
      !parsed.username &&
      !parsed.password &&
      !parsed.port
    );
  } catch {
    return false;
  }
}

const cache = new LruTtlCache<string, unknown>({ maxEntries: 200 });

function cacheGet<T>(key: string): T | null {
  const value = cache.get(key);
  return value === undefined ? null : (value as T);
}

function decodeTruncatedUtf8(bytes: Uint8Array): string {
  let end = bytes.byteLength;
  if (end > 0) {
    let cont = 0;
    while (cont < 3 && end - 1 - cont > 0 && (bytes[end - 1 - cont] & 0xc0) === 0x80) {
      cont++;
    }
    const leadIdx = end - 1 - cont;
    const lead = bytes[leadIdx];
    let expected = 1;
    if ((lead & 0x80) === 0) expected = 1;
    else if ((lead & 0xe0) === 0xc0) expected = 2;
    else if ((lead & 0xf0) === 0xe0) expected = 3;
    else if ((lead & 0xf8) === 0xf0) expected = 4;
    if (cont + 1 < expected) {
      end = leadIdx;
    }
  }
  return new TextDecoder('utf-8').decode(end === bytes.byteLength ? bytes : bytes.subarray(0, end));
}

async function readBoundedResponseText(
  res: Response,
  controller: AbortController,
  maxBytes = MAX_HTTP_BYTES,
  truncateOnLimit = false,
): Promise<string> {
  if (!truncateOnLimit) {
    const contentLength = Number(res.headers.get('content-length') || '');
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      controller.abort();
      throw new Error('PTT 回應超過安全大小限制');
    }
  }
  if (!res.body) {
    const text = await res.text();
    const buf = Buffer.from(text, 'utf8');
    if (buf.byteLength > maxBytes) {
      if (truncateOnLimit) {
        return decodeTruncatedUtf8(buf.subarray(0, maxBytes));
      }
      throw new Error('PTT 回應超過安全大小限制');
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > maxBytes) {
        if (truncateOnLimit) {
          const remaining = maxBytes - total;
          if (remaining > 0) {
            chunks.push(value.subarray(0, remaining));
            total += remaining;
          }
          await reader.cancel().catch(() => {});
          controller.abort();
          break;
        }
        controller.abort();
        throw new Error('PTT 回應超過安全大小限制');
      }
      chunks.push(value);
      total += value.byteLength;
      if (truncateOnLimit && total >= maxBytes) {
        await reader.cancel().catch(() => {});
        controller.abort();
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return truncateOnLimit ? decodeTruncatedUtf8(merged) : new TextDecoder('utf-8').decode(merged);
}

const MAX_SERVER_POLLING_SESSIONS = 200;

const serverPolling = createPttPollingClient({
  maxSessions: MAX_SERVER_POLLING_SESSIONS,
  fetch: async (path, over18, opts) => {
    const res = await fetchPttHtml(path, over18, {
      noCache: false,
      noStore: true,
      cacheBust: false,
      headers: opts.headers,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    });
    return {
      status: res.status,
      body: res.html,
      lastModified: res.lastModified,
      etag: res.etag,
    };
  },
  classifyPollError: (err) => (isAbortError(err) ? 'timeout' : 'error'),
  parsePushDelta,
  onDetailUpdated: (board, cleanId, over18, detail) => {
    cache.set(getArticleCacheKey(board, cleanId, over18), detail, 15_000);
  },
  onInvalidateArticleCache: (board, cleanId) => {
    cache.delete(getArticleCacheKey(board, cleanId, true));
    cache.delete(getArticleCacheKey(board, cleanId, false));
  },
});

function getBoardCacheKey(board: string, suffix: string, over18: boolean): string {
  return `board:/bbs/${encodeURIComponent(board.trim().toLowerCase())}/${suffix}:over18=${over18 ? 1 : 0}`;
}

function getArticleCacheKey(board: string, cleanId: string, over18: boolean): string {
  return `article:/bbs/${encodeURIComponent(board.trim().toLowerCase())}/${encodeURIComponent(cleanId.trim().toLowerCase())}.html:over18=${over18 ? 1 : 0}`;
}

function evictServerArticleCacheAndSession(board: string, cleanId: string): void {
  cache.delete(getArticleCacheKey(board, cleanId, true));
  cache.delete(getArticleCacheKey(board, cleanId, false));
  serverPolling.evictArticle(board, cleanId);
}

export function clearServerPttCacheForTests(): void {
  cache.clear();
  serverPolling.clearAll();
}

async function fetchPttHtml(
  path: string,
  over18: boolean,
  opts: {
    noCache?: boolean;
    noStore?: boolean;
    cacheBust?: boolean;
    timeoutMs?: number;
    maxBytes?: number;
    truncateOnLimit?: boolean;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    retryOnTransient5xx?: boolean;
  } = {},
): Promise<{ status: number; html: string; lastModified: string | null; etag: string | null }> {
  const {
    noCache = false,
    noStore = noCache,
    cacheBust = noCache,
    timeoutMs = 12_000,
    maxBytes = MAX_HTTP_BYTES,
    truncateOnLimit = false,
    headers: extraHeaders,
    signal: externalSignal,
    retryOnTransient5xx = false,
  } = opts;
  const runOnce = async () => {
    const headers: Record<string, string> = {
      'User-Agent': USER_AGENT,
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
    let currentUrl = `${PTT_BASE}${targetPath}`;
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let res = await fetch(currentUrl, {
        headers,
        redirect: 'manual',
        signal: controller.signal,
        ...(noStore ? { cache: 'no-store' as const } : {}),
      });

      let redirects = 0;
      while (isRedirectStatus(res.status)) {
        const location = res.headers.get('location');
        if (!location) break;
        if (++redirects > MAX_REDIRECTS) {
          await res.body?.cancel().catch(() => {});
          throw new Error('PTT 重新導向次數過多');
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          await res.body?.cancel().catch(() => {});
          throw new Error('PTT 重新導向網址無效');
        }
        if (!isAllowedPttUrl(nextUrl)) {
          await res.body?.cancel().catch(() => {});
          throw new Error('已封鎖導向至非 PTT 網域的重新導向');
        }
        await res.body?.cancel().catch(() => {});
        currentUrl = nextUrl;
        res = await fetch(currentUrl, {
          headers,
          redirect: 'manual',
          signal: controller.signal,
          ...(noStore ? { cache: 'no-store' as const } : {}),
        });
      }

      const html = await readBoundedResponseText(res, controller, maxBytes, truncateOnLimit);
      return {
        status: res.status,
        html,
        lastModified: res.headers.get('last-modified'),
        etag: res.headers.get('etag'),
      };
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  };
  return retryOnTransient5xx ? withTransientHttpRetry(runOnce, { signal: externalSignal }) : runOnce();
}

function makeHttpStatusError(message: string, status: number): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

export async function getHotBoards(refresh = false): Promise<BoardInfo[]> {
  const cacheKey = 'hotboards';
  if (!refresh) {
    const cached = cacheGet<BoardInfo[]>(cacheKey);
    if (cached) return cached;
  }
  const { status, html } = await fetchPttHtml('/bbs/hotboards.html', true, {
    noCache: refresh,
    retryOnTransient5xx: true,
  });
  if (status >= 400) {
    throw makeHttpStatusError(`PTT 回傳錯誤狀態碼 (${status})`, status);
  }
  const boards = parseHotBoards(html);
  if (boards.length > 0) {
    cache.set(cacheKey, boards, 30_000);
  }
  return boards;
}

const BOARD_CLASS_CACHE_TTL_MS = 20 * 60_000;

export async function getBoardClass(
  classId: number = PTT_ROOT_CLASS_ID,
  refresh = false,
): Promise<BoardClassResponse> {
  if (!isValidClassId(classId)) {
    throw new Error('無效的分類代碼');
  }
  const cacheKey = `cls:${classId}`;
  if (!refresh) {
    const cached = cacheGet<BoardClassResponse>(cacheKey);
    if (cached) return cached;
  }
  const { status, html } = await fetchPttHtml(`/cls/${classId}`, true, {
    noCache: refresh,
    retryOnTransient5xx: true,
  });
  if (status === 404) {
    cache.delete(cacheKey);
    throw new Error(`找不到分類目錄 (#${classId})`);
  }
  if (status >= 400) {
    throw makeHttpStatusError(`PTT 回傳錯誤狀態碼 (${status})`, status);
  }
  const parsed = parseBoardClass(html, classId);
  cache.set(cacheKey, parsed, parsed.entries.length > 0 ? BOARD_CLASS_CACHE_TTL_MS : 60_000);
  return parsed;
}

export async function getBoardArticles(options: {
  board: string;
  page?: number | null;
  query?: string | null;
  over18?: boolean;
  refresh?: boolean;
}): Promise<BoardPageResponse> {
  const { board, page = null, query = null, over18 = true, refresh = false } = options;
  if (!isValidBoardName(board)) {
    throw new Error('無效的看板名稱');
  }

  const trimmedQuery = query?.trim() || null;
  let suffix: string;
  if (trimmedQuery) {
    const params = new URLSearchParams({ q: trimmedQuery });
    if (page && page > 0) params.set('page', String(page));
    suffix = `search?${params.toString()}`;
  } else if (page && page > 0) {
    suffix = `index${page}.html`;
  } else {
    suffix = 'index.html';
  }

  const path = `/bbs/${encodeURIComponent(board)}/${suffix}`;
  const cacheKey = getBoardCacheKey(board, suffix, over18);
  if (!refresh) {
    const cached = cacheGet<BoardPageResponse>(cacheKey);
    if (cached) return cached;
  }

  const { status, html } = await fetchPttHtml(path, over18, {
    noCache: refresh,
    retryOnTransient5xx: true,
  });
  if (status === 404) {
    cache.delete(cacheKey);
    throw makeHttpStatusError(`找不到看板「${board}」或該頁不存在`, 404);
  }
  if (status >= 400) {
    throw makeHttpStatusError(`PTT 回傳錯誤狀態碼 (${status})`, status);
  }

  const data = parseBoardPage(html, board, trimmedQuery, page, over18);
  if (!data.requiresOver18 && html.includes('r-list-container')) {
    const isRecommendFirstPage = Boolean(
      trimmedQuery && /^recommend:\d+$/i.test(trimmedQuery) && !(page && page > 0),
    );
    cache.set(cacheKey, data, isRecommendFirstPage ? 30_000 : 10_000);
  }
  return data;
}

export async function getArticleDetail(options: {
  board: string;
  articleId: string;
  over18?: boolean;
  refresh?: boolean;
  expectedPushScore?: number;
  signal?: AbortSignal;
}): Promise<ArticleDetail> {
  const { board, articleId, over18 = true, refresh = false, expectedPushScore, signal } = options;
  if (!isValidBoardName(board)) {
    throw new Error('無效的看板名稱');
  }
  const cleanId = articleId.replace(/\.html$/i, '').trim();
  if (!isValidArticleId(cleanId)) {
    throw new Error('無效的文章編號');
  }

  const path = `/bbs/${encodeURIComponent(board)}/${encodeURIComponent(cleanId)}.html`;
  const cacheKey = getArticleCacheKey(board, cleanId, over18);
  const sessionKey = serverPolling.getSessionKey(board, cleanId, over18);

  if (!refresh) {
    const cached = cacheGet<ArticleDetail>(cacheKey);
    if (cached && !isArticleLikelyStale(cached, expectedPushScore)) {
      return cached;
    }
  }

  const startGen = serverPolling.getSessionGen(sessionKey);
  const { status, html } = await fetchPttHtml(path, over18, {
    noCache: refresh,
    retryOnTransient5xx: true,
    signal,
  });
  if (status === 404) {
    evictServerArticleCacheAndSession(board, cleanId);
    throw makeHttpStatusError('文章不存在或已被刪除', 404);
  }
  if (status >= 400) {
    throw makeHttpStatusError(`PTT 回傳錯誤狀態碼 (${status})`, status);
  }

  if (isHardOver18Html(html) || (!over18 && isOver18Html(html))) {
    return parseArticle(html, board, cleanId, over18);
  }
  if (!html.includes('main-content')) {
    return parseArticle(html, board, cleanId, over18);
  }

  let detail: ArticleDetail;
  let effectivePollUrl: string | null = null;
  let effectiveLongPollUrl: string | null = null;
  let effectiveOffset = 0;
  let htmlOffset = 0;
  let hydratedLiveSize: number | null = null;
  let hydratedRewritten = false;
  let effectiveLastModified: string | null = null;
  let effectiveEtag: string | null = null;

  if (refresh) {
    const hydrated = await serverPolling.hydrateArticleHtml(html, over18, {
      timeoutMs: 2_500,
      signal,
    });
    detail = parseArticle(hydrated.html, board, cleanId, over18);
    effectivePollUrl = hydrated.pollUrl;
    effectiveLongPollUrl = hydrated.longPollUrl;
    effectiveOffset = hydrated.offset;
    htmlOffset = hydrated.htmlOffset;
    hydratedLiveSize = hydrated.liveSize;
    hydratedRewritten = hydrated.rewritten;
    effectiveLastModified = hydrated.lastModified;
    effectiveEtag = hydrated.etag;
  } else {
    const preParsed = parseArticle(html, board, cleanId, over18);
    if (isArticleLikelyStale(preParsed, expectedPushScore)) {
      const hydrated = await serverPolling.hydrateArticleHtml(html, over18, {
        timeoutMs: 2_500,
        signal,
      });
      detail =
        hydrated.html !== html ? parseArticle(hydrated.html, board, cleanId, over18) : preParsed;
      effectivePollUrl = hydrated.pollUrl;
      effectiveLongPollUrl = hydrated.longPollUrl;
      effectiveOffset = hydrated.offset;
      htmlOffset = hydrated.htmlOffset;
      hydratedLiveSize = hydrated.liveSize;
      hydratedRewritten = hydrated.rewritten;
      effectiveLastModified = hydrated.lastModified;
      effectiveEtag = hydrated.etag;
    } else {
      detail = preParsed;
      const meta = extractArticlePollingMeta(html);
      if (meta) {
        effectivePollUrl = meta.pollUrl;
        effectiveLongPollUrl = meta.longPollUrl;
        effectiveOffset = meta.offset;
        htmlOffset = meta.offset;
      }
    }
  }

  if (serverPolling.getSessionGen(sessionKey) !== startGen) {
    return detail;
  }

  detail = serverPolling.reconcileAndStoreSession({
    sessionKey,
    detail,
    pollUrl: effectivePollUrl,
    longPollUrl: effectiveLongPollUrl,
    offset: effectiveOffset,
    htmlOffset,
    liveSize: hydratedLiveSize,
    rewritten: hydratedRewritten,
    lastModified: effectiveLastModified,
    etag: effectiveEtag,
    refresh,
  });
  cache.set(cacheKey, detail, 15_000);
  return detail;
}

/**
 * Bandwidth-saving preview fetch for Web Hot Articles thumbnails.
 * Caps the upstream HTML stream at 48 KB (matching native `PttNative.httpGet` `maxBytes`)
 * without polluting the full article cache or polling sessions.
 */
export async function getArticlePreviewDetail(options: {
  board: string;
  articleId: string;
  over18?: boolean;
  maxBytes?: number;
  signal?: AbortSignal;
}): Promise<ArticleDetail> {
  const { board, articleId, over18 = true, maxBytes = ARTICLE_PREVIEW_MAX_BYTES, signal } = options;
  if (!isValidBoardName(board)) {
    throw new Error('無效的看板名稱');
  }
  const cleanId = articleId.replace(/\.html$/i, '').trim();
  if (!isValidArticleId(cleanId)) {
    throw new Error('無效的文章編號');
  }

  const cacheKey = getArticleCacheKey(board, cleanId, over18);
  const fullCached = cacheGet<ArticleDetail>(cacheKey);
  if (fullCached) {
    return fullCached;
  }

  const effectiveMaxBytes = Math.max(
    4_096,
    Math.min(Number.isFinite(maxBytes) ? Math.floor(maxBytes) : ARTICLE_PREVIEW_MAX_BYTES, ARTICLE_PREVIEW_MAX_BYTES),
  );
  const path = `/bbs/${encodeURIComponent(board)}/${encodeURIComponent(cleanId)}.html`;
  const { status, html } = await fetchPttHtml(path, over18, {
    maxBytes: effectiveMaxBytes,
    truncateOnLimit: true,
    signal,
  });
  if (status === 404) {
    evictServerArticleCacheAndSession(board, cleanId);
    throw makeHttpStatusError('文章不存在或已被刪除', 404);
  }
  if (status >= 400) {
    throw makeHttpStatusError(`PTT 回傳錯誤狀態碼 (${status})`, status);
  }
  if (!html.includes('main-content') && !isHardOver18Html(html) && (over18 || !isOver18Html(html))) {
    throw makeHttpStatusError('PTT 回傳異常頁面內容，請稍後再試', 502);
  }
  return parseArticle(html, board, cleanId, over18);
}

export type ServerPollArticleResult = PollArticlePushesResult;

export async function pollArticlePushes(options: {
  board: string;
  articleId: string;
  over18?: boolean;
  longPoll?: boolean;
  timeoutMs?: number;
  sincePushCount?: number;
  signal?: AbortSignal;
}): Promise<ServerPollArticleResult> {
  const {
    board,
    articleId,
    over18 = true,
    longPoll = false,
    timeoutMs = longPoll ? 22_000 : 2_500,
    sincePushCount: rawSincePushCount,
    signal,
  } = options;
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (!isValidBoardName(board)) {
    throw new Error('無效的看板名稱');
  }
  const cleanId = articleId.replace(/\.html$/i, '').trim();
  if (!isValidArticleId(cleanId)) {
    throw new Error('無效的文章編號');
  }

  const sincePushCount =
    rawSincePushCount !== undefined &&
    Number.isInteger(rawSincePushCount) &&
    rawSincePushCount >= 0
      ? rawSincePushCount
      : undefined;

  const sessionKey = serverPolling.getSessionKey(board, cleanId, over18);
  let session = serverPolling.getSession(sessionKey);
  if (!session) {
    await getArticleDetail({ board, articleId: cleanId, over18, refresh: false, signal });
    if (signal?.aborted) {
      throw createAbortError();
    }
    session = serverPolling.getSession(sessionKey);
    if (!session) {
      return { status: 'idle' };
    }
  }

  const clampedTimeout = Number.isFinite(timeoutMs)
    ? Math.max(1_000, Math.min(timeoutMs, 28_000))
    : 20_000;
  return serverPolling.pollSession({
    board,
    cleanId,
    over18,
    longPoll,
    timeoutMs: clampedTimeout,
    sincePushCount,
    signal,
  });
}

const HOT_ARTICLES_TTL_MS = 180_000;
const HOT_CONCURRENCY = 6;

export async function getHotArticles(options: {
  mode: HotScanMode;
  favorites?: string[];
  over18?: boolean;
  refresh?: boolean;
}): Promise<HotArticlesResponse> {
  const { mode, favorites = [], over18 = true, refresh = false } = options;
  const responseMode: HotArticlesMode = mode === 'favorites' ? 'favorites' : 'all';

  let hotBoards: BoardInfo[] = [];
  try {
    hotBoards = await getHotBoards(false);
  } catch {
    hotBoards = [];
  }

  const cleanFavs = prioritizeFavoriteBoards(favorites, hotBoards).slice(0, 20);
  const favKey =
    mode === 'favorites' || mode === 'unified'
      ? cleanFavs.map((f) => f.toLowerCase()).sort().join(',')
      : '';
  const cacheKey = `hot-articles:${mode}:over18=${over18 ? 1 : 0}:fav=${favKey}`;

  if (!refresh) {
    const cached = cacheGet<HotArticlesResponse>(cacheKey);
    if (cached) return cached;
  }

  const targetBoards = selectHotScanBoards({ mode, hotBoards, favorites: cleanFavs });
  if (targetBoards.length === 0) {
    return {
      mode: responseMode,
      articles: [],
      scannedBoards: [],
      skippedOver18Boards: [],
      failedBoards: [],
      updatedAt: Date.now(),
    };
  }

  const boardNuserMap = new Map<string, number>();
  for (const b of hotBoards) {
    boardNuserMap.set(b.name.toLowerCase(), b.nuser);
  }
  const favoriteSet = new Set(cleanFavs.map((f) => f.toLowerCase()));

  const collected: ArticleSummary[] = [];
  const scannedBoards: string[] = [];
  const skippedOver18Boards: string[] = [];
  const failedBoards: string[] = [];

  let rateLimitedStatus: number | null = null;
  for (let i = 0; i < targetBoards.length; i += HOT_CONCURRENCY) {
    if (rateLimitedStatus !== null) {
      failedBoards.push(...targetBoards.slice(i));
      break;
    }
    const batch = targetBoards.slice(i, i + HOT_CONCURRENCY);
    await Promise.all(
      batch.map(async (board) => {
        try {
          const isFav = favoriteSet.has(board.toLowerCase());
          const query = getBoardHotSearchQuery(board, boardNuserMap, isFav);
          const page = await getBoardArticles({
            board,
            query,
            over18,
            refresh,
          });
          if (page.requiresOver18) {
            skippedOver18Boards.push(board);
            return;
          }
          scannedBoards.push(board);
          collected.push(...page.articles);
        } catch (err) {
          failedBoards.push(board);
          const st = extractHttpStatus(err);
          if (isPttRateLimitStatus(st)) {
            rateLimitedStatus = st;
          }
        }
      }),
    );
  }

  if (scannedBoards.length === 0 && skippedOver18Boards.length === 0 && failedBoards.length > 0) {
    if (rateLimitedStatus !== null) {
      throw makeHttpStatusError('PTT 目前連線忙碌或限流，請稍後重試', rateLimitedStatus);
    }
    throw new Error('無法連線至 PTT 彙整熱門文章，請稍後重試');
  }

  const result: HotArticlesResponse = {
    mode: responseMode,
    articles: rankHotArticles(collected, {
      mode,
      boardNuserMap,
      favoriteBoards: cleanFavs,
    }),
    scannedBoards,
    skippedOver18Boards,
    failedBoards,
    updatedAt: Date.now(),
  };

  const isDegradedPartial = failedBoards.length > scannedBoards.length;
  cache.set(cacheKey, result, isDegradedPartial ? 15_000 : HOT_ARTICLES_TTL_MS);
  return result;
}

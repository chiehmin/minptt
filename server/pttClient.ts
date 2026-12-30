import { createAbortError, isAbortError } from '../shared/abort.js';
import { isValidArticleId, isValidBoardName } from '../shared/aid.js';
import { isValidClassId, PTT_ROOT_CLASS_ID } from '../shared/pttParserCore.js';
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
} from '../shared/polling.js';
import { mergeBbsTailPushes } from '../shared/bbsTailPushes.js';
import type {
  ArticleDetail,
  ArticleSummary,
  BoardClassResponse,
  BoardInfo,
  BoardPageResponse,
  HotArticlesMode,
  HotArticlesResponse,
  MediaItem,
  PushItem,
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

interface ServerArticlePollingSession {
  pollUrl: string;
  longPollUrl: string;
  offset: number;
  htmlOffset: number;
  lastModified: string | null;
  etag: string | null;
  authorId: string;
  hydratedDetail: ArticleDetail | null;
  pendingRefetch: boolean;
  replacedAfterRefetch: boolean;
  updatedAt: number;
}

const MAX_SERVER_POLLING_SESSIONS = 200;
const SERVER_POLLING_SESSION_IDLE_TTL_MS = 20 * 60_000;
const serverPollingSessions = new LruTtlCache<string, ServerArticlePollingSession>({
  maxEntries: MAX_SERVER_POLLING_SESSIONS,
  defaultTtlMs: SERVER_POLLING_SESSION_IDLE_TTL_MS,
});
let nextServerPollingGen = 1;
let serverPollingEpoch = 0;
const serverPollingSessionGen = new LruTtlCache<string, number>({ maxEntries: 512 });
const inFlightServerPolls = new Map<
  string,
  CoalescedPollEntry<ServerArticlePollingSession, ServerPollArticleResult>
>();

function getServerPollingSessionGen(key: string): number {
  return serverPollingSessionGen.get(key) ?? serverPollingEpoch;
}

function bumpServerPollingSessionGen(key: string): void {
  serverPollingSessionGen.set(key, nextServerPollingGen++);
}

function getBoardCacheKey(board: string, suffix: string, over18: boolean): string {
  return `board:/bbs/${encodeURIComponent(board.trim().toLowerCase())}/${suffix}:over18=${over18 ? 1 : 0}`;
}

function getArticleCacheKey(board: string, cleanId: string, over18: boolean): string {
  return `article:/bbs/${encodeURIComponent(board.trim().toLowerCase())}/${encodeURIComponent(cleanId.trim().toLowerCase())}.html:over18=${over18 ? 1 : 0}`;
}

function getPollingSessionKey(board: string, articleId: string, over18: boolean): string {
  return `${board.trim().toLowerCase()}:${articleId.trim().toLowerCase()}:over18=${over18 ? 1 : 0}`;
}

function getServerPollingSession(key: string): ServerArticlePollingSession | undefined {
  const session = serverPollingSessions.get(key);
  if (!session) return undefined;
  if (Date.now() - session.updatedAt > SERVER_POLLING_SESSION_IDLE_TTL_MS) {
    serverPollingSessions.delete(key);
    return undefined;
  }
  return session;
}

function touchServerPollingSession(key: string, session: ServerArticlePollingSession): void {
  session.updatedAt = Date.now();
  serverPollingSessions.set(key, session, SERVER_POLLING_SESSION_IDLE_TTL_MS);
}

function setServerPollingSession(key: string, session: ServerArticlePollingSession): void {
  bumpServerPollingSessionGen(key);
  serverPollingSessions.set(key, session, SERVER_POLLING_SESSION_IDLE_TTL_MS);
}

function deleteServerPollingSession(key: string): void {
  bumpServerPollingSessionGen(key);
  serverPollingSessions.delete(key);
}

function clearInFlightServerPollsForSession(sessionKey: string): void {
  const entry = inFlightServerPolls.get(sessionKey);
  if (entry) {
    inFlightServerPolls.delete(sessionKey);
    entry.controller.abort();
  }
}

function evictServerArticleCacheAndSession(board: string, cleanId: string): void {
  cache.delete(getArticleCacheKey(board, cleanId, true));
  cache.delete(getArticleCacheKey(board, cleanId, false));
  for (const over18 of [true, false]) {
    const sessionKey = getPollingSessionKey(board, cleanId, over18);
    deleteServerPollingSession(sessionKey);
    clearInFlightServerPollsForSession(sessionKey);
  }
}

export function clearServerPttCacheForTests(): void {
  cache.clear();
  serverPollingSessions.clear();
  serverPollingSessionGen.clear();
  serverPollingEpoch = nextServerPollingGen++;
  inFlightServerPolls.clear();
}

const createServerAbortError = createAbortError;
const isAbortLikeError = isAbortError;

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

async function fetchPollingDeltaPayload(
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
    const pollRes = await fetchPttHtml(deltaPath, over18, {
      noCache: false,
      noStore: true,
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
      const parsed = JSON.parse(pollRes.html) as PollDeltaPayload;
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
 * www.ptt.cc serves article HTML with `Cache-Control: max-age=900s, public` and delivers
 * newly arrived pushes via `#article-polling` (`/v1/longpoll` + `/poll/...`).
 * Hydrating the delta ensures opened & refreshed articles reflect live pushes immediately.
 */
async function hydrateLiveArticlePushes(
  html: string,
  over18: boolean,
  timeoutMs = 2_500,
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
    const lpRes = await fetchPttHtml(meta.longPollUrl, over18, {
      noCache: false,
      noStore: true,
      cacheBust: false,
      headers: buildLongPollHeaders(),
      timeoutMs,
    });
    if (lpRes.status === 200) {
      const lp = JSON.parse(lpRes.html) as LongPollPayload;
      if (typeof lp.size === 'number' && Number.isFinite(lp.size)) {
        liveSize = lp.size;
      }
      if (typeof lp.size === 'number' && lp.size > meta.offset && lp.sig) {
        const { payload } = await fetchPollingDeltaPayload(
          meta.pollUrl,
          lp.size,
          lp.sig,
          over18,
          lp.cacheKey,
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
  } catch {
    // Graceful fallback: keep static HTML snapshot when longpoll is dormant or times out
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
    throw new Error(`PTT 回傳錯誤狀態碼 (${status})`);
  }
  const boards = parseHotBoards(html);
  cache.set(cacheKey, boards, 30_000);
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
    throw new Error(`PTT 回傳錯誤狀態碼 (${status})`);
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
    throw new Error(`找不到看板「${board}」或該頁不存在`);
  }
  if (status >= 400) {
    throw new Error(`PTT 回傳錯誤狀態碼 (${status})`);
  }

  const data = parseBoardPage(html, board, trimmedQuery, page, over18);
  if (!data.requiresOver18) {
    cache.set(cacheKey, data, 10_000);
  }
  return data;
}

export async function getArticleDetail(options: {
  board: string;
  articleId: string;
  over18?: boolean;
  refresh?: boolean;
  expectedPushScore?: number;
}): Promise<ArticleDetail> {
  const { board, articleId, over18 = true, refresh = false, expectedPushScore } = options;
  if (!isValidBoardName(board)) {
    throw new Error('無效的看板名稱');
  }
  const cleanId = articleId.replace(/\.html$/i, '').trim();
  if (!isValidArticleId(cleanId)) {
    throw new Error('無效的文章編號');
  }

  const path = `/bbs/${encodeURIComponent(board)}/${encodeURIComponent(cleanId)}.html`;
  const cacheKey = getArticleCacheKey(board, cleanId, over18);
  const sessionKey = getPollingSessionKey(board, cleanId, over18);

  if (!refresh) {
    const cached = cacheGet<ArticleDetail>(cacheKey);
    if (cached && !isArticleLikelyStale(cached, expectedPushScore)) {
      return cached;
    }
  }

  const startGen = getServerPollingSessionGen(sessionKey);
  const { status, html } = await fetchPttHtml(path, over18, {
    noCache: refresh,
    retryOnTransient5xx: true,
  });
  if (status === 404) {
    evictServerArticleCacheAndSession(board, cleanId);
    throw new Error('文章不存在或已被刪除');
  }
  if (status >= 400) {
    throw new Error(`PTT 回傳錯誤狀態碼 (${status})`);
  }

  const preParsed = parseArticle(html, board, cleanId, over18);
  const needsInlineHydration =
    refresh || isArticleLikelyStale(preParsed, expectedPushScore);

  let detail = preParsed;
  if (!preParsed.requiresOver18) {
    let effectivePollUrl: string | null = null;
    let effectiveLongPollUrl: string | null = null;
    let effectiveOffset = 0;
    let htmlOffset = 0;
    let hydratedLiveSize: number | null = null;
    let hydratedRewritten = false;
    let effectiveLastModified: string | null = null;
    let effectiveEtag: string | null = null;

    if (needsInlineHydration) {
      const hydrated = await hydrateLiveArticlePushes(html, over18, 2_500);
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
      const meta = extractArticlePollingMeta(html);
      if (meta) {
        effectivePollUrl = meta.pollUrl;
        effectiveLongPollUrl = meta.longPollUrl;
        effectiveOffset = meta.offset;
        htmlOffset = meta.offset;
      }
    }

    if (getServerPollingSessionGen(sessionKey) !== startGen) {
      return detail;
    }

    const prevSession = getServerPollingSession(sessionKey);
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

    // Prevent push regression when PTT's static HTML is still 900s-stale and nchan's ~3m buffer
    // expired, while skipping Nest articles and genuine shrinkage / explicit refetch rewrites.
    if (
      !isNestArticle &&
      !hasConfirmedShrinkOrRewrite &&
      prevSession &&
      prevSession.hydratedDetail &&
      htmlOffset <= prevSession.offset &&
      effectiveOffset < prevSession.offset &&
      prevSession.hydratedDetail.pushes.length > detail.pushes.length
    ) {
      const tailSlice = prevSession.hydratedDetail.pushes.slice(
        Math.max(0, detail.pushes.length - 20),
      );
      detail = mergeBbsTailPushes(detail, tailSlice).detail;
      effectivePollUrl = prevSession.pollUrl;
      effectiveOffset = prevSession.offset;
      effectiveLastModified = effectiveLastModified ?? prevSession.lastModified;
      effectiveEtag = effectiveEtag ?? prevSession.etag;
    }

    if (effectivePollUrl && effectiveLongPollUrl) {
      setServerPollingSession(sessionKey, {
        pollUrl: effectivePollUrl,
        longPollUrl: effectiveLongPollUrl,
        offset: effectiveOffset,
        htmlOffset,
        lastModified: effectiveLastModified,
        etag: effectiveEtag,
        authorId: detail.authorId,
        hydratedDetail: detail,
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
        clearInFlightServerPollsForSession(sessionKey);
      }
    } else if (prevSession) {
      deleteServerPollingSession(sessionKey);
      clearInFlightServerPollsForSession(sessionKey);
    }
    cache.set(cacheKey, detail, 15_000);
  }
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
    throw new Error('文章不存在或已被刪除');
  }
  if (status >= 400) {
    throw new Error(`PTT 回傳錯誤狀態碼 (${status})`);
  }
  return parseArticle(html, board, cleanId, over18);
}

export interface ServerPollArticleResult {
  status: 'updated' | 'idle' | 'timeout' | 'refetch' | 'error';
  basePushCount?: number;
  pushes?: PushItem[];
  media?: MediaItem[];
  totalPushes?: number;
}

function markServerSessionPendingRefetch(
  board: string,
  cleanId: string,
  session: ServerArticlePollingSession,
  lpRes: { lastModified: string | null; etag: string | null },
  lp: LongPollPayload,
): void {
  session.hydratedDetail = null;
  session.pendingRefetch = true;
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
  cache.delete(getArticleCacheKey(board, cleanId, true));
  cache.delete(getArticleCacheKey(board, cleanId, false));
}

async function runServerUpstreamPoll(params: {
  board: string;
  cleanId: string;
  sessionKey: string;
  session: ServerArticlePollingSession;
  over18: boolean;
  longPoll: boolean;
  timeoutMs: number;
  signal: AbortSignal;
}): Promise<ServerPollArticleResult> {
  const { board, cleanId, sessionKey, session, over18, longPoll, timeoutMs, signal } = params;
  touchServerPollingSession(sessionKey, session);

  const useCursor = longPoll && Boolean(session.lastModified);
  let lpRes: { status: number; html: string; lastModified: string | null; etag: string | null };
  try {
    lpRes = await fetchPttHtml(session.longPollUrl, over18, {
      noCache: false,
      noStore: true,
      cacheBust: false,
      headers: buildLongPollHeaders(
        useCursor ? { lastModified: session.lastModified, etag: session.etag } : undefined,
      ),
      timeoutMs,
      signal,
    });
  } catch (err) {
    if (signal.aborted) return { status: 'idle' };
    return { status: isAbortLikeError(err) ? 'timeout' : 'error' };
  }

  if (getServerPollingSession(sessionKey) !== session) {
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
    lp = JSON.parse(lpRes.html) as LongPollPayload;
  } catch {
    return { status: 'idle' };
  }

  const pollStartOffset = session.offset;
  if (typeof lp.size !== 'number' || !Number.isFinite(lp.size)) {
    return { status: 'idle' };
  }
  if (shouldReloadArticleOnPollDelta(null, pollStartOffset, lp.size)) {
    markServerSessionPendingRefetch(board, cleanId, session, lpRes, lp);
    touchServerPollingSession(sessionKey, session);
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
    const deltaRes = await fetchPollingDeltaPayload(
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
    if (signal.aborted) return { status: 'idle' };
    return { status: isAbortLikeError(err) ? 'timeout' : 'error' };
  }

  if (
    getServerPollingSession(sessionKey) !== session ||
    lp.size <= session.offset ||
    session.offset !== pollStartOffset
  ) {
    return { status: 'idle' };
  }
  if (!payload) {
    return { status: deltaServerError ? 'error' : 'idle' };
  }
  if (payload.success === false) {
    markServerSessionPendingRefetch(board, cleanId, session, lpRes, lp);
    touchServerPollingSession(sessionKey, session);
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
  touchServerPollingSession(sessionKey, session);

  const contentHtml = typeof payload.contentHtml === 'string' ? payload.contentHtml : '';
  if (!contentHtml.trim()) {
    return { status: 'idle' };
  }

  const prevDetail = session.hydratedDetail;
  const basePushCount = prevDetail?.pushes.length ?? 0;
  const existingMediaUrls = new Set(prevDetail?.media.map((m) => m.url) ?? []);
  const { pushes, media } = parsePushDelta(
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
      const updatedDetail = appendPushesToArticleDetail(prevDetail, deduped.pushes, deduped.media);
      addedPushes = updatedDetail.pushes.slice(basePushCount);
      addedMedia = updatedDetail.media.slice(prevDetail.media.length);
      totalPushes = updatedDetail.pushes.length;
      session.hydratedDetail = updatedDetail;
    } else {
      const updatedDetail = appendPushesToArticleDetail(prevDetail, pushes, media);
      addedPushes = updatedDetail.pushes.slice(basePushCount);
      addedMedia = updatedDetail.media.slice(prevDetail.media.length);
      totalPushes = updatedDetail.pushes.length;
      session.hydratedDetail = updatedDetail;
    }
    cache.set(getArticleCacheKey(board, cleanId, over18), session.hydratedDetail, 15_000);
  }

  return {
    status: 'updated',
    basePushCount,
    pushes: addedPushes,
    media: addedMedia,
    totalPushes,
  };
}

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
    throw createServerAbortError();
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

  const sessionKey = getPollingSessionKey(board, cleanId, over18);
  let session = getServerPollingSession(sessionKey);
  if (!session) {
    await getArticleDetail({ board, articleId: cleanId, over18, refresh: false });
    if (signal?.aborted) {
      throw createServerAbortError();
    }
    session = getServerPollingSession(sessionKey);
    if (!session) {
      return { status: 'idle' };
    }
  }
  touchServerPollingSession(sessionKey, session);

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

  const clampedTimeout = Math.max(1_000, Math.min(timeoutMs, 28_000));
  const flightKey = sessionKey;
  const existing = inFlightServerPolls.get(flightKey);
  let entry: CoalescedPollEntry<ServerArticlePollingSession, ServerPollArticleResult>;
  if (existing && existing.session === session) {
    entry = existing;
  } else {
    if (existing) {
      inFlightServerPolls.delete(flightKey);
      existing.controller.abort();
    }
    const controller = new AbortController();
    const activeSession = session;
    const created: CoalescedPollEntry<ServerArticlePollingSession, ServerPollArticleResult> = {
      session: activeSession,
      controller,
      timeoutMs: clampedTimeout,
      waiters: 0,
      promise: Promise.resolve({ status: 'idle' }),
    };
    inFlightServerPolls.set(flightKey, created);
    created.promise = runServerUpstreamPoll({
      board,
      cleanId,
      sessionKey,
      session: activeSession,
      over18,
      longPoll,
      timeoutMs: clampedTimeout,
      signal: controller.signal,
    }).finally(() => {
      if (inFlightServerPolls.get(flightKey) === created) {
        inFlightServerPolls.delete(flightKey);
      }
    });
    entry = created;
  }

  const upstream = await awaitCoalescedPoll(entry, clampedTimeout, signal, { status: 'timeout' });

  if (sincePushCount === undefined) {
    return upstream;
  }

  const latest = getServerPollingSession(sessionKey);
  if (latest?.pendingRefetch || upstream.status === 'refetch') {
    return { status: 'refetch' };
  }
  if (latest?.hydratedDetail) {
    const delta = slicePolledDeltaFromDetail(latest.hydratedDetail, sincePushCount);
    if (delta) {
      return delta;
    }
    if (latest !== session) {
      if (
        latest.replacedAfterRefetch ||
        sincePushCount > latest.hydratedDetail.pushes.length
      ) {
        return { status: 'refetch' };
      }
    }
    if (
      sincePushCount > latest.hydratedDetail.pushes.length &&
      latest.hydratedDetail.commentMode === 'nest'
    ) {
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

  for (let i = 0; i < targetBoards.length; i += HOT_CONCURRENCY) {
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
        } catch {
          failedBoards.push(board);
        }
      }),
    );
  }

  if (scannedBoards.length === 0 && skippedOver18Boards.length === 0 && failedBoards.length > 0) {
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

  cache.set(cacheKey, result, HOT_ARTICLES_TTL_MS);
  return result;
}

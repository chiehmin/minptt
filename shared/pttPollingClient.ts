import { mergeBbsTailPushes } from './bbsTailPushes.js';
import { isPttRateLimitStatus } from './pttHttpCircuit.js';
import {
  appendPushesToArticleDetail,
  awaitCoalescedPoll,
  buildLongPollHeaders,
  buildPollingDeltaCandidates,
  buildRefollowPollUrl,
  dedupeNestPushesByFloor,
  extractArticlePollingMeta,
  isNestCommentArticle,
  isSafePttRelativePath,
  shouldReloadArticleOnPollDelta,
  slicePolledDeltaFromDetail,
  splicePollingContentHtml,
  type CoalescedPollEntry,
  type LongPollPayload,
  type PollDeltaPayload,
} from './polling.js';
import { LruTtlCache } from './ttlCache.js';
import type { ArticleDetail, MediaItem, PushItem } from './types.js';

export const DEFAULT_POLLING_SESSION_IDLE_TTL_MS = 20 * 60_000;
const MAX_POLLING_SESSION_GEN_ENTRIES = 512;

export interface ArticlePollingSession {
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

export interface PollArticlePushesResult {
  status: 'updated' | 'idle' | 'timeout' | 'refetch' | 'error';
  basePushCount?: number;
  pushes?: PushItem[];
  media?: MediaItem[];
  totalPushes?: number;
  /** Set only on HTTP 429 / 503 rate-limit or overload responses so batch callers can trip a breaker. */
  httpStatus?: number;
}

export interface PollingHttpResponse {
  status: number;
  body: string;
  lastModified: string | null;
  etag: string | null;
}

export interface HydratedArticleHtmlResult {
  html: string;
  /** Raw delta HTML spliced during hydration when `!rewritten`, allowing incremental parse. */
  deltaContentHtml?: string;
  pollUrl: string | null;
  longPollUrl: string | null;
  offset: number;
  htmlOffset: number;
  liveSize: number | null;
  rewritten: boolean;
  lastModified: string | null;
  etag: string | null;
  /** Set when upstream `/v1/longpoll` or `/poll` returned 403/429/503/520-526. */
  httpStatus?: number;
}

export interface PttPollingClientConfig {
  maxSessions: number;
  sessionIdleTtlMs?: number;
  fetch(
    path: string,
    over18: boolean,
    opts: {
      headers: Record<string, string>;
      timeoutMs: number;
      signal?: AbortSignal;
    },
  ): Promise<PollingHttpResponse>;
  /**
   * Classifies a non-aborted upstream poll error (when the shared upstream `signal` itself
   * was NOT aborted) into `'idle'`, `'timeout'`, or `'error'`.
   */
  classifyPollError(err: unknown): 'idle' | 'timeout' | 'error';
  /**
   * Optional predicate for errors that should propagate out of `hydrateArticleHtml` even when
   * `signal?.aborted` is false (e.g. a native transport abort without an internal timeout abort).
   */
  rethrowHydrateError?(err: unknown): boolean;
  parsePushDelta(
    contentHtml: string,
    authorId: string,
    startFloor: number,
    existingMediaUrls?: ReadonlySet<string>,
    existingMediaCount?: number,
  ): { pushes: PushItem[]; media: MediaItem[] };
  onDetailUpdated(board: string, cleanId: string, over18: boolean, detail: ArticleDetail): void;
  onInvalidateArticleCache(board: string, cleanId: string): void;
}

export interface PttPollingClient {
  getSessionKey(board: string, cleanId: string, over18: boolean): string;
  getSessionGen(sessionKey: string): number;
  getSession(sessionKey: string): ArticlePollingSession | undefined;
  touchSession(sessionKey: string, session: ArticlePollingSession): void;
  setSession(sessionKey: string, session: ArticlePollingSession): void;
  deleteSession(sessionKey: string): void;
  clearInFlightForSession(sessionKey: string): void;
  evictArticle(board: string, cleanId: string): void;
  clearAll(): void;
  hydrateArticleHtml(
    html: string,
    over18: boolean,
    opts?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<HydratedArticleHtmlResult>;
  reconcileAndStoreSession(params: {
    sessionKey: string;
    detail: ArticleDetail;
    pollUrl: string | null;
    longPollUrl: string | null;
    offset: number;
    htmlOffset: number;
    liveSize: number | null;
    rewritten: boolean;
    lastModified: string | null;
    etag: string | null;
    refresh: boolean;
  }): ArticleDetail;
  pollSession(params: {
    board: string;
    cleanId: string;
    over18: boolean;
    longPoll: boolean;
    timeoutMs: number;
    sincePushCount?: number;
    signal?: AbortSignal;
  }): Promise<PollArticlePushesResult>;
}

/**
 * Transport-injected `#article-polling` (`/v1/longpoll` + `/poll/...`) session & coalescing
 * engine shared verbatim by native Capacitor (`src/api/pttApi.ts`) and Node relay
 * (`server/pttClient.ts`).
 */
export function createPttPollingClient(config: PttPollingClientConfig): PttPollingClient {
  const idleTtlMs = config.sessionIdleTtlMs ?? DEFAULT_POLLING_SESSION_IDLE_TTL_MS;
  const sessions = new LruTtlCache<string, ArticlePollingSession>({
    maxEntries: config.maxSessions,
    defaultTtlMs: idleTtlMs,
  });
  let nextGen = 1;
  let epoch = 0;
  const sessionGen = new LruTtlCache<string, number>({
    maxEntries: MAX_POLLING_SESSION_GEN_ENTRIES,
  });
  const inFlightPolls = new Map<
    string,
    CoalescedPollEntry<ArticlePollingSession, PollArticlePushesResult>
  >();

  const getSessionKey = (board: string, cleanId: string, over18: boolean): string =>
    `${board.trim().toLowerCase()}:${cleanId.trim().toLowerCase()}:over18=${over18 ? 1 : 0}`;

  const getSessionGen = (key: string): number => sessionGen.get(key) ?? epoch;

  const bumpSessionGen = (key: string): void => {
    sessionGen.set(key, nextGen++);
  };

  const getSession = (key: string): ArticlePollingSession | undefined => {
    const session = sessions.get(key);
    if (!session) return undefined;
    if (Date.now() - session.updatedAt > idleTtlMs) {
      sessions.delete(key);
      return undefined;
    }
    return session;
  };

  const touchSession = (key: string, session: ArticlePollingSession): void => {
    session.updatedAt = Date.now();
    sessions.set(key, session, idleTtlMs);
  };

  const setSession = (key: string, session: ArticlePollingSession): void => {
    bumpSessionGen(key);
    sessions.set(key, session, idleTtlMs);
  };

  const deleteSession = (key: string): void => {
    bumpSessionGen(key);
    sessions.delete(key);
  };

  const clearInFlightForSession = (sessionKey: string): void => {
    const entry = inFlightPolls.get(sessionKey);
    if (entry) {
      inFlightPolls.delete(sessionKey);
      entry.controller.abort();
    }
  };

  const evictArticle = (board: string, cleanId: string): void => {
    for (const over18 of [true, false]) {
      const sessionKey = getSessionKey(board, cleanId, over18);
      deleteSession(sessionKey);
      clearInFlightForSession(sessionKey);
    }
  };

  const clearAll = (): void => {
    sessions.clear();
    sessionGen.clear();
    epoch = nextGen++;
    for (const entry of inFlightPolls.values()) {
      entry.controller.abort();
    }
    inFlightPolls.clear();
  };

  const fetchDeltaPayload = async (
    pollUrl: string,
    size: number,
    sig: string,
    over18: boolean,
    longPollCacheKey?: string,
    signal?: AbortSignal,
  ): Promise<{ payload: PollDeltaPayload | null; serverError: boolean; httpStatus?: number }> => {
    const candidates = buildPollingDeltaCandidates(pollUrl, size, sig, longPollCacheKey);
    let serverError = false;
    for (const deltaPath of candidates) {
      const pollRes = await config.fetch(deltaPath, over18, {
        headers: { Accept: 'application/json, */*' },
        timeoutMs: 4_000,
        signal,
      });
      if (
        pollRes.status === 403 ||
        pollRes.status === 429 ||
        pollRes.status === 503 ||
        (pollRes.status >= 520 && pollRes.status <= 526)
      ) {
        return { payload: null, serverError: true, httpStatus: pollRes.status };
      }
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
  };

  const hydrateArticleHtml = async (
    html: string,
    over18: boolean,
    opts: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<HydratedArticleHtmlResult> => {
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
    let httpStatus: number | undefined;

    try {
      const lpRes = await config.fetch(meta.longPollUrl, over18, {
        headers: buildLongPollHeaders(),
        timeoutMs,
        signal,
      });
      if (isPttRateLimitStatus(lpRes.status)) {
        httpStatus = lpRes.status;
      } else if (lpRes.status === 200) {
        const lp = JSON.parse(lpRes.body) as LongPollPayload;
        if (typeof lp.size === 'number' && Number.isFinite(lp.size)) {
          liveSize = lp.size;
        }
        if (typeof lp.size === 'number' && lp.size > meta.offset && lp.sig) {
          const { payload, httpStatus: deltaHttpStatus } = await fetchDeltaPayload(
            meta.pollUrl,
            lp.size,
            lp.sig,
            over18,
            lp.cacheKey,
            signal,
          );
          if (isPttRateLimitStatus(deltaHttpStatus)) {
            httpStatus = deltaHttpStatus;
          }
          if (payload?.success === false) {
            rewritten = true;
            lastModified = lpRes.lastModified;
            etag = lpRes.etag;
          } else if (
            payload?.success &&
            typeof payload.contentHtml === 'string' &&
            payload.contentHtml.trim()
          ) {
            if (payload.pollUrl && isSafePttRelativePath(payload.pollUrl)) {
              nextPollUrl = payload.pollUrl;
            }
            nextOffset = lp.size;
            lastModified = lpRes.lastModified;
            etag = lpRes.etag;
            return {
              html: splicePollingContentHtml(html, meta.tagStart, payload.contentHtml),
              deltaContentHtml: payload.contentHtml,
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
      if (signal?.aborted || config.rethrowHydrateError?.(err)) {
        throw err;
      }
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
      ...(httpStatus !== undefined ? { httpStatus } : {}),
    };
  };

  const reconcileAndStoreSession: PttPollingClient['reconcileAndStoreSession'] = (params) => {
    const {
      sessionKey,
      longPollUrl,
      htmlOffset,
      liveSize,
      rewritten,
      refresh,
    } = params;
    let { detail, pollUrl, offset, lastModified, etag } = params;

    const prevSession = getSession(sessionKey);
    const isNestArticle =
      detail.commentMode === 'nest' || prevSession?.hydratedDetail?.commentMode === 'nest';
    const hasConfirmedShrinkOrRewrite =
      Boolean(prevSession?.pendingRefetch) ||
      rewritten ||
      (liveSize !== null && prevSession !== undefined && liveSize < prevSession.offset) ||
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
      (htmlOffset > 0 || Boolean(pollUrl)) &&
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
      setSession(sessionKey, {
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
        clearInFlightForSession(sessionKey);
      }
    } else if (prevSession) {
      deleteSession(sessionKey);
      clearInFlightForSession(sessionKey);
    }

    return detail;
  };

  const markSessionPendingRefetch = (
    board: string,
    cleanId: string,
    session: ArticlePollingSession,
    lpRes: { lastModified: string | null; etag: string | null },
    lp: LongPollPayload,
  ): void => {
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
    config.onInvalidateArticleCache(board, cleanId);
  };

  const runUpstreamPoll = async (params: {
    board: string;
    cleanId: string;
    sessionKey: string;
    session: ArticlePollingSession;
    over18: boolean;
    longPoll: boolean;
    timeoutMs: number;
    signal: AbortSignal;
  }): Promise<PollArticlePushesResult> => {
    const { board, cleanId, sessionKey, session, over18, longPoll, timeoutMs, signal } = params;
    touchSession(sessionKey, session);

    const useCursor = longPoll && Boolean(session.lastModified);
    let lpRes: PollingHttpResponse;
    try {
      lpRes = await config.fetch(session.longPollUrl, over18, {
        headers: buildLongPollHeaders(
          useCursor ? { lastModified: session.lastModified, etag: session.etag } : undefined,
        ),
        timeoutMs,
        signal,
      });
    } catch (err) {
      if (signal.aborted) return { status: 'idle' };
      return { status: config.classifyPollError(err) };
    }

    if (getSession(sessionKey) !== session) {
      return { status: 'idle' };
    }

    if (lpRes.status === 400 && useCursor) {
      session.lastModified = null;
      session.etag = null;
      return { status: 'idle' };
    }
    if (
      lpRes.status === 403 ||
      lpRes.status === 429 ||
      lpRes.status === 503 ||
      (lpRes.status >= 520 && lpRes.status <= 526)
    ) {
      return { status: 'error', httpStatus: lpRes.status };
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
    if (!lp || typeof lp !== 'object' || typeof lp.size !== 'number' || !Number.isFinite(lp.size)) {
      return { status: 'idle' };
    }
    if (shouldReloadArticleOnPollDelta(null, pollStartOffset, lp.size)) {
      markSessionPendingRefetch(board, cleanId, session, lpRes, lp);
      touchSession(sessionKey, session);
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
    let deltaHttpStatus: number | undefined;
    try {
      const deltaRes = await fetchDeltaPayload(
        session.pollUrl,
        lp.size,
        lp.sig,
        over18,
        lp.cacheKey,
        signal,
      );
      payload = deltaRes.payload;
      deltaServerError = deltaRes.serverError;
      deltaHttpStatus = deltaRes.httpStatus;
    } catch (err) {
      if (signal.aborted) return { status: 'idle' };
      return { status: config.classifyPollError(err) };
    }

    if (
      getSession(sessionKey) !== session ||
      lp.size <= session.offset ||
      session.offset !== pollStartOffset
    ) {
      return { status: 'idle' };
    }

    if (!payload) {
      if (
        deltaHttpStatus === 403 ||
        deltaHttpStatus === 429 ||
        deltaHttpStatus === 503 ||
        (typeof deltaHttpStatus === 'number' && deltaHttpStatus >= 520 && deltaHttpStatus <= 526)
      ) {
        return { status: 'error', httpStatus: deltaHttpStatus };
      }
      return { status: deltaServerError ? 'error' : 'idle' };
    }
    if (payload.success === false) {
      markSessionPendingRefetch(board, cleanId, session, lpRes, lp);
      touchSession(sessionKey, session);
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
    touchSession(sessionKey, session);

    const contentHtml = typeof payload.contentHtml === 'string' ? payload.contentHtml : '';
    if (!contentHtml.trim()) {
      return { status: 'idle' };
    }

    const prevDetail = session.hydratedDetail;
    const basePushCount = prevDetail?.pushes.length ?? 0;
    const maxExistingFloor = prevDetail
      ? prevDetail.pushes.reduce((max, p) => Math.max(max, p.floor), 0)
      : 0;
    const deltaStartFloor =
      prevDetail?.commentMode === 'nest' ? Math.max(basePushCount, maxExistingFloor) : basePushCount;
    const existingMediaUrls = new Set(prevDetail?.media.map((m) => m.url) ?? []);
    const { pushes, media } = config.parsePushDelta(
      contentHtml,
      session.authorId,
      deltaStartFloor,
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
        // Strict new byte-offset delta with no ahead BBS tail: preserve identical same-minute pushes
        updatedDetail = appendPushesToArticleDetail(prevDetail, pushes, media);
        addedPushes = updatedDetail.pushes.slice(basePushCount);
        addedMedia = updatedDetail.media.slice(prevDetail.media.length);
        session.httpPushCount = updatedDetail.pushes.length;
      }
      session.hydratedDetail = updatedDetail;
      config.onDetailUpdated(board, cleanId, over18, updatedDetail);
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
  };

  const pollSession: PttPollingClient['pollSession'] = async (params) => {
    const { board, cleanId, over18, longPoll, timeoutMs, sincePushCount, signal } = params;
    if (signal?.aborted) {
      const abortErr = new Error('The operation was aborted.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    const sessionKey = getSessionKey(board, cleanId, over18);
    const session = getSession(sessionKey);
    if (!session) {
      return { status: 'idle' };
    }
    touchSession(sessionKey, session);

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

    const existing = inFlightPolls.get(sessionKey);
    let entry: CoalescedPollEntry<ArticlePollingSession, PollArticlePushesResult>;
    if (existing && existing.session === session) {
      entry = existing;
    } else {
      if (existing) {
        inFlightPolls.delete(sessionKey);
        existing.controller.abort();
      }
      const controller = new AbortController();
      const created: CoalescedPollEntry<ArticlePollingSession, PollArticlePushesResult> = {
        session,
        controller,
        timeoutMs,
        waiters: 0,
        promise: Promise.resolve({ status: 'idle' }),
      };
      inFlightPolls.set(sessionKey, created);
      created.promise = runUpstreamPoll({
        board,
        cleanId,
        sessionKey,
        session,
        over18,
        longPoll,
        timeoutMs,
        signal: controller.signal,
      }).finally(() => {
        if (inFlightPolls.get(sessionKey) === created) {
          inFlightPolls.delete(sessionKey);
        }
      });
      entry = created;
    }

    const upstream = await awaitCoalescedPoll(entry, timeoutMs, signal, { status: 'timeout' });

    if (sincePushCount === undefined) {
      return upstream;
    }

    const latest = getSession(sessionKey);
    if (latest?.pendingRefetch || upstream.status === 'refetch') {
      return { status: 'refetch' };
    }
    if (latest?.hydratedDetail) {
      const delta = slicePolledDeltaFromDetail(latest.hydratedDetail, sincePushCount);
      if (delta) {
        return delta;
      }
      if (
        latest !== session &&
        (latest.replacedAfterRefetch || sincePushCount > latest.hydratedDetail.pushes.length)
      ) {
        return { status: 'refetch' };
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
  };

  return {
    getSessionKey,
    getSessionGen,
    getSession,
    touchSession,
    setSession,
    deleteSession,
    clearInFlightForSession,
    evictArticle,
    clearAll,
    hydrateArticleHtml,
    reconcileAndStoreSession,
    pollSession,
  };
}

import type { ArticleDetail, MediaItem, PushItem } from './types.js';

/** Leading-chunk byte cap (48 KB) shared by native & web Hot Articles thumbnail previews. */
export const ARTICLE_PREVIEW_MAX_BYTES = 49_152;

const TAIPEI_OFFSET_MS = 8 * 60 * 60_000;

function toUtc8Parts(now: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
  const shifted = new Date(now.getTime() + TAIPEI_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

/**
 * Formats a calendar date in PTT's canonical UTC+8 (Asia/Taipei, no DST) timezone as `YYYY-MM-DD`
 * (matching PTT's midnight login-count rollover).
 */
export function formatUtc8DateKey(now = new Date()): string {
  const { year, month, day } = toUtc8Parts(now);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Formats a timestamp in PTT's canonical UTC+8 (Asia/Taipei, no DST) timezone as `MM/DD HH:MM`.
 */
export function formatUtc8PushTime(now = new Date()): string {
  const { month, day, hour, minute } = toUtc8Parts(now);
  return `${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/**
 * Formats a date in PTT's canonical UTC+8 (Asia/Taipei, no DST) timezone as `M/DD`
 * (matching PTT board list `.date` formatting, e.g. `4/05`, `12/28`).
 */
export function formatUtc8ArticleDate(now = new Date()): string {
  const { month, day } = toUtc8Parts(now);
  return `${month}/${String(day).padStart(2, '0')}`;
}

import { createAbortError } from './abort.js';

export interface ArticlePollingMeta {
  pollUrl: string;
  longPollUrl: string;
  offset: number;
  tagStart: number;
}

export interface LongPollPayload {
  size?: number;
  sig?: string;
  cacheKey?: string;
  brdname?: string;
  filename?: string;
}

export interface PollDeltaPayload {
  success?: boolean;
  contentHtml?: string;
  pollUrl?: string;
}

export interface LongPollCursor {
  lastModified?: string | null;
  etag?: string | null;
}

export function isSafePttRelativePath(path: string): boolean {
  return path.startsWith('/') && !path.startsWith('//') && !path.includes('\\');
}

export function appendCacheBuster(path: string): string {
  const sep = path.includes('?') ? '&' : '?';
  return `${path}${sep}_t=${Date.now()}`;
}

export function extractPollCacheKey(pollUrl: string): string | null {
  const m = /(?:[?&])cacheKey=([^&]+)/i.exec(pollUrl);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

export function extractPollOffsetSig(pollUrl: string): string | null {
  const m = /(?:[?&])offset-sig=([^&#]+)/i.exec(pollUrl);
  if (!m) return null;
  try {
    const decoded = decodeURIComponent(m[1]).trim();
    return /^[A-Za-z0-9_-]{3,128}$/.test(decoded) ? decoded : null;
  } catch {
    const raw = m[1].trim();
    return /^[A-Za-z0-9_-]{3,128}$/.test(raw) ? raw : null;
  }
}

export function replacePollCacheKey(pollUrl: string, cacheKey: string): string {
  if (!cacheKey) return pollUrl;
  const encoded = encodeURIComponent(cacheKey);
  if (/(?:[?&])cacheKey=[^&]*/i.test(pollUrl)) {
    return pollUrl.replace(/([?&])cacheKey=[^&]*/i, `$1cacheKey=${encoded}`);
  }
  const sep = pollUrl.includes('?') ? '&' : '?';
  return `${pollUrl}${sep}cacheKey=${encoded}`;
}

export function buildPollingDeltaPath(pollUrl: string, size: number, sig: string): string {
  const sep = pollUrl.includes('?') ? '&' : '?';
  return `${pollUrl}${sep}size=${encodeURIComponent(String(size))}&size-sig=${encodeURIComponent(sig)}`;
}

/**
 * Builds candidate `/poll/...` URLs for fetching trailing push HTML.
 * When earlier posts on the board are deleted, PTT's live `cacheKey` returned by `/v1/longpoll`
 * can shift by 1 compared to the cached static HTML's `data-pollurl`; trying the updated
 * `cacheKey` first avoids a 404 while keeping the original `pollUrl` as fallback.
 */
export function buildPollingDeltaCandidates(
  pollUrl: string,
  size: number,
  sig: string,
  longPollCacheKey?: string,
): string[] {
  const original = buildPollingDeltaPath(pollUrl, size, sig);
  const trimmedKey = longPollCacheKey?.trim();
  if (!trimmedKey) return [original];
  const existingKey = extractPollCacheKey(pollUrl);
  if (!existingKey || existingKey === trimmedKey) {
    return [original];
  }
  const updatedPollUrl = replacePollCacheKey(pollUrl, trimmedKey);
  const updated = buildPollingDeltaPath(updatedPollUrl, size, sig);
  return updated === original ? [original] : [updated, original];
}

/**
 * Mirrors PTT `bbs.js` `refollow(data)` when an article was edited mid-stream.
 */
export function buildRefollowPollUrl(
  pollUrl: string,
  size: number,
  sig: string,
  cacheKey: string,
): string | null {
  if (!cacheKey || !sig || !Number.isFinite(size)) return null;
  const qIdx = pollUrl.indexOf('?');
  const basePath = qIdx >= 0 ? pollUrl.slice(0, qIdx) : pollUrl;
  if (!isSafePttRelativePath(basePath)) return null;
  return (
    `${basePath}?cacheKey=${encodeURIComponent(cacheKey)}` +
    `&offset=${encodeURIComponent(String(size))}` +
    `&offset-sig=${encodeURIComponent(sig)}`
  );
}

/**
 * Builds HTTP headers for PTT's `/v1/longpoll` (nginx-push-stream / nchan) endpoint.
 * Note: Cloudflare often strips `ETag`, and nchan returns HTTP 400 ("Message ID invalid")
 * if `If-Modified-Since` is sent without `If-None-Match`. Always pair them with `'0'` fallback.
 */
export function buildLongPollHeaders(cursor?: LongPollCursor): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json, */*',
  };
  const lastModified = cursor?.lastModified?.trim();
  if (lastModified) {
    headers['If-Modified-Since'] = lastModified;
    headers['If-None-Match'] = cursor?.etag?.trim() || '0';
  }
  return headers;
}

export function extractArticlePollingMeta(html: string): ArticlePollingMeta | null {
  const tagMatch = /<div\b[^>]*\bid=["']article-polling["'][^>]*>/i.exec(html);
  if (!tagMatch || tagMatch.index === undefined) return null;
  const tag = tagMatch[0];
  const pollMatch = /\bdata-pollurl=["']([^"']+)["']/i.exec(tag);
  const longPollMatch = /\bdata-longpollurl=["']([^"']+)["']/i.exec(tag);
  const offsetMatch = /\bdata-offset=["'](\d+)["']/i.exec(tag);
  if (!pollMatch || !longPollMatch || !offsetMatch) return null;
  const pollUrl = pollMatch[1].replace(/&amp;/g, '&');
  const longPollUrl = longPollMatch[1].replace(/&amp;/g, '&');
  const offset = parseInt(offsetMatch[1], 10);
  if (
    !isSafePttRelativePath(pollUrl) ||
    !isSafePttRelativePath(longPollUrl) ||
    !Number.isFinite(offset)
  ) {
    return null;
  }
  return { pollUrl, longPollUrl, offset, tagStart: tagMatch.index };
}

export function splicePollingContentHtml(
  html: string,
  tagStart: number,
  contentHtml: string,
): string {
  if (!contentHtml.trim()) return html;

  const mainOpenMatch = /<div\b[^>]*\bid=["']main-content["'][^>]*>/i.exec(html);
  if (mainOpenMatch && mainOpenMatch.index !== undefined && mainOpenMatch.index < tagStart) {
    const startSearch = mainOpenMatch.index + mainOpenMatch[0].length;
    const divTagRe = /<\/?div\b[^>]*>/gi;
    divTagRe.lastIndex = startSearch;
    let depth = 1;
    let match: RegExpExecArray | null;
    while ((match = divTagRe.exec(html)) !== null) {
      if (match.index >= tagStart) {
        return `${html.slice(0, tagStart)}${contentHtml}${html.slice(tagStart)}`;
      }
      const tag = match[0];
      if (tag.startsWith('</')) {
        depth--;
        if (depth === 0) {
          return `${html.slice(0, match.index)}${contentHtml}${html.slice(match.index)}`;
        }
      } else if (!tag.endsWith('/>')) {
        depth++;
      }
    }
    return `${html.slice(0, tagStart)}${contentHtml}${html.slice(tagStart)}`;
  }

  const closeMainIdx = html.lastIndexOf('</div>', tagStart);
  if (closeMainIdx < 0) return html;
  return `${html.slice(0, closeMainIdx)}${contentHtml}${html.slice(closeMainIdx)}`;
}

/**
 * Checks whether a parsed article snapshot appears older than the board list's push count (`nrec`).
 * For `CONFIG_NEST` articles, `nrec` tracks the decoupled `rating.score` (`%` voting) rather than
 * legacy `stats.score` or total comment count.
 */
export function isArticleLikelyStale(
  detail: Pick<ArticleDetail, 'pushes' | 'stats' | 'commentMode' | 'rating'>,
  expectedPushScore?: number,
): boolean {
  if (expectedPushScore === undefined || !Number.isFinite(expectedPushScore) || expectedPushScore === 0) {
    return false;
  }
  if (detail.commentMode === 'nest') {
    const ratingScore = detail.rating?.score ?? 0;
    return expectedPushScore > 0
      ? ratingScore < expectedPushScore
      : ratingScore > expectedPushScore;
  }
  if (expectedPushScore > 0) {
    return detail.stats.score < expectedPushScore || detail.pushes.length < expectedPushScore;
  }
  return detail.stats.score > expectedPushScore;
}

export function isNestCommentArticle(
  detail: Pick<ArticleDetail, 'commentMode'>,
  pushes?: readonly Pick<PushItem, 'mode'>[],
): boolean {
  return detail.commentMode === 'nest' || Boolean(pushes?.some((p) => p.mode === 'nest'));
}

/**
 * Deduplicates incoming `CONFIG_NEST` comments strictly by their authoritative positive integer
 * `floor`, preserving same-minute identical comments that carry distinct floors and dropping
 * duplicate media items attached solely to skipped floors.
 */
export function dedupeNestPushesByFloor(
  existingPushes: readonly PushItem[],
  incomingPushes: readonly PushItem[],
  incomingMedia: readonly MediaItem[] = [],
  treatAllAsNest = false,
): { pushes: PushItem[]; media: MediaItem[] } {
  if (incomingPushes.length === 0) {
    return { pushes: [], media: [] };
  }
  const seenFloors = new Set<number>();
  for (const p of existingPushes) {
    if ((treatAllAsNest || p.mode === 'nest') && Number.isInteger(p.floor) && p.floor > 0) {
      seenFloors.add(p.floor);
    }
  }
  const kept: PushItem[] = [];
  const skippedFloors = new Set<number>();
  for (const p of incomingPushes) {
    const isNestItem = treatAllAsNest || p.mode === 'nest';
    if (isNestItem && Number.isInteger(p.floor) && p.floor > 0) {
      if (seenFloors.has(p.floor)) {
        skippedFloors.add(p.floor);
        continue;
      }
      seenFloors.add(p.floor);
    }
    kept.push(p);
  }
  if (kept.length === 0) {
    return { pushes: [], media: [] };
  }
  if (skippedFloors.size === 0 || incomingMedia.length === 0) {
    return { pushes: kept, media: [...incomingMedia] };
  }
  const keptFloors = new Set<number>(kept.map((p) => p.floor));
  const keptMediaUrls = new Set<string>(kept.flatMap((p) => p.media.map((m) => m.url)));
  const media = incomingMedia.filter((m) => {
    if (keptMediaUrls.has(m.url)) return true;
    if (m.floor !== undefined && skippedFloors.has(m.floor) && !keptFloors.has(m.floor)) {
      return false;
    }
    return true;
  });
  return { pushes: kept, media };
}

export interface SlicedPolledDelta {
  status: 'updated';
  basePushCount: number;
  pushes: PushItem[];
  media: MediaItem[];
  totalPushes: number;
}

/**
 * Slices missing trailing pushes (and unique media introduced by those pushes) from a hydrated
 * `ArticleDetail` starting at a client's `sincePushCount` cursor.
 * Returns `null` when the client is already at or ahead of `detail.pushes.length`.
 */
export function slicePolledDeltaFromDetail(
  detail: ArticleDetail,
  sincePushCount: number,
): SlicedPolledDelta | null {
  if (!Number.isInteger(sincePushCount) || sincePushCount < 0) return null;
  const totalPushes = detail.pushes.length;
  if (sincePushCount >= totalPushes) return null;
  const pushes = detail.pushes.slice(sincePushCount);
  const priorMediaUrls = new Set<string>();
  for (const m of detail.media) {
    if (m.source === 'body') priorMediaUrls.add(m.url);
  }
  for (let i = 0; i < sincePushCount; i++) {
    for (const m of detail.pushes[i].media) {
      priorMediaUrls.add(m.url);
    }
  }
  const media: MediaItem[] = [];
  const addedUrls = new Set<string>();
  for (const p of pushes) {
    for (const m of p.media) {
      if (!priorMediaUrls.has(m.url) && !addedUrls.has(m.url)) {
        addedUrls.add(m.url);
        media.push(m);
      }
    }
  }
  return {
    status: 'updated',
    basePushCount: sincePushCount,
    pushes,
    media,
    totalPushes,
  };
}

export interface CoalescedPollEntry<TSession, TResult> {
  session: TSession;
  controller: AbortController;
  timeoutMs: number;
  waiters: number;
  promise: Promise<TResult>;
}

/**
 * Joins an in-flight upstream poll with ref-counted cancellation and an optional shorter
 * per-waiter timeout. Cancelling or timing out one waiter never aborts the shared upstream
 * request while other waiters remain attached.
 */
export function awaitCoalescedPoll<TSession, TResult>(
  entry: CoalescedPollEntry<TSession, TResult>,
  waiterTimeoutMs: number,
  signal: AbortSignal | undefined,
  timeoutResult: TResult,
): Promise<TResult> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  entry.waiters++;
  return new Promise<TResult>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const detach = (mayAbortUpstream: boolean): boolean => {
      if (settled) return false;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      entry.waiters = Math.max(0, entry.waiters - 1);
      if (mayAbortUpstream && entry.waiters === 0) {
        entry.controller.abort();
      }
      return true;
    };

    const onAbort = () => {
      if (detach(true)) {
        reject(createAbortError());
      }
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    if (
      Number.isFinite(waiterTimeoutMs) &&
      waiterTimeoutMs > 0 &&
      waiterTimeoutMs < entry.timeoutMs
    ) {
      timer = setTimeout(() => {
        if (detach(true)) {
          resolve(timeoutResult);
        }
      }, waiterTimeoutMs);
    }

    entry.promise.then(
      (result) => {
        if (detach(false)) {
          resolve(result);
        }
      },
      (err) => {
        if (detach(false)) {
          reject(err);
        }
      },
    );
  });
}

/**
 * Returns true when a `/poll/...` response or `/v1/longpoll` size update indicates
 * the article was rewritten in place (e.g., Nest comment edit, delete, or 3-minute merge)
 * and callers should perform a clean full article re-fetch instead of byte-offset appending.
 */
export function shouldReloadArticleOnPollDelta(
  payload?: PollDeltaPayload | null,
  previousOffset?: number,
  nextSize?: number,
): boolean {
  if (payload && payload.success === false) return true;
  if (
    previousOffset !== undefined &&
    nextSize !== undefined &&
    Number.isFinite(previousOffset) &&
    Number.isFinite(nextSize) &&
    nextSize < previousOffset
  ) {
    return true;
  }
  return false;
}

/**
 * Immutably appends newly polled pushes & media onto an existing `ArticleDetail`,
 * re-numbering floors cleanly, deduplicating media by URL, updating push stats,
 * and preserving all Nest comment & article rating metadata.
 */
export function appendPushesToArticleDetail(
  detail: ArticleDetail,
  deltaPushes: PushItem[],
  deltaMedia: MediaItem[] = [],
): ArticleDetail {
  if (deltaPushes.length === 0) return detail;

  const existingMediaByUrl = new Map<string, MediaItem>();
  for (const m of detail.media) {
    existingMediaByUrl.set(m.url, m);
  }
  const nextMedia = [...detail.media];
  const registerMedia = (item: MediaItem, floor: number): MediaItem => {
    const existing = existingMediaByUrl.get(item.url);
    if (existing) return existing;
    const assigned: MediaItem = {
      ...item,
      id: `push-${nextMedia.length}`,
      source: 'push',
      floor,
    };
    existingMediaByUrl.set(assigned.url, assigned);
    nextMedia.push(assigned);
    return assigned;
  };

  let addPush = 0;
  let addBoo = 0;
  let addArrow = 0;
  const startFloor = detail.pushes.length;
  const usedFloors = new Set<number>(detail.pushes.map((p) => p.floor));
  let maxFloor = detail.pushes.reduce((max, p) => Math.max(max, p.floor), 0);
  let hasNestDelta = false;

  const normalizedAuthor = detail.authorId?.trim().toLowerCase() || '';
  const isNestArticle = detail.commentMode === 'nest';

  const normalizedDelta: PushItem[] = deltaPushes.map((p, idx) => {
    if (p.mode === 'nest') hasNestDelta = true;
    const sequentialFloor = startFloor + idx + 1;
    const floor =
      p.mode === 'nest' && Number.isInteger(p.floor) && p.floor > 0 && !usedFloors.has(p.floor)
        ? p.floor
        : p.mode === 'nest' || isNestArticle || hasNestDelta || usedFloors.has(sequentialFloor)
          ? maxFloor + 1
          : sequentialFloor;
    usedFloors.add(floor);
    if (floor > maxFloor) maxFloor = floor;

    if (p.tag === '推') addPush++;
    else if (p.tag === '噓') addBoo++;
    else addArrow++;
    const pushMedia = p.media.map((m) => registerMedia(m, floor));
    return {
      ...p,
      floor,
      isOp: Boolean(
        (p.mode === 'nest' && p.isOp) ||
          (normalizedAuthor ? p.userId.trim().toLowerCase() === normalizedAuthor : p.isOp),
      ),
      media: pushMedia,
    };
  });

  for (const m of deltaMedia) {
    if (!existingMediaByUrl.has(m.url)) {
      registerMedia(m, m.floor ?? startFloor + 1);
    }
  }

  const push = detail.stats.push + addPush;
  const boo = detail.stats.boo + addBoo;
  const arrow = detail.stats.arrow + addArrow;
  const pushes = [...detail.pushes, ...normalizedDelta];
  const nextCommentMode = detail.commentMode ?? (hasNestDelta ? 'nest' : undefined);
  const nextRating = detail.rating
    ? {
        ...detail.rating,
        ...(detail.rating.commentCount !== undefined
          ? { commentCount: detail.rating.commentCount + normalizedDelta.length }
          : {}),
      }
    : undefined;

  return {
    ...detail,
    pushes,
    media: nextMedia,
    stats: {
      total: pushes.length,
      push,
      boo,
      arrow,
      score: push - boo,
    },
    ...(nextCommentMode ? { commentMode: nextCommentMode } : {}),
    ...(nextRating ? { rating: nextRating } : {}),
  };
}

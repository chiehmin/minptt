import type { ArticleDetail, ArticleSummary } from '../../shared/types';
import { LruTtlCache } from '../../shared/ttlCache';
import { fetchArticlePreviewDetail } from '../api/pttApi';

const THUMB_TTL_MS = 15 * 60_000;
const MAX_CACHE_ENTRIES = 240;
const DEFAULT_BATCH_DELAY_MS = 60;
const thumbCache = new LruTtlCache<string, string | null>({
  maxEntries: MAX_CACHE_ENTRIES,
  defaultTtlMs: THUMB_TTL_MS,
});
interface InFlightThumbEntry {
  promise: Promise<string | null | undefined>;
  controller: AbortController;
  waiters: number;
}
const inFlightFetches = new Map<string, InFlightThumbEntry>();

export function clearThumbnailCache(): void {
  thumbCache.clear();
  for (const entry of inFlightFetches.values()) {
    entry.controller.abort();
  }
  inFlightFetches.clear();
}

export function getThumbCacheKey(board: string, articleId: string): string {
  return `${board.toLowerCase()}:${articleId}`;
}

function getThumbStorageKey(board: string, articleId: string, over18: boolean): string {
  return `${getThumbCacheKey(board, articleId)}:${over18 ? '1' : '0'}`;
}

export function getCachedThumbnail(
  board: string,
  articleId: string,
  over18 = true,
): string | null | undefined {
  return thumbCache.get(getThumbStorageKey(board, articleId, over18));
}

function setCachedThumbnail(
  board: string,
  articleId: string,
  url: string | null,
  over18: boolean,
): void {
  thumbCache.set(getThumbStorageKey(board, articleId, over18), url);
}

/**
 * Pick the best preview thumbnail from a parsed PTT article:
 * 1) First body image
 * 2) First YouTube video thumbnail in body
 * 3) First push image (e.g. Beauty / C_Chat replies)
 */
export function extractBestThumbnail(detail: ArticleDetail): string | null {
  const bodyImg = detail.media.find((m) => m.source === 'body');
  if (bodyImg) return bodyImg.url;

  for (const line of detail.lines) {
    for (const seg of line.segments) {
      if (seg.type === 'youtube') {
        return `https://i.ytimg.com/vi/${seg.videoId}/mqdefault.jpg`;
      }
    }
  }

  if (detail.media.length > 0) {
    return detail.media[0].url;
  }
  return null;
}

function fetchThumbnailDeduped(
  board: string,
  articleId: string,
  over18: boolean,
  signal?: AbortSignal,
): Promise<string | null | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined);
  const flightKey = getThumbStorageKey(board, articleId, over18);
  let entry = inFlightFetches.get(flightKey);
  if (!entry) {
    const controller = new AbortController();
    const created: InFlightThumbEntry = {
      controller,
      waiters: 0,
      promise: Promise.resolve(undefined),
    };
    created.promise = fetchArticlePreviewDetail({
      board,
      articleId,
      over18,
      signal: controller.signal,
    })
      .then((detail) => {
        if (controller.signal.aborted || inFlightFetches.get(flightKey) !== created) {
          return undefined;
        }
        if (detail.requiresOver18) return undefined;
        const thumb = extractBestThumbnail(detail);
        setCachedThumbnail(board, articleId, thumb, over18);
        return thumb;
      })
      .catch(() => undefined)
      .finally(() => {
        if (inFlightFetches.get(flightKey) === created) {
          inFlightFetches.delete(flightKey);
        }
      });
    inFlightFetches.set(flightKey, created);
    entry = created;
  }

  const activeEntry = entry;
  activeEntry.waiters += 1;
  return new Promise<string | null | undefined>((resolve) => {
    let settled = false;
    const detach = (mayAbort: boolean) => {
      if (settled) return false;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
      if (mayAbort && activeEntry.waiters === 0) {
        // Defer abort by one microtask so overlapping synchronous cancel + restart
        // (e.g. progressive onProgress or React effect re-runs) still shares the request.
        queueMicrotask(() => {
          if (activeEntry.waiters === 0 && !activeEntry.controller.signal.aborted) {
            if (inFlightFetches.get(flightKey) === activeEntry) {
              inFlightFetches.delete(flightKey);
            }
            activeEntry.controller.abort();
          }
        });
      }
      return true;
    };
    const onAbort = () => {
      if (detach(true)) resolve(undefined);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    activeEntry.promise.then(
      (thumb) => {
        if (detach(false)) resolve(thumb);
      },
      () => {
        if (detach(false)) resolve(undefined);
      },
    );
  });
}

/**
 * Politely hydrate preview thumbnails for the top hot articles in the background
 * (concurrency = 3, in-flight deduplicated, batched state callbacks) so the hot
 * articles feed renders immediately and fills in thumbnails without blocking paint.
 */
export function hydrateHotThumbnails(options: {
  articles: ArticleSummary[];
  over18: boolean;
  maxArticles?: number;
  concurrency?: number;
  onThumbnail?: (key: string, url: string) => void;
  onBatch?: (updates: Record<string, string>) => void;
  batchDelayMs?: number;
}): () => void {
  const {
    articles,
    over18,
    maxArticles = 14,
    concurrency = 3,
    onThumbnail,
    onBatch,
    batchDelayMs = DEFAULT_BATCH_DELAY_MS,
  } = options;

  let cancelled = false;
  const targets: ArticleSummary[] = [];
  const seenKeys = new Set<string>();
  for (const art of articles.slice(0, maxArticles)) {
    if (art.isDeleted) continue;
    const key = getThumbCacheKey(art.board, art.id);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    targets.push(art);
  }

  const emitBatch = (batch: Record<string, string>) => {
    if (cancelled) return;
    const entries = Object.entries(batch);
    if (entries.length === 0) return;
    onBatch?.(batch);
    if (onThumbnail) {
      for (const [k, url] of entries) {
        onThumbnail(k, url);
      }
    }
  };

  const initialBatch: Record<string, string> = {};
  const queue: ArticleSummary[] = [];

  for (const art of targets) {
    const cached = getCachedThumbnail(art.board, art.id, over18);
    if (cached !== undefined) {
      if (cached) {
        initialBatch[getThumbCacheKey(art.board, art.id)] = cached;
      }
    } else {
      queue.push(art);
    }
  }

  emitBatch(initialBatch);

  if (queue.length === 0) {
    return () => {
      cancelled = true;
    };
  }

  let cursor = 0;
  let pendingBatch: Record<string, string> = {};
  let pendingCount = 0;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const runController = new AbortController();

  const flushPending = () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (cancelled || pendingCount === 0) return;
    const batch = pendingBatch;
    pendingBatch = {};
    pendingCount = 0;
    emitBatch(batch);
  };

  const scheduleUpdate = (key: string, url: string) => {
    pendingBatch[key] = url;
    pendingCount++;
    if (flushTimer === null) {
      flushTimer = setTimeout(flushPending, batchDelayMs);
    }
  };

  const workerCount = Math.min(concurrency, queue.length);
  let activeWorkers = workerCount;

  const worker = async () => {
    try {
      while (!cancelled && cursor < queue.length) {
        const art = queue[cursor++];
        const thumb = await fetchThumbnailDeduped(art.board, art.id, over18, runController.signal);
        if (cancelled) return;
        if (thumb) {
          scheduleUpdate(getThumbCacheKey(art.board, art.id), thumb);
        }
      }
    } finally {
      activeWorkers--;
      if (activeWorkers === 0) {
        flushPending();
      }
    }
  };

  for (let i = 0; i < workerCount; i++) {
    void worker();
  }

  return () => {
    cancelled = true;
    runController.abort();
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    pendingBatch = {};
    pendingCount = 0;
  };
}

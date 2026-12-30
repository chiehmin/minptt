import {
  buildDirectImageLinkPreview,
  isDirectImageContentType,
  isPreviewableUrl,
  LINK_PREVIEW_MAX_BYTES,
  parseLinkPreviewHtml,
  type LinkPreviewData,
} from '../../shared/linkPreview';
import { isDemoMode } from '../lib/demoMode';
import { isNativeApp, PttNative } from '../native/pttNative';
import { createAbortError, isAbortError } from './http';

const MAX_CACHE_ENTRIES = 200;
const POSITIVE_TTL_MS = 30 * 60_000;
const NEGATIVE_TTL_MS = 10 * 60_000;
const MAX_CONCURRENT_REQUESTS = 3;
const MAX_WAIT_QUEUE = 64;
const FETCH_TIMEOUT_MS = 4500;

interface CacheEntry {
  value: LinkPreviewData | null;
  expiresAt: number;
}

interface WaitQueueEntry {
  resolve: () => void;
  reject: (err: unknown) => void;
  cleanup: () => void;
}

interface InFlightEntry {
  promise: Promise<LinkPreviewData | null>;
  waiters: number;
  controller: AbortController;
}

const previewCache = new Map<string, CacheEntry>();
const inflightRequests = new Map<string, InFlightEntry>();

let activeRequests = 0;
const waitQueue: WaitQueueEntry[] = [];

function normalizeCacheKey(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return null;
  }
}

function setCachedPreview(key: string, value: LinkPreviewData | null): void {
  const ttl = value ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS;
  previewCache.delete(key);
  previewCache.set(key, {
    value,
    expiresAt: Date.now() + ttl,
  });
  while (previewCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = previewCache.keys().next().value;
    if (oldestKey === undefined) break;
    previewCache.delete(oldestKey);
  }
}

function acquireSlot(signal: AbortSignal): Promise<void> | null {
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  if (activeRequests < MAX_CONCURRENT_REQUESTS) {
    activeRequests += 1;
    return null;
  }
  while (waitQueue.length >= MAX_WAIT_QUEUE) {
    const evicted = waitQueue.shift();
    if (evicted) {
      evicted.cleanup();
      evicted.reject(createAbortError());
    }
  }
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      const idx = waitQueue.indexOf(entry);
      if (idx !== -1) {
        waitQueue.splice(idx, 1);
        cleanup();
        reject(createAbortError());
      }
    };
    const entry: WaitQueueEntry = {
      resolve: () => {
        cleanup();
        activeRequests += 1;
        resolve();
      },
      reject: (err: unknown) => {
        cleanup();
        reject(err);
      },
      cleanup,
    };
    signal.addEventListener('abort', onAbort, { once: true });
    waitQueue.push(entry);
  });
}

function releaseSlot(): void {
  activeRequests = Math.max(0, activeRequests - 1);
  const next = waitQueue.shift();
  if (next) {
    next.resolve();
  }
}

function isSafeHttpUrl(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function sanitizeServerPreview(raw: unknown): LinkPreviewData | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const url = typeof obj.url === 'string' ? obj.url.trim() : '';
  const domain = typeof obj.domain === 'string' ? obj.domain.trim() : '';
  if (!url || !domain || !isSafeHttpUrl(url)) return null;

  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined;
  const description =
    typeof obj.description === 'string' && obj.description.trim()
      ? obj.description.trim()
      : undefined;
  const rawImage = typeof obj.image === 'string' ? obj.image.trim() : '';
  const image = rawImage && isSafeHttpUrl(rawImage) ? rawImage : undefined;
  const siteName =
    typeof obj.siteName === 'string' && obj.siteName.trim() ? obj.siteName.trim() : undefined;

  if (!title && !description && !image) return null;

  return {
    url,
    domain,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(image ? { image } : {}),
    ...(siteName ? { siteName } : {}),
  };
}

async function performPreviewRequest(
  normalizedUrl: string,
  signal: AbortSignal,
): Promise<LinkPreviewData | null> {
  const wait = acquireSlot(signal);
  if (wait) {
    await wait;
  }
  try {
    if (signal.aborted) {
      throw createAbortError();
    }
    if (isNativeApp()) {
      const res = await PttNative.fetchLinkPreview({
        url: normalizedUrl,
        timeoutMs: FETCH_TIMEOUT_MS,
        maxBytes: LINK_PREVIEW_MAX_BYTES,
      });
      if (signal.aborted) {
        throw createAbortError();
      }
      if (!res || typeof res.status !== 'number' || res.status < 200 || res.status >= 300) {
        return null;
      }
      const finalUrl = res.url || normalizedUrl;
      if (isDirectImageContentType(res.contentType)) {
        return buildDirectImageLinkPreview(finalUrl);
      }
      if (typeof res.body !== 'string' || !res.body) {
        return null;
      }
      return parseLinkPreviewHtml(res.body, finalUrl);
    }

    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    signal.addEventListener('abort', onOuterAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS + 1500);
    try {
      const res = await fetch(`/api/link-preview?url=${encodeURIComponent(normalizedUrl)}`, {
        signal: controller.signal,
      });
      if (signal.aborted) {
        throw createAbortError();
      }
      if (!res.ok) return null;
      const data = (await res.json().catch(() => null)) as { preview?: unknown } | null;
      if (signal.aborted) {
        throw createAbortError();
      }
      return sanitizeServerPreview(data?.preview);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onOuterAbort);
    }
  } catch (err) {
    if (signal.aborted) {
      throw createAbortError();
    }
    if (isAbortError(err)) {
      return null;
    }
    return null;
  } finally {
    releaseSlot();
  }
}

export function getCachedLinkPreview(url: string): LinkPreviewData | null | undefined {
  if (isDemoMode()) return null;
  if (!isPreviewableUrl(url)) return null;
  const key = normalizeCacheKey(url);
  if (!key) return null;

  const entry = previewCache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    previewCache.delete(key);
    return undefined;
  }

  // Refresh LRU recency
  previewCache.delete(key);
  previewCache.set(key, entry);
  return entry.value;
}

export async function fetchLinkPreview(
  url: string,
  signal?: AbortSignal,
): Promise<LinkPreviewData | null> {
  if (isDemoMode()) return null;
  if (!isPreviewableUrl(url)) return null;
  const key = normalizeCacheKey(url);
  if (!key) return null;

  const cached = getCachedLinkPreview(key);
  if (cached !== undefined) {
    return cached;
  }

  if (signal?.aborted) {
    return null;
  }

  let entry = inflightRequests.get(key);
  if (!entry) {
    const controller = new AbortController();
    const created: InFlightEntry = {
      controller,
      waiters: 0,
      promise: Promise.resolve(null),
    };
    created.promise = performPreviewRequest(key, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted && inflightRequests.get(key) === created) {
          setCachedPreview(key, result);
        }
        return result;
      })
      .catch((err) => {
        if (
          !controller.signal.aborted &&
          !isAbortError(err) &&
          inflightRequests.get(key) === created
        ) {
          setCachedPreview(key, null);
        }
        return null;
      })
      .finally(() => {
        if (inflightRequests.get(key) === created) {
          inflightRequests.delete(key);
        }
      });
    inflightRequests.set(key, created);
    entry = created;
  }

  const activeEntry = entry;
  activeEntry.waiters += 1;
  return new Promise<LinkPreviewData | null>((resolve) => {
    let settled = false;
    const detach = (mayAbort: boolean) => {
      if (settled) return false;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
      if (mayAbort && activeEntry.waiters === 0) {
        queueMicrotask(() => {
          if (activeEntry.waiters === 0 && !activeEntry.controller.signal.aborted) {
            if (inflightRequests.get(key) === activeEntry) {
              inflightRequests.delete(key);
            }
            activeEntry.controller.abort();
          }
        });
      }
      return true;
    };
    const onAbort = () => {
      if (detach(true)) resolve(null);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    activeEntry.promise.then(
      (value) => {
        if (detach(false)) resolve(value);
      },
      () => {
        if (detach(false)) resolve(null);
      },
    );
  });
}

export function clearLinkPreviewCache(): void {
  previewCache.clear();
  const pending = Array.from(inflightRequests.values());
  inflightRequests.clear();
  for (const entry of pending) {
    entry.controller.abort();
  }
  while (waitQueue.length > 0) {
    const waiter = waitQueue.shift();
    if (waiter) {
      waiter.cleanup();
      waiter.reject(createAbortError());
    }
  }
}

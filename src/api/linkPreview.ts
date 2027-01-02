import {
  buildDirectImageLinkPreview,
  isDirectImageContentType,
  isPreviewableUrl,
  LINK_PREVIEW_MAX_BYTES,
  parseLinkPreviewHtml,
  type LinkPreviewData,
} from '../../shared/linkPreview';
import { RefCountedInFlight } from '../../shared/inFlight';
import { LruTtlCache } from '../../shared/ttlCache';
import { isDemoMode } from '../lib/demoMode';
import { isNativeApp, PttNative } from '../native/pttNative';
import { CAN_RUN_EXTENSION_BUILD, isExtensionApp } from '../native/extensionEnv';
import { createAbortError, isAbortError } from './http';

const MAX_CACHE_ENTRIES = 200;
const POSITIVE_TTL_MS = 30 * 60_000;
const NEGATIVE_TTL_MS = 10 * 60_000;
const MAX_CONCURRENT_REQUESTS = 3;
const MAX_WAIT_QUEUE = 64;
const FETCH_TIMEOUT_MS = 4500;

interface WaitQueueEntry {
  resolve: () => void;
  reject: (err: unknown) => void;
  cleanup: () => void;
}

const previewCache = new LruTtlCache<string, LinkPreviewData | null>({
  maxEntries: MAX_CACHE_ENTRIES,
  defaultTtlMs: POSITIVE_TTL_MS,
});
const inflightRequests = new RefCountedInFlight<string, LinkPreviewData | null>();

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
  previewCache.set(key, value, value ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS);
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

interface PreviewFetchOutcome {
  data: LinkPreviewData | null;
  cacheable: boolean;
}

async function performPreviewRequest(
  normalizedUrl: string,
  signal: AbortSignal,
): Promise<PreviewFetchOutcome> {
  const wait = acquireSlot(signal);
  if (wait) {
    await wait;
  }
  try {
    if (signal.aborted) {
      throw createAbortError();
    }
    if (isNativeApp() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp())) {
      const nativePromise = PttNative.fetchLinkPreview({
        url: normalizedUrl,
        timeoutMs: FETCH_TIMEOUT_MS,
        maxBytes: LINK_PREVIEW_MAX_BYTES,
      });
      // Prevent a stalled native DNS call or aborted navigation from holding a concurrency slot indefinitely.
      const res = await new Promise<Awaited<typeof nativePromise> | null>((resolve, reject) => {
        if (signal.aborted) {
          void nativePromise.catch(() => null);
          reject(createAbortError());
          return;
        }
        let settled = false;
        const onAbort = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          void nativePromise.catch(() => null);
          reject(createAbortError());
        };
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', onAbort);
          void nativePromise.catch(() => null);
          resolve(null);
        }, FETCH_TIMEOUT_MS + 2_500);
        signal.addEventListener('abort', onAbort, { once: true });
        nativePromise.then(
          (value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
            resolve(value);
          },
          (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal.removeEventListener('abort', onAbort);
            reject(err);
          },
        );
      });
      if (signal.aborted) {
        throw createAbortError();
      }
      if (!res || typeof res.status !== 'number') {
        return { data: null, cacheable: false };
      }
      if (res.status < 200 || res.status >= 300) {
        // Only negatively cache deterministic permanent misses; never cache 429/5xx or 0/timeout.
        const deterministicMiss = res.status === 404 || res.status === 410 || res.status === 451;
        return { data: null, cacheable: deterministicMiss };
      }
      const finalUrl = res.url || normalizedUrl;
      if (isDirectImageContentType(res.contentType)) {
        return { data: buildDirectImageLinkPreview(finalUrl), cacheable: true };
      }
      if (typeof res.body !== 'string' || !res.body) {
        return { data: null, cacheable: true };
      }
      return { data: parseLinkPreviewHtml(res.body, finalUrl), cacheable: true };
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
      if (!res.ok) {
        const deterministicMiss = res.status === 404 || res.status === 410 || res.status === 451;
        return { data: null, cacheable: deterministicMiss };
      }
      const data = (await res.json().catch(() => null)) as { preview?: unknown } | null;
      if (signal.aborted) {
        throw createAbortError();
      }
      return { data: sanitizeServerPreview(data?.preview), cacheable: true };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onOuterAbort);
    }
  } catch (err) {
    if (signal.aborted) {
      throw createAbortError();
    }
    const errCode =
      err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
    const errMsg = err instanceof Error ? err.message : String(err ?? '');
    if (
      isAbortError(err) ||
      errCode === 'REQUEST_TIMEOUT' ||
      (errCode === 'NETWORK_ERROR' && /^HTTP\s+(?:429|5\d{2})\b/i.test(errMsg))
    ) {
      return { data: null, cacheable: false };
    }
    // Preserve intentional 10-minute negative cache on thrown network/native errors so
    // unreachable hosts are not retried on every scroll pass (while 429/5xx/timeouts stay uncached).
    return { data: null, cacheable: true };
  } finally {
    releaseSlot();
  }
}

export function getCachedLinkPreview(url: string): LinkPreviewData | null | undefined {
  if (isDemoMode()) return null;
  if (!isPreviewableUrl(url)) return null;
  const key = normalizeCacheKey(url);
  if (!key) return null;
  return previewCache.get(key);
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

  return inflightRequests.run(
    key,
    (controller, created) =>
      performPreviewRequest(key, controller.signal)
        .then((outcome) => {
          if (
            outcome.cacheable &&
            !controller.signal.aborted &&
            inflightRequests.isCurrent(key, created)
          ) {
            setCachedPreview(key, outcome.data);
          }
          return outcome.data;
        })
        .catch(() => null),
    { signal, abortedValue: null },
  );
}

export function clearLinkPreviewCache(): void {
  previewCache.clear();
  inflightRequests.clear();
  while (waitQueue.length > 0) {
    const waiter = waitQueue.shift();
    if (waiter) {
      waiter.cleanup();
      waiter.reject(createAbortError());
    }
  }
}

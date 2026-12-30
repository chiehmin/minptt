import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { getImageReferrerPolicy } from '../../shared/pttParserCore';
import { RefCountedInFlight } from '../../shared/inFlight';
import { LruTtlCache } from '../../shared/ttlCache';
import { createAbortError, isAbortError } from '../api/http';

const MAX_CORS_IMAGE_BLOBS = 48;
const MAX_CORS_IMAGE_TOTAL_BYTES = 128 * 1024 * 1024;
const MAX_FAILED_URLS = 120;
const PERMANENT_FAILURE_TTL_MS = 10 * 60_000;
const MAX_CORS_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_CONCURRENT_CORS_IMAGE_FETCHES = 4;
const CORS_IMAGE_TIMEOUT_MS = 20_000;

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

interface BlobCacheEntry {
  blobUrl: string;
  refCount: number;
  size: number;
}

interface BlobLease {
  key: string;
  blobUrl: string | null;
  released: boolean;
  release: () => void;
}

interface SlotWaiter {
  resolve: () => void;
  reject: (err: unknown) => void;
  cleanup: () => void;
}

const blobCache = new Map<string, BlobCacheEntry>();
let totalCachedBytes = 0;
let cacheEpoch = 0;

const inFlight = new RefCountedInFlight<string, string | null>();
const pendingLeases = new Map<string, Set<BlobLease>>();
const failedUrls = new LruTtlCache<string, true>({
  maxEntries: MAX_FAILED_URLS,
  defaultTtlMs: PERMANENT_FAILURE_TTL_MS,
});

let activeFetches = 0;
const slotWaitQueue: SlotWaiter[] = [];

function normalizeCorsImageUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return trimmed;
  try {
    return new URL(trimmed).href;
  } catch {
    return trimmed;
  }
}

function revokeBlobUrlSafe(blobUrl: string): void {
  try {
    URL.revokeObjectURL(blobUrl);
  } catch {
    // Ignore revoke errors on unsupported environments
  }
}

function cancelBodySafe(body: ReadableStream<Uint8Array> | { cancel?: () => unknown } | null | undefined): void {
  if (!body || typeof body.cancel !== 'function') return;
  try {
    const res = body.cancel();
    if (res && typeof (res as PromiseLike<unknown>).then === 'function') {
      void Promise.resolve(res).catch(() => {});
    }
  } catch {
    // Ignore cancel errors
  }
}

function deleteCacheEntry(key: string, entry: BlobCacheEntry): void {
  blobCache.delete(key);
  totalCachedBytes = Math.max(0, totalCachedBytes - entry.size);
  revokeBlobUrlSafe(entry.blobUrl);
}

function evictUnreferencedBlobs(protectedKey?: string): void {
  if (blobCache.size <= MAX_CORS_IMAGE_BLOBS && totalCachedBytes <= MAX_CORS_IMAGE_TOTAL_BYTES) {
    return;
  }
  for (const [key, entry] of Array.from(blobCache.entries())) {
    if (blobCache.size <= MAX_CORS_IMAGE_BLOBS && totalCachedBytes <= MAX_CORS_IMAGE_TOTAL_BYTES) {
      break;
    }
    if (entry.refCount > 0 || key === protectedKey) continue;
    deleteCacheEntry(key, entry);
  }
}

function acquireFetchSlot(signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  if (activeFetches < MAX_CONCURRENT_CORS_IMAGE_FETCHES) {
    activeFetches += 1;
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      const idx = slotWaitQueue.indexOf(waiter);
      if (idx >= 0) slotWaitQueue.splice(idx, 1);
      waiter.cleanup();
      reject(createAbortError());
    };
    const waiter: SlotWaiter = {
      resolve: () => {
        waiter.cleanup();
        resolve();
      },
      reject: (err) => {
        waiter.cleanup();
        reject(err);
      },
      cleanup: () => {
        signal.removeEventListener('abort', onAbort);
      },
    };
    signal.addEventListener('abort', onAbort, { once: true });
    slotWaitQueue.push(waiter);
  });
}

function releaseFetchSlot(): void {
  activeFetches = Math.max(0, activeFetches - 1);
  while (activeFetches < MAX_CONCURRENT_CORS_IMAGE_FETCHES && slotWaitQueue.length > 0) {
    const next = slotWaitQueue.shift();
    if (!next) break;
    activeFetches += 1;
    next.resolve();
  }
}

function isDeterministicHttpFailure(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

async function readResponseBlobCapped(
  res: Response,
  maxBytes: number,
  contentType: string,
  signal: AbortSignal,
): Promise<Blob | null> {
  const mime = contentType.split(';', 1)[0].trim().toLowerCase() || 'image/jpeg';
  const body = res.body as ReadableStream<Uint8Array> | null | undefined;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const onAbort = () => {
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        if (signal.aborted) {
          await reader.cancel().catch(() => {});
          throw createAbortError();
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      try {
        reader.releaseLock();
      } catch {
        // Ignore if stream already closed/errored
      }
    }
    if (total <= 0) {
      return null;
    }
    return new Blob(chunks as BlobPart[], { type: mime });
  }

  const blob = await res.blob();
  if (!blob || blob.size <= 0 || blob.size > maxBytes) {
    return null;
  }
  return blob;
}

function createReleasedLease(key: string): BlobLease {
  return { key, blobUrl: null, released: true, release: () => {} };
}

/**
 * Returns true when the document runs on a non-HTTP(S) scheme (such as iOS Capacitor's
 * `capacitor://localhost`). Per the W3C Referrer Policy spec, browsers/WKWebView omit
 * `Referer` on non-HTTP(S) origins even with `strict-origin-when-cross-origin`, which
 * triggers 403 hotlink blocks on hosts that reject `Sec-Fetch-Dest: image` without
 * `Referer` (e.g. `i.verb.tw`).
 */
export function isNonHttpOrigin(): boolean {
  if (typeof window === 'undefined' || !window.location) return false;
  return window.location.protocol !== 'http:' && window.location.protocol !== 'https:';
}

export function isRefererSensitiveImageUrl(url?: string | null): boolean {
  return Boolean(url) && getImageReferrerPolicy(url) !== 'no-referrer';
}

export function getCachedCorsImageBlob(url?: string | null): string | null {
  if (!url) return null;
  const key = normalizeCorsImageUrl(url);
  return blobCache.get(key)?.blobUrl ?? null;
}

export function retainCorsImageBlob(url: string, expectedBlobUrl?: string): boolean {
  const key = normalizeCorsImageUrl(url);
  const entry = blobCache.get(key);
  if (!entry) return false;
  if (expectedBlobUrl !== undefined && entry.blobUrl !== expectedBlobUrl) return false;
  entry.refCount += 1;
  // Touch LRU order
  blobCache.delete(key);
  blobCache.set(key, entry);
  return true;
}

export function releaseCorsImageBlob(url: string, expectedBlobUrl?: string): void {
  const key = normalizeCorsImageUrl(url);
  const entry = blobCache.get(key);
  if (!entry) return;
  if (expectedBlobUrl !== undefined && entry.blobUrl !== expectedBlobUrl) return;
  entry.refCount = Math.max(0, entry.refCount - 1);
  if (entry.refCount === 0) {
    evictUnreferencedBlobs();
  }
}

function tryAcquireCachedLease(key: string): BlobLease | null {
  const entry = blobCache.get(key);
  if (!entry) return null;
  if (!retainCorsImageBlob(key, entry.blobUrl)) return null;
  const leasedUrl = entry.blobUrl;
  const lease: BlobLease = {
    key,
    blobUrl: leasedUrl,
    released: false,
    release: () => {
      if (lease.released) return;
      lease.released = true;
      releaseCorsImageBlob(key, leasedUrl);
    },
  };
  return lease;
}

function runCoalescedBlobFetch(key: string, signal?: AbortSignal): Promise<string | null> {
  const existing = blobCache.get(key);
  if (existing) {
    blobCache.delete(key);
    blobCache.set(key, existing);
    const leases = pendingLeases.get(key);
    if (leases) {
      pendingLeases.delete(key);
      for (const lease of leases) {
        if (lease.released) continue;
        existing.refCount += 1;
        lease.blobUrl = existing.blobUrl;
      }
    }
    return Promise.resolve(existing.blobUrl);
  }
  if (failedUrls.has(key)) return Promise.resolve(null);
  if (
    !isRefererSensitiveImageUrl(key) ||
    typeof fetch !== 'function' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return Promise.resolve(null);
  }

  const startEpoch = cacheEpoch;
  return inFlight.run(
    key,
    async (controller, created) => {
      let acquiredSlot = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const requestController = new AbortController();
      const onParentAbort = () => requestController.abort();
      controller.signal.addEventListener('abort', onParentAbort, { once: true });
      try {
        await acquireFetchSlot(controller.signal);
        acquiredSlot = true;
        if (controller.signal.aborted || startEpoch !== cacheEpoch || !inFlight.isCurrent(key, created)) {
          return null;
        }
        // Start the per-request timeout only after a concurrency slot is granted so queued
        // images in photo-heavy threads are not falsely timed out.
        timer = setTimeout(() => requestController.abort(), CORS_IMAGE_TIMEOUT_MS);
        const res = await fetch(key, {
          mode: 'cors',
          credentials: 'omit',
          referrerPolicy: getImageReferrerPolicy(key),
          signal: requestController.signal,
        });
        if (startEpoch !== cacheEpoch || !inFlight.isCurrent(key, created) || controller.signal.aborted) {
          cancelBodySafe(res.body);
          return null;
        }
        if (!res.ok) {
          cancelBodySafe(res.body);
          if (isDeterministicHttpFailure(res.status)) {
            failedUrls.set(key, true);
          }
          return null;
        }
        const contentType = (res.headers.get('content-type') || '').trim();
        if (!/^image\//i.test(contentType) || /^image\/svg\+xml/i.test(contentType)) {
          cancelBodySafe(res.body);
          failedUrls.set(key, true);
          return null;
        }
        const rawLength = (res.headers.get('content-length') || '').trim();
        if (/^\d+$/.test(rawLength) && Number(rawLength) > MAX_CORS_IMAGE_BYTES) {
          cancelBodySafe(res.body);
          failedUrls.set(key, true);
          return null;
        }
        const blob = await readResponseBlobCapped(
          res,
          MAX_CORS_IMAGE_BYTES,
          contentType,
          requestController.signal,
        );
        if (startEpoch !== cacheEpoch || !inFlight.isCurrent(key, created) || controller.signal.aborted) {
          return null;
        }
        if (!blob) {
          failedUrls.set(key, true);
          return null;
        }
        const blobUrl = URL.createObjectURL(blob);
        const prev = blobCache.get(key);
        if (prev) {
          deleteCacheEntry(key, prev);
        }
        const entry: BlobCacheEntry = { blobUrl, refCount: 0, size: blob.size };
        // Synchronously grant leases to all still-active waiters BEFORE running eviction so
        // no concurrent completion in the same microtask wave can revoke `blobUrl` before
        // the caller's `.then` handler observes it.
        const waiters = pendingLeases.get(key);
        if (waiters) {
          pendingLeases.delete(key);
          for (const lease of waiters) {
            if (lease.released) continue;
            entry.refCount += 1;
            lease.blobUrl = blobUrl;
          }
        }
        blobCache.set(key, entry);
        totalCachedBytes += entry.size;
        evictUnreferencedBlobs(key);
        return blobUrl;
      } catch (err) {
        // Never poison `failedUrls` on abort, timeout, or transient network errors so
        // returning online / refreshing retries cleanly.
        if (
          startEpoch === cacheEpoch &&
          !controller.signal.aborted &&
          !requestController.signal.aborted &&
          !isAbortError(err)
        ) {
          return null;
        }
        return null;
      } finally {
        if (timer !== null) clearTimeout(timer);
        controller.signal.removeEventListener('abort', onParentAbort);
        if (acquiredSlot && startEpoch === cacheEpoch) releaseFetchSlot();
        const remaining = pendingLeases.get(key);
        if (remaining && inFlight.isCurrent(key, created)) {
          pendingLeases.delete(key);
        }
      }
    },
    { signal, abortedValue: null },
  );
}

/**
 * Fetch a CORS-enabled image (`access-control-allow-origin: *`) as a cached `blob:` URL.
 * Using `fetch(..., { mode: 'cors' })` sends `Sec-Fetch-Dest: empty` instead of `image`,
 * allowing hosts like `i.verb.tw` to load on `capacitor://localhost` where WKWebView
 * strips `Referer` for `<img>` tags.
 */
export async function fetchCorsImageBlob(url: string, signal?: AbortSignal): Promise<string | null> {
  if (!url) return null;
  const key = normalizeCorsImageUrl(url);
  return runCoalescedBlobFetch(key, signal);
}

function acquireCorsImageBlob(
  key: string,
  signal: AbortSignal,
): { immediate: BlobLease | null; promise: Promise<BlobLease | null>; cancel: () => void } {
  const cachedLease = tryAcquireCachedLease(key);
  if (cachedLease) {
    return { immediate: cachedLease, promise: Promise.resolve(cachedLease), cancel: cachedLease.release };
  }
  if (
    signal.aborted ||
    failedUrls.has(key) ||
    !isRefererSensitiveImageUrl(key) ||
    typeof fetch !== 'function' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    const empty = createReleasedLease(key);
    return { immediate: null, promise: Promise.resolve(null), cancel: empty.release };
  }

  let leaseSet = pendingLeases.get(key);
  if (!leaseSet) {
    leaseSet = new Set();
    pendingLeases.set(key, leaseSet);
  }
  const lease: BlobLease = {
    key,
    blobUrl: null,
    released: false,
    release: () => {
      if (lease.released) return;
      lease.released = true;
      const set = pendingLeases.get(key);
      if (set) {
        set.delete(lease);
        if (set.size === 0) pendingLeases.delete(key);
      }
      if (lease.blobUrl !== null) {
        const held = lease.blobUrl;
        lease.blobUrl = null;
        releaseCorsImageBlob(key, held);
      }
    },
  };
  leaseSet.add(lease);

  const promise = runCoalescedBlobFetch(key, signal).then(() => {
    if (lease.released || !lease.blobUrl) {
      lease.release();
      return null;
    }
    return lease;
  });

  return { immediate: null, promise, cancel: lease.release };
}

export function clearCorsImageBlobCacheForTests(): void {
  cacheEpoch += 1;
  inFlight.clear();
  for (const set of pendingLeases.values()) {
    for (const lease of set) {
      lease.released = true;
      lease.blobUrl = null;
    }
  }
  pendingLeases.clear();
  while (slotWaitQueue.length > 0) {
    const waiter = slotWaitQueue.shift();
    waiter?.reject(createAbortError());
  }
  activeFetches = 0;
  for (const entry of blobCache.values()) {
    revokeBlobUrlSafe(entry.blobUrl);
  }
  blobCache.clear();
  totalCachedBytes = 0;
  failedUrls.clear();
}

/**
 * One-shot viewport gate used when `capacitor://` must fetch a referer-sensitive image
 * via `fetch()` instead of relying on `<img loading="lazy">`. Keeps already-cached blobs
 * and non-deferred URLs active immediately, and latches `true` once intersecting so
 * scrolling back up never collapses an already-loaded image height (Issue #54).
 */
export function useNearViewportForCorsBlob(
  targetRef: RefObject<HTMLElement | null>,
  url: string | undefined,
  options?: { enabled?: boolean; rootMargin?: string },
): boolean {
  const enabled = options?.enabled !== false;
  const rootMargin = options?.rootMargin ?? '600px';
  const key = url ? normalizeCorsImageUrl(url) : undefined;
  const shouldDefer =
    enabled &&
    Boolean(key) &&
    isNonHttpOrigin() &&
    isRefererSensitiveImageUrl(key) &&
    !getCachedCorsImageBlob(key) &&
    typeof IntersectionObserver !== 'undefined';

  const [enteredKey, setEnteredKey] = useState<string | null>(null);
  const isReady = !shouldDefer || enteredKey === key;

  useIsomorphicLayoutEffect(() => {
    if (!shouldDefer || !key || enteredKey === key) return;
    const node = targetRef.current;
    if (!node) {
      setEnteredKey(key);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          setEnteredKey(key);
        }
      },
      { rootMargin },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [shouldDefer, key, enteredKey, rootMargin, targetRef]);

  return isReady;
}

export interface ResolvedImageSrc {
  /** Concrete URL to place in `<img src>` (either original `https://`, retained `blob:`, or `undefined` while loading a `blob:` replacement). */
  src: string | undefined;
  /** Call from `<img onError>` to retry once via CORS `fetch` when the host is referer-sensitive. Returns `true` if a fallback fetch was scheduled. */
  triggerCorsFallback: () => boolean;
}

/**
 * Resolves the renderable `src` for an external image URL while keeping the canonical
 * `https://` URL intact for caching, lightbox lookup, sharing, and native `saveImage`.
 *
 * Only returns a `blob:` URL once this hook holds an active ref-counted lease for that
 * exact entry, preventing render-to-effect or cross-fetch eviction from handing a revoked
 * `blob:` URL to `<img>`.
 */
export function useResolvedImageSrc(
  url: string | undefined,
  options?: {
    enabled?: boolean;
    onCorsError?: () => void;
  },
): ResolvedImageSrc {
  const enabled = options?.enabled !== false;
  const onCorsError = options?.onCorsError;
  const key = url ? normalizeCorsImageUrl(url) : undefined;

  const refererSensitive = Boolean(key) && isRefererSensitiveImageUrl(key);
  const [fallbackKey, setFallbackKey] = useState<string | null>(null);
  const [resolved, setResolved] = useState<{ key: string; blobUrl: string } | null>(null);
  const onCorsErrorRef = useRef(onCorsError);
  onCorsErrorRef.current = onCorsError;

  const hasCachedBlob = enabled && Boolean(key) && Boolean(getCachedCorsImageBlob(key));
  const shouldUseBlob =
    enabled &&
    Boolean(key) &&
    refererSensitive &&
    (hasCachedBlob || isNonHttpOrigin() || fallbackKey === key);

  useIsomorphicLayoutEffect(() => {
    if (!enabled || !key || (fallbackKey !== null && fallbackKey !== key)) {
      setFallbackKey(null);
    }
  }, [enabled, key, fallbackKey]);

  useIsomorphicLayoutEffect(() => {
    if (!shouldUseBlob || !key) {
      setResolved((prev) => (prev === null ? prev : null));
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    let activeLease: BlobLease | null = null;
    const { immediate, promise, cancel } = acquireCorsImageBlob(key, controller.signal);

    if (immediate && immediate.blobUrl) {
      activeLease = immediate;
      const blobUrl = immediate.blobUrl;
      setResolved((prev) => (prev?.key === key && prev.blobUrl === blobUrl ? prev : { key, blobUrl }));
    } else {
      setResolved((prev) => (prev === null ? prev : null));
      void promise.then((lease) => {
        if (cancelled) {
          lease?.release();
          return;
        }
        if (lease && lease.blobUrl) {
          activeLease = lease;
          const blobUrl = lease.blobUrl;
          setResolved((prev) => (prev?.key === key && prev.blobUrl === blobUrl ? prev : { key, blobUrl }));
        } else {
          onCorsErrorRef.current?.();
        }
      });
    }

    return () => {
      cancelled = true;
      controller.abort();
      if (activeLease) {
        activeLease.release();
        activeLease = null;
      } else {
        cancel();
      }
    };
  }, [shouldUseBlob, key]);

  const triggerCorsFallback = useCallback((): boolean => {
    if (!enabled || !key || !refererSensitive || shouldUseBlob || failedUrls.has(key)) {
      return false;
    }
    setFallbackKey(key);
    return true;
  }, [enabled, key, refererSensitive, shouldUseBlob]);

  if (!enabled || !url || !key) {
    return { src: undefined, triggerCorsFallback };
  }
  if (!shouldUseBlob) {
    return { src: url, triggerCorsFallback };
  }
  if (resolved && resolved.key === key && getCachedCorsImageBlob(key) === resolved.blobUrl) {
    return { src: resolved.blobUrl, triggerCorsFallback };
  }
  return { src: undefined, triggerCorsFallback };
}

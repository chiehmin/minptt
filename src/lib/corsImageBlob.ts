import { useCallback, useEffect, useRef, useState } from 'react';
import { getImageReferrerPolicy } from '../../shared/pttParserCore';

const MAX_CORS_IMAGE_BLOBS = 48;
const MAX_FAILED_URLS = 120;
const MAX_CORS_IMAGE_BYTES = 20 * 1024 * 1024;
const CORS_IMAGE_TIMEOUT_MS = 20_000;

interface BlobCacheEntry {
  blobUrl: string;
  refCount: number;
}

const blobCache = new Map<string, BlobCacheEntry>();
const inFlight = new Map<string, Promise<string | null>>();
const failedUrls = new Set<string>();

function addFailedUrl(url: string): void {
  failedUrls.delete(url);
  failedUrls.add(url);
  while (failedUrls.size > MAX_FAILED_URLS) {
    const oldest = failedUrls.values().next().value;
    if (oldest === undefined) break;
    failedUrls.delete(oldest);
  }
}

function evictUnreferencedBlobs(protectedKey?: string): void {
  if (blobCache.size <= MAX_CORS_IMAGE_BLOBS) return;
  for (const [key, entry] of blobCache) {
    if (blobCache.size <= MAX_CORS_IMAGE_BLOBS) break;
    if (entry.refCount > 0 || key === protectedKey) continue;
    blobCache.delete(key);
    try {
      URL.revokeObjectURL(entry.blobUrl);
    } catch {
      // Ignore revoke errors on unsupported environments
    }
  }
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
  return blobCache.get(url)?.blobUrl ?? null;
}

export function retainCorsImageBlob(url: string): void {
  const entry = blobCache.get(url);
  if (!entry) return;
  entry.refCount += 1;
  // Touch LRU order
  blobCache.delete(url);
  blobCache.set(url, entry);
}

export function releaseCorsImageBlob(url: string): void {
  const entry = blobCache.get(url);
  if (!entry) return;
  entry.refCount = Math.max(0, entry.refCount - 1);
  if (entry.refCount === 0) {
    evictUnreferencedBlobs();
  }
}

/**
 * Fetch a CORS-enabled image (`access-control-allow-origin: *`) as a cached `blob:` URL.
 * Using `fetch(..., { mode: 'cors' })` sends `Sec-Fetch-Dest: empty` instead of `image`,
 * allowing hosts like `i.verb.tw` to load on `capacitor://localhost` where WKWebView
 * strips `Referer` for `<img>` tags.
 */
export async function fetchCorsImageBlob(url: string): Promise<string | null> {
  const existing = blobCache.get(url);
  if (existing) {
    blobCache.delete(url);
    blobCache.set(url, existing);
    return existing.blobUrl;
  }
  if (failedUrls.has(url)) return null;
  if (
    !isRefererSensitiveImageUrl(url) ||
    typeof fetch !== 'function' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return null;
  }

  const active = inFlight.get(url);
  if (active) return active;

  const task = (async (): Promise<string | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CORS_IMAGE_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        mode: 'cors',
        credentials: 'omit',
        referrerPolicy: getImageReferrerPolicy(url),
        signal: controller.signal,
      });
      if (!res.ok) {
        addFailedUrl(url);
        return null;
      }
      const contentType = (res.headers.get('content-type') || '').trim();
      if (!/^image\//i.test(contentType) || /^image\/svg\+xml/i.test(contentType)) {
        addFailedUrl(url);
        return null;
      }
      const contentLength = Number(res.headers.get('content-length') || '0');
      if (Number.isFinite(contentLength) && contentLength > MAX_CORS_IMAGE_BYTES) {
        void res.body?.cancel?.()?.catch?.(() => {});
        addFailedUrl(url);
        return null;
      }
      const blob = await res.blob();
      if (!blob || blob.size <= 0 || blob.size > MAX_CORS_IMAGE_BYTES) {
        addFailedUrl(url);
        return null;
      }
      const blobUrl = URL.createObjectURL(blob);
      blobCache.set(url, { blobUrl, refCount: 0 });
      // Protect the freshly inserted key from self-eviction before the caller can retain it
      // when all MAX_CORS_IMAGE_BLOBS existing entries are still mounted (refCount > 0).
      evictUnreferencedBlobs(url);
      return blobUrl;
    } catch {
      addFailedUrl(url);
      return null;
    } finally {
      clearTimeout(timer);
    }
  })();

  const tracked = task.finally(() => {
    if (inFlight.get(url) === tracked) {
      inFlight.delete(url);
    }
  });
  inFlight.set(url, tracked);
  return tracked;
}

export function clearCorsImageBlobCacheForTests(): void {
  for (const entry of blobCache.values()) {
    try {
      URL.revokeObjectURL(entry.blobUrl);
    } catch {
      // Ignore revoke errors
    }
  }
  blobCache.clear();
  inFlight.clear();
  failedUrls.clear();
}

export interface ResolvedImageSrc {
  /** Concrete URL to place in `<img src>` (either original `https://`, cached `blob:`, or `undefined` while loading a `blob:` replacement). */
  src: string | undefined;
  /** Call from `<img onError>` to retry once via CORS `fetch` when the host is referer-sensitive. Returns `true` if a fallback fetch was scheduled. */
  triggerCorsFallback: () => boolean;
}

/**
 * Resolves the renderable `src` for an external image URL while keeping the canonical
 * `https://` URL intact for caching, lightbox lookup, sharing, and native `saveImage`.
 */
export function useResolvedImageSrc(
  url: string | undefined,
  options?: {
    enabled?: boolean;
    onCorsError?: () => void;
  },
): ResolvedImageSrc {
  const enabled = options?.enabled !== false;
  const onCorsErrorRef = useRef(options?.onCorsError);
  onCorsErrorRef.current = options?.onCorsError;

  const refererSensitive = Boolean(url) && isRefererSensitiveImageUrl(url);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [resolved, setResolved] = useState<{ url: string; blobUrl: string } | null>(null);

  const cachedBlob = enabled && url ? getCachedCorsImageBlob(url) : null;
  const shouldUseBlob =
    enabled &&
    Boolean(url) &&
    refererSensitive &&
    (Boolean(cachedBlob) || isNonHttpOrigin() || fallbackUrl === url);

  useEffect(() => {
    if (!shouldUseBlob || !url) return;
    let cancelled = false;
    let retained = false;

    const attach = (blobUrl: string) => {
      if (cancelled) return;
      retainCorsImageBlob(url);
      retained = true;
      setResolved((prev) => (prev?.url === url && prev.blobUrl === blobUrl ? prev : { url, blobUrl }));
    };

    const existing = getCachedCorsImageBlob(url);
    if (existing) {
      attach(existing);
    } else {
      void fetchCorsImageBlob(url).then((blobUrl) => {
        if (cancelled) return;
        if (blobUrl) {
          attach(blobUrl);
        } else {
          onCorsErrorRef.current?.();
        }
      });
    }

    return () => {
      cancelled = true;
      if (retained) {
        releaseCorsImageBlob(url);
      }
    };
  }, [shouldUseBlob, url]);

  const triggerCorsFallback = useCallback((): boolean => {
    if (!enabled || !url || !refererSensitive || shouldUseBlob || failedUrls.has(url)) {
      return false;
    }
    setFallbackUrl(url);
    return true;
  }, [enabled, url, refererSensitive, shouldUseBlob]);

  if (!enabled || !url) {
    return { src: undefined, triggerCorsFallback };
  }
  if (!shouldUseBlob) {
    return { src: url, triggerCorsFallback };
  }
  if (cachedBlob) {
    return { src: cachedBlob, triggerCorsFallback };
  }
  if (resolved && resolved.url === url) {
    return { src: resolved.blobUrl, triggerCorsFallback };
  }
  return { src: undefined, triggerCorsFallback };
}

// @vitest-environment happy-dom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearCorsImageBlobCacheForTests,
  fetchCorsImageBlob,
  getCachedCorsImageBlob,
  isNonHttpOrigin,
  releaseCorsImageBlob,
  retainCorsImageBlob,
  useNearViewportForCorsBlob,
  useResolvedImageSrc,
  type ResolvedImageSrc,
} from './corsImageBlob';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

function setLocationProtocol(protocol: string) {
  const original = window.location;
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...original, protocol, href: `${protocol}//localhost/` },
  });
  return () => {
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: original,
    });
  };
}

describe('corsImageBlob', () => {
  const originalFetch = globalThis.fetch;
  let blobSeq = 0;
  let createObjectURLSpy: { mockRestore: () => void };
  let revokeObjectURLSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    clearCorsImageBlobCacheForTests();
    blobSeq = 0;
    createObjectURLSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      blobSeq += 1;
      return `blob:mock-${blobSeq}`;
    });
    revokeObjectURLSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => {
    clearCorsImageBlobCacheForTests();
    globalThis.fetch = originalFetch;
    createObjectURLSpy.mockRestore();
    revokeObjectURLSpy.mockRestore();
    document.body.innerHTML = '';
  });

  it('fetches referer-sensitive verb.tw images via CORS, deduplicates concurrent calls, and rejects non-image/SVG responses', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg', 'content-length': '3' },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const url = 'https://i.verb.tw/ixV4ZPIK.jpg';
    const [a, b] = await Promise.all([fetchCorsImageBlob(url), fetchCorsImageBlob(url)]);
    expect(a).toBe('blob:mock-1');
    expect(b).toBe('blob:mock-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      url,
      expect.objectContaining({
        mode: 'cors',
        credentials: 'omit',
        referrerPolicy: 'strict-origin-when-cross-origin',
      }),
    );

    // Non-verb.tw host is never fetched through this helper
    expect(await fetchCorsImageBlob('https://i.imgur.com/abc.jpg')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // HTML / SVG responses are rejected and cached as failed
    fetchMock.mockResolvedValueOnce(
      new Response('<html>403</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    );
    expect(await fetchCorsImageBlob('https://i.verb.tw/blocked.jpg')).toBeNull();
    expect(await fetchCorsImageBlob('https://i.verb.tw/blocked.jpg')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockResolvedValueOnce(
      new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } }),
    );
    expect(await fetchCorsImageBlob('https://i.verb.tw/bad.svg')).toBeNull();
  });

  it('uses direct URL on http/https and switches to CORS blob immediately on capacitor:// or after triggerCorsFallback', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    let latest: ResolvedImageSrc | null = null;
    const onCorsError = vi.fn();
    function Harness({ url }: { url?: string }) {
      latest = useResolvedImageSrc(url, { onCorsError });
      return null;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    // 1. On http://, uses original URL directly with 0 fetch calls
    const restoreHttp = setLocationProtocol('http:');
    try {
      expect(isNonHttpOrigin()).toBe(false);
      await act(async () => {
        root.render(<Harness url="https://i.verb.tw/ixV4ZPIK.jpg" />);
        await flushMicrotasks();
      });
      expect(latest!.src).toBe('https://i.verb.tw/ixV4ZPIK.jpg');
      expect(fetchMock).not.toHaveBeenCalled();

      // Triggering fallback on <img> error fetches the blob URL once
      await act(async () => {
        expect(latest!.triggerCorsFallback()).toBe(true);
        await flushMicrotasks();
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(latest!.src).toBe('blob:mock-1');
    } finally {
      restoreHttp();
    }

    // 2. On capacitor:// (iOS WKWebView), bypasses direct <img> load and resolves blob URL immediately
    clearCorsImageBlobCacheForTests();
    fetchMock.mockClear();
    const restoreCap = setLocationProtocol('capacitor:');
    try {
      expect(isNonHttpOrigin()).toBe(true);
      await act(async () => {
        root.render(<Harness url="https://i.verb.tw/WJbbWFLs.jpg" />);
        await flushMicrotasks();
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(latest!.src).toBe('blob:mock-2');

      // Failed fetch notifies onCorsError so the caller can advance/fail cleanly
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
      await act(async () => {
        root.render(<Harness url="https://i.verb.tw/missing.jpg" />);
        await flushMicrotasks();
      });
      expect(onCorsError).toHaveBeenCalledTimes(1);
    } finally {
      restoreCap();
    }

    act(() => root.unmount());
    container.remove();
  });

  it('protects retained blobs from LRU eviction and revokes them once released over capacity', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const urlOf = (n: number) => `https://i.verb.tw/lru-${n}.jpg`;

    // Retain #1 before filling #2..#48 so #1 sits at the oldest LRU position with refCount=1
    const first = await fetchCorsImageBlob(urlOf(1));
    expect(first).toBe('blob:mock-1');
    retainCorsImageBlob(urlOf(1));
    for (let i = 2; i <= 48; i++) {
      await fetchCorsImageBlob(urlOf(i));
    }
    expect(revokeObjectURLSpy).not.toHaveBeenCalled();

    // Fetching #49 skips retained #1 and evicts unreferenced #2
    await fetchCorsImageBlob(urlOf(49));
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy).toHaveBeenCalledWith('blob:mock-2');
    expect(getCachedCorsImageBlob(urlOf(1))).toBe('blob:mock-1');
    expect(getCachedCorsImageBlob(urlOf(2))).toBeNull();

    // Releasing #1 keeps it while at capacity (48); fetching #50 then evicts oldest #1
    releaseCorsImageBlob(urlOf(1));
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(1);
    await fetchCorsImageBlob(urlOf(50));
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(2);
    expect(revokeObjectURLSpy).toHaveBeenLastCalledWith('blob:mock-1');

    // When all 48 entries are retained, #49 temporarily exceeds capacity; releasing #1 evicts immediately
    clearCorsImageBlobCacheForTests();
    revokeObjectURLSpy.mockClear();
    const keepUrlOf = (n: number) => `https://i.verb.tw/keep-${n}.jpg`;
    const firstKept = await fetchCorsImageBlob(keepUrlOf(1));
    retainCorsImageBlob(keepUrlOf(1));
    for (let i = 2; i <= 48; i++) {
      await fetchCorsImageBlob(keepUrlOf(i));
      retainCorsImageBlob(keepUrlOf(i));
    }
    await fetchCorsImageBlob(keepUrlOf(49));
    retainCorsImageBlob(keepUrlOf(49));
    expect(revokeObjectURLSpy).not.toHaveBeenCalled();

    releaseCorsImageBlob(keepUrlOf(1));
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLSpy).toHaveBeenCalledWith(firstKept);
    expect(getCachedCorsImageBlob(keepUrlOf(1))).toBeNull();
  });

  it('rejects oversized content-length responses (canceling the body) and oversized blobs without retrying', async () => {
    const cancelSpy = vi.fn(async () => {});
    const fetchMock = vi.fn(async () => ({
      ok: true,
      headers: new Headers({
        'content-type': 'image/jpeg',
        'content-length': String(21 * 1024 * 1024),
      }),
      body: { cancel: cancelSpy },
      blob: vi.fn(),
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const hugeUrl = 'https://i.verb.tw/huge.jpg';
    expect(await fetchCorsImageBlob(hugeUrl)).toBeNull();
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    // Cached as failed so a second call does not hit fetch again
    expect(await fetchCorsImageBlob(hugeUrl)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Also guard when content-length is omitted but decoded blob exceeds 20 MiB
    fetchMock.mockResolvedValueOnce({
      ok: true,
      headers: new Headers({ 'content-type': 'image/png' }),
      body: { cancel: vi.fn(async () => {}) },
      blob: vi.fn(async () => ({ size: 21 * 1024 * 1024 }) as Blob),
    });
    expect(await fetchCorsImageBlob('https://i.verb.tw/huge-chunked.png')).toBeNull();
  });

  it('stays idle with undefined src and zero fetches when enabled is false on capacitor://', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    let latest: ResolvedImageSrc | null = null;
    function Harness() {
      latest = useResolvedImageSrc('https://i.verb.tw/lazy.jpg', { enabled: false });
      return null;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const restoreCap = setLocationProtocol('capacitor:');
    try {
      await act(async () => {
        root.render(<Harness />);
        await flushMicrotasks();
      });
      expect(latest!.src).toBeUndefined();
      expect(latest!.triggerCorsFallback()).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      restoreCap();
      act(() => root.unmount());
      container.remove();
    }
  });

  it('prevents cross-fetch TOCTOU revocation when two hooks complete simultaneously at full retained capacity', async () => {
    const okRes = () =>
      new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    const resolvers = new Map<string, (res: Response) => void>();
    const fetchMock = vi.fn((input: string | URL) => {
      const url = String(input);
      if (url.includes('race-')) {
        return new Promise<Response>((resolve) => {
          resolvers.set(url, resolve);
        });
      }
      return Promise.resolve(okRes());
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // Fill all 48 slots and retain them
    for (let i = 1; i <= 48; i++) {
      const u = `https://i.verb.tw/full-${i}.jpg`;
      await fetchCorsImageBlob(u);
      expect(retainCorsImageBlob(u)).toBe(true);
    }
    revokeObjectURLSpy.mockClear();

    const seen: Record<string, string | undefined> = {};
    const onError = vi.fn();
    function Item({ id, url }: { id: string; url: string }) {
      const { src } = useResolvedImageSrc(url, { onCorsError: onError });
      seen[id] = src;
      return null;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const restoreCap = setLocationProtocol('capacitor:');
    try {
      await act(async () => {
        root.render(
          <>
            <Item id="a" url="https://i.verb.tw/race-a.jpg" />
            <Item id="b" url="https://i.verb.tw/race-b.jpg" />
          </>,
        );
      });
      expect(resolvers.size).toBe(2);

      // Resolve both in the exact same turn; neither should evict the other before its hook attaches
      await act(async () => {
        resolvers.get('https://i.verb.tw/race-a.jpg')!(okRes());
        resolvers.get('https://i.verb.tw/race-b.jpg')!(okRes());
        await flushMicrotasks(12);
      });
      expect(onError).not.toHaveBeenCalled();
      expect(seen.a).toBe('blob:mock-49');
      expect(seen.b).toBe('blob:mock-50');
      expect(revokeObjectURLSpy).not.toHaveBeenCalled();

      // Releasing an unrelated old blobUrl string must not drop refCount of the live entry
      releaseCorsImageBlob('https://i.verb.tw/race-a.jpg', 'blob:stale-wrong');
      expect(revokeObjectURLSpy).not.toHaveBeenCalled();
      expect(getCachedCorsImageBlob('https://i.verb.tw/race-a.jpg')).toBe('blob:mock-49');
    } finally {
      restoreCap();
      act(() => root.unmount());
      container.remove();
    }
  });

  it('never returns a stale revoked blobUrl after A -> B -> A cycling across eviction', async () => {
    const okRes = () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    globalThis.fetch = vi.fn(async () => okRes()) as unknown as typeof fetch;

    const observedSrcs: Array<string | undefined> = [];
    function Harness({ url }: { url: string }) {
      const { src } = useResolvedImageSrc(url);
      observedSrcs.push(src);
      return null;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const restoreCap = setLocationProtocol('capacitor:');
    try {
      const urlA = 'https://i.verb.tw/cycle-a.jpg';
      await act(async () => {
        root.render(<Harness url={urlA} />);
        await flushMicrotasks(10);
      });
      const firstBlob = getCachedCorsImageBlob(urlA);
      expect(firstBlob).toBe('blob:mock-1');

      // Switch to non-verb.tw URL so cycle-a is released
      await act(async () => {
        root.render(<Harness url="https://i.imgur.com/other.jpg" />);
        await flushMicrotasks(6);
      });

      // Evict cycle-a
      for (let i = 1; i <= 48; i++) {
        await fetchCorsImageBlob(`https://i.verb.tw/evict-${i}.jpg`);
      }
      expect(revokeObjectURLSpy).toHaveBeenCalledWith(firstBlob);

      // Switch back to cycle-a: revoked blob:mock-1 must NEVER be emitted again
      observedSrcs.length = 0;
      await act(async () => {
        root.render(<Harness url={urlA} />);
        await flushMicrotasks(10);
      });
      expect(observedSrcs).not.toContain(firstBlob);
      expect(observedSrcs[observedSrcs.length - 1]).toBe('blob:mock-50');
    } finally {
      restoreCap();
      act(() => root.unmount());
      container.remove();
    }
  });

  it('does not poison failedUrls on transient 503/network/abort errors, normalizes host case, cancels bodies on error, and enforces streaming 20 MiB cap', async () => {
    const cancel503 = vi.fn(async () => {});
    const cancelHtml = vi.fn(async () => {});
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // 1. 503 cancels body and is NOT cached as failed
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 503,
      headers: new Headers(),
      body: { cancel: cancel503 },
    });
    expect(await fetchCorsImageBlob('https://i.verb.tw/flaky.jpg')).toBeNull();
    expect(cancel503).toHaveBeenCalledTimes(1);

    // 2. Network error is NOT cached as failed
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    expect(await fetchCorsImageBlob('https://i.verb.tw/flaky.jpg')).toBeNull();

    // 3. Recovery succeeds, and mixed-case host shares the same normalized cache entry
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      }),
    );
    const recovered = await fetchCorsImageBlob('https://I.VERB.TW/flaky.jpg');
    expect(recovered).toBe('blob:mock-1');
    expect(getCachedCorsImageBlob('https://i.verb.tw/flaky.jpg')).toBe('blob:mock-1');
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // 4. Bad MIME cancels body
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/html' }),
      body: { cancel: cancelHtml },
    });
    expect(await fetchCorsImageBlob('https://i.verb.tw/html.jpg')).toBeNull();
    expect(cancelHtml).toHaveBeenCalledTimes(1);

    // 5. Streaming chunked response exceeding 20 MiB cancels reader without reading further chunks
    const readerCancel = vi.fn(async () => {});
    const chunk8MiB = new Uint8Array(8 * 1024 * 1024);
    let reads = 0;
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'image/png' }),
      body: {
        getReader: () => ({
          read: async () => {
            reads += 1;
            return { done: false, value: chunk8MiB };
          },
          cancel: readerCancel,
          releaseLock: () => {},
        }),
      },
    });
    expect(await fetchCorsImageBlob('https://i.verb.tw/stream-huge.png')).toBeNull();
    expect(reads).toBe(3);
    expect(readerCancel).toHaveBeenCalledTimes(1);
  });

  it('caps concurrent fetches to 4, aborts pending fetch on unmount, and defers off-screen blobs via useNearViewportForCorsBlob', async () => {
    const signals: AbortSignal[] = [];
    const resolvers: Array<() => void> = [];
    const fetchMock = vi.fn((_url: string | URL, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>((resolve) => {
        resolvers.push(() =>
          resolve(
            new Response(new Uint8Array([1, 2]), {
              status: 200,
              headers: { 'content-type': 'image/jpeg' },
            }),
          ),
        );
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    // 1. Concurrency cap (6 simultaneous fetches -> only 4 started until 1 completes)
    const promises = Array.from({ length: 6 }, (_, i) =>
      fetchCorsImageBlob(`https://i.verb.tw/cap-${i}.jpg`),
    );
    await flushMicrotasks(4);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    resolvers[0]();
    await flushMicrotasks(10);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    for (let i = 1; i < 6; i++) {
      resolvers[i]?.();
      await flushMicrotasks(6);
    }
    await Promise.all(promises);

    // 2. IntersectionObserver deferral + abort on unmount
    const origIO = globalThis.IntersectionObserver;
    let ioCallback: ((entries: Array<{ isIntersecting: boolean }>) => void) | null = null;
    class MockIO {
      constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
        ioCallback = cb;
      }
      observe() {}
      disconnect() {}
    }
    Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: MockIO });
    fetchMock.mockClear();
    signals.length = 0;

    function LazyHarness({ url }: { url: string }) {
      const ref = useRef<HTMLDivElement | null>(null);
      const near = useNearViewportForCorsBlob(ref, url);
      useResolvedImageSrc(url, { enabled: near });
      return <div ref={ref} />;
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const restoreCap = setLocationProtocol('capacitor:');
    try {
      await act(async () => {
        root.render(<LazyHarness url="https://i.verb.tw/offscreen.jpg" />);
        await flushMicrotasks(4);
      });
      expect(fetchMock).not.toHaveBeenCalled();

      await act(async () => {
        ioCallback?.([{ isIntersecting: true }]);
        await flushMicrotasks(4);
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(signals[0]?.aborted).toBe(false);

      act(() => root.unmount());
      await flushMicrotasks(4);
      expect(signals[0]?.aborted).toBe(true);
    } finally {
      restoreCap();
      Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: origIO });
      container.remove();
    }
  });
});

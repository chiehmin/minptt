// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearCorsImageBlobCacheForTests,
  fetchCorsImageBlob,
  isNonHttpOrigin,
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
  let revokeObjectURLSpy: { mockRestore: () => void };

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
});

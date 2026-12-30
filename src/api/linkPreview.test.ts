import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDemoModeOverrideForTests } from '../lib/demoMode';

const mockState = vi.hoisted(() => ({
  nativeApp: false,
  fetchLinkPreviewNative: vi.fn(),
}));

vi.mock('../native/pttNative', () => ({
  isNativeApp: () => mockState.nativeApp,
  PttNative: {
    fetchLinkPreview: (...args: unknown[]) => mockState.fetchLinkPreviewNative(...args),
  },
}));

import {
  clearLinkPreviewCache,
  fetchLinkPreview,
  getCachedLinkPreview,
} from './linkPreview';

describe('src/api/linkPreview', () => {
  beforeEach(() => {
    clearLinkPreviewCache();
    setDemoModeOverrideForTests(null);
    mockState.nativeApp = false;
    mockState.fetchLinkPreviewNative.mockReset();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    setDemoModeOverrideForTests(null);
    vi.useRealTimers();
  });

  it('returns null immediately in demo mode with zero network calls', async () => {
    setDemoModeOverrideForTests({ demoMode: true });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    expect(getCachedLinkPreview('https://example.com/post')).toBeNull();
    expect(await fetchLinkPreview('https://example.com/post')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mockState.fetchLinkPreviewNative).not.toHaveBeenCalled();
  });

  it('rejects non-previewable URLs before making any request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    expect(await fetchLinkPreview('http://127.0.0.1/secret')).toBeNull();
    expect(await fetchLinkPreview('https://cdn.example.com/image.png')).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fetches via /api/link-preview on web, caches results, and deduplicates in-flight requests', async () => {
    const previewPayload = {
      url: 'https://example.com/news/1',
      title: 'Breaking News',
      description: 'Summary text',
      image: 'https://example.com/og.jpg',
      domain: 'example.com',
    };

    let resolveFetch!: (res: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    expect(getCachedLinkPreview('https://example.com/news/1')).toBeUndefined();

    const p1 = fetchLinkPreview('https://example.com/news/1');
    const p2 = fetchLinkPreview('https://example.com/news/1');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/link-preview?url=https%3A%2F%2Fexample.com%2Fnews%2F1',
      expect.any(Object),
    );

    resolveFetch(
      new Response(JSON.stringify({ preview: previewPayload }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(previewPayload);
    expect(r2).toEqual(previewPayload);
    expect(getCachedLinkPreview('https://example.com/news/1')).toEqual(previewPayload);

    // Subsequent call hits cache without extra fetch
    const r3 = await fetchLinkPreview('https://example.com/news/1');
    expect(r3).toEqual(previewPayload);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('uses PttNative.fetchLinkPreview on native apps and parses returned HTML', async () => {
    mockState.nativeApp = true;
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    mockState.fetchLinkPreviewNative.mockResolvedValueOnce({
      status: 200,
      url: 'https://www.example.org/story',
      contentType: 'text/html; charset=utf-8',
      body: '<html><head><meta property="og:title" content="Native OG Title" /><meta property="og:image" content="/pic.jpg" /></head></html>',
    });

    const result = await fetchLinkPreview('https://www.example.org/story');
    expect(result).toEqual({
      url: 'https://www.example.org/story',
      title: 'Native OG Title',
      image: 'https://www.example.org/pic.jpg',
      domain: 'example.org',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mockState.fetchLinkPreviewNative).toHaveBeenCalledWith({
      url: 'https://www.example.org/story',
      timeoutMs: 4500,
      maxBytes: 98304,
    });
  });

  it('builds image-only preview on native apps when shortener redirects to direct image/*', async () => {
    mockState.nativeApp = true;
    mockState.fetchLinkPreviewNative.mockResolvedValueOnce({
      status: 200,
      url: 'https://scontent.example.net/v/photo.jpg',
      contentType: 'image/jpeg',
      body: '',
    });

    const result = await fetchLinkPreview('https://myppt.cc/gQQ0Ks');
    expect(result).toEqual({
      url: 'https://scontent.example.net/v/photo.jpg',
      domain: 'scontent.example.net',
      image: 'https://scontent.example.net/v/photo.jpg',
    });
  });

  it('never throws on network/native errors and negatively caches null for 10 minutes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('network down'));

    expect(await fetchLinkPreview('https://fail.example.com/1')).toBeNull();
    expect(getCachedLinkPreview('https://fail.example.com/1')).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Still negatively cached at +9 min
    vi.advanceTimersByTime(9 * 60_000);
    expect(await fetchLinkPreview('https://fail.example.com/1')).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Expires after 10 min
    vi.advanceTimersByTime(2 * 60_000);
    expect(getCachedLinkPreview('https://fail.example.com/1')).toBeUndefined();
    expect(await fetchLinkPreview('https://fail.example.com/1')).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('limits concurrent requests to at most 3', async () => {
    let active = 0;
    let maxObserved = 0;
    const resolvers: Array<() => void> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(
      (input) =>
        new Promise<Response>((resolve) => {
          active += 1;
          maxObserved = Math.max(maxObserved, active);
          const urlParam = new URL(String(input), 'http://localhost').searchParams.get('url')!;
          resolvers.push(() => {
            active -= 1;
            resolve(
              new Response(
                JSON.stringify({
                  preview: { url: urlParam, title: `Title ${urlParam}`, domain: 'example.com' },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              ),
            );
          });
        }),
    );

    const urls = [1, 2, 3, 4, 5, 6].map((n) => `https://example.com/item/${n}`);
    const promises = urls.map((u) => fetchLinkPreview(u));

    // Wait a microtask tick for initial 3 slots to start
    await Promise.resolve();
    expect(active).toBe(3);
    expect(maxObserved).toBe(3);

    // Drain queue one by one
    while (resolvers.length > 0) {
      const next = resolvers.shift()!;
      next();
      await new Promise((r) => setTimeout(r, 0));
    }

    const results = await Promise.all(promises);
    expect(maxObserved).toBe(3);
    expect(results.every((r) => r?.title?.startsWith('Title '))).toBe(true);
  });

  it('respects AbortSignal without throwing or breaking concurrent callers', async () => {
    let resolveFetch!: (res: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const controller = new AbortController();
    const abortedPromise = fetchLinkPreview('https://example.com/shared', controller.signal);
    const healthyPromise = fetchLinkPreview('https://example.com/shared');

    controller.abort();
    expect(await abortedPromise).toBeNull();

    resolveFetch(
      new Response(
        JSON.stringify({
          preview: { url: 'https://example.com/shared', title: 'Shared OK', domain: 'example.com' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    expect((await healthyPromise)?.title).toBe('Shared OK');
  });

  it('aborts queued requests before acquiring a slot without fetching or negative-caching null', async () => {
    const resolvers: Array<() => void> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      (input) =>
        new Promise<Response>((resolve) => {
          const urlParam = new URL(String(input), 'http://localhost').searchParams.get('url')!;
          resolvers.push(() => {
            resolve(
              new Response(
                JSON.stringify({
                  preview: { url: urlParam, title: `Title ${urlParam}`, domain: 'example.com' },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              ),
            );
          });
        }),
    );

    const activePromises = [1, 2, 3].map((n) => fetchLinkPreview(`https://example.com/active/${n}`));
    const queuedController = new AbortController();
    const queuedUrl = 'https://example.com/queued-aborted';
    const queuedPromise = fetchLinkPreview(queuedUrl, queuedController.signal);

    await Promise.resolve();
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    queuedController.abort();
    expect(await queuedPromise).toBeNull();
    // Flush microtask-deferred abort
    await Promise.resolve();
    await Promise.resolve();

    while (resolvers.length > 0) {
      resolvers.shift()!();
      await new Promise((r) => setTimeout(r, 0));
    }
    await Promise.all(activePromises);

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(getCachedLinkPreview(queuedUrl)).toBeUndefined();
  });

  it('strips URL hash fragments from cache keys, rejects non-http(s) server preview URLs, and requires 2xx on native', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          preview: {
            url: 'https://example.com/post',
            title: 'Post',
            image: 'javascript:alert(1)',
            domain: 'example.com',
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const first = await fetchLinkPreview('https://example.com/post#a');
    expect(first?.title).toBe('Post');
    expect(first?.image).toBeUndefined();
    const second = await fetchLinkPreview('https://example.com/post#b');
    expect(second?.title).toBe('Post');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          preview: { url: 'javascript:alert(1)', title: 'Bad', domain: 'example.com' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    expect(await fetchLinkPreview('https://example.com/bad-url')).toBeNull();

    mockState.nativeApp = true;
    mockState.fetchLinkPreviewNative.mockResolvedValueOnce({
      status: 301,
      url: 'https://example.com/redirected',
      contentType: 'text/html',
      body: '<html><head><title>Moved</title></head></html>',
    });
    expect(await fetchLinkPreview('https://example.com/redir')).toBeNull();
  });
});

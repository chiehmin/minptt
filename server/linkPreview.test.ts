import http from 'node:http';
import net from 'node:net';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearServerLinkPreviewCache,
  fetchPinnedResponse,
  fetchServerLinkPreview,
  isHtmlContentType,
} from './linkPreview.js';

function createStreamingHtmlResponse(
  chunks: string[],
  init: { status?: number; headers?: Record<string, string> } = {},
) {
  const encoder = new TextEncoder();
  let pulled = 0;
  let cancelled = false;

  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (pulled < chunks.length) {
          controller.enqueue(encoder.encode(chunks[pulled++]));
        } else {
          controller.close();
        }
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );

  const response = new Response(stream, {
    status: init.status ?? 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      ...(init.headers ?? {}),
    },
  });

  return {
    response,
    getPulledCount: () => pulled,
    wasCancelled: () => cancelled,
  };
}

describe('server/linkPreview', () => {
  beforeEach(() => {
    clearServerLinkPreviewCache();
  });

  it('recognizes HTML and XHTML content types only', () => {
    expect(isHtmlContentType('text/html; charset=utf-8')).toBe(true);
    expect(isHtmlContentType('application/xhtml+xml')).toBe(true);
    expect(isHtmlContentType('application/json')).toBe(false);
    expect(isHtmlContentType('image/png')).toBe(false);
    expect(isHtmlContentType(null)).toBe(false);
  });

  it('blocks SSRF URLs and DNS resolutions pointing to any non-public IP', async () => {
    const fetchFn = vi.fn();

    // Direct localhost / private literal should never invoke lookup or fetch
    const lookupSpy = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    expect(
      await fetchServerLinkPreview('http://127.0.0.1/secret', { lookup: lookupSpy, fetchFn }),
    ).toBeNull();
    expect(
      await fetchServerLinkPreview('http://169.254.169.254/latest/meta-data/', {
        lookup: lookupSpy,
        fetchFn,
      }),
    ).toBeNull();
    expect(lookupSpy).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();

    // DNS resolving to a mix of public + private IP must be rejected!
    const mixedLookup = vi.fn(async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ]);
    expect(
      await fetchServerLinkPreview('https://rebind.example.com/post', {
        lookup: mixedLookup,
        fetchFn,
      }),
    ).toBeNull();
    expect(mixedLookup).toHaveBeenCalledWith('rebind.example.com');
    expect(fetchFn).not.toHaveBeenCalled();

    // DNS resolving to IPv4-mapped IPv6 loopback must be rejected!
    const v6MappedLookup = vi.fn(async () => [{ address: '::ffff:127.0.0.1', family: 6 }]);
    expect(
      await fetchServerLinkPreview('https://v6.example.com/post', {
        lookup: v6MappedLookup,
        fetchFn,
      }),
    ).toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('re-validates DNS on every manual redirect hop and blocks redirects to private hosts', async () => {
    const lookup = vi.fn(async (host: string) => {
      if (host === 'short.example.com') return [{ address: '93.184.216.34', family: 4 }];
      if (host === 'internal.example.com') return [{ address: '192.168.1.10', family: 4 }];
      return [{ address: '93.184.216.35', family: 4 }];
    });

    const fetchFn = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target === 'https://short.example.com/go') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://internal.example.com/admin' },
        });
      }
      return new Response('<html><head><title>Should Not Reach</title></head></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    });

    const res = await fetchServerLinkPreview('https://short.example.com/go', {
      lookup,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(res).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith('short.example.com');
    expect(lookup).toHaveBeenCalledWith('internal.example.com');
  });

  it('follows valid redirects up to 4 hops and rejects chains deeper than 4 hops', async () => {
    const lookup = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);

    // 2 valid hops -> succeeds
    const fetchOk = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target === 'https://a.example.com/1') {
        return new Response(null, { status: 301, headers: { location: '/2' } });
      }
      if (target === 'https://a.example.com/2') {
        return new Response(null, { status: 302, headers: { location: 'https://b.example.com/final' } });
      }
      return new Response(
        '<html><head><meta property="og:title" content="Final Page" /></head></html>',
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    });

    const preview = await fetchServerLinkPreview('https://a.example.com/1', {
      lookup,
      fetchFn: fetchOk as unknown as typeof fetch,
    });
    expect(preview).toEqual({
      url: 'https://b.example.com/final',
      title: 'Final Page',
      domain: 'b.example.com',
    });

    // 5 redirects -> rejected
    let hopNum = 0;
    const fetchLoop = vi.fn(async () => {
      hopNum += 1;
      return new Response(null, {
        status: 302,
        headers: { location: `https://loop.example.com/hop-${hopNum}` },
      });
    });
    const tooMany = await fetchServerLinkPreview('https://loop.example.com/start', {
      lookup,
      fetchFn: fetchLoop as unknown as typeof fetch,
    });
    expect(tooMany).toBeNull();
    expect(fetchLoop).toHaveBeenCalledTimes(5); // initial + 4 redirects, 5th redirect rejected
  });

  it('rejects non-HTML content types and cancels their body stream', async () => {
    const lookup = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const { response, wasCancelled } = createStreamingHtmlResponse(['binary-payload'], {
      headers: { 'content-type': 'application/pdf' },
    });
    const fetchFn = vi.fn(async () => response);

    const preview = await fetchServerLinkPreview('https://example.com/doc', {
      lookup,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(preview).toBeNull();
    expect(wasCancelled()).toBe(true);
  });

  it('supports redirects to direct image/* responses without reading binary body while still enforcing SSRF checks', async () => {
    const lookup = vi.fn(async (host: string) => {
      if (host === 'private-img.example.com') return [{ address: '10.0.0.8', family: 4 }];
      return [{ address: '93.184.216.34', family: 4 }];
    });

    const imageStream = createStreamingHtmlResponse(['FAKE-JPEG-BYTES-1', 'FAKE-JPEG-BYTES-2'], {
      headers: { 'content-type': 'image/jpeg' },
    });
    const fetchRedirectToImage = vi.fn(async (url: string | URL | Request) => {
      const target = String(url);
      if (target === 'https://myppt.cc/gQQ0Ks') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://scontent.example.net/v/photo.jpg?dl=1' },
        });
      }
      return imageStream.response;
    });

    const preview = await fetchServerLinkPreview('https://myppt.cc/gQQ0Ks', {
      lookup,
      fetchFn: fetchRedirectToImage as unknown as typeof fetch,
    });
    expect(preview).toEqual({
      url: 'https://scontent.example.net/v/photo.jpg?dl=1',
      domain: 'scontent.example.net',
      image: 'https://scontent.example.net/v/photo.jpg?dl=1',
    });
    expect(imageStream.wasCancelled()).toBe(true);
    expect(imageStream.getPulledCount()).toBe(0);
    expect(lookup).toHaveBeenCalledWith('myppt.cc');
    expect(lookup).toHaveBeenCalledWith('scontent.example.net');

    // Redirect to a direct image on a private/SSRF IP must still be blocked!
    const fetchPrivateImage = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://private-img.example.com/secret.jpg' },
      }),
    );
    const blocked = await fetchServerLinkPreview('https://myppt.cc/ssrf01', {
      lookup,
      fetchFn: fetchPrivateImage as unknown as typeof fetch,
    });
    expect(blocked).toBeNull();
    expect(fetchPrivateImage).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith('private-img.example.com');
  });

  it('stops reading and cancels stream early on </head> and on maxBytes cap', async () => {
    const lookup = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);

    // Early cancel on </head>
    const headStream = createStreamingHtmlResponse([
      '<html><head><meta property="og:title" content="Fast Head" /></he',
      'ad><body>start',
      'X'.repeat(50_000),
      'Y'.repeat(50_000),
    ]);
    const preview = await fetchServerLinkPreview('https://fast.example.com/post', {
      lookup,
      fetchFn: vi.fn(async () => headStream.response) as unknown as typeof fetch,
    });
    expect(preview?.title).toBe('Fast Head');
    expect(headStream.wasCancelled()).toBe(true);
    expect(headStream.getPulledCount()).toBeLessThanOrEqual(2);

    // Early cancel on maxBytes cap when no </head> appears
    const hugeStream = createStreamingHtmlResponse([
      '<html><head><meta property="og:title" content="Capped" />',
      'A'.repeat(10_000),
      'B'.repeat(10_000),
      'C'.repeat(10_000),
    ]);
    const capped = await fetchServerLinkPreview('https://huge.example.com/post', {
      lookup,
      fetchFn: vi.fn(async () => hugeStream.response) as unknown as typeof fetch,
      maxBytes: 8192,
    });
    expect(capped?.title).toBe('Capped');
    expect(hugeStream.wasCancelled()).toBe(true);
    expect(hugeStream.getPulledCount()).toBeLessThanOrEqual(2);
  });

  it('caches positive hits for 30 min and misses for 5 min with bounded LRU', async () => {
    let fakeNow = 1_000_000;
    const now = () => fakeNow;
    const lookup = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const fetchFn = vi.fn(async () =>
      new Response('<html><head><meta property="og:title" content="Cached Title" /></head></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );

    const first = await fetchServerLinkPreview('https://cache.example.com/a', {
      lookup,
      fetchFn: fetchFn as unknown as typeof fetch,
      now,
    });
    expect(first?.title).toBe('Cached Title');
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Still cached at +29 min
    fakeNow += 29 * 60_000;
    const second = await fetchServerLinkPreview('https://cache.example.com/a', {
      lookup,
      fetchFn: fetchFn as unknown as typeof fetch,
      now,
    });
    expect(second?.title).toBe('Cached Title');
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Expired at +31 min
    fakeNow += 2 * 60_000;
    await fetchServerLinkPreview('https://cache.example.com/a', {
      lookup,
      fetchFn: fetchFn as unknown as typeof fetch,
      now,
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);

    // Miss cached for 5 min
    const missFetch = vi.fn(async () => new Response('not found', { status: 404 }));
    expect(
      await fetchServerLinkPreview('https://cache.example.com/miss', {
        lookup,
        fetchFn: missFetch as unknown as typeof fetch,
        now,
      }),
    ).toBeNull();
    expect(missFetch).toHaveBeenCalledTimes(1);

    fakeNow += 4 * 60_000;
    expect(
      await fetchServerLinkPreview('https://cache.example.com/miss', {
        lookup,
        fetchFn: missFetch as unknown as typeof fetch,
        now,
      }),
    ).toBeNull();
    expect(missFetch).toHaveBeenCalledTimes(1);

    fakeNow += 2 * 60_000;
    expect(
      await fetchServerLinkPreview('https://cache.example.com/miss', {
        lookup,
        fetchFn: missFetch as unknown as typeof fetch,
        now,
      }),
    ).toBeNull();
    expect(missFetch).toHaveBeenCalledTimes(2);
  });

  it('rejects non-80/443 ports, strips URL fragments from cache key, and enforces DNS/shared timeout', async () => {
    const fetchFn = vi.fn(async () =>
      new Response('<html><head><title>Frag</title></head></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );
    const lookup = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);

    expect(
      await fetchServerLinkPreview('https://example.com:8443/admin', {
        lookup,
        fetchFn: fetchFn as unknown as typeof fetch,
      }),
    ).toBeNull();
    expect(
      await fetchServerLinkPreview('http://example.com:8080/status', {
        lookup,
        fetchFn: fetchFn as unknown as typeof fetch,
      }),
    ).toBeNull();
    expect(lookup).not.toHaveBeenCalled();

    // Fragment stripped -> second fetch hits cache
    const first = await fetchServerLinkPreview('https://frag.example.com/post#top', {
      lookup,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const second = await fetchServerLinkPreview('https://frag.example.com/post#comments', {
      lookup,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(first?.title).toBe('Frag');
    expect(second?.title).toBe('Frag');
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Exhausted shared deadline across DNS lookup rejects without calling fetchFn
    let fakeNow = 1000;
    const slowLookup = vi.fn(async () => {
      fakeNow += 5000;
      return [{ address: '93.184.216.34', family: 4 }];
    });
    const res = await fetchServerLinkPreview('https://slow.example.com/page', {
      lookup: slowLookup,
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => fakeNow,
      timeoutMs: 1000,
    });
    expect(res).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('handles 205 Reset Content, rejects out-of-range status codes, and tolerates stream data after cancel', async () => {
    const httpServer = http.createServer((req, res) => {
      if (req.url === '/reset') {
        res.writeHead(205);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.write('<html><head><title>Stream</title></head>');
      const timer = setInterval(() => {
        if (res.destroyed) {
          clearInterval(timer);
          return;
        }
        res.write('x'.repeat(1024));
      }, 5);
      req.on('close', () => clearInterval(timer));
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const httpPort = (httpServer.address() as net.AddressInfo).port;

    const rawServer = net.createServer((socket) => {
      socket.once('data', () => {
        socket.end('HTTP/1.1 600 Invalid\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      });
    });
    await new Promise<void>((resolve) => rawServer.listen(0, '127.0.0.1', resolve));
    const rawPort = (rawServer.address() as net.AddressInfo).port;

    try {
      const resetRes = await fetchPinnedResponse(
        new URL(`http://127.0.0.1:${httpPort}/reset`),
        { address: '127.0.0.1', family: 4 },
        2000,
      );
      expect(resetRes.status).toBe(205);
      expect(resetRes.body).toBeNull();

      const streamRes = await fetchPinnedResponse(
        new URL(`http://127.0.0.1:${httpPort}/stream`),
        { address: '127.0.0.1', family: 4 },
        2000,
      );
      const reader = streamRes.body!.getReader();
      await reader.read();
      await reader.cancel();
      await new Promise((r) => setTimeout(r, 30));

      await expect(
        fetchPinnedResponse(
          new URL(`http://127.0.0.1:${rawPort}/bad`),
          { address: '127.0.0.1', family: 4 },
          2000,
        ),
      ).rejects.toThrow(/Invalid HTTP status: 600/);
    } finally {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      await new Promise<void>((resolve) => rawServer.close(() => resolve()));
    }
  });
});

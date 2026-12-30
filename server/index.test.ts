import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, MAX_SHORTEN_BODY_BYTES, MAX_UPLOAD_BODY_BYTES } from './index.js';
import { clearServerPttCacheForTests } from './pttClient.js';

function createChunkedStream(totalBytes: number, chunkSize = 64 * 1024): ReadableStream<Uint8Array> {
  let sent = 0;
  const fill = new Uint8Array(chunkSize);
  fill.fill(0x61); // 'a'
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      const remaining = totalBytes - sent;
      const chunk = remaining >= chunkSize ? fill : fill.subarray(0, remaining);
      sent += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
}

describe('server/index Hono routes, CORS & bodyLimit enforcement', () => {
  it('responds on /api/health and enforces non-wildcard CORS policy', async () => {
    const app = createApp({ corsOrigin: 'https://allowed.example.com' });

    const healthRes = await app.request('/api/health');
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; name: string };
    expect(health.ok).toBe(true);
    expect(health.name).toBe('MinPtt Relay');

    // Configured CORS origin is echoed
    const allowedRes = await app.request('http://localhost:3001/api/health', {
      headers: { Origin: 'https://allowed.example.com' },
    });
    expect(allowedRes.headers.get('access-control-allow-origin')).toBe('https://allowed.example.com');

    // Same-host Origin is allowed
    const sameHostRes = await app.request('http://localhost:3001/api/health', {
      headers: { Origin: 'http://localhost:3001', Host: 'localhost:3001' },
    });
    expect(sameHostRes.headers.get('access-control-allow-origin')).toBe('http://localhost:3001');

    // Untrusted cross-origin is rejected (no ACAO header)
    const evilRes = await app.request('http://localhost:3001/api/health', {
      headers: { Origin: 'https://evil.example.org', Host: 'localhost:3001' },
    });
    expect(evilRes.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('rejects missing, malformed, and SSRF URLs on /api/link-preview with 400', async () => {
    const app = createApp({ corsOrigin: '' });

    for (const bad of [
      '',
      'not-a-url',
      'javascript:alert(1)',
      'http://127.0.0.1/secret',
      'http://localhost:3001/api/health',
      'http://169.254.169.254/latest/meta-data/',
      'https://user:pass@example.com/page',
    ]) {
      const qs = bad ? `?url=${encodeURIComponent(bad)}` : '';
      const res = await app.request(`/api/link-preview${qs}`);
      expect(res.status, `expected 400 for ${bad}`).toBe(400);
      const body = (await res.json()) as { error?: string };
      expect(body.error).toBeTruthy();
    }
  });

  it('returns 400 for invalid /api/tools/shorten-url bodies and 413 for >16KB payloads (including chunked)', async () => {
    const app = createApp({ corsOrigin: '' });

    // Invalid JSON / missing url -> 400
    const badRes = await app.request('/api/tools/shorten-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(badRes.status).toBe(400);

    // Oversized > 16 KB streamed body WITHOUT Content-Length -> 413 JSON
    const reqInit: RequestInit & { duplex: 'half' } = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: createChunkedStream(MAX_SHORTEN_BODY_BYTES + 1024, 4096),
      duplex: 'half',
    };
    const oversizeRes = await app.request(
      new Request('http://localhost/api/tools/shorten-url', reqInit),
    );
    expect(oversizeRes.status).toBe(413);
    const oversizeBody = (await oversizeRes.json()) as { error?: string };
    expect(oversizeBody.error).toBeTruthy();
  });

  it('returns 400 for missing /api/tools/upload-image params and 413 for chunked >15MB payloads without Content-Length', async () => {
    const app = createApp({ corsOrigin: '' });

    const missingRes = await app.request('/api/tools/upload-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mimeType: 'image/png' }),
    });
    expect(missingRes.status).toBe(400);

    // Chunked streaming payload exceeding 15 MB with NO Content-Length header -> 413 JSON
    const reqInit: RequestInit & { duplex: 'half' } = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: createChunkedStream(MAX_UPLOAD_BODY_BYTES + 64 * 1024, 256 * 1024),
      duplex: 'half',
    };
    const chunkedOversizeRes = await app.request(
      new Request('http://localhost/api/tools/upload-image', reqInit),
    );
    expect(chunkedOversizeRes.status).toBe(413);
    const body = (await chunkedOversizeRes.json()) as { error?: string };
    expect(body.error).toBe('圖片超過 10 MB 上限');
  });

  it('forwards sincePushCount on /poll with Cache-Control: no-store and caps ?preview=1 responses at 48 KB', async () => {
    const app = createApp({ corsOrigin: '' });
    clearServerPttCacheForTests();
    const articleHtml = `
      <div id="main-content" class="bbs-screen bbs-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">op ()</span></div>
        <div class="article-metaline-right"><span class="article-meta-tag">看板</span><span class="article-meta-value">Test</span></div>
        <div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[測試] Route</span></div>
        <div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Mon Dec 28 08:00:00 2026</span></div>
        Body https://i.imgur.com/cover01.jpg
        <div class="push"><span class="push-tag">推 </span><span class="push-userid">u1</span><span class="push-content">: first</span><span class="push-ipdatetime"> 12/28 08:01</span></div>
      </div>
      <div id="article-polling" data-pollurl="/poll/Test/M.1798303652.A.D8E.html?cacheKey=1-1&amp;offset=300&amp;offset-sig=s300" data-longpollurl="/v1/longpoll?id=route1" data-offset="300"></div>
    `;
    let upstreamLongPolls = 0;
    let previewBytesRead = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('M.1798303652.A.D8E.html')) {
        return new Response(articleHtml, { status: 200, headers: { 'Content-Type': 'text/html' } });
      }
      if (url.includes('/v1/longpoll')) {
        upstreamLongPolls++;
        return new Response(JSON.stringify({ size: 300, sig: 's300' }), { status: 200 });
      }
      if (url.includes('M.1798303652.A.FFF.html')) {
        const prefix = Buffer.from(
          '<div id="main-content"><a href="https://i.imgur.com/thumb99.jpg">https://i.imgur.com/thumb99.jpg</a>',
          'utf8',
        );
        const pad = Buffer.alloc(16 * 1024, 0x78);
        const tailImg = Buffer.from(
          '<a href="https://i.imgur.com/toolate.jpg">https://i.imgur.com/toolate.jpg</a></div>',
          'utf8',
        );
        let chunksSent = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (chunksSent === 0) {
              chunksSent++;
              previewBytesRead += prefix.byteLength;
              controller.enqueue(prefix);
              return;
            }
            if (chunksSent === 9) {
              chunksSent++;
              previewBytesRead += tailImg.byteLength;
              controller.enqueue(tailImg);
              controller.close();
              return;
            }
            chunksSent++;
            previewBytesRead += pad.byteLength;
            controller.enqueue(pad);
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/html', 'Content-Length': String(160 * 1024) },
        });
      }
      return new Response('not found', { status: 404 });
    });

    // Poll with sincePushCount=0 immediately returns the 1 cached push without hitting /v1/longpoll
    const pollRes = await app.request(
      '/api/boards/Test/articles/M.1798303652.A.D8E/poll?long=1&waitMs=5000&sincePushCount=0',
    );
    expect(pollRes.status).toBe(200);
    expect(pollRes.headers.get('cache-control')).toBe('no-store');
    const pollBody = (await pollRes.json()) as {
      status: string;
      basePushCount?: number;
      pushes?: Array<{ content: string }>;
    };
    expect(pollBody.status).toBe('updated');
    expect(pollBody.basePushCount).toBe(0);
    expect(pollBody.pushes?.map((p) => p.content)).toEqual(['first']);
    expect(upstreamLongPolls).toBe(0);

    // Preview route caps streamed read to 48 KB even when caller requests maxBytes=999999
    // (ReadableStream default highWaterMark may prefetch 1 chunk while reader.cancel() stops well before 160 KB)
    const previewRes = await app.request(
      '/api/boards/Test/articles/M.1798303652.A.FFF?preview=1&maxBytes=999999',
    );
    expect(previewRes.status).toBe(200);
    expect(previewBytesRead).toBeLessThan(100 * 1024);
    const previewBody = (await previewRes.json()) as { media: Array<{ url: string }> };
    expect(previewBody.media.some((m) => m.url.includes('thumb99.jpg'))).toBe(true);
    expect(previewBody.media.some((m) => m.url.includes('toolate.jpg'))).toBe(false);
  });

  it('rejects non-JSON Content-Type (415) and cross-origin Origin (403) on POST /api/tools/*', async () => {
    const app = createApp({ corsOrigin: '' });

    const textPlainRes = await app.request('http://relay.example.com/api/tools/shorten-url', {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain',
        Host: 'relay.example.com',
      },
      body: JSON.stringify({ url: 'https://example.com' }),
    });
    expect(textPlainRes.status).toBe(415);

    const csrfRes = await app.request('http://relay.example.com/api/tools/shorten-url', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Host: 'relay.example.com',
        Origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ url: 'https://example.com' }),
    });
    expect(csrfRes.status).toBe(403);
  });

  it('serves /api/boards/cls/:id with caching, validates class IDs (400), and maps upstream 404', async () => {
    const app = createApp({ corsOrigin: '' });

    const badNonNumeric = await app.request('/api/boards/cls/abc');
    expect(badNonNumeric.status).toBe(400);
    const badZero = await app.request('/api/boards/cls/0');
    expect(badZero.status).toBe(400);

    const clsHtml = `
      <div class="b-list-container">
        <div class="b-ent">
          <a class="board" href="/cls/806">
            <div class="board-name">J_Group</div>
            <div class="board-nuser"></div>
            <div class="board-class">一一</div>
            <div class="board-title">&#931;生活娛樂館   生活, 娛樂, 心情</div>
          </a>
        </div>
        <div class="b-ent">
          <a class="board" href="/bbs/QuestCenter/index.html">
            <div class="board-name">QuestCenter</div>
            <div class="board-nuser">2</div>
            <div class="board-class">推廣</div>
            <div class="board-title">&#9678;[推廣] 看板資訊公佈欄</div>
          </a>
        </div>
      </div>
    `;

    let upstreamCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      upstreamCalls++;
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/cls/1')) {
        return new Response(clsHtml, { status: 200, headers: { 'content-type': 'text/html' } });
      }
      return new Response('Not Found', { status: 404 });
    });

    const ok1 = await app.request('/api/boards/cls/1');
    expect(ok1.status).toBe(200);
    const body1 = (await ok1.json()) as {
      classId: number;
      entries: Array<{ kind: string; name: string }>;
    };
    expect(body1.classId).toBe(1);
    expect(body1.entries.map((e) => `${e.kind}:${e.name}`)).toEqual([
      'class:J_Group',
      'board:QuestCenter',
    ]);
    expect(upstreamCalls).toBe(1);

    // Cached second hit avoids upstream fetch
    const ok2 = await app.request('/api/boards/cls/1');
    expect(ok2.status).toBe(200);
    expect(upstreamCalls).toBe(1);

    const notFound = await app.request('/api/boards/cls/999999');
    expect(notFound.status).toBe(404);
  });
});

afterEach(() => {
  clearServerPttCacheForTests();
  vi.restoreAllMocks();
});

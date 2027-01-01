import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NodeWebSocket from 'ws';
import { parseArticle, parseBoardPage, parseHotBoards } from '../server/pttParser';
import { startMockPttbbsTcp } from './lib/mock-pttbbs-tcp.mjs';
import {
  assertLoopbackHost,
  getPushChannelId,
  normalizeLoopbackHttpUrl,
  renderArticleHtml,
  renderBoardPageHtml,
  renderHotBoardsHtml,
  renderOver18Html,
  signPushNotification,
  startPttTestSite,
} from './lib/ptt-test-site.mjs';

const cleanups = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()();
  }
});

describe('ptt-test-site HTML parity & loopback bridge', () => {
  it('refuses non-loopback TCP hosts so it can never reach formal PTT', () => {
    expect(() => assertLoopbackHost('ws.ptt.cc')).toThrow();
    expect(() => assertLoopbackHost('www.ptt.cc')).toThrow();
    expect(() => assertLoopbackHost('192.168.1.10')).toThrow();
    expect(() => assertLoopbackHost('127.0.0.1')).not.toThrow();
    expect(() => assertLoopbackHost('localhost')).not.toThrow();
  });

  it('renders HTML compatible with the real MinPtt HTML parser (hotboards, board, over18, classic & nest)', () => {
    const boards = parseHotBoards(
      renderHotBoardsHtml([{ name: 'TestClassic', nuserRaw: '5', className: 'TEST', title: 'Test Board' }]),
    );
    expect(boards).toHaveLength(1);
    expect(boards[0].name).toBe('TestClassic');

    const over18Page = parseBoardPage(renderOver18Html('/bbs/TestOver18/index.html'), 'TestOver18', null, null, false);
    expect(over18Page.requiresOver18).toBe(true);

    const boardPage = parseBoardPage(
      renderBoardPageHtml('TestClassic', {
        articles: [
          { id: 'M.1798400002.A.002', title: '[測試] 第二篇', author: 'alice', date: ' 1/01', pushRaw: '10' },
          { id: 'M.1798400001.A.001', title: '(本文已被刪除) [bob]', author: '-', date: ' 1/01', isDeleted: true },
        ],
        pinnedArticles: [
          { id: 'M.1700000001.A.001', title: '[公告] 置底', author: 'SYSOP', date: '12/01', mark: 'M' },
        ],
      }),
      'TestClassic',
    );
    expect(boardPage.articles.map((a) => a.title)).toEqual(['[測試] 第二篇', '(本文已被刪除) [bob]']);
    expect(boardPage.articles[1].isDeleted).toBe(true);
    expect(boardPage.pinnedArticles).toHaveLength(1);

    const classic = parseArticle(
      renderArticleHtml({
        board: 'TestClassic',
        title: '[測試] 內文測試',
        bodyLines: ['第一行', '第二行'],
        pushes: [{ tag: '推', userId: 'tester12char', content: '讚', ipDatetime: '127.0.0.1 01/01 12:00' }],
      }),
      'TestClassic',
      'M.1798400002.A.002',
    );
    expect(classic.title).toBe('[測試] 內文測試');
    expect(classic.pushes).toHaveLength(1);
    expect(classic.pushes[0].content).toBe('讚');

    const nest = parseArticle(
      renderArticleHtml({
        board: 'TestNest',
        title: '[測試] 巢狀',
        bodyLines: ['hello nest'],
        commentMode: 'nest',
        rating: { upvotes: 3, downvotes: 1, score: 2 },
      }),
      'TestNest',
      'M.1798400003.A.003',
    );
    expect(nest.commentMode).toBe('nest');
    expect(nest.rating?.score).toBe(2);
  });

  it('guards control endpoints with token, serves Over-18 redirect, and bridges WS <-> mock TCP recording Origin', async () => {
    const mock = await startMockPttbbsTcp();
    cleanups.push(() => mock.close());
    const site = await startPttTestSite({ tcpPort: mock.port, isMock: true });
    cleanups.push(() => site.close());

    // Control endpoint requires token
    const unauth = await fetch(`${site.controlBaseUrl}/config`);
    expect(unauth.status).toBe(403);
    const auth = await fetch(`${site.controlBaseUrl}/config`, {
      headers: { 'X-Test-Site-Token': site.token },
    });
    expect(auth.status).toBe(200);
    const cfg = await auth.json();
    expect(cfg.isMock).toBe(true);

    // Over-18 redirects without cookie, succeeds with Cookie: over18=1
    const noCookie = await fetch(`${site.origin}/bbs/TestOver18/index.html`, { redirect: 'manual' });
    expect(noCookie.status).toBe(302);
    expect(noCookie.headers.get('location')).toContain('/ask/over18');
    const withCookie = await fetch(`${site.origin}/bbs/TestOver18/index.html`, {
      headers: { Cookie: 'over18=1' },
    });
    expect(withCookie.status).toBe(200);
    expect(await withCookie.text()).toContain('Over18 已通過測試');

    // WebSocket connects, records Origin, and receives mock login prompt
    const ws = new NodeWebSocket(`ws://127.0.0.1:${site.port}/bbs`, {
      headers: { Origin: 'https://term.ptt.cc' },
    });
    cleanups.push(async () => ws.close());
    const firstMsg = await new Promise((resolve, reject) => {
      ws.once('message', (d) => resolve(Buffer.from(d).toString('utf8')));
      ws.once('error', reject);
      setTimeout(() => reject(new Error('WS timeout')), 3_000);
    });
    expect(firstMsg).toContain('請輸入代號');
    expect(site.state.wsOrigins).toEqual(['https://term.ptt.cc']);
    ws.close();
  });

  it('completes full PttBbsSession login/post/push/delete/favorites/mail flow over mock-pttbbs-tcp', async () => {
    const mock = await startMockPttbbsTcp();
    cleanups.push(() => mock.close());
    const site = await startPttTestSite({ tcpPort: mock.port, isMock: true });
    cleanups.push(() => site.close());

    const origWs = globalThis.WebSocket;
    const origWin = globalThis.window;
    class NodeWsShim {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      binaryType = 'arraybuffer';
      onopen = null;
      onmessage = null;
      onerror = null;
      onclose = null;
      constructor(url) {
        this.inner = new NodeWebSocket(url, { headers: { Origin: 'https://term.ptt.cc' } });
        this.inner.binaryType = 'arraybuffer';
        this.inner.on('open', () => this.onopen?.({}));
        this.inner.on('message', (d) => {
          const ab = Buffer.isBuffer(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d;
          this.onmessage?.({ data: ab });
        });
        this.inner.on('error', (e) => this.onerror?.(e));
        this.inner.on('close', () => this.onclose?.({}));
      }
      get readyState() { return this.inner.readyState; }
      send(d) { if (this.inner.readyState === NodeWebSocket.OPEN) this.inner.send(d); }
      close() { try { this.inner.close(); } catch {} }
    }
    const store = new Map([['minptt_analytics_opt_out', '1']]);
    globalThis.WebSocket = NodeWsShim;
    globalThis.window = {
      location: { protocol: 'http:', host: '127.0.0.1' },
      localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    };
    cleanups.push(async () => {
      globalThis.WebSocket = origWs;
      globalThis.window = origWin;
    });

    const { PttBbsSession } = await import('../src/bbs/session');
    const session = new PttBbsSession({ endpoint: { wsUrl: `ws://127.0.0.1:${site.port}/bbs`, origin: 'https://term.ptt.cc' } });
    cleanups.push(async () => session.disconnect(false));

    await expect(session.login('tester12char', 'badpw99', { remember: false })).rejects.toThrow();
    await session.login('tester12char', 'ptt1234', { remember: false, autoKeepDuplicate: true });
    expect(session.getSnapshot().isAuthenticated).toBe(true);

    const posted = await session.postArticle({ board: 'TestClassic', title: 'Mock發文', body: 'Line 1\nLine 2' });
    expect(posted.aid).toBe(mock.publishedAid);
    expect(posted.articleId).toBe(mock.publishedId);

    const pushed = await session.pushArticle('TestClassic', posted.aid, 'arrow', 'Mock推文');
    expect(pushed).toBe(1);
    expect(mock.getState().postPushes).toEqual(['Mock推文']);

    await session.deleteArticle('TestClassic', posted.aid);
    expect(mock.getState().hasPost).toBe(false);

    const favs = await session.fetchFavoriteTree({ force: true });
    expect(favs.boards).toContain('TestClassic');
    const mails = await session.fetchMailList(1);
    expect(mails).toEqual([]);

    // POST /__control/close-ws requires the per-run token and disconnects active WS sessions cleanly.
    const unauthClose = await fetch(`${site.controlBaseUrl}/close-ws`, { method: 'POST' });
    expect(unauthClose.status).toBe(403);
    const authClose = await fetch(`${site.controlBaseUrl}/close-ws`, {
      method: 'POST',
      headers: { 'X-Test-Site-Token': site.token },
    });
    expect(authClose.status).toBe(200);
    expect(await authClose.json()).toEqual({ ok: true, closed: 1 });
    await vi.waitFor(() => {
      expect(session.getSnapshot().isAuthenticated).toBe(false);
    });
  }, 20_000);

  it('reverse-proxies loopback upstreamHttpUrl, enforces force404Paths, blocks non-loopback upstream, and signs /v1/longpoll', async () => {
    expect(() => normalizeLoopbackHttpUrl('https://www.ptt.cc')).toThrow();
    expect(() => normalizeLoopbackHttpUrl('http://www.ptt.cc')).toThrow();
    expect(() => normalizeLoopbackHttpUrl('http://10.0.0.5:8080')).toThrow();
    expect(() => normalizeLoopbackHttpUrl('http://user:pass@127.0.0.1:8080')).toThrow();
    expect(normalizeLoopbackHttpUrl('http://127.0.0.1:3080/bbs')).toBe('http://127.0.0.1:3080');

    const secret = 'unit-test-secret';
    let offset = 100;
    let omitPolling = false;
    const upstream = http.createServer((req, res) => {
      if (req.url === '/bbs/TestClassic/M.1798400001.A.123.html' || req.url === '/bbs/testclassic/M.1798400001.A.123.html') {
        const ch = getPushChannelId('TestClassic', 'M.1798400001.A.123', secret);
        const sig = signPushNotification('TestClassic', 'M.1798400001.A.123', offset, secret);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (omitPolling) {
          res.end('<div id="main-content">ok</div>');
          return;
        }
        res.end(`<div id="main-content">ok</div><div id="article-polling" data-pollurl="/poll/TestClassic/M.1798400001.A.123.html?cacheKey=1-1&amp;offset=${offset}&amp;offset-sig=${sig}" data-longpollurl="/v1/longpoll?id=${ch}" data-offset="${offset}"></div>`);
        return;
      }
      if (req.url?.startsWith('/bbs/TestClassic/search')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<div>upstream-search-ok</div>');
        return;
      }
      if (req.url === '/bbs/redir-ptt') {
        res.writeHead(302, { Location: 'https://www.ptt.cc/bbs/hotboards.html?x=1' });
        res.end();
        return;
      }
      if (req.url === '/bbs/redir-evil') {
        res.writeHead(302, { Location: 'https://evil.example/escape' });
        res.end();
        return;
      }
      if (req.url === '/bbs/redir-proto-rel') {
        res.writeHead(302, { Location: 'https://www.ptt.cc//evil.example/pwn' });
        res.end();
        return;
      }
      if (req.url === '/bbs/redir-up-proto-rel') {
        res.writeHead(302, { Location: `http://127.0.0.1:${upstream.address().port}//evil.example/pwn` });
        res.end();
        return;
      }
      if (req.url === '/bbs/echo-post' && req.method === 'POST') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(`len=${Buffer.concat(chunks).length}`);
        });
        return;
      }
      res.writeHead(404);
      res.end('nope');
    });
    await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
    cleanups.push(() => new Promise((r) => upstream.close(() => r())));
    const upPort = upstream.address().port;

    const mock = await startMockPttbbsTcp();
    cleanups.push(() => mock.close());
    const site = await startPttTestSite({
      tcpPort: mock.port,
      upstreamHttpUrl: `http://127.0.0.1:${upPort}`,
      pushStreamSecret: secret,
    });
    cleanups.push(() => site.close());
    expect(site.realWeb).toBe(true);

    const artPath = '/bbs/TestClassic/M.1798400001.A.123.html';
    // Lowercase board fetch still registers canonical polling channel from data-pollurl
    expect((await fetch(`${site.origin}/bbs/testclassic/M.1798400001.A.123.html`)).status).toBe(200);
    expect(await (await fetch(`${site.origin}/bbs/TestClassic/search?q=hi`)).text()).toContain('upstream-search-ok');

    // Path traversal, encoded slash/nul, malformed encoding, and protocol-relative URLs return 400
    const rawStatus = (rawTarget) =>
      new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: site.port, path: rawTarget, method: 'GET' }, (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on('error', reject);
        req.end();
      });
    expect(await rawStatus('//evil.com/bbs/hotboards.html')).toBe(400);
    expect(await rawStatus('/bbs/..%2fman/index.html')).toBe(400);
    expect(await rawStatus('/bbs/%2e%2e/man/index.html')).toBe(400);
    expect(await rawStatus('/bbs/%ZZ')).toBe(400);

    // Upstream Location headers are rewritten to relative for www.ptt.cc and rejected (502) for external hosts
    const rPtt = await fetch(`${site.origin}/bbs/redir-ptt`, { redirect: 'manual' });
    expect(rPtt.status).toBe(302);
    expect(rPtt.headers.get('location')).toBe('/bbs/hotboards.html?x=1');
    const rEvil = await fetch(`${site.origin}/bbs/redir-evil`, { redirect: 'manual' });
    expect(rEvil.status).toBe(502);
    expect((await fetch(`${site.origin}/bbs/redir-proto-rel`, { redirect: 'manual' })).status).toBe(502);
    expect((await fetch(`${site.origin}/bbs/redir-up-proto-rel`, { redirect: 'manual' })).status).toBe(502);

    // Oversized POST cleanly returns 413; 0-byte POST succeeds
    const emptyPost = await fetch(`${site.origin}/bbs/echo-post`, { method: 'POST' });
    expect(emptyPost.status).toBe(200);
    expect(await emptyPost.text()).toBe('len=0');
    const bigPost = await fetch(`${site.origin}/bbs/echo-post`, { method: 'POST', body: 'x'.repeat(70 * 1024) });
    expect(bigPost.status).toBe(413);

    // force404Paths overrides upstream 200 across case, encoding, and duplicate slashes
    await fetch(`${site.controlBaseUrl}/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-Site-Token': site.token },
      body: JSON.stringify({ force404Paths: [`${artPath}?ignored=1`] }),
    });
    expect((await fetch(`${site.origin}${artPath}`)).status).toBe(404);
    expect((await fetch(`${site.origin}/bbs/%54estClassic/M.1798400001.A.123.html`)).status).toBe(404);
    expect(await rawStatus('/bbs/TestClassic//M.1798400001.A.123.html')).toBe(404);

    // /v1/longpoll signs the updated offset with exact SHA-1, rejects POST, and handles weak/multi/* If-None-Match
    offset = 240;
    const ch = getPushChannelId('TestClassic', 'M.1798400001.A.123', secret);
    expect((await fetch(`${site.origin}/v1/longpoll?id=${ch}`, { method: 'POST' })).status).toBe(405);
    const lpRes = await fetch(`${site.origin}/v1/longpoll?id=${ch}`);
    expect(lpRes.status).toBe(200);
    const etag = lpRes.headers.get('etag');
    const lp = await lpRes.json();
    expect(lp.size).toBe(240);
    expect(lp.sig).toBe(signPushNotification('TestClassic', 'M.1798400001.A.123', 240, secret));
    expect((await fetch(`${site.origin}/v1/longpoll?id=${ch}`, { headers: { 'If-None-Match': etag } })).status).toBe(304);
    expect((await fetch(`${site.origin}/v1/longpoll?id=${ch}`, { headers: { 'If-None-Match': `W/${etag}` } })).status).toBe(304);
    expect((await fetch(`${site.origin}/v1/longpoll?id=${ch}`, { headers: { 'If-None-Match': `"off-1", ${etag}` } })).status).toBe(304);
    expect((await fetch(`${site.origin}/v1/longpoll?id=${ch}`, { headers: { 'If-None-Match': '*' } })).status).toBe(304);
    expect((await fetch(`${site.origin}/v1/longpoll?id=${ch}`, { headers: { 'If-None-Match': '0' } })).status).toBe(200);

    // Missing #article-polling on 200 returns 204
    omitPolling = true;
    expect((await fetch(`${site.origin}/v1/longpoll?id=${ch}`)).status).toBe(204);
    omitPolling = false;

    // Redirect-evil guard probe remains handled locally
    const evil = await fetch(`${site.origin}/__control/redirect-evil`, { redirect: 'manual' });
    expect(evil.status).toBe(302);
    expect(evil.headers.get('location')).toBe('https://evil.example/pwn');
  });

  it('proxies IPv6 loopback http://[::1]:port upstream cleanly', async () => {
    const upstream6 = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ipv6-ok');
    });
    const bound = await new Promise((resolve) => {
      upstream6.once('error', () => resolve(false));
      upstream6.listen(0, '::1', () => resolve(true));
    });
    if (!bound) return;
    cleanups.push(() => new Promise((r) => upstream6.close(() => r())));
    const mock = await startMockPttbbsTcp();
    cleanups.push(() => mock.close());
    const site = await startPttTestSite({
      tcpPort: mock.port,
      upstreamHttpUrl: `http://[::1]:${upstream6.address().port}`,
    });
    cleanups.push(() => site.close());
    const res = await fetch(`${site.origin}/bbs/hotboards.html`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('ipv6-ok');
  });
});

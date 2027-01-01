import { afterEach, describe, expect, it } from 'vitest';
import NodeWebSocket from 'ws';
import { parseArticle, parseBoardPage, parseHotBoards } from '../server/pttParser';
import { startMockPttbbsTcp } from './lib/mock-pttbbs-tcp.mjs';
import {
  assertLoopbackHost,
  renderArticleHtml,
  renderBoardPageHtml,
  renderHotBoardsHtml,
  renderOver18Html,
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
  }, 20_000);
});

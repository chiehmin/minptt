// End-to-end integration test against the isolated official `ptt/pttbbs` (mbbsd +
// daemon/boardd) + `ptt/pttweb` Docker stack (`docker/pttbbs/docker-compose.web.yml`).
//
// Zero traffic to formal `www.ptt.cc` / `ws.ptt.cc`. Skipped unless `PTT_DOCKER_WEB_TEST=1`.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import NodeWebSocket from 'ws';
import {
  parseArticle,
  parseBoardClass,
  parseBoardPage,
  parseHotBoards,
  parsePushDelta,
} from '../server/pttParser';
import { extractArticlePollingMeta } from '../shared/polling';
import {
  startPttTestSite,
  waitForHttpReady,
  waitForTcpReady,
} from './lib/ptt-test-site.mjs';

const ENABLED = process.env.PTT_DOCKER_WEB_TEST === '1';
const TCP_HOST = (process.env.PTT_DOCKER_BBS_HOST || '127.0.0.1').trim();
const TCP_PORT = Number(process.env.PTT_DOCKER_BBS_PORT || '3023');
const WEB_PORT = Number(process.env.PTT_DOCKER_WEB_PORT || '3080');
const USER = (process.env.PTT_TEST_USER1 || 'tester12char').trim();
const PASS = process.env.PTT_TEST_PASS1 || 'ptt1234';

describe.skipIf(!ENABLED)('Real Docker pttbbs + boardd + pttweb full-stack HTTP/BBS E2E', () => {
  let site = null;
  let origWs;
  let origWin;
  let globalsPatched = false;
  let session = null;

  beforeAll(async () => {
    const upstreamHttpUrl = `http://${TCP_HOST.includes(':') ? `[${TCP_HOST.replace(/^\[|\]$/g, '')}]` : TCP_HOST}:${WEB_PORT}`;
    await waitForTcpReady(TCP_HOST, TCP_PORT, 15_000);
    await waitForHttpReady(`${upstreamHttpUrl}/bbs/hotboards.html`, 15_000);
    site = await startPttTestSite({
      tcpHost: TCP_HOST,
      tcpPort: TCP_PORT,
      upstreamHttpUrl,
      profile: (process.env.PTT_DOCKER_BBS_PROFILE || 'classic').trim(),
      isMock: false,
    });

    origWs = globalThis.WebSocket;
    origWin = globalThis.window;
    class NodeWsShim {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      binaryType = 'arraybuffer';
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
      localStorage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
      },
    };
    globalsPatched = true;
    const { PttBbsSession } = await import('../src/bbs/session');
    session = new PttBbsSession({
      endpoint: { wsUrl: `ws://127.0.0.1:${site.port}/bbs`, origin: 'https://term.ptt.cc' },
    });
    await session.login(USER, PASS, { remember: false, autoKeepDuplicate: true });
  }, 30_000);

  afterAll(async () => {
    try { session?.disconnect(false); } catch {}
    if (globalsPatched) {
      if (origWs !== undefined) globalThis.WebSocket = origWs;
      else delete globalThis.WebSocket;
      if (origWin !== undefined) globalThis.window = origWin;
      else delete globalThis.window;
      globalsPatched = false;
    }
    if (site) await site.close();
  });

  it('serves hotboards, /cls/5 directory, and Over-18 gate redirect + cookie unlock via real pttweb', async () => {
    const hotRes = await fetch(`${site.origin}/bbs/hotboards.html`);
    expect(hotRes.status).toBe(200);
    const hotBoards = parseHotBoards(await hotRes.text());
    expect(hotBoards.some((b) => b.name === 'TestClassic')).toBe(true);
    expect(hotBoards.some((b) => b.name === 'TestOver18')).toBe(true);

    const clsRes = await fetch(`${site.origin}/cls/5`);
    expect(clsRes.status).toBe(200);
    const cls = parseBoardClass(await clsRes.text(), 5);
    expect(cls.entries.some((e) => e.kind === 'board' && e.name === 'TestClassic')).toBe(true);

    const gated = await fetch(`${site.origin}/bbs/TestOver18/index.html`, { redirect: 'manual' });
    expect(gated.status).toBe(302);
    expect(gated.headers.get('location')).toContain('/ask/over18');

    const askRes = await fetch(`${site.origin}${gated.headers.get('location')}`);
    expect(askRes.status).toBe(200);
    expect(parseBoardPage(await askRes.text(), 'TestOver18', null, null, false).requiresOver18).toBe(true);

    const unlocked = await fetch(`${site.origin}/bbs/TestOver18/index.html`, {
      headers: { Cookie: 'over18=1' },
    });
    expect(unlocked.status).toBe(200);
    const over18Page = parseBoardPage(await unlocked.text(), 'TestOver18', null, null, true);
    expect(over18Page.requiresOver18).toBeFalsy();
    expect(over18Page.articles.some((a) => a.title.includes('Over18 已通過測試'))).toBe(true);
  });

  it('round-trips mbbsd post -> boardd -> pttweb HTML, /search, /b/{aid}, push -> /poll delta, edit, and delete tombstone', async () => {
    const tag = Date.now().toString(36).slice(-4);
    const title = `[測試] PttWeb實戰${tag}`;
    const body = '第一行真實內文\n第二行真實內文';
    const posted = await session.postArticle({ board: 'TestClassic', title, body });
    expect(posted.articleId).toMatch(/^M\.\d+\.A\.[0-9A-F]{3}$/);

    // 1. Deterministic force404Paths override still works with real pttweb behind the proxy
    const artPath = `/bbs/TestClassic/${posted.articleId}.html`;
    await fetch(`${site.controlBaseUrl}/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Test-Site-Token': site.token },
      body: JSON.stringify({ force404Paths: [artPath] }),
    });
    try {
      expect((await fetch(`${site.origin}${artPath}`)).status).toBe(404);
    } finally {
      await fetch(`${site.controlBaseUrl}/state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Test-Site-Token': site.token },
        body: JSON.stringify({ force404Paths: [] }),
      }).catch(() => {});
    }

    // 2. Real board index + real article HTML + #article-polling metadata
    const indexHtml = await (await fetch(`${site.origin}/bbs/TestClassic/index.html`)).text();
    const indexPage = parseBoardPage(indexHtml, 'TestClassic');
    expect(indexPage.articles.some((a) => a.id === posted.articleId && a.title.includes(title))).toBe(true);

    const artRes = await fetch(`${site.origin}${artPath}`);
    expect(artRes.status).toBe(200);
    const artHtml = await artRes.text();
    const parsed = parseArticle(artHtml, 'TestClassic', posted.articleId);
    expect(parsed.title).toContain(title);
    expect(parsed.lines.map((l) => l.segments.map((s) => ('text' in s ? s.text : '')).join('')).join('\n')).toContain('第一行真實內文');
    const pollMeta = extractArticlePollingMeta(artHtml);
    expect(pollMeta).not.toBeNull();
    expect(pollMeta.offset).toBeGreaterThan(0);

    // 3. Real /b/{board}/{aidc} route
    const aidNoHash = posted.aid.replace(/^#/, '');
    const aidRes = await fetch(`${site.origin}/b/TestClassic/${encodeURIComponent(aidNoHash)}`);
    expect(aidRes.status).toBe(200);
    expect(await aidRes.text()).toContain('第一行真實內文');

    // 4. Real /bbs/{board}/search (title + author)
    const searchHtml = await (await fetch(`${site.origin}/bbs/TestClassic/search?q=${encodeURIComponent(`PttWeb實戰${tag}`)}`)).text();
    const searchPage = parseBoardPage(searchHtml, 'TestClassic', `PttWeb實戰${tag}`);
    expect(searchPage.articles.some((a) => a.id === posted.articleId)).toBe(true);

    const authorHtml = await (await fetch(`${site.origin}/bbs/TestClassic/search?q=${encodeURIComponent(`author:${USER}`)}`)).text();
    expect(parseBoardPage(authorHtml, 'TestClassic', `author:${USER}`).articles.some((a) => a.id === posted.articleId)).toBe(true);

    // 5. Real push -> /v1/longpoll SHA-1 notification -> real pttweb /poll delta verification
    const pushMsg = `實戰推文${tag}`;
    await session.pushArticle('TestClassic', posted.aid, 'arrow', pushMsg);

    const lpRes = await fetch(`${site.origin}${pollMeta.longPollUrl}`);
    expect(lpRes.status).toBe(200);
    const lp = await lpRes.json();
    expect(lp.size).toBeGreaterThan(pollMeta.offset);
    expect(lp.sig).toMatch(/^[0-9a-f]{40}$/);

    const pollUrl = `${pollMeta.pollUrl}&size=${lp.size}&size-sig=${lp.sig}`;
    const pollRes = await fetch(`${site.origin}${pollUrl}`);
    expect(pollRes.status).toBe(200);
    const pollJson = await pollRes.json();
    expect(pollJson.success).toBe(true);
    const delta = parsePushDelta(pollJson.contentHtml || '', USER, 1);
    expect(delta.pushes.some((p) => p.content.includes(pushMsg))).toBe(true);

    // Tampered size-sig must be rejected by real pttweb!
    const badPoll = await fetch(`${site.origin}${pollMeta.pollUrl}&size=${lp.size}&size-sig=${'0'.repeat(40)}`);
    expect(badPoll.status).not.toBe(200);

    // 6. Edit title -> reflected in real pttweb index
    const editedTitle = `[測試] PttWeb改標${tag}`;
    await session.editArticleTitle({ board: 'TestClassic', aid: posted.aid, title: editedTitle });
    const afterEditHtml = await (await fetch(`${site.origin}/bbs/TestClassic/index.html`)).text();
    expect(parseBoardPage(afterEditHtml, 'TestClassic').articles.some((a) => a.title.includes(editedTitle))).toBe(true);

    // 7. Delete -> real tombstone row in pttweb index + 404 article page
    await session.deleteArticle('TestClassic', posted.aid);
    const afterDelHtml = await (await fetch(`${site.origin}/bbs/TestClassic/index.html`)).text();
    const delPage = parseBoardPage(afterDelHtml, 'TestClassic');
    expect(delPage.articles.some((a) => a.isDeleted && a.title.includes('已被刪除'))).toBe(true);
    expect((await fetch(`${site.origin}${artPath}`)).status).toBe(404);

    // 8. Regression guard: hotboards stay populated even after utmp.svc's 1.3s recompute post-login/activity
    await new Promise((r) => setTimeout(r, 1_500));
    const hotAfter = parseHotBoards(await (await fetch(`${site.origin}/bbs/hotboards.html`)).text());
    expect(hotAfter.some((b) => b.name === 'TestClassic')).toBe(true);
    expect(hotAfter.some((b) => b.name === 'TestOver18')).toBe(true);
  }, 45_000);
});

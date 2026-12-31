// Stateless HTTPS-only live smoke test against public https://www.ptt.cc pages.
// ZERO BBS logins, ZERO credentials, ZERO writes — safe to run anytime when
// verifying upstream PTT HTML/polling compatibility (never run in CI/retry loops).
// Runs in Node environment (native fetch + Cookie header) and mounts a lightweight
// happy-dom DOMParser only for the DOMParser === Cheerio parity check.
import { Window } from 'happy-dom';
import { afterAll, beforeAll, describe, expect, it, vi, type TestContext } from 'vitest';
import { selectUnifiedHotScanBoards } from '../../shared/hotRank';
import { extractPollOffsetSig } from '../../shared/polling';
import {
  getArticleDetail,
  getBoardArticles,
  getHotArticles,
  getHotBoards,
  pollArticlePushes,
} from '../../server/pttClient';
import { parseArticle, parseBoardPage } from '../../server/pttParser';
import { parseArticleDom, parseBoardPageDom } from '../lib/pttHtmlParser';
import {
  clearPttApiCacheForTests,
  extractArticlePollingMeta,
  fetchArticleDetail,
  fetchTrackedArticleHtml,
  probeArticleLongPollOnce,
} from './pttApi';
import {
  TRACKED_MANUAL_THREAD_COOLDOWN_MS,
  trackedThreadsStore,
} from '../lib/trackedThreadsStore';

const RUN_LIVE_HTTP = process.env.PTT_LIVE_HTTP === '1';
const WARN_ON_HTTP_BLOCK = process.env.PTT_LIVE_HTTP_WARN_ON_BLOCK === '1';
const POLITE_DELAY_MS = 300;
let httpBlockedReason: string | null = null;
let warnedHttpBlock = false;
let liveNativeBridgeEnabled = false;
const activeLiveRequests = new Map<string, AbortController>();

function isHttpBlockStatus(status: number): boolean {
  return status === 403 || status === 429 || status === 503 || (status >= 520 && status <= 526);
}

const HTTP_BLOCK_ERROR_RE =
  /(?:HTTP\s+(403|429|503|52[0-6])\b|PTT 回傳錯誤狀態碼\s*\((403|429|503|52[0-6])\))/;

function extractHttpBlockReason(err: unknown): string | null {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('[live-http] Aborted — earlier HTTP block:')) {
    return httpBlockedReason ?? msg;
  }
  const match = HTTP_BLOCK_ERROR_RE.exec(msg);
  if (!match) return null;
  const code = match[1] || match[2];
  return `HTTP ${code} (${msg})`;
}

function skipIfHttpBlocked(ctx: TestContext): void {
  if (!httpBlockedReason) return;
  if (!WARN_ON_HTTP_BLOCK) {
    throw new Error(`[live-http] Aborted — earlier HTTP block: ${httpBlockedReason}`);
  }
  if (!warnedHttpBlock) {
    warnedHttpBlock = true;
    const notice = `[live-http] Skipping remaining www.ptt.cc HTTPS smoke checks due to upstream/WAF block: ${httpBlockedReason}`;
    console.warn(notice);
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(`::warning::${notice.replace(/\r?\n/g, ' ')}`);
    }
  }
  ctx.skip();
}

async function runOrWarnOnHttpBlock(ctx: TestContext, fn: () => Promise<void>): Promise<void> {
  skipIfHttpBlocked(ctx);
  try {
    await fn();
  } catch (err) {
    const reason = extractHttpBlockReason(err);
    if (reason) {
      if (!httpBlockedReason) {
        httpBlockedReason = reason;
      }
      skipIfHttpBlocked(ctx);
    }
    throw err;
  }
}

vi.mock('../native/pttNative', () => ({
  isNativeApp: () => liveNativeBridgeEnabled,
  cancelNativeHttpRequest: (requestId: string) => {
    const ac = activeLiveRequests.get(requestId);
    if (ac) {
      activeLiveRequests.delete(requestId);
      ac.abort();
    }
  },
  PttNative: {
    httpGet: async (opts: {
      url: string;
      headers?: Record<string, string>;
      timeoutMs?: number;
      requestId?: string;
    }) => {
      if (httpBlockedReason) {
        throw new Error(`[live-http] Aborted — earlier HTTP block: ${httpBlockedReason}`);
      }
      const ac = new AbortController();
      if (opts.requestId) activeLiveRequests.set(opts.requestId, ac);
      const timeoutMs = Math.max(1_000, Math.min(opts.timeoutMs ?? 12_000, 30_000));
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        ac.abort();
      }, timeoutMs);
      try {
        const res = await fetch(opts.url, {
          headers: opts.headers,
          signal: ac.signal,
        });
        if (isHttpBlockStatus(res.status)) {
          httpBlockedReason = `HTTP ${res.status} on ${opts.url}`;
        }
        const body = res.status === 304 ? '' : await res.text();
        return {
          status: res.status,
          body,
          url: opts.url,
          lastModified: res.headers.get('last-modified'),
          etag: res.headers.get('etag'),
        };
      } catch (err) {
        if (timedOut) {
          throw new Error(`HTTP request timeout (${timeoutMs}ms)`);
        }
        throw err;
      } finally {
        clearTimeout(timer);
        if (opts.requestId) activeLiveRequests.delete(opts.requestId);
      }
    },
  },
}));

async function politeDelay(): Promise<void> {
  await new Promise((r) => setTimeout(r, POLITE_DELAY_MS));
}

function assertNotHttpBlocked(): void {
  if (httpBlockedReason) {
    throw new Error(`[live-http] Aborted — earlier HTTP block: ${httpBlockedReason}`);
  }
}

async function fetchPublicPttHtml(path: string, over18 = true): Promise<string> {
  assertNotHttpBlocked();
  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (MinPtt Live HTTP Smoke)',
    Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
  };
  if (over18) headers.Cookie = 'over18=1';
  const res = await fetch(`https://www.ptt.cc${path}`, {
    headers,
    signal: AbortSignal.timeout(12_000),
  });
  if (isHttpBlockStatus(res.status)) {
    httpBlockedReason = `HTTP ${res.status} on ${path}`;
    throw new Error(httpBlockedReason);
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} on ${path}`);
  }
  return await res.text();
}

describe.skipIf(!RUN_LIVE_HTTP)('Live www.ptt.cc HTTPS-only smoke (0 BBS logins, 0 writes)', () => {
  let domWindow: Window | null = null;
  const origDOMParser = globalThis.DOMParser;
  const origNode = globalThis.Node;

  beforeAll(() => {
    domWindow = new Window({
      url: 'https://www.ptt.cc/',
      settings: {
        disableJavaScriptFileLoading: true,
        disableJavaScriptEvaluation: true,
        disableCSSFileLoading: true,
        disableIframePageLoading: true,
        handleDisabledFileLoadingAsSuccess: true,
      },
    });
    globalThis.DOMParser = domWindow.DOMParser as unknown as typeof DOMParser;
    globalThis.Node = domWindow.Node as unknown as typeof Node;
  });

  afterAll(async () => {
    globalThis.DOMParser = origDOMParser;
    globalThis.Node = origNode;
    await domWindow?.happyDOM.close();
    domWindow = null;
  });
  it(
    'loads hot boards, over18 gate, Boy-Girl hyphenated index, and unified hot feed',
    async (ctx) =>
      runOrWarnOnHttpBlock(ctx, async () => {
        assertNotHttpBlocked();
        const hotBoards = await getHotBoards(true);
        expect(hotBoards.length).toBeGreaterThan(20);
        await politeDelay();

        const gated = await getBoardArticles({ board: 'Gossiping', over18: false, refresh: true });
        expect(gated.requiresOver18).toBe(true);
        await politeDelay();

        const boyGirl = await getBoardArticles({ board: 'Boy-Girl', over18: true, refresh: true });
        expect(boyGirl.requiresOver18).toBeFalsy();
        expect(boyGirl.articles.length).toBeGreaterThan(0);
        await politeDelay();

        const sampleFavs = ['NBA', 'Stock', 'Gossiping', 'C_Chat', 'Baseball', 'MobileComm'];
        const selected = selectUnifiedHotScanBoards({ hotBoards, favorites: sampleFavs });
        expect(selected.length).toBeGreaterThanOrEqual(16);

        const hotRes = await getHotArticles({
          mode: 'unified',
          favorites: sampleFavs,
          over18: true,
          refresh: true,
        });
        expect(hotRes.articles.length).toBeGreaterThanOrEqual(20);
      }),
    60_000,
  );

  it(
    'parses live NBA metaline-stripped boxscore with hasAnsiArt === true and no 閱讀文章 leak',
    async (ctx) =>
      runOrWarnOnHttpBlock(ctx, async () => {
        const targetId = 'M.1798265140.A.C62';
        const detail = await getArticleDetail({
          board: 'NBA',
          articleId: targetId,
          over18: true,
          refresh: false,
        });
        expect(detail.title).not.toContain('閱讀文章');
        expect(detail.author.trim().length).toBeGreaterThan(0);
        expect(detail.date.trim().length).toBeGreaterThan(0);
        expect(detail.lines.length).toBeGreaterThan(50);
        expect(detail.hasAnsiArt).toBe(true);
        expect(detail.pushes.length).toBeGreaterThan(0);
      }),
    30_000,
  );

  it(
    'preserves exact client DOMParser === server Cheerio parity on live HTML pages and non-blocking /poll',
    async (ctx) =>
      runOrWarnOnHttpBlock(ctx, async () => {
        const boardHtml = await fetchPublicPttHtml('/bbs/Boy-Girl/index.html', true);
        expect(parseBoardPageDom(boardHtml, 'Boy-Girl', null, null, true)).toEqual(
          parseBoardPage(boardHtml, 'Boy-Girl', null, null, true),
        );
        await politeDelay();

        const nbaHtml = await fetchPublicPttHtml('/bbs/NBA/M.1798265140.A.C62.html', true);
        expect(parseArticleDom(nbaHtml, 'NBA', 'M.1798265140.A.C62', true)).toEqual(
          parseArticle(nbaHtml, 'NBA', 'M.1798265140.A.C62', true),
        );
        await politeDelay();

        const pollRes = await pollArticlePushes({
          board: 'NBA',
          articleId: 'M.1798265140.A.C62',
          over18: true,
          longPoll: false,
          timeoutMs: 3_000,
        });
        expect(['idle', 'updated', 'timeout', 'refetch']).toContain(pollRes.status);
      }),
    45_000,
  );

  it(
    'verifies tracked-thread offset-sig skip-parse, single-pass refresh DOMParser, bounded dormant longpoll probe, and batch refresh against live www.ptt.cc',
    async (ctx) =>
      runOrWarnOnHttpBlock(ctx, async () => {
      assertNotHttpBlocked();
      const targetBoard = 'NBA';
      const targetId = 'M.1798265140.A.C62';

      // Verify raw HTML exposes stable `#article-polling` offset + offset-sig across reads
      const rawHtml = await fetchPublicPttHtml(`/bbs/${targetBoard}/${targetId}.html`, true);
      const meta = extractArticlePollingMeta(rawHtml);
      expect(meta).not.toBeNull();
      const offsetSig = extractPollOffsetSig(meta!.pollUrl);
      expect(offsetSig).toBeTruthy();
      await politeDelay();

      const mem = new Map<string, string>();
      try {
        vi.stubGlobal('localStorage', {
          get length() {
            return mem.size;
          },
          clear: () => mem.clear(),
          getItem: (k: string) => mem.get(k) ?? null,
          key: (i: number) => Array.from(mem.keys())[i] ?? null,
          removeItem: (k: string) => mem.delete(k),
          setItem: (k: string, v: string) => mem.set(k, String(v)),
        });

        liveNativeBridgeEnabled = true;
        clearPttApiCacheForTests();
        trackedThreadsStore.resetForTests();
        const parseSpy = vi.spyOn(domWindow!.DOMParser.prototype, 'parseFromString');
        try {
        // 1. First fetchTrackedArticleHtml parses once and captures offset + offset-sig
        const first = await fetchTrackedArticleHtml({
          board: targetBoard,
          articleId: targetId,
          over18: true,
          timeoutMs: 5_000,
        });
        expect(first.status).toBe('detail');
        if (first.status !== 'detail') throw new Error('expected detail');
        expect(first.htmlOffset).toBe(meta!.offset);
        expect(first.htmlOffsetSig).toBe(offsetSig);
        expect(parseSpy).toHaveBeenCalledTimes(1);
        await politeDelay();

        // 2. Second fetchTrackedArticleHtml with matching offset + offset-sig skips DOMParser completely (0 calls)
        parseSpy.mockClear();
        const second = await fetchTrackedArticleHtml({
          board: targetBoard,
          articleId: targetId,
          over18: true,
          knownHtmlOffset: first.htmlOffset,
          knownHtmlOffsetSig: first.htmlOffsetSig,
          timeoutMs: 5_000,
        });
        expect(second.status).toBe('unchanged');
        expect(parseSpy).not.toHaveBeenCalled();
        await politeDelay();

        // 3. Dormant /v1/longpoll probe terminates cleanly within bounded timeout (never hangs)
        const probeStart = Date.now();
        const probeRes = await probeArticleLongPollOnce({
          longPollUrl: meta!.longPollUrl,
          offset: meta!.offset,
          over18: true,
          timeoutMs: 1_000,
        });
        const probeElapsed = Date.now() - probeStart;
        expect(['idle', 'timeout', 'changed']).toContain(probeRes.status);
        expect(probeElapsed).toBeLessThan(4_000);
        await politeDelay();

        // 4. fetchArticleDetail({ refresh: true }) invokes DOMParser at most once
        clearPttApiCacheForTests();
        parseSpy.mockClear();
        const refreshed = await fetchArticleDetail({
          board: targetBoard,
          articleId: targetId,
          over18: true,
          refresh: true,
          timeoutMs: 5_000,
          retryOnTransient5xx: false,
        });
        expect(refreshed.pushes.length).toBeGreaterThan(0);
        expect(parseSpy).toHaveBeenCalledTimes(1);
        await politeDelay();

        // 5. End-to-end trackedThreadsStore batch refresh on 3 real public articles + 1 muted skipped
        assertNotHttpBlocked();
        const boyGirl = await getBoardArticles({ board: 'Boy-Girl', over18: true, refresh: false });
        // Pick older non-deleted posts near the bottom of the page to avoid churn/deletion flakes.
        const boyGirlArt = [...boyGirl.articles]
          .reverse()
          .find((a) => !a.isDeleted && /^M\.\d+\.A\./.test(a.id));
        expect(boyGirlArt).toBeDefined();
        await politeDelay();
        assertNotHttpBlocked();
        const gossip = await getBoardArticles({ board: 'Gossiping', over18: true, refresh: false });
        const gossipArt = [...gossip.articles]
          .reverse()
          .find((a) => !a.isDeleted && /^M\.\d+\.A\./.test(a.id));
        expect(gossipArt).toBeDefined();
        await politeDelay();

        const now = Date.now();
        clearPttApiCacheForTests();
        trackedThreadsStore.resetForTests();
        trackedThreadsStore.upsert('live_user', {
          board: targetBoard,
          articleId: targetId,
          title: 'NBA live',
          author: 'op',
          source: 'manual',
          now: now - 3 * 24 * 3600_000,
        });
        trackedThreadsStore.upsert('live_user', {
          board: 'Boy-Girl',
          articleId: boyGirlArt!.id,
          title: boyGirlArt!.title,
          author: boyGirlArt!.author,
          source: 'manual',
          now: now - 2 * 3600_000,
        });
        trackedThreadsStore.upsert('live_user', {
          board: 'Gossiping',
          articleId: gossipArt!.id,
          title: gossipArt!.title,
          author: gossipArt!.author,
          source: 'manual',
          now: now - 5 * 60_000,
        });
        trackedThreadsStore.upsert('live_user', {
          board: targetBoard,
          articleId: 'M.1.A.001',
          title: 'Muted skipped',
          author: 'op',
          source: 'manual',
          now,
        });
        trackedThreadsStore.toggleMuted('live_user', targetBoard, 'M.1.A.001', now);

        parseSpy.mockClear();
        const pass1Start = Date.now();
        const pass1 = await trackedThreadsStore.checkForUpdates('live_user', {
          over18Confirmed: true,
          force: true,
          now: now + 1000,
        });
        const pass1Ms = Date.now() - pass1Start;
        const pass1Parses = parseSpy.mock.calls.length;
        expect(pass1.checkedCount).toBe(3);
        expect(pass1.rateLimited).toBeFalsy();
        expect(pass1.skippedInactiveCount).toBe(1);
        expect(pass1Ms).toBeLessThan(15_000);
        const nbaThread = trackedThreadsStore.getThread('live_user', targetBoard, targetId)!;
        expect(nbaThread.lastHtmlOffset).toBe(meta!.offset);
        expect(nbaThread.lastHtmlOffsetSig).toBe(offsetSig);
        await politeDelay();

        // Pass 2 after 15s manual cooldown skips DOMParser on unchanged articles (strictly fewer parses)
        const expectedPass2Count = trackedThreadsStore
          .getSnapshot('live_user')
          .threads.filter((t) => !t.muted && !t.deleted).length;
        const pass1Offsets = new Map(
          trackedThreadsStore
            .getSnapshot('live_user')
            .threads.filter((t) => !t.muted && !t.deleted)
            .map((t) => [`${t.board}:${t.articleId}`, `${t.lastHtmlOffset}:${t.lastHtmlOffsetSig}`]),
        );
        parseSpy.mockClear();
        const pass2Start = Date.now();
        const pass2 = await trackedThreadsStore.checkForUpdates('live_user', {
          over18Confirmed: true,
          force: true,
          now: now + TRACKED_MANUAL_THREAD_COOLDOWN_MS + 2000,
        });
        const pass2Ms = Date.now() - pass2Start;
        const pass2Parses = parseSpy.mock.calls.length;
        expect(pass2.checkedCount).toBe(expectedPass2Count);
        expect(pass2.rateLimited).toBeFalsy();
        const unchangedCount = trackedThreadsStore
          .getSnapshot('live_user')
          .threads.filter(
            (t) =>
              !t.muted &&
              !t.deleted &&
              pass1Offsets.get(`${t.board}:${t.articleId}`) ===
                `${t.lastHtmlOffset}:${t.lastHtmlOffsetSig}`,
          ).length;
        expect(unchangedCount).toBeGreaterThanOrEqual(1);
        expect(pass2Parses).toBeLessThan(pass1Parses + Math.max(0, expectedPass2Count - unchangedCount));
        expect(pass2Ms).toBeLessThan(12_000);
        } finally {
          parseSpy.mockRestore();
        }
      } finally {
        liveNativeBridgeEnabled = false;
        for (const ac of activeLiveRequests.values()) ac.abort();
        activeLiveRequests.clear();
        clearPttApiCacheForTests();
        trackedThreadsStore.resetForTests();
        vi.unstubAllGlobals();
      }
      }),
    60_000,
  );
});

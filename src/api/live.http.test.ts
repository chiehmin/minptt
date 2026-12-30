// Stateless HTTPS-only live smoke test against public https://www.ptt.cc pages.
// ZERO BBS logins, ZERO credentials, ZERO writes — safe to run anytime when
// verifying upstream PTT HTML/polling compatibility (never run in CI/retry loops).
// Runs in Node environment (native fetch + Cookie header) and mounts a lightweight
// happy-dom DOMParser only for the DOMParser === Cheerio parity check.
import { Window } from 'happy-dom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { selectUnifiedHotScanBoards } from '../../shared/hotRank';
import {
  getArticleDetail,
  getBoardArticles,
  getHotArticles,
  getHotBoards,
  pollArticlePushes,
} from '../../server/pttClient';
import { parseArticle, parseBoardPage } from '../../server/pttParser';
import { parseArticleDom, parseBoardPageDom } from '../lib/pttHtmlParser';

const RUN_LIVE_HTTP = process.env.PTT_LIVE_HTTP === '1';
const POLITE_DELAY_MS = 300;
let httpBlockedReason: string | null = null;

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
  if (res.status === 403 || res.status === 429 || res.status === 503) {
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
    async () => {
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
    },
    60_000,
  );

  it(
    'parses live NBA metaline-stripped boxscore with hasAnsiArt === true and no 閱讀文章 leak',
    async () => {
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
    },
    30_000,
  );

  it(
    'preserves exact client DOMParser === server Cheerio parity on live HTML pages and non-blocking /poll',
    async () => {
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
    },
    45_000,
  );
});

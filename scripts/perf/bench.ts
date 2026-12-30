/**
 * Deterministic CPU + mock-network performance micro-benchmark runner.
 * Executed by `scripts/perf/run-perf.mjs` (via `npm run perf`, bundled with Vite `import.meta.env`).
 * Prints a single JSON payload to stdout.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Window } from 'happy-dom';
import {
  buildBoardClassHtml,
  buildGossipingPerfDataset,
  buildHotBoardsFixture,
  buildMegaArticleHtml,
  buildMultiBoardCandidates,
  buildQuietBoardPerfDataset,
  computeLegacyClientPaginationCost,
  createMockPttSearchBackend,
  filterPttServerSearch,
  PERF_ANCHOR_SEC,
  PERF_POWER_AUTHOR,
  PERF_SIMULATED_RTT_MS,
  PERF_THREAD_TITLE,
} from '../../src/perf/fixtures';
import { parseArticle as parseArticleCheerio, parseBoardClass as parseBoardClassCheerio, parseBoardPage as parseBoardPageCheerio } from '../../server/pttParser';
import { createPttHtmlParser, type HtmlDocAdapter } from '../../shared/pttHtmlParser';
import { rankHotArticles } from '../../shared/hotRank';
import { searchAllBoards } from '../../src/data/pttBoardDirectory';
import { parseRecommendThreshold, withRecommendQuery } from '../../src/components/Articles/articleListUtils';
import { parsePttDeepLinkUrl } from '../../src/app/appRouting';
import { getDemoBoardPage, setDemoSnapshotForTests } from '../../src/lib/demoSnapshot';

interface MetricSpec {
  value: number;
  unit: string;
  kind: 'count' | 'bytes' | 'ms';
  lowerIsBetter: boolean;
  p95?: number;
  /** Hard absolute max for count metrics, or informational note. */
  max?: number;
  /** Informational comparison metric (never fails). */
  infoOnly?: boolean;
}

function measureMs(fn: () => void, opts: { warmup?: number; runs?: number } = {}): { median: number; p95: number } {
  const warmup = opts.warmup ?? 5;
  const runs = opts.runs ?? 25;
  for (let i = 0; i < warmup; i++) fn();
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)];
  const p95 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))];
  return {
    median: Number(median.toFixed(3)),
    p95: Number(p95.toFixed(3)),
  };
}

async function measureAsyncMs(
  fn: () => Promise<void>,
  opts: { warmup?: number; runs?: number } = {},
): Promise<{ median: number; p95: number }> {
  const warmup = opts.warmup ?? 5;
  const runs = opts.runs ?? 25;
  for (let i = 0; i < warmup; i++) await fn();
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    await fn();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(samples.length / 2)];
  const p95 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))];
  return {
    median: Number(median.toFixed(3)),
    p95: Number(p95.toFixed(3)),
  };
}

function createHappyDomParser() {
  const win = new Window({ url: 'https://localhost/' });
  const parser = new win.DOMParser();
  const adapter = (html: string): HtmlDocAdapter<Node, Element> => {
    const doc = parser.parseFromString(html, 'text/html') as unknown as Document;
    return {
      queryAll: (scope, sel) => Array.from((scope ?? doc).querySelectorAll(sel)),
      queryOne: (scope, sel) => (scope ?? doc).querySelector(sel),
      elementChildren: (el) => Array.from(el.children),
      forEachChildNode: (el, visitor) => el.childNodes.forEach((n) => visitor(n)),
      isTextNode: (n) => n.nodeType === 3,
      isElementNode: (n): n is Element => n.nodeType === 1,
      textNodeValue: (n) => n.textContent || '',
      tagName: (el) => el.tagName.toLowerCase(),
      attr: (el, name) => el.getAttribute(name),
      hasAttr: (el, name) => el.hasAttribute(name),
      hasClass: (el, cls) => el.classList.contains(cls),
      id: (el) => el.id,
      text: (el) => el.textContent || '',
    };
  };
  return { domParser: createPttHtmlParser(adapter), close: () => win.close() };
}

async function main() {
  const gossiping = buildGossipingPerfDataset();
  const quiet = buildQuietBoardPerfDataset();
  const backend = createMockPttSearchBackend([gossiping, quiet]);
  const hotBoards = buildHotBoardsFixture(128);
  const favorites = hotBoards.slice(0, 50).map((b) => b.name);
  const candidates = buildMultiBoardCandidates(24, 84);
  const boardNuserMap = new Map(hotBoards.map((b) => [b.name.toLowerCase(), b.nuser]));

  // 1. Deterministic search request-count & byte-cost metrics (mock www.ptt.cc)
  const boardIndexHtml = backend.handleNativeHttpGet('https://www.ptt.cc/bbs/Gossiping/index.html').body;
  backend.reset();

  const boomRes = backend.handleNativeHttpGet('https://www.ptt.cc/bbs/Gossiping/search?q=recommend%3A100');
  const boomRequests = backend.requests.length;
  const boomBytes = backend.getTotalBytes();
  const boomResults = backend.requests[0]?.resultCount ?? 0;
  backend.reset();

  backend.handleNativeHttpGet('https://www.ptt.cc/bbs/Gossiping/search?q=recommend%3A30');
  const rec30Requests = backend.requests.length;
  const rec30Bytes = backend.getTotalBytes();
  backend.reset();

  backend.handleNativeHttpGet(
    `https://www.ptt.cc/bbs/Gossiping/search?q=${encodeURIComponent('recommend:100 新聞')}`,
  );
  const comboRequests = backend.requests.length;
  backend.reset();

  backend.handleNativeHttpGet('https://www.ptt.cc/bbs/Coffee/search?q=recommend%3A100');
  const quietBoomRequests = backend.requests.length;
  const quietBoomResults = backend.requests[0]?.resultCount ?? 0;
  backend.reset();

  const legacyBoom1 = computeLegacyClientPaginationCost(gossiping, (a) => a.pushScore >= 100, 1);
  const legacyBoom20 = computeLegacyClientPaginationCost(gossiping, (a) => a.pushScore >= 100, 20);
  const legacyRec30_20 = computeLegacyClientPaginationCost(gossiping, (a) => a.pushScore >= 30, 20);

  // 2. HTML fixtures
  const real202kbHtml = readFileSync(
    resolve('scripts/fixtures/ui-golden/html/signature-push-format-real.html'),
    'utf8',
  );
  const mega1500Html = buildMegaArticleHtml(1_500);
  const cls200Html = buildBoardClassHtml(200, 20);
  const { domParser, close: closeDom } = createHappyDomParser();

  // 3. Demo snapshot with all 2,000 Gossiping articles for client-side search benchmark
  setDemoSnapshotForTests({
    version: 1,
    generatedAt: '2026-12-30T10:00:00Z',
    hotBoards,
    hotArticles: {
      mode: 'unified',
      items: [],
      scannedBoards: ['Gossiping'],
      skippedOver18Boards: [],
      fetchedAt: Date.now(),
    },
    boards: {
      gossiping: {
        board: 'Gossiping',
        page: null,
        prevPage: gossiping.totalPages - 1,
        nextPage: null,
        query: null,
        articles: gossiping.articles,
        pinnedArticles: gossiping.pinnedArticles,
        requiresOver18: false,
      },
    },
    articles: {},
  });

  // Warm & measure CPU benchmarks
  const boardSearchExact = measureMs(() => {
    for (let i = 0; i < 50; i++) searchAllBoards('Gossiping', hotBoards, favorites);
  }, { runs: 25 });
  const boardSearchCjk = measureMs(() => {
    for (let i = 0; i < 50; i++) searchAllBoards('八卦', hotBoards, favorites);
  }, { runs: 25 });
  const boardSearchMiss = measureMs(() => {
    for (let i = 0; i < 50; i++) searchAllBoards('zzzznotaboard', hotBoards, favorites);
  }, { runs: 25 });

  const demoRec100 = await measureAsyncMs(async () => {
    await getDemoBoardPage({ board: 'Gossiping', query: 'recommend:100' });
  }, { runs: 25 });
  const demoCombo = await measureAsyncMs(async () => {
    await getDemoBoardPage({ board: 'Gossiping', query: `recommend:10 author:${PERF_POWER_AUTHOR}` });
  }, { runs: 25 });
  const demoThread = await measureAsyncMs(async () => {
    await getDemoBoardPage({ board: 'Gossiping', query: `thread:${PERF_THREAD_TITLE}` });
  }, { runs: 25 });
  const serverFilterRec100 = measureMs(() => {
    for (let i = 0; i < 20; i++) filterPttServerSearch(gossiping.articles, 'recommend:100 新聞');
  }, { runs: 25 });

  const queryHelper10k = measureMs(() => {
    for (let i = 0; i < 10_000; i++) {
      withRecommendQuery('recommend:30 新聞', 100);
      parseRecommendThreshold('recommend:100');
      parsePttDeepLinkUrl('https://www.ptt.cc/bbs/Gossiping/M.1798600000.A.100.html');
    }
  }, { runs: 15 });

  const rankHot2000 = measureMs(() => {
    rankHotArticles(candidates, {
      mode: 'unified',
      nowSec: PERF_ANCHOR_SEC,
      boardNuserMap,
      favoriteBoards: favorites.slice(0, 12),
    });
  }, { runs: 20 });

  const parseBoardCheerio = measureMs(() => {
    for (let i = 0; i < 10; i++) parseBoardPageCheerio(boardIndexHtml, 'Gossiping', null, null, true);
  }, { runs: 20 });
  const parseBoardDom = measureMs(() => {
    for (let i = 0; i < 10; i++) domParser.parseBoardPage(boardIndexHtml, 'Gossiping', null, null, true);
  }, { runs: 20 });
  const parseSearchCheerio = measureMs(() => {
    for (let i = 0; i < 10; i++) {
      parseBoardPageCheerio(boomRes.body, 'Gossiping', 'recommend:100', 1, true);
    }
  }, { runs: 20 });
  const parseClsCheerio = measureMs(() => {
    parseBoardClassCheerio(cls200Html, 1);
  }, { runs: 20 });
  const parseReal202Cheerio = measureMs(() => {
    parseArticleCheerio(real202kbHtml, 'Test', 'M.1700000000.A.001');
  }, { warmup: 2, runs: 11 });
  const parseMegaCheerio = measureMs(() => {
    parseArticleCheerio(mega1500Html, 'Gossiping', 'M.1798600000.A.FFF');
  }, { warmup: 2, runs: 9 });
  const parseMegaDom = measureMs(() => {
    domParser.parseArticle(mega1500Html, 'Gossiping', 'M.1798600000.A.FFF');
  }, { warmup: 2, runs: 9 });

  closeDom();
  setDemoSnapshotForTests(null);

  const metrics: Record<string, MetricSpec> = {
    'search.boom.requests': { value: boomRequests, unit: 'req', kind: 'count', lowerIsBetter: true, max: 1 },
    'search.boom.results': { value: boomResults, unit: 'items', kind: 'count', lowerIsBetter: false },
    'search.boom.htmlBytes': { value: boomBytes, unit: 'B', kind: 'bytes', lowerIsBetter: true },
    'search.boom.simulatedMs': {
      value: boomRequests * PERF_SIMULATED_RTT_MS,
      unit: 'ms',
      kind: 'count',
      lowerIsBetter: true,
      max: PERF_SIMULATED_RTT_MS,
    },
    'search.boom.legacyFirst1Requests': {
      value: legacyBoom1.extraPages,
      unit: 'req',
      kind: 'count',
      lowerIsBetter: true,
      infoOnly: true,
    },
    'search.boom.legacyFirst20Requests': {
      value: legacyBoom20.extraPages,
      unit: 'req',
      kind: 'count',
      lowerIsBetter: true,
      infoOnly: true,
    },
    'search.boom.legacyFirst20HtmlBytes': {
      value: legacyBoom20.htmlBytes,
      unit: 'B',
      kind: 'bytes',
      lowerIsBetter: true,
      infoOnly: true,
    },
    'search.rec30.requests': { value: rec30Requests, unit: 'req', kind: 'count', lowerIsBetter: true, max: 1 },
    'search.rec30.htmlBytes': { value: rec30Bytes, unit: 'B', kind: 'bytes', lowerIsBetter: true },
    'search.rec30.legacyFirst20Requests': {
      value: legacyRec30_20.extraPages,
      unit: 'req',
      kind: 'count',
      lowerIsBetter: true,
      infoOnly: true,
    },
    'search.comboKeywordBoom.requests': { value: comboRequests, unit: 'req', kind: 'count', lowerIsBetter: true, max: 1 },
    'search.quietBoardBoom.requests': { value: quietBoomRequests, unit: 'req', kind: 'count', lowerIsBetter: true, max: 1 },
    'search.quietBoardBoom.results': { value: quietBoomResults, unit: 'items', kind: 'count', lowerIsBetter: true, max: 0 },

    'cpu.searchAllBoards.exact50': { value: boardSearchExact.median, p95: boardSearchExact.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.searchAllBoards.cjk50': { value: boardSearchCjk.median, p95: boardSearchCjk.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.searchAllBoards.miss50': { value: boardSearchMiss.median, p95: boardSearchMiss.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.demoSearch2000.recommend100': { value: demoRec100.median, p95: demoRec100.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.demoSearch2000.comboAuthor': { value: demoCombo.median, p95: demoCombo.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.demoSearch2000.thread': { value: demoThread.median, p95: demoThread.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.filter2000.comboKeyword20': { value: serverFilterRec100.median, p95: serverFilterRec100.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.queryHelpers.10k': { value: queryHelper10k.median, p95: queryHelper10k.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.rankHotArticles.2000': { value: rankHot2000.median, p95: rankHot2000.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.parseBoardPage.cheerio10x20': { value: parseBoardCheerio.median, p95: parseBoardCheerio.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.parseBoardPage.dom10x20': { value: parseBoardDom.median, p95: parseBoardDom.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.parseSearchPage.cheerio10x20': { value: parseSearchCheerio.median, p95: parseSearchCheerio.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.parseBoardClass.cheerio220': { value: parseClsCheerio.median, p95: parseClsCheerio.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.parseArticle.cheerioReal202kb': { value: parseReal202Cheerio.median, p95: parseReal202Cheerio.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.parseArticle.cheerio1500Pushes': { value: parseMegaCheerio.median, p95: parseMegaCheerio.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
    'cpu.parseArticle.dom1500Pushes': { value: parseMegaDom.median, p95: parseMegaDom.p95, unit: 'ms', kind: 'ms', lowerIsBetter: true },
  };

  process.stdout.write(
    JSON.stringify({
      fixture: {
        gossipingFingerprint: gossiping.fingerprint,
        gossipingStats: gossiping.stats,
        quietFingerprint: quiet.fingerprint,
      },
      metrics,
    }),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

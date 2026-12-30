/**
 * Real Headless Chrome CDP end-to-end search performance benchmark.
 * Serves any compiled Web `dist/` directory against a deterministic mock API backed
 * by the pinned 2,000-article (100-page) Gossiping fixture and optional fixed RTT.
 *
 * Usage:
 *   npx tsx scripts/perf/cdp-bench.ts --dist-dir dist --rtt-ms 220
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  buildGossipingPerfDataset,
  buildHotBoardsFixture,
  buildQuietBoardPerfDataset,
  createMockPttSearchBackend,
} from '../../src/perf/fixtures';
import {
  CdpClient,
  delay,
  evalJs,
  findChrome,
  launchChrome,
  setViewport,
  startStaticServer,
  waitUntil,
} from '../lib/cdp.mjs';

function parseArgs(argv: string[]) {
  const opts = { distDir: 'dist', rttMs: 0, maxWaitMs: 12_000 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dist-dir' && argv[i + 1]) opts.distDir = argv[++i];
    else if (argv[i] === '--rtt-ms' && argv[i + 1]) opts.rttMs = Number(argv[++i]);
    else if (argv[i] === '--max-wait-ms' && argv[i + 1]) opts.maxWaitMs = Number(argv[++i]);
  }
  return opts;
}

async function runScenario(params: {
  cdp: InstanceType<typeof CdpClient>;
  origin: string;
  board: string;
  reversed: boolean;
  chipLabel: string;
  backend: ReturnType<typeof createMockPttSearchBackend>;
  getLastActivityAt: () => number;
  maxWaitMs: number;
  rttMs: number;
  toggleBack?: boolean;
}) {
  const { cdp, origin, board, reversed, chipLabel, backend, getLastActivityAt, maxWaitMs, rttMs, toggleBack } = params;
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await waitUntil(cdp, `location.href === 'about:blank'`, 5_000, 'blank');
  await cdp.send('Page.navigate', { url: `${origin}/#/${board}` });
  await waitUntil(cdp, `Boolean(document.querySelector('#root'))`, 8_000, 'root');
  await evalJs(
    cdp,
    `(() => {
      localStorage.setItem('minptt_state_v1', JSON.stringify({
        settings: { theme: 'dark', over18Confirmed: true, reverseArticleList: ${reversed}, autoLoadImages: false }
      }));
      return true;
    })()`,
  );
  await cdp.send('Page.reload', { ignoreCache: true });
  await waitUntil(
    cdp,
    `document.querySelectorAll('[data-testid="article-list-items"] button').length === 20 && Boolean(document.querySelector('[data-testid="board-category-strip"]'))`,
    12_000,
    `${board} initial 20 rows`,
  );
  await delay(180);

  backend.reset();
  const tStart = performance.now();
  const clicked = await evalJs(
    cdp,
    `(() => {
      const btn = Array.from(document.querySelectorAll('[data-testid="board-category-strip"] button'))
        .find((b) => b.textContent && b.textContent.trim() === ${JSON.stringify(chipLabel)});
      if (!btn) return false;
      btn.click();
      return true;
    })()`,
  );
  if (!clicked) throw new Error(`Chip "${chipLabel}" not found on ${board}`);

  const idleWindowMs = Math.max(450, rttMs * 2 + 250);
  let timeToFirstMatchMs: number | null = null;
  let settledAtMs = 0;
  let timedOut = false;

  while (performance.now() - tStart < maxWaitMs) {
    const state = (await evalJs(
      cdp,
      `(() => {
        const rows = document.querySelectorAll('[data-testid="article-list-items"] button').length;
        const loadingBar = Boolean(document.querySelector('[role="progressbar"]'));
        return { rows, loadingBar };
      })()`,
    )) as { rows: number; loadingBar: boolean };

    if (state.rows > 0 && timeToFirstMatchMs === null) {
      timeToFirstMatchMs = Math.round(performance.now() - tStart);
    }
    const quietFor = performance.now() - Math.max(tStart, getLastActivityAt());
    if (!state.loadingBar && quietFor >= idleWindowMs && (state.rows >= 20 || quietFor >= idleWindowMs + 200)) {
      settledAtMs = Math.round(performance.now() - tStart - quietFor);
      break;
    }
    await delay(15);
  }
  if (settledAtMs <= 0) {
    const elapsed = Math.round(performance.now() - tStart);
    if (elapsed >= maxWaitMs) {
      timedOut = true;
      settledAtMs = elapsed;
    }
  }

  const afterDom = (await evalJs(
    cdp,
    `(() => ({
      rows: document.querySelectorAll('[data-testid="article-list-items"] button').length,
      stripVisible: Boolean(document.querySelector('[data-testid="board-category-strip"]')),
      searchInputOpen: Boolean(document.querySelector('input[placeholder*="搜尋標題"]')),
    }))()`,
  )) as { rows: number; stripVisible: boolean; searchInputOpen: boolean };

  const result: Record<string, unknown> = {
    requests: backend.requests.length,
    indexRequests: backend.requests.filter((r) => r.kind === 'index').length,
    searchRequests: backend.requests.filter((r) => r.kind === 'search').length,
    bytes: backend.getTotalBytes(),
    rowsRendered: afterDom.rows,
    timeToFirstMatchMs,
    settledMs: Math.max(0, settledAtMs),
    timedOut,
    stripVisible: afterDom.stripVisible,
    searchInputOpen: afterDom.searchInputOpen,
  };

  if (toggleBack && afterDom.stripVisible) {
    backend.reset();
    const tBack = performance.now();
    await evalJs(
      cdp,
      `(() => {
        const btn = Array.from(document.querySelectorAll('[data-testid="board-category-strip"] button'))
          .find((b) => b.textContent && b.textContent.trim() === '全部');
        btn?.click();
        return true;
      })()`,
    );
    await waitUntil(
      cdp,
      `document.querySelectorAll('[data-testid="article-list-items"] button').length >= 20`,
      5_000,
      'back to all >=20 rows',
    );
    await delay(100);
    const backRows = (await evalJs(
      cdp,
      `document.querySelectorAll('[data-testid="article-list-items"] button').length`,
    )) as number;
    result.backToAllMs = Math.max(0, Math.round(performance.now() - tBack - 100));
    result.backToAllRequests = backend.requests.length;
    result.backToAllRows = backRows;
  }

  return result;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const gossiping = buildGossipingPerfDataset();
  const quiet = buildQuietBoardPerfDataset();
  const hotBoards = buildHotBoardsFixture(128);
  const backend = createMockPttSearchBackend([gossiping, quiet]);
  let lastActivityAt = 0;

  const { server, port } = await startStaticServer(resolve(opts.distDir), {
    basePath: '/',
    customHandler: async (_req, res, url) => {
      if (url.pathname === '/api/boards/hot') {
        lastActivityAt = performance.now();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ boards: hotBoards }));
        return true;
      }
      const m = /^\/api\/boards\/([^/]+)\/articles$/.exec(url.pathname);
      if (m) {
        lastActivityAt = performance.now();
        if (opts.rttMs > 0) await delay(opts.rttMs);
        lastActivityAt = performance.now();
        const board = decodeURIComponent(m[1]);
        const out = backend.handleWebApiBoardArticles(board, url.searchParams, url.toString());
        res.writeHead(out.status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(out.payload));
        lastActivityAt = performance.now();
        return true;
      }
      return false;
    },
  });

  const chromeBin = findChrome();
  if (!chromeBin) {
    server.close();
    throw new Error('No Chrome/Chromium binary found');
  }
  const tmp = mkdtempSync(join(tmpdir(), 'minptt-perf-cdp-'));
  const { proc, port: cdpPort } = await launchChrome(chromeBin, tmp);
  const origin = `http://127.0.0.1:${port}`;
  try {
    const targets = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as Array<{
      type: string;
      webSocketDebuggerUrl: string;
    }>;
    const page = targets.find((t) => t.type === 'page') ?? targets[0];
    const cdp = new CdpClient(page.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await setViewport(cdp, 390, 844, 2, true);

    const normalBoom = await runScenario({
      cdp,
      origin,
      board: 'Gossiping',
      reversed: false,
      chipLabel: '爆',
      backend,
      getLastActivityAt: () => lastActivityAt,
      maxWaitMs: opts.maxWaitMs,
      rttMs: opts.rttMs,
      toggleBack: true,
    });
    const reversedBoom = await runScenario({
      cdp,
      origin,
      board: 'Gossiping',
      reversed: true,
      chipLabel: '爆',
      backend,
      getLastActivityAt: () => lastActivityAt,
      maxWaitMs: opts.maxWaitMs,
      rttMs: opts.rttMs,
      toggleBack: true,
    });
    const normalRec30 = await runScenario({
      cdp,
      origin,
      board: 'Gossiping',
      reversed: false,
      chipLabel: '30推+',
      backend,
      getLastActivityAt: () => lastActivityAt,
      maxWaitMs: opts.maxWaitMs,
      rttMs: opts.rttMs,
    });
    const quietBoom = await runScenario({
      cdp,
      origin,
      board: 'Coffee',
      reversed: false,
      chipLabel: '爆',
      backend,
      getLastActivityAt: () => lastActivityAt,
      maxWaitMs: opts.maxWaitMs,
      rttMs: opts.rttMs,
    });

    cdp.close();
    process.stdout.write(
      JSON.stringify({
        distDir: opts.distDir,
        rttMs: opts.rttMs,
        scenarios: { normalBoom, reversedBoom, normalRec30, quietBoom },
      }),
    );
  } finally {
    const exited = new Promise<void>((res) => proc.once('exit', () => res()));
    proc.kill('SIGKILL');
    await Promise.race([exited, delay(500)]);
    await delay(80);
    server.close();
    try {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
    } catch {
      // Ignore transient Chrome helper flush race in OS temp dir
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

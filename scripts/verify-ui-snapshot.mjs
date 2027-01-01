#!/usr/bin/env node
// Deterministic, 100% offline UI behavior & layout verifier using real Headless
// Chrome CDP (zero external npm deps, Node 22+ built-in WebSocket).
//
// Serves the built demo bundle (`dist-demo/`) with a merged deterministic
// golden snapshot (site/demo-snapshot.json + scripts/fixtures/ui-golden/articles.json),
// intercepts all external network requests so the run never touches PTT or external
// image hosts, asserts key UI/layout/scroll invariants across Mobile (390x844) and
// Desktop (1280x804) in Dark & Light themes, and saves screenshots to artifacts/ui-verify/.
//
// Usage:
//   npm run verify:ui
//   node scripts/verify-ui-snapshot.mjs --skip-build
//   node scripts/verify-ui-snapshot.mjs --out-dir artifacts/ui-verify-after

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CdpClient,
  delay,
  dispatchTouchSwipe,
  evalJs,
  findChrome,
  launchChrome,
  screenshotPng,
  setViewport,
  startStaticServer,
  waitUntil,
} from './lib/cdp.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DEMO_DIR = join(REPO_ROOT, 'dist-demo');
const DEMO_SNAPSHOT_PATH = join(REPO_ROOT, 'site/demo-snapshot.json');
const GOLDEN_ARTICLES_PATH = join(REPO_ROOT, 'scripts/fixtures/ui-golden/articles.json');
const BASE_PATH = '/minptt/demo/';
import { FIXTURE_ORIGIN_TOKEN } from './build-ui-golden-fixtures.mjs';

// Valid 1x1 dark-slate PNG for deterministic offline external-image fulfillment.
const STUB_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkqAcAAIUAgUW0RjgAAAAASUVORK5CYII=';

function makeSvgFixture(width, height, label, accent) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" fill="#111722"/>
  <rect x="16" y="16" width="${width - 32}" height="${height - 32}" rx="12" fill="#171f2e" stroke="${accent}" stroke-width="4"/>
  <circle cx="${Math.round(width / 2)}" cy="${Math.round(height / 2) - 24}" r="42" fill="${accent}" fill-opacity="0.25" stroke="${accent}" stroke-width="3"/>
  <text x="50%" y="${Math.round(height / 2) + 52}" text-anchor="middle" fill="#eef2f7" font-family="sans-serif" font-size="24" font-weight="700">${label}</text>
  <text x="50%" y="${Math.round(height / 2) + 84}" text-anchor="middle" fill="#9aa7bc" font-family="monospace" font-size="16">${width}x${height}</text>
</svg>`;
}

function parseArgs(argv) {
  const opts = {
    skipBuild: false,
    chrome: process.env.CHROME_PATH || null,
    outDir: join(REPO_ROOT, 'artifacts/ui-verify'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--skip-build') opts.skipBuild = true;
    else if (a === '--chrome' && i + 1 < argv.length) opts.chrome = argv[++i];
    else if (a === '--out-dir' && i + 1 < argv.length) opts.outDir = resolve(argv[++i]);
  }
  return opts;
}

function buildMergedSnapshotJson(origin) {
  const demo = JSON.parse(readFileSync(DEMO_SNAPSHOT_PATH, 'utf8'));
  const goldenRaw = readFileSync(GOLDEN_ARTICLES_PATH, 'utf8').replaceAll(
    FIXTURE_ORIGIN_TOKEN,
    origin,
  );
  const goldenArticles = JSON.parse(goldenRaw);

  const mergedArticles = { ...(demo.articles || {}), ...goldenArticles };
  const mergedBoards = { ...(demo.boards || {}) };

  const toSummary = (a) => ({
    id: a.id,
    board: a.board,
    title: a.title || a.cleanTitle || a.id,
    category: a.category,
    cleanTitle: a.cleanTitle || a.title || a.id,
    isReply: Boolean(a.title && /^Re:/i.test(a.title)),
    author: a.authorId,
    date: '12/29',
    pushRaw: a.stats.score >= 100 ? '爆' : String(a.stats.score || ''),
    pushScore: a.stats.score,
    url: a.url,
    aid: a.aid,
    isPinned: false,
    isDeleted: false,
  });

  for (const a of Object.values(goldenArticles)) {
    const bKey = a.board.toLowerCase();
    if (!mergedBoards[bKey]) {
      mergedBoards[bKey] = {
        board: a.board,
        page: 1,
        prevPage: null,
        nextPage: null,
        query: null,
        articles: [],
        pinnedArticles: [],
      };
    }
    const exists = mergedBoards[bKey].articles.some((x) => x.id === a.id);
    if (!exists) {
      mergedBoards[bKey] = {
        ...mergedBoards[bKey],
        articles: [toSummary(a), ...mergedBoards[bKey].articles],
      };
    }
  }

  // Inject a deterministic same-title thread into `Test` board for visual & regression checks.
  const threadFixtures = [
    {
      id: 'M.1798000602.A.003',
      title: 'Re: [討論] 同一討論串標題上色驗證範例',
      cleanTitle: '[討論] 同一討論串標題上色驗證範例',
      isReply: true,
      author: 'replyTwo',
      pushRaw: '18',
      pushScore: 18,
    },
    {
      id: 'M.1798000601.A.002',
      title: 'Re: [討論] 同一討論串標題上色驗證範例',
      cleanTitle: '[討論] 同一討論串標題上色驗證範例',
      isReply: true,
      author: 'replyOne',
      pushRaw: '7',
      pushScore: 7,
    },
    {
      id: 'M.1798000600.A.001',
      title: '[討論] 同一討論串標題上色驗證範例',
      cleanTitle: '[討論] 同一討論串標題上色驗證範例',
      isReply: false,
      author: 'threadOp',
      pushRaw: '42',
      pushScore: 42,
    },
    {
      id: 'M.1798000599.A.000',
      title: '[討論] 不同標題的對照文章不應上色',
      cleanTitle: '[討論] 不同標題的對照文章不應上色',
      isReply: false,
      author: 'otherUser',
      pushRaw: '5',
      pushScore: 5,
    },
  ];
  if (mergedBoards.test) {
    const existingIds = new Set(mergedBoards.test.articles.map((x) => x.id));
    const additions = threadFixtures
      .filter((f) => !existingIds.has(f.id))
      .map((f) => ({
        id: f.id,
        board: 'Test',
        title: f.title,
        category: '討論',
        cleanTitle: f.cleanTitle,
        isReply: f.isReply,
        author: f.author,
        date: '12/31',
        pushRaw: f.pushRaw,
        pushScore: f.pushScore,
        url: `https://www.ptt.cc/bbs/Test/${f.id}.html`,
        aid: `#1bThd${f.id.slice(-3)}`,
        isPinned: false,
        isDeleted: false,
      }));
    mergedBoards.test = {
      ...mergedBoards.test,
      articles: [...additions, ...mergedBoards.test.articles],
    };
    for (const f of threadFixtures) {
      const key = `test:${f.id}`;
      if (!mergedArticles[key]) {
        mergedArticles[key] = {
          id: f.id,
          aid: `#1bThd${f.id.slice(-3)}`,
          board: 'Test',
          title: f.title,
          cleanTitle: f.cleanTitle,
          category: '討論',
          author: f.author,
          authorId: f.author,
          date: 'Thu Dec 31 11:00:00 2026',
          url: `https://www.ptt.cc/bbs/Test/${f.id}.html`,
          hasAnsiArt: false,
          lines: [{ segments: [{ type: 'text', text: `${f.title} 內文。` }] }],
          pushes: [],
          stats: { total: 0, push: 0, boo: 0, arrow: 0, score: f.pushScore },
          media: [],
        };
      }
    }

    // Append an untitled article (`(無標題)`) fixture at the end of `Test` board (T0-5 regression).
    const untitledId = 'M.1798000598.A.000';
    if (!existingIds.has(untitledId)) {
      mergedBoards.test = {
        ...mergedBoards.test,
        articles: [
          ...mergedBoards.test.articles,
          {
            id: untitledId,
            board: 'Test',
            title: '(無標題)',
            category: null,
            cleanTitle: '',
            isReply: false,
            author: 'untitledUser',
            date: '12/31',
            pushRaw: '',
            pushScore: 0,
            url: `https://www.ptt.cc/bbs/Test/${untitledId}.html`,
            aid: '#1bUnt000',
            isPinned: false,
            isDeleted: false,
          },
        ],
      };
    }
    if (!mergedArticles[`test:${untitledId}`]) {
      mergedArticles[`test:${untitledId}`] = {
        id: untitledId,
        aid: '#1bUnt000',
        board: 'Test',
        title: '',
        cleanTitle: '',
        category: null,
        author: 'untitledUser',
        authorId: 'untitledUser',
        date: 'Thu Dec 31 10:59:00 2026',
        url: `https://www.ptt.cc/bbs/Test/${untitledId}.html`,
        hasAnsiArt: false,
        lines: [{ segments: [{ type: 'text', text: '無標題文章回歸測試內文，開啟與返回不得卡死。' }] }],
        pushes: [],
        stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
        media: [],
      };
    }
  }

  return JSON.stringify({
    ...demo,
    boards: mergedBoards,
    articles: mergedArticles,
    stats: {
      ...(demo.stats || {}),
      boardCount: Object.keys(mergedBoards).length,
      articleDetailCount: Object.keys(mergedArticles).length,
    },
  });
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function assertNoHorizontalOverflow(cdp, label) {
  const metrics = await evalJs(
    cdp,
    `(() => {
      const cw = document.documentElement.clientWidth;
      const clippedPanes = [];
      for (const el of document.querySelectorAll('[data-testid$="-pane"], [data-testid="settings-panel-root"]')) {
        if (el.getAttribute('aria-hidden') === 'true') continue;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.transform !== 'none') continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && (r.right > cw + 1 || r.left < -1)) {
          clippedPanes.push(el.getAttribute('data-testid') + ':' + Math.round(r.left) + '..' + Math.round(r.right) + '/' + cw);
        }
      }
      return {
        sw: document.documentElement.scrollWidth,
        cw,
        bsw: document.body.scrollWidth,
        bcw: document.body.clientWidth,
        clippedPanes,
      };
    })()`,
  );
  assert(
    metrics.sw <= metrics.cw + 1 && metrics.bsw <= metrics.bcw + 1 && metrics.clippedPanes.length === 0,
    `[${label}] Horizontal overflow detected: doc ${metrics.sw}/${metrics.cw}, body ${metrics.bsw}/${metrics.bcw}${metrics.clippedPanes.length ? `, clippedPanes=${metrics.clippedPanes.join(',')}` : ''}`,
  );
}

async function waitFrames(cdp, count = 2) {
  await evalJs(
    cdp,
    `new Promise((resolve) => {
      let left = ${Math.max(1, count)};
      const step = () => { if (--left <= 0) resolve(true); else requestAnimationFrame(step); };
      requestAnimationFrame(step);
    })`,
  );
}

async function navigateHash(cdp, hash) {
  await evalJs(cdp, `window.location.hash = ${JSON.stringify(hash)}; true`);
  await waitFrames(cdp, 2);
}

async function waitForArticleTitle(cdp, expectedSubstr, timeoutMs = 10_000) {
  await waitUntil(
    cdp,
    `(() => {
      const h1 = document.querySelector('article h1');
      return Boolean(h1 && h1.textContent && h1.textContent.includes(${JSON.stringify(expectedSubstr)}));
    })()`,
    timeoutMs,
    `article title containing "${expectedSubstr}"`,
  );
  await waitFrames(cdp, 2);
}

async function clickSelector(cdp, selector) {
  const ok = await evalJs(
    cdp,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      el.click();
      return true;
    })()`,
  );
  assert(ok, `Selector not found for click: ${selector}`);
}

async function clickButtonByText(cdp, containerSelector, text) {
  const ok = await evalJs(
    cdp,
    `(() => {
      const root = ${containerSelector ? `document.querySelector(${JSON.stringify(containerSelector)})` : 'document'};
      if (!root) return false;
      const btns = Array.from(root.querySelectorAll('button, [role="tab"], [role="button"]'));
      const target = btns.find((b) => {
        const rect = b.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return false;
        return (b.textContent || '').trim().includes(${JSON.stringify(text)});
      });
      if (!target) return false;
      target.scrollIntoView({ block: 'center', inline: 'center' });
      target.click();
      return true;
    })()`,
  );
  assert(ok, `Visible button containing "${text}" not found in ${containerSelector || 'document'}`);
}

async function pressEscape(cdp) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Escape',
    code: 'Escape',
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  });
  await waitFrames(cdp, 2);
}

const telemetryEntries = [];

async function collectTier0Telemetry(cdp, screenName) {
  try {
    const sample = await evalJs(
      cdp,
      `(() => {
        const cw = document.documentElement.clientWidth;
        const ch = document.documentElement.clientHeight;
        const sw = document.documentElement.scrollWidth;
        const bsw = document.body.scrollWidth;
        const bcw = document.body.clientWidth;
        const overflow = sw > cw + 1 || bsw > bcw + 1;
        const isHiddenOrInert = (node) => {
          if (!node || typeof node.closest !== 'function') return true;
          if (node.closest('[aria-hidden="true"], [inert]')) return true;
          let cur = node;
          while (cur && cur.nodeType === 1) {
            const s = getComputedStyle(cur);
            if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return true;
            cur = cur.parentElement;
          }
          return false;
        };
        const isInViewport = (r) => r.right > 0 && r.left < cw && r.bottom > 0 && r.top < ch;
        const clippedPanes = [];
        for (const el of document.querySelectorAll('[data-testid$="-pane"], [data-testid="settings-panel-root"], [role="dialog"] > div:not([aria-hidden="true"])')) {
          if (isHiddenOrInert(el)) continue;
          const cs = getComputedStyle(el);
          if (cs.transform !== 'none') continue;
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0 && (r.right > cw + 1.5 || r.left < -1.5)) {
            clippedPanes.push((el.getAttribute('data-testid') || el.tagName) + ':' + Math.round(r.left) + '..' + Math.round(r.right) + '/' + cw);
          }
        }
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        const truncatedPlaceholders = [];
        for (const el of document.querySelectorAll('input[placeholder], textarea[placeholder]')) {
          const ph = el.getAttribute('placeholder') || '';
          if (!ph || el.value || isHiddenOrInert(el)) continue;
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          if (r.width < 20 || r.height < 12 || !isInViewport(r)) continue;
          const avail = el.clientWidth - parseFloat(cs.paddingLeft || '0') - parseFloat(cs.paddingRight || '0');
          if (avail <= 0 || !ctx) continue;
          ctx.font = (cs.fontWeight || '400') + ' ' + (cs.fontSize || '14px') + ' ' + (cs.fontFamily || 'sans-serif');
          const measured = ctx.measureText(ph).width;
          if (measured > avail + 3) {
            truncatedPlaceholders.push({
              ph: ph.slice(0, 32),
              measured: Math.round(measured),
              avail: Math.round(avail),
            });
          }
        }
        const truncatedPills = [];
        const smallTouchTargets = [];
        for (const el of document.querySelectorAll('button, [role="tab"]')) {
          if (isHiddenOrInert(el)) continue;
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0 || !isInViewport(r)) continue;
          if (r.width < 24 || r.height < 24) {
            const tid = el.getAttribute('data-testid') || '';
            const aria = el.getAttribute('aria-label') || '';
            const inPushList = Boolean(el.closest('[data-testid="push-list-container"]'));
            const isInlineChip = tid.startsWith('floor-badge-') || tid.startsWith('floor-ref-') || (inPushList && r.height >= 14);
            const isStubImgBtn = aria === '檢視圖片' && el.querySelector('img')?.naturalWidth === 1;
            if (!isInlineChip && !isStubImgBtn) {
              smallTouchTargets.push((tid || aria || (el.textContent || '').trim()).slice(0, 28) + ':' + Math.round(r.width) + 'x' + Math.round(r.height));
            }
          }
          const txt = (el.textContent || '').trim();
          if (txt.length > 0 && txt.length <= 16 && cs.whiteSpace === 'nowrap' && (cs.overflowX === 'hidden' || cs.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 2) {
            truncatedPills.push(txt + ':' + el.scrollWidth + '/' + el.clientWidth);
          }
        }
        const lingeringAnimations = [];
        for (const el of document.querySelectorAll('[class*="animate-"]')) {
          if (isHiddenOrInert(el)) continue;
          const cs = getComputedStyle(el);
          if (cs.animationName === 'none' || cs.animationIterationCount === 'infinite') continue;
          const anims = typeof el.getAnimations === 'function' ? el.getAnimations() : [];
          if (anims.some((a) => a.playState === 'running')) continue;
          const cls = el.getAttribute('class') || '';
          lingeringAnimations.push(cls.split(/\\s+/).filter((c) => c.startsWith('animate-')).join(','));
        }
        return {
          viewport: cw + 'x' + ch,
          overflow,
          clippedPanes,
          truncatedPlaceholders,
          truncatedPills: truncatedPills.slice(0, 10),
          smallTouchTargets: smallTouchTargets.slice(0, 10),
          lingeringAnimations: lingeringAnimations.filter(Boolean).slice(0, 10),
        };
      })()`,
    );
    telemetryEntries.push({ screen: screenName, ...sample });
  } catch {
    // best effort telemetry; never abort screenshot capture
  }
}

let totalShotMs = 0;
let totalTelemetryMs = 0;
let totalShots = 0;

async function saveShot(cdp, outDir, name) {
  const t0 = Date.now();
  await collectTier0Telemetry(cdp, name);
  totalTelemetryMs += Date.now() - t0;
  const t1 = Date.now();
  const buf = await screenshotPng(cdp);
  writeFileSync(join(outDir, name), buf);
  totalShotMs += Date.now() - t1;
  totalShots += 1;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const chromeBin = findChrome(opts.chrome);
  if (!chromeBin) {
    throw new Error('No Chrome/Chromium binary found. Pass --chrome or set CHROME_PATH.');
  }

  if (!opts.skipBuild || !existsSync(join(DEMO_DIR, 'index.html'))) {
    console.log('[verify:ui] Building dist-demo/ (`npm run build:demo`)...');
    execFileSync('npm', ['run', 'build:demo'], { cwd: REPO_ROOT, stdio: 'inherit' });
  }

  mkdirSync(opts.outDir, { recursive: true });
  const tempProfile = mkdtempSync(join(tmpdir(), 'minptt-ui-verify-'));
  let snapshotJson = '';
  const landscapeSvg = makeSvgFixture(800, 450, 'LANDSCAPE', '#10b981');
  const portraitSvg = makeSvgFixture(450, 800, 'PORTRAIT', '#38bdf8');

  const { server, port } = await startStaticServer(DEMO_DIR, {
    basePath: BASE_PATH,
    customHandler: async (_req, res, url) => {
      if (url.pathname === `${BASE_PATH}demo-snapshot.json` || url.pathname === '/demo-snapshot.json') {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(snapshotJson);
        return true;
      }
      if (url.pathname === '/__fixture__/img-landscape.svg') {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(landscapeSvg);
        return true;
      }
      if (url.pathname === '/__fixture__/img-portrait.svg') {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(portraitSvg);
        return true;
      }
      return false;
    },
  });

  const origin = `http://127.0.0.1:${port}`;
  snapshotJson = buildMergedSnapshotJson(origin);

  const { proc: chromeProc, port: cdpPort } = await launchChrome(chromeBin, tempProfile, [
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ]);
  let cdp = null;
  const consoleErrors = [];
  const pageErrors = [];
  const results = [];

  async function runCheck(name, fn) {
    const t0 = Date.now();
    try {
      await fn();
      const ms = Date.now() - t0;
      results.push({ name, ok: true, ms });
      console.log(`  PASS  ${name} (${ms}ms)`);
    } catch (err) {
      const ms = Date.now() - t0;
      const message = err instanceof Error ? err.message : String(err);
      results.push({ name, ok: false, ms, message });
      console.error(`  FAIL  ${name} (${ms}ms): ${message}`);
    }
  }

  try {
    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error('Could not acquire Chrome page WebSocket URL');
    }
    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    await cdp.send('Page.enable');
    await cdp.send('Page.bringToFront');
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: 'http://*' }, { urlPattern: 'https://*' }],
    });

    // Block all external network traffic so the run is 100% offline & deterministic.
    // Mirror i.verb.tw / img.verb.tw Cloudflare WAF rules (#75): `Sec-Fetch-Dest: image`
    // without `Referer` (or when `blockVerbImageElement` simulates a stripped-Referer
    // `<img>` load on `capacitor://`) returns 403, while CORS `fetch()` (`empty`) returns 200.
    const externalImageRequests = [];
    let blockVerbImageElement = false;
    cdp.on('Fetch.requestPaused', async (params) => {
      const reqUrl = params.request?.url || '';
      try {
        if (reqUrl.startsWith(`${origin}/`) || reqUrl === origin) {
          await cdp.send('Fetch.continueRequest', { requestId: params.requestId });
          return;
        }
        const isImg =
          params.resourceType === 'Image' ||
          /\.(png|jpe?g|gif|webp|avif|svg)(\?|$)/i.test(reqUrl) ||
          /(imgur\.com|meee\.com\.tw|iili\.io|catbox\.moe|twimg\.com|(?:i|img)\.verb\.tw)/i.test(reqUrl);
        if (isImg) {
          const headers = params.request?.headers || {};
          const refererKey = Object.keys(headers).find((k) => k.toLowerCase() === 'referer');
          const referer = refererKey ? String(headers[refererKey] || '') : '';
          const secFetchDestKey = Object.keys(headers).find((k) => k.toLowerCase() === 'sec-fetch-dest');
          const secFetchDest = secFetchDestKey ? String(headers[secFetchDestKey] || '') : '';
          const isImageDest = params.resourceType === 'Image' || secFetchDest.toLowerCase() === 'image';
          const requiresReferer = /^https?:\/\/(?:i|img)\.verb\.tw\//i.test(reqUrl);
          if (requiresReferer && isImageDest && (!referer || blockVerbImageElement)) {
            externalImageRequests.push({
              url: reqUrl,
              referer,
              resourceType: params.resourceType,
              secFetchDest,
              status: 403,
            });
            await cdp.send('Fetch.fulfillRequest', {
              requestId: params.requestId,
              responseCode: 403,
              responseHeaders: [
                { name: 'Content-Type', value: 'text/html; charset=UTF-8' },
                { name: 'Cache-Control', value: 'no-store' },
              ],
              body: Buffer.from('<!doctype html><title>Attention Required! | Cloudflare</title>').toString('base64'),
            });
            return;
          }
          externalImageRequests.push({
            url: reqUrl,
            referer,
            resourceType: params.resourceType,
            secFetchDest,
            status: 200,
          });
          const responseHeaders = [
            { name: 'Content-Type', value: 'image/png' },
            { name: 'Access-Control-Allow-Origin', value: '*' },
          ];
          if (requiresReferer) {
            responseHeaders.push({ name: 'Cache-Control', value: 'no-store' });
          }
          await cdp.send('Fetch.fulfillRequest', {
            requestId: params.requestId,
            responseCode: 200,
            responseHeaders,
            body: STUB_PNG_BASE64,
          });
          return;
        }
        await cdp.send('Fetch.failRequest', {
          requestId: params.requestId,
          errorReason: 'BlockedByClient',
        });
      } catch {
        // target may be navigating/closing
      }
    });

    cdp.on('Runtime.consoleAPICalled', (params) => {
      if (params.type === 'error') {
        const text = (params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        // Ignore browser-logged ERR_BLOCKED_BY_CLIENT only if no app code threw
        if (!text.includes('ERR_BLOCKED_BY_CLIENT')) {
          consoleErrors.push(text);
        }
      }
    });
    cdp.on('Runtime.exceptionThrown', (params) => {
      const desc =
        params.exceptionDetails?.exception?.description ||
        params.exceptionDetails?.text ||
        'Unknown page exception';
      pageErrors.push(desc);
    });

    // Reduce-motion off so real transition/layout paths run normally.
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });

    // =========================================================================
    // MOBILE 390x844 @ 2x
    // =========================================================================
    console.log('[verify:ui] Running Mobile 390x844 checks...');
    await setViewport(cdp, 390, 844, 2, true);
    await cdp.send('Page.navigate', { url: `${origin}${BASE_PATH}#/_hot` });

    await runCheck('Mobile Dark: Hot Articles loads with zero overflow & expands group', async () => {
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="mobile-bottom-nav"]')) && Boolean(document.querySelector('[data-testid^="hot-board-section-"], [data-testid="article-row-board-badge"]'))`,
        15_000,
        'mobile hot feed articles',
      );
      await delay(250);
      await assertNoHorizontalOverflow(cdp, 'mobile-hot-dark');

      const theme = await evalJs(cdp, `document.documentElement.dataset.theme || 'dark'`);
      assert(theme === 'dark', `Expected default dark theme, got ${theme}`);

      const demoBannerVisible = await evalJs(
        cdp,
        `(() => { const el = document.querySelector('[data-top-banner="true"]'); if (!el) return false; const r = el.getBoundingClientRect(); return r.height >= 24 && getComputedStyle(el).display !== 'none'; })()`,
      );
      assert(demoBannerVisible, 'DemoBanner should be visible on demo build');

      // Expand a grouped hot board if a "展開更多" button exists
      const expandInfo = await evalJs(
        cdp,
        `(() => {
          const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').includes('展開更多'));
          if (!btn) return { found: false };
          const before = document.querySelectorAll('[data-article-key]').length;
          btn.click();
          return { found: true, before };
        })()`,
      );
      if (expandInfo.found) {
        await delay(300);
        const after = await evalJs(
          cdp,
          `document.querySelectorAll('[data-article-key]').length`,
        );
        assert(after >= expandInfo.before, `Expected expanded row count >= ${expandInfo.before}, got ${after}`);
        await assertNoHorizontalOverflow(cdp, 'mobile-hot-dark-expanded');
      }
      await saveShot(cdp, opts.outDir, 'mobile-hot-dark.png');
    });

    await runCheck('Mobile Dark: NBA boxscore auto-enables 80-col Board Mode & toggles back', async () => {
      await navigateHash(cdp, '#/NBA/M.1798265140.A.C62');
      await waitForArticleTitle(cdp, 'Nuggets 116:108 Warriors');

      const state = await evalJs(
        cdp,
        `(() => {
          const boardBtn = document.querySelector('[data-testid="reader-mode-board"]');
          const readingBtn = document.querySelector('[data-testid="reader-mode-reading"]');
          const boardModeEl = document.querySelector('.ptt-board-mode');
          const ansiDot = document.querySelector('[data-testid="reader-mode-ansi-dot"]');
          const boardRect = boardModeEl ? boardModeEl.getBoundingClientRect() : null;
          return {
            boardPressed: boardBtn?.getAttribute('aria-pressed'),
            readingPressed: readingBtn?.getAttribute('aria-pressed'),
            hasBoardModeEl: Boolean(boardModeEl && boardRect && boardRect.height > 100),
            hasAnsiDot: Boolean(ansiDot),
          };
        })()`,
      );
      assert(state.boardPressed === 'true', `Expected NBA boxscore to auto-enable board mode, got ${JSON.stringify(state)}`);
      assert(state.hasBoardModeEl, 'Expected .ptt-board-mode container to render with height > 100');
      await assertNoHorizontalOverflow(cdp, 'mobile-nba-board-dark');
      await saveShot(cdp, opts.outDir, 'mobile-nba-board-dark.png');

      // Toggle back to Reading Mode
      await clickSelector(cdp, '[data-testid="reader-mode-reading"]');
      await delay(150);
      const afterToggle = await evalJs(
        cdp,
        `({ readingPressed: document.querySelector('[data-testid="reader-mode-reading"]')?.getAttribute('aria-pressed'), hasBoardModeEl: Boolean(document.querySelector('.ptt-board-mode')) })`,
      );
      assert(afterToggle.readingPressed === 'true' && !afterToggle.hasBoardModeEl, `Toggle to reading mode failed: ${JSON.stringify(afterToggle)}`);
    });

    await runCheck('Mobile Dark: Baseball ANSI stats auto-enables Board Mode', async () => {
      await navigateHash(cdp, '#/Baseball/M.1798338503.A.67B');
      await waitForArticleTitle(cdp, '阿部翔太');
      const pressed = await evalJs(
        cdp,
        `document.querySelector('[data-testid="reader-mode-board"]')?.getAttribute('aria-pressed')`,
      );
      assert(pressed === 'true', `Expected Baseball ANSI table to auto-enable board mode, got ${pressed}`);
    });

    await runCheck('Mobile Dark: News with ANSI b1..b7 highlights stays in Reading Mode', async () => {
      await navigateHash(cdp, '#/Gossiping/M.1798332486.A.0F7');
      await waitForArticleTitle(cdp, '南韓');
      const state = await evalJs(
        cdp,
        `({ reading: document.querySelector('[data-testid="reader-mode-reading"]')?.getAttribute('aria-pressed'), boardEl: Boolean(document.querySelector('.ptt-board-mode')) })`,
      );
      assert(state.reading === 'true' && !state.boardEl, `News highlight false-triggered board mode: ${JSON.stringify(state)}`);
    });

    await runCheck('Mobile Dark: ANSI false-positives sample stays in Reading Mode', async () => {
      await navigateHash(cdp, '#/Test/M.1798000502.A.003');
      await waitForArticleTitle(cdp, 'ANSI 誤判防線');
      const state = await evalJs(
        cdp,
        `({ reading: document.querySelector('[data-testid="reader-mode-reading"]')?.getAttribute('aria-pressed'), boardEl: Boolean(document.querySelector('.ptt-board-mode')), dot: Boolean(document.querySelector('[data-testid="reader-mode-ansi-dot"]')) })`,
      );
      assert(state.reading === 'true' && !state.boardEl, `ANSI false-positive triggered board mode: ${JSON.stringify(state)}`);
    });

    await runCheck('Mobile Dark: Photo-heavy post stays in Reading Mode with loaded images', async () => {
      await navigateHash(cdp, '#/C_Chat/M.1798340569.A.F34');
      await waitForArticleTitle(cdp, '博衣');
      await delay(250);
      const state = await evalJs(
        cdp,
        `(() => {
          const imgs = Array.from(document.querySelectorAll('article img'));
          return {
            reading: document.querySelector('[data-testid="reader-mode-reading"]')?.getAttribute('aria-pressed'),
            boardEl: Boolean(document.querySelector('.ptt-board-mode')),
            imgCount: imgs.length,
            loadedCount: imgs.filter((i) => i.complete && i.naturalWidth > 0).length,
          };
        })()`,
      );
      assert(state.reading === 'true' && !state.boardEl, `Photo-heavy post triggered board mode: ${JSON.stringify(state)}`);
      assert(state.imgCount >= 10 && state.loadedCount >= 5, `Expected images loaded, got ${JSON.stringify(state)}`);
      const nonVerbReferrer = await evalJs(
        cdp,
        `Array.from(document.querySelectorAll('article img')).filter((i) => !/verb\\.tw/i.test(i.src)).every((i) => i.getAttribute('referrerpolicy') === 'no-referrer')`,
      );
      assert(nonVerbReferrer, 'Non-verb.tw images must keep referrerpolicy="no-referrer"');
      const leakedNonVerb = externalImageRequests.find(
        (r) => !/verb\.tw/i.test(r.url) && r.referer !== '',
      );
      assert(!leakedNonVerb, `Non-verb.tw image unexpectedly sent Referer: ${JSON.stringify(leakedNonVerb)}`);
      await assertNoHorizontalOverflow(cdp, 'mobile-photo-heavy');
    });

    await runCheck('Mobile Dark: Real i.verb.tw article sends origin Referer and renders images (#75)', async () => {
      const startIdx = externalImageRequests.length;
      await navigateHash(cdp, '#/Stock/M.1798336220.A.761');
      await waitForArticleTitle(cdp, 'Starship');
      await waitUntil(
        cdp,
        `Array.from(document.querySelectorAll('article img')).filter((i) => /^https:\\/\\/i\\.verb\\.tw\\//i.test(i.src)).length === 2`,
        8_000,
        'two i.verb.tw inline images',
      );
      // Scroll each image into view so lazy-loaded images trigger their network request
      await evalJs(
        cdp,
        `(() => {
          const imgs = Array.from(document.querySelectorAll('article img')).filter((i) => /^https:\\/\\/i\\.verb\\.tw\\//i.test(i.src));
          for (const img of imgs) img.scrollIntoView({ behavior: 'instant', block: 'center' });
          imgs[0]?.scrollIntoView({ behavior: 'instant', block: 'center' });
        })()`,
      );
      await waitUntil(
        cdp,
        `Array.from(document.querySelectorAll('article img')).filter((i) => /^https:\\/\\/i\\.verb\\.tw\\//i.test(i.src)).every((i) => i.complete && i.naturalWidth > 0)`,
        8_000,
        'i.verb.tw images loaded',
      );
      const domState = await evalJs(
        cdp,
        `Array.from(document.querySelectorAll('article img'))
          .filter((i) => /^https:\\/\\/i\\.verb\\.tw\\//i.test(i.src))
          .map((i) => ({
            src: i.src,
            referrerPolicy: i.getAttribute('referrerpolicy'),
            complete: i.complete,
            naturalWidth: i.naturalWidth,
          }))`,
      );
      const expectedUrls = [
        'https://i.verb.tw/WJbbWFLs.jpg',
        'https://i.verb.tw/HHhRj4oh.jpg',
      ];
      for (const u of expectedUrls) {
        const node = domState.find((d) => d.src === u);
        assert(
          node && node.referrerPolicy === 'strict-origin-when-cross-origin' && node.complete && node.naturalWidth > 0,
          `Unexpected i.verb.tw DOM img state for ${u}: ${JSON.stringify(domState)}`,
        );
        const req = externalImageRequests.slice(startIdx).find((r) => r.url === u);
        assert(
          req && req.status === 200 && req.referer === `${origin}/`,
          `Expected i.verb.tw request for ${u} with origin-only Referer ${origin}/, got ${JSON.stringify(req)}`,
        );
      }
      const blockedVerb = externalImageRequests.find((r) => /verb\.tw/i.test(r.url) && r.status === 403);
      assert(!blockedVerb, `Found i.verb.tw request rejected without Referer: ${JSON.stringify(blockedVerb)}`);
      await assertNoHorizontalOverflow(cdp, 'mobile-verb-image-host-dark');
      await saveShot(cdp, opts.outDir, 'mobile-verb-image-host-dark.png');
    });

    await runCheck('Mobile Dark: i.verb.tw blocked <img> (403 on Sec-Fetch-Dest: image) recovers via CORS blob fetch (#75)', async () => {
      const expectedUrls = [
        'https://i.verb.tw/WJbbWFLs.jpg',
        'https://i.verb.tw/HHhRj4oh.jpg',
      ];
      blockVerbImageElement = true;
      try {
        // Clear both browser HTTP cache and in-memory JS caches via a fresh document navigation
        // so the previous i.verb.tw check cannot satisfy these <img> loads from cache.
        await cdp.send('Network.clearBrowserCache');
        const startIdx = externalImageRequests.length;
        await cdp.send('Page.navigate', { url: 'about:blank' });
        await waitUntil(cdp, `window.location.href === 'about:blank'`, 5_000, 'about:blank reset');
        await cdp.send('Page.navigate', { url: `${origin}${BASE_PATH}#/Stock/M.1798336220.A.761` });
        await waitForArticleTitle(cdp, 'Starship', 15_000);
        await waitUntil(
          cdp,
          `document.querySelectorAll('article [aria-label="檢視圖片"]').length === 2`,
          8_000,
          'two AutoImage wrappers',
        );
        await evalJs(
          cdp,
          `(() => {
            const buttons = Array.from(document.querySelectorAll('article [aria-label="檢視圖片"]'));
            for (const btn of buttons) btn.scrollIntoView({ behavior: 'instant', block: 'center' });
            buttons[0]?.scrollIntoView({ behavior: 'instant', block: 'center' });
          })()`,
        );
        await waitUntil(
          cdp,
          `Array.from(document.querySelectorAll('article img')).filter((i) => i.src.startsWith('blob:') && i.complete && i.naturalWidth > 0).length === 2`,
          10_000,
          'two i.verb.tw images recovered as blob URLs',
        );
        const failedPillCount = await evalJs(
          cdp,
          `document.querySelectorAll('article a[href*="i.verb.tw"]').length`,
        );
        assert(failedPillCount === 0, `Expected 0 failed i.verb.tw link pills, got ${failedPillCount}`);

        const reqs = externalImageRequests.slice(startIdx);
        for (const u of expectedUrls) {
          const blockedImg = reqs.find((r) => r.url === u && r.status === 403 && r.resourceType === 'Image');
          // Chromium CDP reports programmatic fetch() as either 'Fetch' or 'XHR' depending on runtime shim;
          // both use Sec-Fetch-Dest: empty (never 'Image').
          const corsFetch = reqs.find(
            (r) =>
              r.url === u &&
              r.status === 200 &&
              (r.resourceType === 'Fetch' || r.resourceType === 'XHR') &&
              r.secFetchDest.toLowerCase() !== 'image',
          );
          assert(
            blockedImg && corsFetch,
            `Expected both 403 Image and 200 Fetch/XHR for ${u}, got ${JSON.stringify(reqs.filter((r) => r.url === u))}`,
          );
        }

        // Open ImageLightbox and confirm it renders blob: while preserving canonical https:// links
        await clickSelector(cdp, 'article [aria-label="檢視圖片"]');
        await waitUntil(
          cdp,
          `(() => {
            const img = document.querySelector('[data-testid="lightbox-stage"] img');
            return Boolean(img && img.src.startsWith('blob:') && img.complete && img.naturalWidth > 0);
          })()`,
          8_000,
          'lightbox blob image loaded',
        );
        const lbLinks = await evalJs(
          cdp,
          `(() => {
            const surface = document.querySelector('[data-testid="lightbox-stage"]')?.closest('[data-surface="dark"]');
            return {
              openOriginalHref: surface?.querySelector('a[aria-label="開啟原圖"]')?.getAttribute('href') || null,
              blobHrefCount: surface ? surface.querySelectorAll('a[href^="blob:"]').length : -1,
            };
          })()`,
        );
        assert(
          lbLinks.openOriginalHref === 'https://i.verb.tw/WJbbWFLs.jpg' && lbLinks.blobHrefCount === 0,
          `Expected canonical https:// href and zero blob: links in lightbox, got ${JSON.stringify(lbLinks)}`,
        );
        await pressEscape(cdp);
        const lbGone = await evalJs(cdp, `!document.querySelector('[data-testid="lightbox-stage"]')`);
        assert(lbGone, 'ImageLightbox should close on Escape after blob recovery');
        await assertNoHorizontalOverflow(cdp, 'mobile-verb-image-blob-recovery');
      } finally {
        blockVerbImageElement = false;
      }
    });

    await runCheck('Mobile Dark: Hyphenated board (Boy-Girl) long prose with 0 pushes', async () => {
      await navigateHash(cdp, '#/Boy-Girl/M.1798342619.A.A64');
      await waitForArticleTitle(cdp, '收入級距');
      await assertNoHorizontalOverflow(cdp, 'mobile-boygirl');
    });

    await runCheck('Mobile Dark: 500-push thread — Lightbox double-tap zoom, >>12 jump, Issue #54 scroll stability', async () => {
      await navigateHash(cdp, '#/Test/M.1798000500.A.001');
      await waitForArticleTitle(cdp, '500 樓長推文');
      await delay(300);

      // 1. Open ImageLightbox from local deterministic SVG image & verify double-tap zoom + Escape close
      await waitUntil(
        cdp,
        `(() => { const img = document.querySelector('article img'); return Boolean(img && img.complete && img.naturalWidth > 0); })()`,
        8_000,
        'fixture image loaded',
      );
      await clickSelector(cdp, 'article img');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="lightbox-stage"]'))`, 5_000, 'lightbox-stage');
      await delay(220);

      const lbCheck = await evalJs(
        cdp,
        `(() => {
          const stage = document.querySelector('[data-testid="lightbox-stage"]');
          const darkSurface = Boolean(stage?.closest('[data-surface="dark"]'));
          const img = stage?.querySelector('img');
          const r = img?.getBoundingClientRect();
          const sr = stage?.getBoundingClientRect();
          return { darkSurface, imgW: r?.width || 0, cx: sr ? sr.left + sr.width / 2 : 0, cy: sr ? sr.top + sr.height / 2 : 0 };
        })()`,
      );
      assert(lbCheck.darkSurface, 'ImageLightbox must live inside data-surface="dark"');
      assert(lbCheck.imgW > 50, `ImageLightbox image width too small: ${lbCheck.imgW}`);
      await saveShot(cdp, opts.outDir, 'mobile-lightbox-dark.png');

      // Double-click center of lightbox stage to trigger GPU FLIP zoom
      for (let clickCount = 1; clickCount <= 2; clickCount++) {
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: lbCheck.cx,
          y: lbCheck.cy,
          button: 'left',
          clickCount,
        });
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: lbCheck.cx,
          y: lbCheck.cy,
          button: 'left',
          clickCount,
        });
        await delay(40);
      }
      await delay(360);
      const zoomedW = await evalJs(
        cdp,
        `document.querySelector('[data-testid="lightbox-stage"] img')?.getBoundingClientRect().width || 0`,
      );
      assert(zoomedW > lbCheck.imgW * 1.25, `Expected double-click zoom to enlarge image (${lbCheck.imgW} -> ${zoomedW})`);

      await pressEscape(cdp);
      const lbGone = await evalJs(cdp, `!document.querySelector('[data-testid="lightbox-stage"]')`);
      assert(lbGone, 'ImageLightbox should close synchronously on Escape');
      await delay(220);
      const staleOverlay = await evalJs(
        cdp,
        `(() => {
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const hit = document.elementFromPoint(Math.round(vw / 2), Math.round(vh / 2));
          const hitStyle = hit ? getComputedStyle(hit) : null;
          const hitRect = hit ? hit.getBoundingClientRect() : null;
          const hitCoversScreen = Boolean(
            hit &&
              hit !== document.documentElement &&
              hit !== document.body &&
              hit.id !== 'root' &&
              hitStyle?.position === 'fixed' &&
              hitStyle.pointerEvents !== 'none' &&
              hitRect &&
              hitRect.width >= vw * 0.9 &&
              hitRect.height >= vh * 0.9 &&
              !hit.querySelector('article, main, [data-testid="push-list-container"]'),
          );
          const backdrops = Array.from(document.querySelectorAll('.fixed.inset-0')).filter((el) => {
            const st = getComputedStyle(el);
            return st.display !== 'none' && st.visibility !== 'hidden' && st.pointerEvents !== 'none' && Number(st.opacity) > 0;
          });
          return {
            hitCoversScreen,
            hitTag: hit?.tagName ?? null,
            hitClass: typeof hit?.className === 'string' ? hit.className.slice(0, 120) : null,
            backdropCount: backdrops.length,
          };
        })()`,
      );
      assert(
        !staleOverlay.hitCoversScreen && staleOverlay.backdropCount === 0,
        `Expected no stale full-screen overlay after ImageLightbox close, got ${JSON.stringify(staleOverlay)}`,
      );

      // 2. Merged consecutive pushes (3-5F) + >>12 floor preview & return pill
      const hasMergedRange = await evalJs(
        cdp,
        `(document.querySelector('[data-testid="push-list-container"]')?.textContent || '').includes('3-5F') || (document.querySelector('[data-testid="push-list-container"]')?.textContent || '').includes('3–5F')`,
      );
      assert(hasMergedRange, 'Expected merged same-author push range 3-5F');

      await clickSelector(cdp, '[data-testid="floor-ref-12"]');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="floor-ref-preview"]'))`, 5_000, 'floor-ref-preview');
      await clickSelector(cdp, '[data-testid="floor-preview-jump"]');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="floor-return-pill"]'))`, 5_000, 'floor-return-pill');
      await clickSelector(cdp, '[data-testid="floor-return-btn"]');
      await delay(180);

      // 3. Issue #54: Single-tap jump to bottom on 500-push thread lands at true bottom, then scroll up stays monotonic
      const jumpLatestBtn = await evalJs(cdp, `Boolean(document.querySelector('button[title="捲動至最新推文"]'))`);
      assert(jumpLatestBtn, 'Expected 捲動至最新推文 button on 500-push thread');
      await clickSelector(cdp, 'button[title="捲動至最新推文"]');
      try {
        await waitUntil(
          cdp,
          `(() => { const sc = document.querySelector('article')?.closest('.overflow-y-auto'); return Boolean(sc && sc.scrollHeight > sc.clientHeight + 2000 && sc.scrollHeight - (sc.scrollTop + sc.clientHeight) <= 48); })()`,
          3_000,
          '500-push single-tap jump to bottom',
        );
      } catch (err) {
        const diag = await evalJs(
          cdp,
          `(() => { const sc = document.querySelector('article')?.closest('.overflow-y-auto'); return { vis: document.visibilityState, top: sc?.scrollTop, sh: sc?.scrollHeight, ch: sc?.clientHeight, diff: sc ? sc.scrollHeight - (sc.scrollTop + sc.clientHeight) : null, has500: Boolean(document.querySelector('#minptt-floor-500')) }; })()`,
        );
        throw new Error(`${err.message} | diag=${JSON.stringify(diag)}`);
      }

      const cvCount = await evalJs(
        cdp,
        `(() => {
          const list = document.querySelector('[data-testid="push-list-container"]');
          if (!list) return -1;
          let count = 0;
          for (const el of list.querySelectorAll('*')) {
            if (getComputedStyle(el).contentVisibility === 'auto') count++;
          }
          return count;
        })()`,
      );
      assert(cvCount === 0, `Issue #54 violation: found ${cvCount} elements with content-visibility: auto inside push list`);

      let prevTop = await evalJs(
        cdp,
        `(() => {
          const sc = document.querySelector('article')?.closest('.overflow-y-auto');
          return sc ? { top: sc.scrollTop, sh: sc.scrollHeight, ch: sc.clientHeight } : null;
        })()`,
      );
      assert(prevTop && prevTop.sh > prevTop.ch + 2000, `Expected tall 500-push scroll container, got ${JSON.stringify(prevTop)}`);
      // Ensure we are near bottom before stepping up
      if (prevTop.top < prevTop.sh - prevTop.ch - 800) {
        await evalJs(
          cdp,
          `(() => { const sc = document.querySelector('article')?.closest('.overflow-y-auto'); if (sc) sc.scrollTop = sc.scrollHeight; })()`,
        );
        await delay(400);
        prevTop.top = await evalJs(cdp, `document.querySelector('article')?.closest('.overflow-y-auto')?.scrollTop || 0`);
      }

      let lastTop = prevTop.top;
      for (let step = 0; step < 5; step++) {
        await evalJs(
          cdp,
          `(() => { const sc = document.querySelector('article')?.closest('.overflow-y-auto'); if (sc) sc.scrollTop = Math.max(0, sc.scrollTop - 300); })()`,
        );
        await delay(140);
        const curTop = await evalJs(cdp, `document.querySelector('article')?.closest('.overflow-y-auto')?.scrollTop || 0`);
        assert(
          curTop <= lastTop - 100,
          `Scroll-up jitter detected at step ${step}: expected scrollTop <= ${lastTop - 100}, got ${curTop}`,
        );
        lastTop = curTop;
      }
      await saveShot(cdp, opts.outDir, 'mobile-long-thread-dark.png');
    });

    await runCheck('Mobile Dark: 2026 Nest multiline comment & rating bar (no BBS tail hint)', async () => {
      await navigateHash(cdp, '#/Test/M.1798000501.A.002');
      await waitForArticleTitle(cdp, 'Nest 多行留言');
      const state = await evalJs(
        cdp,
        `(() => {
          const ratingBar = document.querySelector('[data-testid="article-rating-bar"]');
          const score = document.querySelector('[data-testid="rating-score"]')?.textContent || '';
          const listText = document.querySelector('[data-testid="push-list-container"]')?.textContent || '';
          const tailHint = document.querySelector('[data-testid="bbs-tail-sync-hint"]');
          return {
            hasRatingBar: Boolean(ratingBar),
            score,
            hasLine1: listText.includes('第一行新式多行留言'),
            hasLine2: listText.includes('第二行補充說明'),
            hasTailHint: Boolean(tailHint),
          };
        })()`,
      );
      assert(state.hasRatingBar && state.score.includes('37'), `Expected rating score 37, got ${JSON.stringify(state)}`);
      assert(state.hasLine1 && state.hasLine2, `Expected multiline Nest comment text, got ${JSON.stringify(state)}`);
      assert(!state.hasTailHint, 'Nest mode must NOT show classic BBS tail sync hint');
      const align = await evalJs(
        cdp,
        `(() => {
          const header = document.querySelector('article > header');
          const body = document.querySelector('[data-testid="article-body"]');
          const card = document.querySelector('[data-testid="push-section-card"]');
          const pushHeading = card?.querySelector('h2');
          const pushRow = document.querySelector('#minptt-floor-1 > div');
          if (!header || !body || !card || !pushHeading || !pushRow) return null;
          const hr = header.getBoundingClientRect();
          const br = body.getBoundingClientRect();
          const cr = card.getBoundingClientRect();
          const pr = pushHeading.getBoundingClientRect();
          const rr = pushRow.getBoundingClientRect();
          return {
            innerWidth: window.innerWidth,
            headerLeft: Math.round(hr.left * 10) / 10,
            headerRight: Math.round(hr.right * 10) / 10,
            bodyLeft: Math.round(br.left * 10) / 10,
            bodyRight: Math.round(br.right * 10) / 10,
            cardLeft: Math.round(cr.left * 10) / 10,
            cardRight: Math.round(cr.right * 10) / 10,
            pushHeadingLeft: Math.round(pr.left * 10) / 10,
            pushRowLeft: Math.round(rr.left * 10) / 10,
            pushRowRight: Math.round(rr.right * 10) / 10,
          };
        })()`,
      );
      assert(
        align &&
          Math.abs(align.cardLeft) <= 1 &&
          Math.abs(align.cardRight - align.innerWidth) <= 1 &&
          Math.abs(align.headerLeft - align.pushHeadingLeft) <= 1 &&
          Math.abs(align.bodyLeft - align.pushRowLeft) <= 1 &&
          Math.abs(align.bodyRight - align.pushRowRight) <= 1,
        `Expected article header/body horizontal edges to align flush with full-bleed push card content (px-3 / -mx-3), got ${JSON.stringify(align)}`,
      );
      await saveShot(cdp, opts.outDir, 'mobile-nest-dark.png');
    });

    await runCheck('Mobile Dark: Real signature with push-formatted lines stays in body, not 1F..4F', async () => {
      await navigateHash(cdp, '#/Gossiping/M.1798530555.A.1AA');
      await waitForArticleTitle(cdp, '45.8萬戶籍謄本');
      const state = await evalJs(
        cdp,
        `(() => {
          const pushText = document.querySelector('[data-testid="push-list-container"]')?.textContent || '';
          const artText = document.querySelector('article')?.textContent || '';
          const reading = document.querySelector('[data-testid="reader-mode-reading"]')?.getAttribute('aria-pressed');
          const firstRow = document.querySelector('#minptt-floor-1')?.textContent || '';
          return {
            reading,
            firstHasReal: firstRow.includes('angel902037'),
            pushHasShukevin: pushText.includes('shukevin'),
            pushHasPusufu: pushText.includes('pusufu'),
            artHasSig: artText.includes('shukevin') || artText.includes('三明治'),
          };
        })()`,
      );
      assert(state.reading === 'true', `Signature post should stay Reading Mode: ${JSON.stringify(state)}`);
      assert(state.firstHasReal, `Expected 1F to be angel902037: ${JSON.stringify(state)}`);
      assert(!state.pushHasShukevin && !state.pushHasPusufu, `Signature fake pushes leaked into push list: ${JSON.stringify(state)}`);
      assert(state.artHasSig, `Expected signature content inside article body: ${JSON.stringify(state)}`);
      await assertNoHorizontalOverflow(cdp, 'mobile-signature-push-real');
      await saveShot(cdp, opts.outDir, 'mobile-signature-push-real.png');
    });

    await runCheck('Mobile Dark: Quoted pre-origin pushes, same-IP pair & OP inline reply', async () => {
      await navigateHash(cdp, '#/Test/M.1798000503.A.004');
      await waitForArticleTitle(cdp, '同 IP 群組');
      const state = await evalJs(
        cdp,
        `(() => {
          const pushText = document.querySelector('[data-testid="push-list-container"]')?.textContent || '';
          const floorEls = document.querySelectorAll('[id^="minptt-floor-"]');
          const firstRow = document.querySelector('#minptt-floor-1')?.textContent || '';
          return {
            floorCount: floorEls.length,
            firstHasAlpha: firstRow.includes('acctAlpha'),
            hasQuoted1: pushText.includes('quoteduser1'),
            hasQuoted2: pushText.includes('quoteduser2'),
            hasInline: pushText.includes('原 PO 在一樓底下直接插行回覆'),
          };
        })()`,
      );
      assert(state.floorCount === 3 && state.firstHasAlpha, `Expected 3 real pushes starting with acctAlpha: ${JSON.stringify(state)}`);
      assert(!state.hasQuoted1 && !state.hasQuoted2, `Quoted pre-origin pushes leaked: ${JSON.stringify(state)}`);
      assert(state.hasInline, `Expected OP inline reply rendered: ${JSON.stringify(state)}`);
      await assertNoHorizontalOverflow(cdp, 'mobile-same-ip-quote');
    });

    await runCheck('Mobile Dark: Real uncategorized Stock article & Gossiping reply with inline replies', async () => {
      await navigateHash(cdp, '#/Stock/M.1798335323.A.0C8');
      await waitForArticleTitle(cdp, '槓桿少年');
      const stockFirst = await evalJs(cdp, `document.querySelector('#minptt-floor-1')?.textContent || ''`);
      assert(stockFirst.includes('ck326'), `Expected Stock 1F ck326, got ${stockFirst.slice(0, 80)}`);
      await assertNoHorizontalOverflow(cdp, 'mobile-uncategorized-stock');

      await navigateHash(cdp, '#/Gossiping/M.1798343629.A.45A');
      await waitForArticleTitle(cdp, '陳奕迅');
      const replyFirst = await evalJs(cdp, `document.querySelector('#minptt-floor-1')?.textContent || ''`);
      assert(replyFirst.includes('ralfeistein'), `Expected Gossiping reply 1F ralfeistein, got ${replyFirst.slice(0, 80)}`);
      await assertNoHorizontalOverflow(cdp, 'mobile-gossiping-reply-real');
    });

    await runCheck('Mobile Dark: Nest deleted floor gap (1,2,4,5 -> 4 rows, score 13)', async () => {
      await navigateHash(cdp, '#/Test/M.1798000504.A.005');
      await waitForArticleTitle(cdp, '刪樓缺號');
      const state = await evalJs(
        cdp,
        `({
          score: document.querySelector('[data-testid="rating-score"]')?.textContent || '',
          hasF4: Boolean(document.querySelector('#minptt-floor-4')),
          hasF5: Boolean(document.querySelector('#minptt-floor-5')),
          hasF3: Boolean(document.querySelector('#minptt-floor-3')),
          tailHint: Boolean(document.querySelector('[data-testid="bbs-tail-sync-hint"]')),
        })`,
      );
      assert(state.score.includes('13') && state.hasF4 && state.hasF5 && !state.hasF3 && !state.tailHint, `Nest gap mismatch: ${JSON.stringify(state)}`);
      await assertNoHorizontalOverflow(cdp, 'mobile-nest-gap');
    });

    await runCheck('Mobile: Reader More sheet Escape dismiss + 4-tab nav + Light theme', async () => {
      await clickSelector(cdp, '[data-testid="reader-bottom-more"]');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="reader-more-bookmark"]'))`, 5_000, 'reader more sheet');
      await pressEscape(cdp);
      const sheetGone = await evalJs(cdp, `!document.querySelector('[data-testid="reader-more-bookmark"]')`);
      assert(sheetGone, 'Reader More bottom sheet should close on Escape');

      // In-article search (#95): More sheet entry, iOS 18.5px placeholder fit, <mark> highlight, push-ID miss, dark + light screenshots
      await navigateHash(cdp, '#/Test/M.1798000500.A.001');
      await waitForArticleTitle(cdp, '500 樓長推文');
      await waitUntil(cdp, `Boolean(document.querySelector('#minptt-floor-1'))`, 8_000, '500-push reader for search');
      const prevThemeForSearch = await evalJs(cdp, `document.documentElement.getAttribute('data-theme') || 'dark'`);
      try {
        await clickSelector(cdp, '[data-testid="reader-bottom-more"]');
        await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="reader-more-search-article"]'))`, 5_000, 'reader-more-search-article');
        await clickSelector(cdp, '[data-testid="reader-more-search-article"]');
        await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="reader-search-bar"]'))`, 5_000, 'reader-search-bar');
        const phAudit = await evalJs(
          cdp,
          `(() => {
            const input = document.querySelector('[data-testid="reader-search-input"]');
            if (!input) return { ok: false, reason: 'missing input' };
            const measure = () => {
              const cs = getComputedStyle(input);
              const ctx = document.createElement('canvas').getContext('2d');
              ctx.font = \`\${cs.fontWeight} \${cs.fontSize} \${cs.fontFamily}\`;
              const pw = ctx.measureText(input.placeholder).width;
              const inner = input.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
              return { pw: Math.round(pw), inner: Math.round(inner), fits: pw <= inner - 2 };
            };
            const base = measure();
            const prevFs = document.documentElement.style.fontSize;
            let ios;
            try {
              document.documentElement.style.fontSize = '18.5px';
              void input.offsetWidth;
              ios = measure();
            } finally {
              document.documentElement.style.fontSize = prevFs;
            }
            return { ok: base.fits && ios.fits, base, ios, placeholder: input.placeholder };
          })()`,
        );
        assert(phAudit.ok, `Reader search placeholder truncated: ${JSON.stringify(phAudit)}`);

        const searchKw = '測試推文';
        await evalJs(
          cdp,
          `(() => {
            const input = document.querySelector('[data-testid="reader-search-input"]');
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(input, ${JSON.stringify(searchKw)});
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          })()`,
        );
        await waitUntil(
          cdp,
          `/^1 \\/ \\d+/.test(document.querySelector('[data-testid="reader-search-count"]')?.textContent || '')`,
          4_000,
          `reader search count for ${searchKw}`,
        );
        const activeMarks = await evalJs(cdp, `document.querySelectorAll('mark[data-reader-search-mark="active"]').length`);
        assert(activeMarks === 1, `Expected 1 active search mark, got ${activeMarks}`);
        await delay(400);
        await assertNoHorizontalOverflow(cdp, 'mobile-reader-search-dark');
        await saveShot(cdp, opts.outDir, 'mobile-reader-search-dark.png');

        await evalJs(cdp, `document.documentElement.setAttribute('data-theme', 'light')`);
        await delay(120);
        await assertNoHorizontalOverflow(cdp, 'mobile-reader-search-light');
        await saveShot(cdp, opts.outDir, 'mobile-reader-search-light.png');
        await evalJs(cdp, `document.documentElement.setAttribute('data-theme', ${JSON.stringify(prevThemeForSearch)})`);

        await clickSelector(cdp, '[data-testid="reader-search-mode-user"]');
        await evalJs(
          cdp,
          `(() => {
            const input = document.querySelector('[data-testid="reader-search-input"]');
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(input, 'zzz_no_such_ptt_user');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          })()`,
        );
        await waitUntil(
          cdp,
          `(document.querySelector('[data-testid="reader-search-count"]')?.textContent || '') === '0 / 0'`,
          4_000,
          'reader user search 0 / 0',
        );
        await pressEscape(cdp);
        await waitUntil(cdp, `!document.querySelector('[data-testid="reader-search-bar"]')`, 3_000, 'reader search bar closed');
      } finally {
        await evalJs(
          cdp,
          `(() => {
            document.querySelector('[data-testid="reader-search-close"]')?.click();
            document.querySelector('button[aria-label="關閉更多功能選單"]')?.click();
            document.documentElement.setAttribute('data-theme', ${JSON.stringify(prevThemeForSearch)});
            localStorage.removeItem('minptt_search_history_v1');
          })()`,
        );
      }

      // Go back to root / navigate tabs
      await navigateHash(cdp, '#/_hot');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="mobile-bottom-nav"]'))`, 8_000, 'mobile bottom nav');

      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '看板');
      await delay(200);
      await assertNoHorizontalOverflow(cdp, 'mobile-boards-dark');
      await saveShot(cdp, opts.outDir, 'mobile-boards-fav-dark.png');

      // BoardsPanel scroll persistence, filter isolation & tab-switch zero-flash
      await clickButtonByText(cdp, '[data-testid="boards-pane"]', '熱門');
      await delay(180);
      await assertNoHorizontalOverflow(cdp, 'mobile-boards-hot-dark');
      const hotRowMetrics = await evalJs(
        cdp,
        `(() => {
          const row = document.querySelector('[data-hot-board]');
          if (!row) return null;
          const p = row.querySelector('p');
          const rowRect = row.getBoundingClientRect();
          const pRect = p ? p.getBoundingClientRect() : null;
          const firstSpan = row.querySelector('span')?.textContent?.trim() ?? '';
          return {
            rowWidth: rowRect.width,
            subtitleWidth: pRect?.width ?? 0,
            firstSpan,
          };
        })()`,
      );
      if (hotRowMetrics && hotRowMetrics.rowWidth > 0) {
        assert(
          !/^\d+$/.test(hotRowMetrics.firstSpan),
          `Hot board row should not render a leading numeric rank, got "${hotRowMetrics.firstSpan}"`,
        );
        assert(
          hotRowMetrics.subtitleWidth / hotRowMetrics.rowWidth >= 0.85,
          `Hot board subtitle should span full row width, got ${hotRowMetrics.subtitleWidth.toFixed(1)}/${hotRowMetrics.rowWidth.toFixed(1)}`,
        );
      }
      await saveShot(cdp, opts.outDir, 'mobile-boards-hot-dark.png');
      const scrollOk = await evalJs(
        cdp,
        `(() => {
          const sc = document.querySelector('[data-testid="boards-list-scroll"]');
          if (!sc || sc.scrollHeight <= sc.clientHeight + 300) return { skipped: true, sh: sc?.scrollHeight, ch: sc?.clientHeight };
          sc.scrollTop = 360;
          sc.dispatchEvent(new Event('scroll'));
          return { skipped: false, top: sc.scrollTop };
        })()`,
      );
      if (!scrollOk.skipped) {
        await delay(100);
        // Switch away to 最愛 -> must reset scrollTop to 0 synchronously
        await clickButtonByText(cdp, '[data-testid="boards-pane"]', '最愛');
        await delay(120);
        const afterTabTop = await evalJs(
          cdp,
          `document.querySelector('[data-testid="boards-list-scroll"]')?.scrollTop ?? -1`,
        );
        assert(afterTabTop === 0, `Expected BoardsPanel tab switch to reset scrollTop to 0, got ${afterTabTop}`);
      } else {
        await clickButtonByText(cdp, '[data-testid="boards-pane"]', '最愛');
        await delay(120);
      }

      // #74: Full-site Board Category Directory standalone tab drill-down & breadcrumb back on Mobile
      await clickSelector(cdp, '[data-testid="boards-tab-cls"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="board-class-browser"] [data-cls-id]'))`,
        5_000,
        'board category directory root entries',
      );
      await assertNoHorizontalOverflow(cdp, 'mobile-boards-cls-root');
      const segFit = await evalJs(
        cdp,
        `(() => {
          const btn = document.querySelector('[data-testid="boards-tab-cls"]');
          const track = btn?.parentElement;
          if (!track) return null;
          const tr = track.getBoundingClientRect();
          const buttons = Array.from(track.querySelectorAll('button')).map((b) => {
            const r = b.getBoundingClientRect();
            return { text: (b.textContent || '').trim(), w: Math.round(r.width), sw: b.scrollWidth, cw: b.clientWidth, right: r.right };
          });
          return { count: buttons.length, trackSw: track.scrollWidth, trackCw: track.clientWidth, trackRight: tr.right, buttons };
        })()`,
      );
      assert(
        segFit && segFit.count === 5 && segFit.trackSw <= segFit.trackCw + 1 && segFit.buttons.every((b) => b.sw <= b.cw + 1),
        `Expected 5 BoardsPanel segmented tabs to fit cleanly without clipping, got ${JSON.stringify(segFit)}`,
      );
      await saveShot(cdp, opts.outDir, 'mobile-boards-cls-dark.png');
      // Drill into first category -> verify board rows & breadcrumb back button
      await clickSelector(cdp, '[data-testid="board-class-browser"] [data-cls-id]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="board-class-back"]') && document.querySelector('[data-testid="board-class-browser"] [data-cls-board]'))`,
        5_000,
        'board category directory child boards',
      );
      await assertNoHorizontalOverflow(cdp, 'mobile-boards-cls-child');
      await saveShot(cdp, opts.outDir, 'mobile-boards-cls-child-dark.png');
      await clickSelector(cdp, '[data-testid="board-class-back"]');
      await waitUntil(
        cdp,
        `!document.querySelector('[data-testid="board-class-back"]') && Boolean(document.querySelector('[data-testid="board-class-browser"] [data-cls-id]'))`,
        5_000,
        'board category directory back to root',
      );
      // Switch back to 最愛 for subsequent checks
      await clickButtonByText(cdp, '[data-testid="boards-pane"]', '最愛');
      await delay(120);

      // D1: BoardsPanel favorite shortcut sheet uses shared BottomSheet (sets data-sheet-open="true" & dismisses on Escape)
      const openedBoardSheet = await evalJs(
        cdp,
        `(() => {
          const row = document.querySelector('[data-favorite-board]');
          if (!row) return false;
          row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
          return true;
        })()`,
      );
      if (openedBoardSheet) {
        await waitUntil(
          cdp,
          `Boolean(document.querySelector('[data-testid="board-action-sheet"]'))`,
          5_000,
          'BoardsPanel shortcut BottomSheet',
        );
        const sheetOpenFlag = await evalJs(cdp, `document.documentElement.dataset.sheetOpen || ''`);
        assert(sheetOpenFlag === 'true', `Expected data-sheet-open="true" on BoardsPanel sheet, got "${sheetOpenFlag}"`);
        await pressEscape(cdp);
        await waitUntil(
          cdp,
          `!document.querySelector('[data-testid="board-action-sheet"]')`,
          5_000,
          'BoardsPanel shortcut BottomSheet dismiss',
        );
        const sheetCleared = await evalJs(cdp, `document.documentElement.dataset.sheetOpen || ''`);
        assert(sheetCleared === '', `Expected data-sheet-open cleared after Escape, got "${sheetCleared}"`);
      }

      // Saved articles (紀錄): clean rows without inline delete buttons, action sheet, multi-select, and return-to-origin
      await clickSelector(cdp, '[data-testid="boards-tab-history"]');
      await delay(200);
      const historyCheck = await evalJs(
        cdp,
        `(() => {
          const rows = Array.from(document.querySelectorAll('[data-history-item]'));
          const hotRowButtons = rows.map((r) => r.querySelectorAll('button').length);
          const firstRow = rows[0];
          const p = firstRow?.querySelector('button > p');
          const rr = firstRow?.getBoundingClientRect();
          const pr = p?.getBoundingClientRect();
          return {
            count: rows.length,
            allSingleButton: hotRowButtons.every((n) => n === 1),
            widthRatio: rr && pr && rr.width > 0 ? pr.width / rr.width : 0,
            hasEnterSelect: Boolean(document.querySelector('[data-testid="saved-article-enter-select"]')),
          };
        })()`,
      );
      assert(
        historyCheck && historyCheck.count >= 2 && historyCheck.allSingleButton && historyCheck.hasEnterSelect,
        `Expected clean history rows with 選取 button and zero inline delete buttons, got ${JSON.stringify(historyCheck)}`,
      );
      await assertNoHorizontalOverflow(cdp, 'mobile-boards-history-dark');
      await saveShot(cdp, opts.outDir, 'mobile-boards-history-dark.png');

      await evalJs(
        cdp,
        `document.querySelector('[data-history-item]')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`,
      );
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="saved-article-action-sheet"]'))`,
        4_000,
        'saved article action sheet',
      );
      await delay(220);
      await saveShot(cdp, opts.outDir, 'mobile-boards-history-sheet-dark.png');
      const scrollHeightBeforeSelect = await evalJs(
        cdp,
        `Math.round(document.querySelector('[data-testid="boards-list-scroll"]')?.getBoundingClientRect().height ?? 0)`,
      );
      await clickSelector(cdp, '[data-testid="saved-article-action-multi-select"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="saved-article-multiselect-bar"]'))`,
        4_000,
        'saved article multi-select bar',
      );
      await delay(240);
      const selectLayoutCheck = await evalJs(
        cdp,
        `(() => {
          const sc = document.querySelector('[data-testid="boards-list-scroll"]');
          const bar = document.querySelector('[data-testid="saved-article-multiselect-bar"]');
          return {
            heightAfter: Math.round(sc?.getBoundingClientRect().height ?? -1),
            barPosition: bar ? getComputedStyle(bar).position : '',
          };
        })()`,
      );
      assert(
        selectLayoutCheck &&
          selectLayoutCheck.barPosition === 'absolute' &&
          Math.abs(selectLayoutCheck.heightAfter - scrollHeightBeforeSelect) <= 1,
        `Multi-select bar must overlay without squeezing scroll container (before=${scrollHeightBeforeSelect}, after=${JSON.stringify(selectLayoutCheck)})`,
      );
      await evalJs(
        cdp,
        `document.querySelectorAll('[data-history-item]')[1]?.click()`,
      );
      await delay(180);
      await assertNoHorizontalOverflow(cdp, 'mobile-boards-multiselect-dark');
      await saveShot(cdp, opts.outDir, 'mobile-boards-multiselect-dark.png');
      await clickSelector(cdp, '[data-testid="saved-article-batch-delete"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="saved-article-batch-delete-confirm"]'))`,
        3_000,
        'saved article batch delete confirm',
      );
      await delay(160);
      await saveShot(cdp, opts.outDir, 'mobile-boards-multiselect-confirm-dark.png');
      await pressEscape(cdp);
      await waitUntil(
        cdp,
        `!document.querySelector('[data-testid="saved-article-batch-delete-confirm"]') && Boolean(document.querySelector('[data-testid="saved-article-multiselect-bar"]'))`,
        3_000,
        'escape cancels batch confirm first',
      );
      await pressEscape(cdp);
      await waitUntil(
        cdp,
        `!document.querySelector('[data-testid="saved-article-multiselect-bar"]')`,
        3_000,
        'second escape exits multi-select',
      );

      // Opening an article from 紀錄 and clicking ← returns directly to BoardsPanel (not ArticleList)
      await evalJs(
        cdp,
        `document.querySelector('[data-history-item] button')?.click()`,
      );
      await waitUntil(
        cdp,
        `(() => { const r = document.querySelector('[data-testid="article-reader-pane"]'); return Boolean(r && !r.classList.contains('hidden')); })()`,
        6_000,
        'reader opened from history',
      );
      await delay(260);
      await clickSelector(cdp, '[aria-label="返回列表"]');
      await waitUntil(
        cdp,
        `(() => {
          const b = document.querySelector('[data-testid="boards-pane"]');
          const l = document.querySelector('[data-testid="article-list-pane"]');
          return Boolean(b && !b.classList.contains('hidden') && (!l || l.classList.contains('hidden')));
        })()`,
        5_000,
        'back from history returns to BoardsPanel',
      );
      await delay(150);

      const hasInitialMailNavDot = await evalJs(
        cdp,
        `Boolean(document.querySelector('[data-testid="mobile-bottom-nav"] [data-testid="mail-nav-dot"]'))`,
      );
      assert(hasInitialMailNavDot, 'Expected mail-nav-dot visible in Demo mode before opening 信箱');
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '信箱');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="mail-panel-root"]'))`,
        8_000,
        'MailPanel lazy load',
      );
      await waitUntil(
        cdp,
        `document.querySelectorAll('[data-testid^="mail-row-"]').length === 5`,
        4_000,
        'demo sample mail rows',
      );
      await delay(150);
      await assertNoHorizontalOverflow(cdp, 'mobile-mail-dark');
      const mailAlign = await evalJs(
        cdp,
        `(() => {
          const track = document.querySelector('[data-testid="mail-subtab-inbox"]')?.parentElement;
          const readRow = document.querySelector('[data-testid="mail-row-3"]');
          const readTitle = readRow?.querySelector('span.truncate');
          const unreadDot = document.querySelector('[data-testid="mail-unread-dot-5"]');
          const readDot = document.querySelector('[data-testid="mail-unread-dot-3"]');
          const banner = document.querySelector('[data-testid="mail-demo-banner"]');
          const inboxBadge = document.querySelector('[data-testid="mail-subtab-inbox-badge"]');
          const trackedBadge = document.querySelector('[data-testid="mail-subtab-tracked-badge"]');
          const navDot = document.querySelector('[data-testid="mobile-bottom-nav"] [data-testid="mail-nav-dot"]');
          if (!track || !readRow || !readTitle) return null;
          const inboxRect = inboxBadge?.getBoundingClientRect();
          const trackedRect = trackedBadge?.getBoundingClientRect();
          return {
            trackLeft: Math.round(track.getBoundingClientRect().left * 10) / 10,
            readTitleLeft: Math.round(readTitle.getBoundingClientRect().left * 10) / 10,
            hasUnreadDot: Boolean(unreadDot),
            hasReadDot: Boolean(readDot),
            hasBanner: Boolean(banner),
            hasNavDot: Boolean(navDot),
            navDotColor: navDot ? getComputedStyle(navDot).backgroundColor : '',
            inboxDot: inboxRect
              ? { w: Math.round(inboxRect.width), h: Math.round(inboxRect.height), text: inboxBadge.textContent || '', color: getComputedStyle(inboxBadge).backgroundColor }
              : null,
            trackedDot: trackedRect
              ? { w: Math.round(trackedRect.width), h: Math.round(trackedRect.height), text: trackedBadge.textContent || '', color: getComputedStyle(trackedBadge).backgroundColor }
              : null,
          };
        })()`,
      );
      assert(
        mailAlign &&
          mailAlign.hasBanner &&
          mailAlign.hasUnreadDot &&
          !mailAlign.hasReadDot &&
          mailAlign.hasNavDot &&
          mailAlign.inboxDot &&
          mailAlign.trackedDot &&
          mailAlign.inboxDot.text === '' &&
          mailAlign.trackedDot.text === '' &&
          mailAlign.inboxDot.w <= 8 &&
          mailAlign.trackedDot.w <= 8 &&
          Math.abs(mailAlign.inboxDot.w - mailAlign.trackedDot.w) <= 1 &&
          mailAlign.inboxDot.color === mailAlign.trackedDot.color &&
          mailAlign.navDotColor === mailAlign.inboxDot.color &&
          Math.abs(mailAlign.readTitleLeft - mailAlign.trackLeft) <= 1,
        `Expected read mail row aligned flush and nav/subtab dots unified, got ${JSON.stringify(mailAlign)}`,
      );
      await saveShot(cdp, opts.outDir, 'mobile-mail-dark.png');

      // Open unread ANSI demo mail -> verify colors & quote -> back marks it read
      await clickSelector(cdp, '[data-testid="mail-row-5"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="mail-body"]'))`,
        4_000,
        'demo mail reader body',
      );
      await delay(240);
      const mailBodyCheck = await evalJs(
        cdp,
        `(() => {
          const body = document.querySelector('[data-testid="mail-body"]');
          if (!body) return null;
          return {
            hasAnsi: Boolean(body.querySelector('.ptt-ansi-f2.ptt-ansi-hl, .ptt-ansi-f3.ptt-ansi-hl, .ptt-ansi-f6.ptt-ansi-hl')),
            hasQuote: Boolean(body.querySelector('.border-l-2')),
          };
        })()`,
      );
      assert(
        mailBodyCheck && mailBodyCheck.hasAnsi && mailBodyCheck.hasQuote,
        `Expected demo welcome mail to render ANSI colors and quote, got ${JSON.stringify(mailBodyCheck)}`,
      );
      await saveShot(cdp, opts.outDir, 'mobile-mail-reader-dark.png');
      await clickSelector(cdp, 'button[aria-label="返回收件匣"]');
      await waitUntil(
        cdp,
        `!document.querySelector('[data-testid="mail-body"]') && !document.querySelector('[data-testid="mail-unread-dot-5"]')`,
        4_000,
        'return to inbox marks demo mail read',
      );
      await delay(180);

      // Mail multi-select: docked overlay causes zero scroll-height squeeze, warns on marked `m`, deletes & resets locally
      const mailScrollBefore = await evalJs(
        cdp,
        `Math.round(document.querySelector('[data-testid="mail-panel-scroll"]')?.getBoundingClientRect().height ?? 0)`,
      );
      await clickSelector(cdp, '[data-testid="mail-select-mode-btn"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="mail-multiselect-bar"]'))`,
        3_000,
        'mail multi-select bar',
      );
      await delay(220);
      const mailSelectLayout = await evalJs(
        cdp,
        `(() => {
          const sc = document.querySelector('[data-testid="mail-panel-scroll"]');
          const bar = document.querySelector('[data-testid="mail-multiselect-bar"]');
          return {
            heightAfter: Math.round(sc?.getBoundingClientRect().height ?? -1),
            barPosition: bar ? getComputedStyle(bar).position : '',
            tabsStillVisible: Boolean(document.querySelector('[data-testid="mail-subtab-tracked"]')),
          };
        })()`,
      );
      assert(
        mailSelectLayout &&
          mailSelectLayout.barPosition === 'absolute' &&
          mailSelectLayout.tabsStillVisible &&
          Math.abs(mailSelectLayout.heightAfter - mailScrollBefore) <= 1,
        `Mail multi-select must overlay without squeezing scroll container (before=${mailScrollBefore}, after=${JSON.stringify(mailSelectLayout)})`,
      );
      await clickSelector(cdp, '[data-testid="mail-row-2"]');
      await clickSelector(cdp, '[data-testid="mail-row-1"]');
      await delay(120);
      await saveShot(cdp, opts.outDir, 'mobile-mail-multiselect-dark.png');
      await clickSelector(cdp, '[data-testid="mail-batch-delete-btn"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="mail-batch-delete-confirm-bar"]')?.textContent?.includes('含 1 封已標記 m'))`,
        3_000,
        'mail marked warning confirm bar',
      );
      await delay(140);
      await saveShot(cdp, opts.outDir, 'mobile-mail-multiselect-confirm-dark.png');
      await clickSelector(cdp, '[data-testid="mail-batch-delete-confirm"]');
      await waitUntil(
        cdp,
        `document.querySelectorAll('[data-testid^="mail-row-"]').length === 3 && Boolean(document.querySelector('[data-testid="mail-demo-reset-btn"]'))`,
        4_000,
        'demo batch delete updates count and shows reset',
      );
      await clickSelector(cdp, '[data-testid="mail-demo-reset-btn"]');
      await waitUntil(
        cdp,
        `document.querySelectorAll('[data-testid^="mail-row-"]').length === 5`,
        3_000,
        'demo reset restores 5 sample mails',
      );

      // Tracked threads demo tab: 4 sample rows, aligned flush with track, opens real article & returns to 追蹤
      await clickSelector(cdp, '[data-testid="mail-subtab-tracked"]');
      await waitUntil(
        cdp,
        `document.querySelectorAll('[data-testid^="tracked-row-"]').length === 4`,
        4_000,
        'demo tracked thread rows',
      );
      await delay(200);
      await assertNoHorizontalOverflow(cdp, 'mobile-mail-tracked-dark');
      const hasSolidRosePill = await evalJs(
        cdp,
        `Array.from(document.querySelectorAll('[data-testid^="tracked-unread-pill-"]')).some((el) => el.className.split(/\\s+/).includes('bg-rose-500'))`,
      );
      assert(!hasSolidRosePill, 'Tracked unread pills should use soft tinted colors instead of glaring solid bg-rose-500');
      await saveShot(cdp, opts.outDir, 'mobile-mail-tracked-dark.png');
      await evalJs(cdp, `document.querySelector('[data-testid^="tracked-row-"]')?.click()`);
      await waitUntil(
        cdp,
        `(() => { const r = document.querySelector('[data-testid="article-reader-pane"]'); return Boolean(r && !r.classList.contains('hidden')); })()`,
        6_000,
        'reader opened from demo tracked thread',
      );
      await delay(240);
      await clickSelector(cdp, '[aria-label="返回列表"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="mail-panel-root"]')) && Boolean(document.querySelector('[data-testid="article-reader-pane"]')?.classList.contains('hidden'))`,
        5_000,
        'back from tracked thread returns to MailPanel',
      );

      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '設定');
      await waitUntil(
        cdp,
        `Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').includes('清爽淺色'))`,
        8_000,
        'SettingsPanel lazy load',
      );
      await delay(150);
      // Verify reader width and large-screen layout rows are hidden on < md
      const readerWidthHidden = await evalJs(
        cdp,
        `(() => { const el = document.querySelector('[data-testid="settings-reader-width-row"]'); return !el || getComputedStyle(el).display === 'none' || el.getBoundingClientRect().height === 0; })()`,
      );
      assert(readerWidthHidden, 'Reader width setting row should be hidden on mobile (< md)');
      const layoutModeHidden = await evalJs(
        cdp,
        `(() => { const el = document.querySelector('[data-testid="settings-layout-mode-row"]'); return !el || getComputedStyle(el).display === 'none' || el.getBoundingClientRect().height === 0; })()`,
      );
      assert(layoutModeHidden, 'Large-screen layout setting row should be hidden on mobile (< md)');

      // Toggle Light theme
      await clickButtonByText(cdp, null, '清爽淺色');
      await delay(200);
      const theme = await evalJs(cdp, `document.documentElement.dataset.theme`);
      assert(theme === 'light', `Expected light theme after toggle, got ${theme}`);
      const themeKey = await evalJs(cdp, `window.localStorage.getItem('minptt_theme_v1')`);
      assert(themeKey === 'light', `Expected minptt_theme_v1="light", got ${themeKey}`);
      await assertNoHorizontalOverflow(cdp, 'mobile-settings-light');
      await saveShot(cdp, opts.outDir, 'mobile-settings-light.png');

      // Issue #73: Bug report bottom sheet opens with Demo diagnostics & closes on Escape
      await evalJs(
        cdp,
        `(() => {
          const btn = document.querySelector('[data-testid="settings-bug-report-btn"]');
          if (!btn) throw new Error('Missing settings-bug-report-btn');
          btn.scrollIntoView({ block: 'center' });
          btn.click();
        })()`,
      );
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="bug-report-sheet"]') && document.documentElement.dataset.sheetOpen === 'true')`,
        4_000,
        'Bug report bottom sheet open',
      );
      const bugReportPreview = await evalJs(
        cdp,
        `document.querySelector('[data-testid="bug-report-diagnostics-preview"]')?.textContent || ''`,
      );
      assert(
        bugReportPreview.includes('線上試用 Demo'),
        `Expected bug report preview to include Demo platform, got: ${bugReportPreview}`,
      );
      await saveShot(cdp, opts.outDir, 'mobile-bug-report-light.png');
      await pressEscape(cdp);
      await waitUntil(
        cdp,
        `!document.querySelector('[data-testid="bug-report-sheet"]') && (document.documentElement.dataset.sheetOpen || '') === ''`,
        4_000,
        'Bug report bottom sheet Escape close',
      );

      // Light-theme saved articles multi-select contrast check
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '看板');
      await delay(180);
      await clickSelector(cdp, '[data-testid="boards-tab-history"]');
      await delay(180);
      await clickSelector(cdp, '[data-testid="saved-article-enter-select"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="saved-article-multiselect-bar"]'))`,
        4_000,
        'light theme multi-select bar',
      );
      await delay(240);
      await evalJs(cdp, `document.querySelector('[data-history-item]')?.click()`);
      await delay(160);
      await assertNoHorizontalOverflow(cdp, 'mobile-boards-multiselect-light');
      await saveShot(cdp, opts.outDir, 'mobile-boards-multiselect-light.png');
      await pressEscape(cdp);
      await delay(120);

      // Light-theme Mail & Tracked dots and soft-tinted unread pills check
      // (With 2 unread demo mails restored earlier, tapping 信箱 smart-lands on 站內信 first)
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '信箱');
      await waitUntil(
        cdp,
        `document.querySelector('[data-testid="mail-subtab-inbox"]')?.getAttribute('aria-selected') === 'true'`,
        4_000,
        'mail tab smart-lands on inbox when unread demo mail exists',
      );
      await delay(180);
      await assertNoHorizontalOverflow(cdp, 'mobile-mail-light');
      const lightDotColors = await evalJs(
        cdp,
        `(() => {
          const i = document.querySelector('[data-testid="mail-subtab-inbox-badge"]');
          const t = document.querySelector('[data-testid="mail-subtab-tracked-badge"]');
          const n = document.querySelector('[data-testid="mobile-bottom-nav"] [data-testid="mail-nav-dot"]');
          return i && t && n
            ? {
                inbox: getComputedStyle(i).backgroundColor,
                tracked: getComputedStyle(t).backgroundColor,
                nav: getComputedStyle(n).backgroundColor,
              }
            : null;
        })()`,
      );
      assert(
        lightDotColors &&
          lightDotColors.inbox === lightDotColors.tracked &&
          lightDotColors.nav === lightDotColors.inbox,
        `Expected 站內信, 追蹤, and bottom nav dots to share identical color even without reply-to-me, got ${JSON.stringify(lightDotColors)}`,
      );
      await saveShot(cdp, opts.outDir, 'mobile-mail-light.png');
      await clickSelector(cdp, '[data-testid="mail-subtab-tracked"]');
      await delay(200);
      await assertNoHorizontalOverflow(cdp, 'mobile-mail-tracked-light');
      await saveShot(cdp, opts.outDir, 'mobile-mail-tracked-light.png');

      // ToastHost centering regression: must not shrink-to-fit at 50vw under iOS 18.5px root font size
      await clickSelector(cdp, '[data-testid="tracked-mark-all-read-btn"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="global-toast"]'))`,
        3_000,
        'global toast after mark-all-read',
      );
      const toastMetrics = await evalJs(
        cdp,
        `(() => {
          const prevPlatform = document.documentElement.dataset.platform;
          document.documentElement.dataset.platform = 'ios';
          const toast = document.querySelector('[data-testid="global-toast"]');
          const span = toast?.querySelector('span');
          if (!toast || !span) return null;
          span.textContent = '剛剛已檢查過，請稍後再試';
          void toast.offsetWidth;
          const tr = toast.getBoundingClientRect();
          const sr = span.getBoundingClientRect();
          const vw = window.innerWidth;
          const centerDelta = Math.abs((tr.left + tr.right) / 2 - vw / 2);
          return {
            prevPlatform: prevPlatform ?? null,
            width: tr.width,
            height: tr.height,
            spanHeight: sr.height,
            left: tr.left,
            right: tr.right,
            vw,
            centerDelta,
          };
        })()`,
      );
      await saveShot(cdp, opts.outDir, 'mobile-toast-single-line-ios.png');
      await evalJs(
        cdp,
        `(() => {
          const prev = ${JSON.stringify(toastMetrics?.prevPlatform ?? null)};
          if (prev === null) delete document.documentElement.dataset.platform;
          else document.documentElement.dataset.platform = prev;
        })()`,
      );
      assert(toastMetrics, 'Expected global-toast DOM node when marking tracked threads read');
      assert(
        toastMetrics.width > toastMetrics.vw * 0.5 &&
          toastMetrics.left >= 15 &&
          toastMetrics.right <= toastMetrics.vw - 15 &&
          toastMetrics.centerDelta <= 1.5 &&
          toastMetrics.height <= 46 &&
          toastMetrics.spanHeight <= 24,
        `Expected ToastHost 12-char CJK message to stay centered on a single line (>50vw) at iOS 18.5px root, got ${JSON.stringify(toastMetrics)}`,
      );

      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '熱門');
      await delay(250);
      await assertNoHorizontalOverflow(cdp, 'mobile-hot-light');
      await saveShot(cdp, opts.outDir, 'mobile-hot-light.png');
    });

    await runCheck('Mobile: Collapsed image shows source URL, single link preview toggle & same-title thread tint (Dark & Light)', async () => {
      // 1. In Settings (currently Light), verify single link preview toggle and toggle autoLoadImages OFF
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '設定');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="settings-show-link-previews"]'))`,
        4_000,
        'showLinkPreviews toggle visible',
      );
      const toggleState = await evalJs(
        cdp,
        `(() => ({
          count: document.querySelectorAll('[data-testid*="link-preview"]').length,
          previewChecked: document.querySelector('[data-testid="settings-show-link-previews"]')?.getAttribute('aria-checked'),
          imgChecked: document.querySelector('[data-testid="settings-auto-load-images"]')?.getAttribute('aria-checked'),
        }))()`,
      );
      assert(toggleState.count === 1, `Expected 1 link-preview toggle, got ${toggleState.count}`);
      assert(toggleState.previewChecked === 'true', `Expected showLinkPreviews default true, got ${toggleState.previewChecked}`);
      assert(toggleState.imgChecked === 'true', `Expected autoLoadImages default true, got ${toggleState.imgChecked}`);

      let autoLoadDisabled = false;
      await clickSelector(cdp, '[data-testid="settings-auto-load-images"]');
      autoLoadDisabled = true;
      await delay(120);
      try {
      // Switch to Dark for collapsed-image and dark same-thread shots
      await evalJs(
        cdp,
        `Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').includes('深邃暗黑'))?.click()`,
      );
      await delay(180);

      // 2. Open photo article with autoLoadImages OFF -> collapsed buttons show real source URL with zero overflow
      await navigateHash(cdp, '#/C_Chat/M.1798340569.A.F34');
      await waitUntil(
        cdp,
        `document.querySelectorAll('[data-testid="auto-image-source-url"]').length > 0`,
        8_000,
        'collapsed image button renders source URL',
      );
      const firstSource = await evalJs(
        cdp,
        `document.querySelector('[data-testid="auto-image-source-url"]')?.textContent?.trim() || ''`,
      );
      assert(firstSource.includes('.') && !firstSource.startsWith('https://'), `Unexpected collapsed image source: ${firstSource}`);
      const firstBtnHeight = await evalJs(
        cdp,
        `Math.round(document.querySelector('[data-testid="auto-image-expand-btn"]')?.getBoundingClientRect().height || 0)`,
      );
      assert(firstBtnHeight >= 44, `Expected collapsed image button height >= 44px (#80), got ${firstBtnHeight}px`);
      await assertNoHorizontalOverflow(cdp, 'mobile-collapsed-image-dark');
      await saveShot(cdp, opts.outDir, 'mobile-collapsed-image-dark.png');

      // #80: No extra header banner; long-press / right-click any collapsed image button expands all temporarily
      const expandAllState = await evalJs(
        cdp,
        `(() => ({
          hasLegacyBanner: Boolean(document.querySelector('[data-testid="reader-expand-all-images"]')),
          hintCount: document.querySelectorAll('[data-testid="auto-image-expand-all-hint"]').length,
          firstHint: document.querySelector('[data-testid="auto-image-expand-all-hint"]')?.textContent?.trim() || '',
        }))()`,
      );
      assert(
        !expandAllState.hasLegacyBanner && expandAllState.hintCount >= 2 && expandAllState.firstHint === '長按全開',
        `Expected inline 長按全開 hint without top banner (#80), got ${JSON.stringify(expandAllState)}`,
      );
      await evalJs(
        cdp,
        `document.querySelector('[data-testid="auto-image-expand-btn"]')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`,
      );
      await waitUntil(
        cdp,
        `document.querySelectorAll('[data-testid="auto-image-expand-btn"]').length === 0 && Boolean(document.querySelector('[data-testid="reader-collapse-images-toast-btn"]'))`,
        5_000,
        'long-press / right-click expand all images',
      );
      await waitUntil(
        cdp,
        `(() => { try { return JSON.parse(localStorage.getItem('minptt_state_v1') || '{}')?.settings?.autoLoadImages === false; } catch { return false; } })()`,
        3_000,
        'settings.autoLoadImages persisted as false after temporary expand-all',
      );
      await clickSelector(cdp, '[data-testid="reader-collapse-images-toast-btn"]');
      await waitUntil(
        cdp,
        `document.querySelectorAll('[data-testid="auto-image-expand-btn"]').length >= 2`,
        5_000,
        'toast collapse all images',
      );

      // 3. Same-title thread highlighting on Test board (Dark, after returning from Re: reply)
      await navigateHash(cdp, '#/Test');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-article-key="Test:M.1798000601.A.002"]'))`,
        8_000,
        'Test board thread fixture rows rendered',
      );
      await clickSelector(cdp, '[data-article-key="Test:M.1798000601.A.002"]');
      await waitForArticleTitle(cdp, '同一討論串標題上色驗證範例');
      await delay(200);
      await clickSelector(cdp, '[aria-label="返回列表"]');
      await waitUntil(
        cdp,
        `document.querySelector('[data-article-key="Test:M.1798000600.A.001"]')?.getAttribute('data-same-thread') === 'root'`,
        6_000,
        'same-thread root highlighted after mobile return',
      );
      const roles = await evalJs(
        cdp,
        `['M.1798000600.A.001','M.1798000601.A.002','M.1798000602.A.003','M.1798000599.A.000'].map((id) =>
          document.querySelector('[data-article-key="Test:' + id + '"]')?.getAttribute('data-same-thread') || null
        )`,
      );
      assert(
        JSON.stringify(roles) === JSON.stringify(['root', 'reply', 'reply', null]),
        `Unexpected same-thread roles: ${JSON.stringify(roles)}`,
      );
      // Issue #77: only the just-exited reply carries data-last-visited="true" & the left capsule bar with 0px shift
      const darkVisited = await evalJs(
        cdp,
        `(() => {
          const marked = Array.from(document.querySelectorAll('[data-last-visited="true"]')).map((el) => el.getAttribute('data-article-key'));
          const row = document.querySelector('[data-article-key="Test:M.1798000601.A.002"]');
          const other = document.querySelector('[data-article-key="Test:M.1798000599.A.000"]');
          const bar = row?.querySelector('[data-testid="article-row-last-visited-bar"]');
          const rowGutter = row?.querySelector('[data-testid="article-row-gutter"]')?.getBoundingClientRect();
          const otherGutter = other?.querySelector('[data-testid="article-row-gutter"]')?.getBoundingClientRect();
          const barRect = bar?.getBoundingClientRect();
          return {
            marked,
            barW: barRect?.width ?? 0,
            barH: barRect?.height ?? 0,
            gutterDelta: rowGutter && otherGutter ? Math.abs(rowGutter.left - otherGutter.left) : -1,
            sameThread: row?.getAttribute('data-same-thread') ?? null,
          };
        })()`,
      );
      assert(
        JSON.stringify(darkVisited.marked) === JSON.stringify(['Test:M.1798000601.A.002']) &&
          darkVisited.barW >= 2 &&
          darkVisited.barH >= 12 &&
          darkVisited.gutterDelta <= 0.5 &&
          darkVisited.sameThread === 'reply',
        `Expected last-visited marker on exited same-thread reply without shift, got ${JSON.stringify(darkVisited)}`,
      );
      await delay(220);
      await assertNoHorizontalOverflow(cdp, 'mobile-same-thread-dark');
      await saveShot(cdp, opts.outDir, 'mobile-same-thread-dark.png');

      // Tap a solo article & return: marker moves to the solo article and thread tint clears
      await clickSelector(cdp, '[data-article-key="Test:M.1798000599.A.000"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[aria-label="返回列表"]'))`,
        6_000,
        'solo article reader back button visible',
      );
      await delay(180);
      await clickSelector(cdp, '[aria-label="返回列表"]');
      await waitUntil(
        cdp,
        `(() => {
          const el = document.querySelector('[data-article-key="Test:M.1798000599.A.000"]');
          return Boolean(el && el.getBoundingClientRect().height > 0 && el.getAttribute('data-last-visited') === 'true');
        })()`,
        6_000,
        'last-visited marker moved to visible solo article',
      );
      const soloState = await evalJs(
        cdp,
        `({
          marked: Array.from(document.querySelectorAll('[data-last-visited="true"]')).map((el) => el.getAttribute('data-article-key')),
          sameThreadCount: document.querySelectorAll('[data-same-thread]').length,
        })`,
      );
      assert(
        JSON.stringify(soloState.marked) === JSON.stringify(['Test:M.1798000599.A.000']) &&
          soloState.sameThreadCount === 0,
        `Expected marker strictly on solo article with thread tint cleared, got ${JSON.stringify(soloState)}`,
      );
      await delay(220);
      await assertNoHorizontalOverflow(cdp, 'mobile-last-visited-solo-dark');
      await saveShot(cdp, opts.outDir, 'mobile-last-visited-solo-dark.png');

      // 4. Switch to Light theme to verify same-thread contrast, and restore autoLoadImages ON
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '設定');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="settings-auto-load-images"]'))`,
        4_000,
        'settings returned',
      );
      await clickSelector(cdp, '[data-testid="settings-auto-load-images"]');
      autoLoadDisabled = false;
      } finally {
        if (autoLoadDisabled) {
          try {
            await navigateHash(cdp, '#/_hot');
            await waitUntil(
              cdp,
              `Boolean(document.querySelector('[data-testid="mobile-bottom-nav"]'))`,
              3_000,
              'restore mobile bottom nav',
            );
            await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '設定');
            await waitUntil(
              cdp,
              `Boolean(document.querySelector('[data-testid="settings-auto-load-images"]'))`,
              3_000,
              'restore autoLoadImages settings',
            );
            const checked = await evalJs(
              cdp,
              `document.querySelector('[data-testid="settings-auto-load-images"]')?.getAttribute('aria-checked')`,
            );
            if (checked === 'false') {
              await clickSelector(cdp, '[data-testid="settings-auto-load-images"]');
            }
          } catch {
            // best-effort UI restore
          }
          await evalJs(
            cdp,
            `(() => { try { const s = JSON.parse(localStorage.getItem('minptt_state_v1') || '{}'); if (s.settings) { s.settings.autoLoadImages = true; localStorage.setItem('minptt_state_v1', JSON.stringify(s)); } } catch {} })()`,
          ).catch(() => {});
        }
      }
      await clickButtonByText(cdp, null, '清爽淺色');
      await waitUntil(
        cdp,
        `document.documentElement.getAttribute('data-theme') === 'light'`,
        4_000,
        'light theme applied',
      );
      await evalJs(
        cdp,
        `document.querySelector('[data-testid="settings-show-link-previews"]')?.scrollIntoView({ block: 'center' })`,
      );
      await delay(180);
      await assertNoHorizontalOverflow(cdp, 'mobile-settings-link-preview-light');
      await saveShot(cdp, opts.outDir, 'mobile-settings-link-preview-light.png');

      // Open Test board cleanly via #/_hot -> #/Test (forces hashchange when selectedBoard is already Test),
      // then tap the root post and return to verify read root + read/unread reply contrast in Light theme.
      await navigateHash(cdp, '#/_hot');
      await delay(120);
      await navigateHash(cdp, '#/Test');
      await waitUntil(
        cdp,
        `(() => {
          const el = document.querySelector('[data-article-key="Test:M.1798000600.A.001"]');
          return Boolean(el && el.getBoundingClientRect().height > 0);
        })()`,
        6_000,
        'Test board visible in Light theme',
      );
      await clickSelector(cdp, '[data-article-key="Test:M.1798000600.A.001"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[aria-label="返回列表"]'))`,
        6_000,
        'reader back button visible',
      );
      await delay(180);
      await clickSelector(cdp, '[aria-label="返回列表"]');
      await waitUntil(
        cdp,
        `(() => {
          const el = document.querySelector('[data-article-key="Test:M.1798000600.A.001"]');
          return Boolean(el && el.getBoundingClientRect().height > 0 && el.getAttribute('data-same-thread') === 'root');
        })()`,
        6_000,
        'same-thread root visibly highlighted in Light theme',
      );
      const lightColors = await evalJs(
        cdp,
        `(() => {
          const root = document.querySelector('[data-article-key="Test:M.1798000600.A.001"]');
          const other = document.querySelector('[data-article-key="Test:M.1798000599.A.000"]');
          const bar = root?.querySelector('[data-testid="article-row-last-visited-bar"]');
          return {
            theme: document.documentElement.getAttribute('data-theme'),
            rootBg: root ? getComputedStyle(root).backgroundColor : null,
            otherBg: other ? getComputedStyle(other).backgroundColor : null,
            rootVisited: root?.getAttribute('data-last-visited') ?? null,
            barBg: bar ? getComputedStyle(bar).backgroundColor : null,
          };
        })()`,
      );
      assert(
        lightColors.theme === 'light' &&
          lightColors.rootBg !== lightColors.otherBg &&
          lightColors.rootVisited === 'true' &&
          Boolean(lightColors.barBg) &&
          lightColors.barBg !== lightColors.rootBg,
        `Expected Light theme same-thread tint + last-visited bar, got ${JSON.stringify(lightColors)}`,
      );
      await delay(200);
      await assertNoHorizontalOverflow(cdp, 'mobile-same-thread-light');
      await saveShot(cdp, opts.outDir, 'mobile-same-thread-light.png');
    });

    await runCheck('Mobile: OLED theme, font scale (80%/150% + article), hideHotThumbnails toggle, push color & (無標題) article', async () => {
      // 1. Open (無標題) article directly & return without infinite render / error (T0-5).
      await navigateHash(cdp, '#/Test/M.1798000598.A.000');
      await waitForArticleTitle(cdp, '(無標題)');
      await delay(300);
      await assertNoHorizontalOverflow(cdp, 'mobile-untitled-article');
      await clickSelector(cdp, '[aria-label="返回列表"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="mobile-bottom-nav"]'))`,
        6_000,
        'return from untitled article to list',
      );

      // 2. Switch to OLED theme & PTT classic push colors, verify pure-black canvas & data-theme.
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '設定');
      await waitUntil(
        cdp,
        `Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').includes('純黑 OLED'))`,
        8_000,
        'SettingsPanel OLED theme button',
      );
      await clickButtonByText(cdp, null, '純黑 OLED');
      await delay(150);
      const oledState = await evalJs(
        cdp,
        `(() => ({
          theme: document.documentElement.getAttribute('data-theme'),
          bg: getComputedStyle(document.body).backgroundColor,
          textPrimary: getComputedStyle(document.documentElement).getPropertyValue('--text-primary').trim().toLowerCase(),
          color: getComputedStyle(document.body).color,
        }))()`,
      );
      assert(
        oledState.theme === 'oled' &&
          oledState.bg === 'rgb(0, 0, 0)' &&
          oledState.textPrimary === '#d8dee8' &&
          oledState.color === 'rgb(216, 222, 232)',
        `Expected OLED theme with rgb(0, 0, 0) bg and softened #d8dee8 text (#81), got ${JSON.stringify(oledState)}`,
      );
      await clickSelector(cdp, '[data-testid="settings-push-color-style-classic"]');
      await delay(100);
      const classicPressed = await evalJs(
        cdp,
        `document.querySelector('[data-testid="settings-push-color-style-classic"]')?.getAttribute('aria-pressed')`,
      );
      assert(classicPressed === 'true', 'Expected classic push color style button to activate');
      await assertNoHorizontalOverflow(cdp, 'mobile-settings-oled');
      await saveShot(cdp, opts.outDir, 'mobile-settings-oled.png');

      // Verify stacked filter submit buttons (`封鎖 ID`, `過濾詞`, `隱藏看板`) share equal width
      // and left-aligned `+` icon x-coordinates at both default 100% and 150% font scale.
      const assertSettingsFilterButtonsAligned = async (tag) => {
        const rects = await evalJs(
          cdp,
          `(() => {
            const labels = ['封鎖 ID', '過濾詞', '隱藏看板'];
            const btns = Array.from(document.querySelectorAll('button[type="submit"]'))
              .filter((b) => labels.includes(b.textContent?.trim() ?? ''));
            return btns.map((b) => {
              const br = b.getBoundingClientRect();
              const ir = b.querySelector('svg')?.getBoundingClientRect();
              return {
                label: b.textContent?.trim() ?? '',
                left: br.left,
                width: br.width,
                scrollWidth: b.scrollWidth,
                clientWidth: b.clientWidth,
                iconLeft: ir ? ir.left : null,
              };
            });
          })()`,
        );
        assert(
          Array.isArray(rects) && rects.length === 3,
          `[${tag}] Expected 3 filter submit buttons, got ${JSON.stringify(rects)}`,
        );
        const [first, ...rest] = rects;
        assert(first.iconLeft !== null, `[${tag}] Missing + icon on ${first.label}`);
        for (const r of [first, ...rest]) {
          assert(
            r.scrollWidth <= r.clientWidth + 1,
            `[${tag}] Filter button clipped: ${JSON.stringify(r)}`,
          );
          assert(
            Math.abs(r.left - first.left) <= 0.5 &&
              Math.abs(r.width - first.width) <= 0.5 &&
              r.iconLeft !== null &&
              Math.abs(r.iconLeft - first.iconLeft) <= 0.5,
            `[${tag}] Filter buttons misaligned: ${JSON.stringify(rects)}`,
          );
        }
      };
      await evalJs(
        cdp,
        `document.querySelector('[data-testid="settings-blocked-board-input"]')?.scrollIntoView({ block: 'center', behavior: 'instant' })`,
      );
      await delay(80);
      await assertSettingsFilterButtonsAligned('mobile-settings-filters-100');
      await saveShot(cdp, opts.outDir, 'mobile-settings-filters-oled.png');

      // 3. Font scale extremes (80% & 150%) + independent article font scale (T1-2).
      const setRange = async (selector, value) => {
        const ok = await evalJs(
          cdp,
          `(() => {
            const el = document.querySelector(${JSON.stringify(selector)});
            if (!el) return false;
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
            setter.call(el, ${JSON.stringify(String(value))});
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
          })()`,
        );
        assert(ok, `Range slider ${selector} not found`);
        await delay(120);
      };
      await setRange('[data-testid="settings-font-scale-slider"]', 80);
      const label80 = await evalJs(
        cdp,
        `document.querySelector('[data-testid="settings-font-scale-value"]')?.textContent?.trim()`,
      );
      assert(label80 === '80%', `Expected font scale 80%, got ${label80}`);
      await assertNoHorizontalOverflow(cdp, 'mobile-settings-oled-scale-80');

      await setRange('[data-testid="settings-font-scale-slider"]', 150);
      const label150 = await evalJs(
        cdp,
        `document.querySelector('[data-testid="settings-font-scale-value"]')?.textContent?.trim()`,
      );
      assert(label150 === '150%', `Expected font scale 150%, got ${label150}`);
      await assertNoHorizontalOverflow(cdp, 'mobile-settings-oled-scale-150');
      await assertSettingsFilterButtonsAligned('mobile-settings-filters-150');

      // Toggle independent article font scale ON, verify CSS custom properties update cleanly.
      await clickSelector(cdp, '[data-testid="settings-article-font-scale-toggle"]');
      await delay(120);
      const scaleVars = await evalJs(
        cdp,
        `(() => {
          const cs = getComputedStyle(document.documentElement);
          return {
            listScale: cs.getPropertyValue('--font-scale').trim(),
            articleScale: cs.getPropertyValue('--article-font-scale').trim(),
            hasArticleInput: Boolean(document.querySelector('#settings-article-font-scale-input')),
          };
        })()`,
      );
      assert(
        scaleVars.hasArticleInput,
        `Expected independent article font scale slider to appear, got ${JSON.stringify(scaleVars)}`,
      );
      await setRange('#settings-article-font-scale-input', 120);

      // 4. Verify listDensity selector is removed and standalone hideHotThumbnails toggle omits thumbnails cleanly.
      const hasLegacyDensity = await evalJs(
        cdp,
        `Boolean(document.querySelector('[data-testid="settings-list-density"]'))`,
      );
      assert(!hasLegacyDensity, 'Expected legacy settings-list-density control to be removed');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="settings-hide-hot-thumbs"]'))`,
        6_000,
        'hideHotThumbnails toggle',
      );
      await clickSelector(cdp, '[data-testid="settings-hide-hot-thumbs"]');
      await delay(100);
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '熱門');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-article-key]'))`,
        6_000,
        'hot list row (hidden thumbnails)',
      );
      await delay(150);
      await assertNoHorizontalOverflow(cdp, 'mobile-hot-oled-no-thumbs-150');
      const hiddenThumbCount = await evalJs(
        cdp,
        `document.querySelectorAll('[data-article-key] img').length`,
      );
      assert(
        hiddenThumbCount === 0,
        `Expected 0 hot thumbnail <img> elements when hideHotThumbnails is enabled, got ${hiddenThumbCount}`,
      );

      // 5. Reset font scale, independent article scale, hideHotThumbnails, and push color back to defaults.
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '設定');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="settings-font-scale-reset"]'))`,
        6_000,
        'font scale reset button',
      );
      await clickSelector(cdp, '[data-testid="settings-font-scale-reset"]');
      await clickSelector(cdp, '[data-testid="settings-article-font-scale-toggle"]');
      await clickSelector(cdp, '[data-testid="settings-hide-hot-thumbs"]');
      await clickSelector(cdp, '[data-testid="settings-push-color-style-modern"]');
      await delay(120);
    });

    await runCheck('Mobile Dark: Regular board floating filter capsule hides on scroll & exposes reminder pill', async () => {
      // Restore standard dark theme first (previous check ended on Settings in OLED)
      await clickButtonByText(cdp, 'body', '深邃暗黑');
      await delay(100);
      await navigateHash(cdp, '#/C_Chat');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="board-category-dock"]')) && document.querySelectorAll('[data-article-key]').length >= 6`,
        8_000,
        'board category dock and rows',
      );
      await waitUntil(
        cdp,
        `document.querySelector('[data-testid="board-category-dock"]')?.getAttribute('data-dock-hidden') === 'false'`,
        3_000,
        'board category dock visible',
      );
      await delay(180);
      await assertNoHorizontalOverflow(cdp, 'mobile-board-dock-dark');
      const dockInfo = await evalJs(
        cdp,
        `(() => {
          const strips = document.querySelectorAll('[data-testid="board-category-strip"]').length;
          const capsule = document.querySelector('[data-testid="board-category-dock"] .board-filter-capsule');
          const searchTrigger = document.querySelector('[data-testid="board-mobile-search-trigger"]');
          const headerSearch = document.querySelector('button[aria-label="搜尋看板文章"]');
          const headerSearchVisible = headerSearch ? getComputedStyle(headerSearch).display !== 'none' : false;
          const scroller = document.querySelector('[data-testid="article-list-scroll"]');
          return {
            strips,
            noSwipe: capsule?.getAttribute('data-no-swipe'),
            hasSearchTrigger: Boolean(searchTrigger),
            searchTriggerText: searchTrigger?.textContent?.trim() ?? '',
            headerSearchVisible,
            overflowPx: scroller ? scroller.scrollHeight - scroller.clientHeight : 0,
          };
        })()`,
      );
      assert(dockInfo.strips === 1, `Expected 1 board-category-strip DOM node, got ${dockInfo.strips}`);
      assert(dockInfo.noSwipe === 'true', `Expected data-no-swipe="true" on capsule, got ${dockInfo.noSwipe}`);
      assert(dockInfo.hasSearchTrigger, 'Expected mobile board-mobile-search-trigger pill in bottom dock');
      assert(!dockInfo.headerSearchVisible, 'Expected top-right board search icon hidden on mobile (< md)');
      await saveShot(cdp, opts.outDir, 'mobile-board-dock-visible-dark.png');

      // Open & dismiss the mobile bottom search sheet (verifies static C_Chat categories, CSS cascade, placeholder fit & clean close)
      await clickSelector(cdp, '[data-testid="board-mobile-search-trigger"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="board-search-sheet"]'))`,
        3_000,
        'board search sheet open',
      );
      await assertNoHorizontalOverflow(cdp, 'mobile-board-search-sheet-dark');
      const sheetAudit = await evalJs(
        cdp,
        `(() => {
          const sheet = document.querySelector('[data-testid="board-search-sheet"]');
          const input = sheet?.querySelector('input');
          const cats = sheet?.querySelector('[data-testid="board-search-sheet-categories"]');
          if (!sheet || !input) return null;
          const cs = getComputedStyle(input);
          const canvas = document.createElement('canvas');
          const ctx = canvas.getContext('2d');
          ctx.font = cs.font || (cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily);
          const placeholderW = ctx.measureText(input.placeholder).width;
          const innerW = input.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
          return {
            inBody: sheet.parentElement === document.body,
            hasCats: Boolean(cats),
            placeholder: input.placeholder,
            placeholderW: Math.round(placeholderW),
            innerW: Math.round(innerW),
            inputFits: placeholderW <= innerW - 2,
          };
        })()`,
      );
      assert(sheetAudit && sheetAudit.inBody, 'Expected board-search-sheet portaled directly under document.body');
      assert(sheetAudit.hasCats, 'Expected C_Chat static categories inside mobile board-search-sheet');
      assert(
        sheetAudit.inputFits,
        `Expected board-search-sheet placeholder "${sheetAudit.placeholder}" to fit without truncation (${sheetAudit.placeholderW}px vs ${sheetAudit.innerW}px)`,
      );

      // Verify placeholder fit at iOS 18.5px root font size + CSS cascade for PWA vs native iOS + 669px sm: viewport + Light theme
      try {
        const cascade = await evalJs(
          cdp,
          `(() => {
            const root = document.documentElement;
            const sheet = document.querySelector('[data-testid="board-search-sheet"]');
            const lift = sheet.querySelector('.board-search-sheet-lift');
            const panel = sheet.querySelector('.board-search-sheet-panel');
            const skirt = sheet.querySelector('.board-search-sheet-skirt');
            const input = sheet.querySelector('input');
            const nav = document.querySelector('[data-testid="mobile-bottom-nav"]');

            // 1. iOS 18.5px root font size placeholder check
            root.setAttribute('data-platform', 'ios');
            const csIos = getComputedStyle(input);
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            ctx.font = csIos.font || (csIos.fontWeight + ' ' + csIos.fontSize + ' ' + csIos.fontFamily);
            const iosPlaceholderW = ctx.measureText(input.placeholder).width;
            const iosInnerW = input.clientWidth - parseFloat(csIos.paddingLeft) - parseFloat(csIos.paddingRight);
            root.removeAttribute('data-platform');

            // 2. Non-native (iOS Safari PWA / Android Chrome) with 336px keyboard: no transform, skirt hidden, panel overflow-hidden, NOT crushed!
            root.style.setProperty('--keyboard-height', '336px');
            root.setAttribute('data-keyboard-open', 'true');
            const navDisplayOpen = nav ? getComputedStyle(nav).display : 'missing';
            const pwaLiftCs = getComputedStyle(lift);
            const pwaPanelCs = getComputedStyle(panel);
            const pwaSkirtCs = getComputedStyle(skirt);
            const pwaPanelRect = panel.getBoundingClientRect();
            const pwaInputRect = input.getBoundingClientRect();

            // 3. Native iOS with 336px keyboard: overlay bottom 0, lift translate -336px, skirt block, panel overflow visible
            root.setAttribute('data-native-keyboard', 'ios');
            lift.style.transition = 'none';
            void lift.offsetHeight;
            const iosOverlayBottom = getComputedStyle(sheet).bottom;
            const iosLiftTransform = getComputedStyle(lift).transform;
            const iosSkirtDisplay = getComputedStyle(skirt).display;
            const iosPanelOverflow = getComputedStyle(panel).overflowY;
            lift.style.transition = '';

            // Cleanup keyboard attrs
            root.removeAttribute('data-native-keyboard');
            root.setAttribute('data-keyboard-open', 'false');
            root.style.setProperty('--keyboard-height', '0px');
            const navDisplayClosed = nav ? getComputedStyle(nav).display : 'missing';

            return {
              iosPlaceholderFits: iosPlaceholderW <= iosInnerW - 2,
              iosPlaceholderW: Math.round(iosPlaceholderW),
              iosInnerW: Math.round(iosInnerW),
              navDisplayOpen,
              navDisplayClosed,
              pwaTransform: pwaLiftCs.transform,
              pwaWillChange: pwaLiftCs.willChange,
              pwaSkirtDisplay: pwaSkirtCs.display,
              pwaPanelOverflow: pwaPanelCs.overflowY,
              pwaPanelHeight: Math.round(pwaPanelRect.height),
              pwaInputBottom: Math.round(pwaInputRect.bottom),
              iosOverlayBottom,
              iosLiftTransform,
              iosSkirtDisplay,
              iosPanelOverflow,
            };
          })()`,
        );
        assert(
          cascade.iosPlaceholderFits,
          `Expected iOS 18.5px placeholder fit (${cascade.iosPlaceholderW}px vs ${cascade.iosInnerW}px)`,
        );
        assert(cascade.navDisplayOpen === 'none', `Expected mobile-bottom-nav display:none when keyboard open, got ${cascade.navDisplayOpen}`);
        assert(cascade.navDisplayClosed !== 'none', `Expected mobile-bottom-nav restored when keyboard closed, got ${cascade.navDisplayClosed}`);
        assert(cascade.pwaTransform === 'none', `Expected no transform off native iOS, got ${cascade.pwaTransform}`);
        assert(cascade.pwaWillChange === 'auto', `Expected will-change:auto off native iOS, got ${cascade.pwaWillChange}`);
        assert(cascade.pwaSkirtDisplay === 'none', `Expected skirt hidden off native iOS, got ${cascade.pwaSkirtDisplay}`);
        assert(cascade.pwaPanelOverflow === 'hidden', `Expected panel overflow:hidden off native iOS, got ${cascade.pwaPanelOverflow}`);
        assert(cascade.pwaPanelHeight >= 150, `Expected non-native PWA sheet not crushed (got ${cascade.pwaPanelHeight}px)`);
        assert(cascade.pwaInputBottom <= 510, `Expected non-native PWA input above 336px keyboard (bottom=${cascade.pwaInputBottom}px)`);
        assert(cascade.iosOverlayBottom === '0px', `Expected native iOS overlay bottom:0px, got ${cascade.iosOverlayBottom}`);
        assert(cascade.iosLiftTransform.includes('-336'), `Expected native iOS lift translate -336px, got ${cascade.iosLiftTransform}`);
        assert(cascade.iosSkirtDisplay === 'block', `Expected native iOS skirt display:block, got ${cascade.iosSkirtDisplay}`);
        assert(cascade.iosPanelOverflow === 'visible', `Expected native iOS panel overflow:visible, got ${cascade.iosPanelOverflow}`);

        // 4. 669px (sm: 640-767px) stays bottom-docked flush with visible grabber
        await setViewport(cdp, 669, 844, 2, true);
        await delay(80);
        const smCheck = await evalJs(
          cdp,
          `(() => {
            const sheet = document.querySelector('[data-testid="board-search-sheet"]');
            const panel = sheet?.querySelector('.board-search-sheet-panel');
            const grabber = sheet?.querySelector('[data-sheet-grabber="true"]');
            if (!sheet || !panel || !grabber) return null;
            const scs = getComputedStyle(sheet);
            const pr = panel.getBoundingClientRect();
            return {
              alignItems: scs.alignItems,
              paddingBottom: scs.paddingBottom,
              paddingLeft: scs.paddingLeft,
              paddingRight: scs.paddingRight,
              panelBottom: Math.round(pr.bottom),
              panelWidth: Math.round(pr.width),
              grabberDisplay: getComputedStyle(grabber).display,
            };
          })()`,
        );
        assert(
          smCheck && (smCheck.alignItems === 'flex-end' || smCheck.alignItems === 'flow-end' || smCheck.alignItems === 'end'),
          `Expected 669px sheet bottom-aligned, got ${JSON.stringify(smCheck)}`,
        );
        assert(
          smCheck.paddingBottom === '0px' && smCheck.paddingLeft === '0px' && smCheck.paddingRight === '0px',
          `Expected 669px sheet zero outer padding, got ${JSON.stringify(smCheck)}`,
        );
        assert(
          Math.abs(smCheck.panelBottom - 844) <= 1 && Math.abs(smCheck.panelWidth - 669) <= 1,
          `Expected 669px sheet flush edge-to-edge at bottom, got ${JSON.stringify(smCheck)}`,
        );
        assert(smCheck.grabberDisplay === 'flex', `Expected 669px sheet grabber display:flex, got ${JSON.stringify(smCheck)}`);
        await saveShot(cdp, opts.outDir, 'mobile-board-search-sheet-sm-dark.png');
        await setViewport(cdp, 390, 844, 2, true);
        await delay(100);
      } finally {
        await evalJs(
          cdp,
          `(() => {
            const root = document.documentElement;
            root.removeAttribute('data-platform');
            root.removeAttribute('data-native-keyboard');
            root.setAttribute('data-keyboard-open', 'false');
            root.style.setProperty('--keyboard-height', '0px');
          })()`,
        );
        await setViewport(cdp, 390, 844, 2, true);
      }

      await delay(180);
      await saveShot(cdp, opts.outDir, 'mobile-board-search-sheet-dark.png');
      await clickButtonByText(cdp, '[data-testid="board-search-sheet"]', '取消');
      await waitUntil(
        cdp,
        `!document.querySelector('[data-testid="board-search-sheet"]')`,
        3_000,
        'board search sheet closed',
      );
      await delay(150);

      // #79: Board header More sheet -> hide board -> non-blocking banner -> unblock
      try {
        await clickSelector(cdp, '[data-testid="board-header-more"]');
        await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="board-more-toggle-block"]'))`, 3_000, 'board-more-sheet');
        await clickSelector(cdp, '[data-testid="board-more-toggle-block"]');
        await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="blocked-board-banner"]'))`, 3_000, 'blocked-board-banner');
        await assertNoHorizontalOverflow(cdp, 'mobile-blocked-board-banner-dark');
        await clickSelector(cdp, '[data-testid="blocked-board-banner-unblock"]');
        await waitUntil(cdp, `!document.querySelector('[data-testid="blocked-board-banner"]')`, 3_000, 'blocked-board-banner cleared');
      } finally {
        await evalJs(
          cdp,
          `(() => {
            document.querySelector('button[aria-label="關閉看板更多功能"]')?.click();
            document.querySelector('[data-testid="blocked-board-banner-unblock"]')?.click();
            try {
              const s = JSON.parse(localStorage.getItem('minptt_state_v1') || '{}');
              if (Array.isArray(s.blockedBoards)) {
                s.blockedBoards = s.blockedBoards.filter((b) => typeof b === 'string' && b.toLowerCase() !== 'c_chat');
                localStorage.setItem('minptt_state_v1', JSON.stringify(s));
              }
            } catch {}
          })()`,
        ).catch(() => {});
      }

      // #88: Verify read/unread status is visually sr-only yet exposed in Chromium's real AXTree
      const readStatusDom = await evalJs(
        cdp,
        `(() => {
          const btn = document.querySelector('button[data-article-key]');
          const el = btn?.querySelector('[data-testid="article-row-read-status"]');
          if (!el) return null;
          const cs = getComputedStyle(el);
          return {
            text: el.textContent,
            position: cs.position,
            display: cs.display,
            visibility: cs.visibility,
            ariaHidden: el.getAttribute('aria-hidden'),
            width: cs.width,
          };
        })()`,
      );
      assert(
        readStatusDom &&
          (readStatusDom.text === '未讀，' || readStatusDom.text === '已讀，') &&
          readStatusDom.position === 'absolute' &&
          readStatusDom.display !== 'none' &&
          readStatusDom.visibility !== 'hidden' &&
          readStatusDom.ariaHidden !== 'true',
        `Expected sr-only read-status badge on article row, got ${JSON.stringify(readStatusDom)}`,
      );
      const { root: docRoot } = await cdp.send('DOM.getDocument', { depth: 0 });
      const { nodeId: firstRowNodeId } = await cdp.send('DOM.querySelector', {
        nodeId: docRoot.nodeId,
        selector: 'button[data-article-key]',
      });
      assert(firstRowNodeId, 'Expected first button[data-article-key] DOM node for AXTree check');
      const { nodes: axNodes } = await cdp.send('Accessibility.getPartialAXTree', {
        nodeId: firstRowNodeId,
        fetchRelatives: false,
      });
      const axName = axNodes?.[0]?.name?.value ?? '';
      assert(
        axName.includes('未讀') || axName.includes('已讀'),
        `Expected Chromium AXTree name to include 未讀/已讀, got "${axName}"`,
      );

      // #94: Verify deduplicated board & global search history strips inside BoardSearchSheet
      try {
        await evalJs(
          cdp,
          `localStorage.setItem('minptt_search_history_v1', JSON.stringify({
            version: 1,
            boards: { c_chat: [{ query: '鋼彈', updatedAt: Date.now() }] },
            global: [
              { query: '鋼彈', updatedAt: Date.now() },
              { query: '大谷翔平', updatedAt: Date.now() - 1000 },
            ],
            directory: [],
            reader: [],
          }))`,
        );
        await clickSelector(cdp, '[data-testid="board-mobile-search-trigger"]');
        await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="board-search-history-local"]'))`, 3_000, 'board search history local');
        const historyCheck = await evalJs(
          cdp,
          `({
            local: Array.from(document.querySelectorAll('[data-testid="board-search-history-local-chip"]')).map((b) => b.textContent.trim()),
            global: Array.from(document.querySelectorAll('[data-testid="board-search-history-global-chip"]')).map((b) => b.textContent.trim()),
          })`,
        );
        assert(
          historyCheck.local.join(',') === '鋼彈' && historyCheck.global.join(',') === '大谷翔平',
          `Unexpected board search history chips: ${JSON.stringify(historyCheck)}`,
        );
        await delay(280);
        await assertNoHorizontalOverflow(cdp, 'mobile-board-search-history-dark');
        await saveShot(cdp, opts.outDir, 'mobile-board-search-history-dark.png');
        await clickSelector(cdp, '[data-testid="board-search-history-local-remove"]');
        await waitUntil(cdp, `!document.querySelector('[data-testid="board-search-history-local"]')`, 2_000, 'local chip removed');
        await clickSelector(cdp, '[data-testid="board-search-history-global-clear"]');
        await waitUntil(cdp, `!document.querySelector('[data-testid="board-search-history-global"]')`, 2_000, 'global cleared');
        await clickButtonByText(cdp, '[data-testid="board-search-sheet"]', '取消');
        await waitUntil(cdp, `!document.querySelector('[data-testid="board-search-sheet"]')`, 3_000, 'history sheet closed');
      } finally {
        await evalJs(
          cdp,
          `(() => {
            const cancel = Array.from(document.querySelectorAll('[data-testid="board-search-sheet"] button')).find((b) => b.textContent.trim() === '取消');
            cancel?.click();
            localStorage.removeItem('minptt_search_history_v1');
          })()`,
        );
      }

      // Filter inside BoardSearchSheet via category chip, confirm active tag on trigger pill, clear via ×
      await clickSelector(cdp, '[data-testid="board-mobile-search-trigger"]');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="board-search-sheet"]'))`, 3_000, 'sheet reopen');
      await clickButtonByText(cdp, '[data-testid="board-search-sheet-categories"]', '閒聊');
      await waitUntil(
        cdp,
        `!document.querySelector('[data-testid="board-search-sheet"]') && (document.querySelector('[data-testid="board-mobile-search-trigger"]')?.textContent || '').includes('[閒聊]')`,
        3_000,
        'category tag reflected on trigger pill',
      );
      await clickSelector(cdp, '[data-testid="board-mobile-search-clear"]');
      await waitUntil(
        cdp,
        `!document.querySelector('[data-testid="board-mobile-search-clear"]')`,
        3_000,
        'category tag cleared',
      );

      if (dockInfo.overflowPx >= 80) {
        await clickButtonByText(cdp, '[data-testid="board-category-strip"]', '爆');
        await waitUntil(
          cdp,
          `Boolean(document.querySelector('[data-article-key]'))`,
          6_000,
          'boom filtered rows',
        );
        await delay(150);
        const filteredOverflow = await evalJs(
          cdp,
          `(() => {
            const s = document.querySelector('[data-testid="article-list-scroll"]');
            if (!s) return 0;
            return s.scrollHeight - s.clientHeight;
          })()`,
        );
        if (filteredOverflow < 80) {
          await clickButtonByText(cdp, '[data-testid="board-category-strip"]', '爆');
          await delay(150);
        }
        await evalJs(
          cdp,
          `(() => {
            const s = document.querySelector('[data-testid="article-list-scroll"]');
            if (!s) return;
            s.scrollTop = 30;
            s.dispatchEvent(new Event('scroll'));
            s.scrollTop = Math.min(260, Math.max(120, s.scrollHeight - s.clientHeight));
            s.dispatchEvent(new Event('scroll'));
          })()`,
        );
        await waitUntil(
          cdp,
          `document.querySelector('[data-testid="board-category-dock"]')?.getAttribute('data-dock-hidden') === 'true'`,
          3_000,
          'board category dock hidden after scroll',
        );
        if (filteredOverflow >= 80) {
          await waitUntil(
            cdp,
            `Boolean(document.querySelector('[data-testid="board-active-filter-pill"]'))`,
            2_000,
            'board active filter reminder pill',
          );
          await saveShot(cdp, opts.outDir, 'mobile-board-dock-hidden-dark.png');
          await clickSelector(cdp, '[data-testid="board-active-filter-pill"]');
        } else {
          await evalJs(
            cdp,
            `(() => {
              const s = document.querySelector('[data-testid="article-list-scroll"]');
              if (!s) return;
              s.scrollTop = 0;
              s.dispatchEvent(new Event('scroll'));
            })()`,
          );
        }
        await waitUntil(
          cdp,
          `document.querySelector('[data-testid="board-category-dock"]')?.getAttribute('data-dock-hidden') === 'false'`,
          3_000,
          'board category dock revealed',
        );
        if (filteredOverflow >= 80) {
          await clickButtonByText(cdp, '[data-testid="board-category-strip"]', '爆');
          await delay(120);
        }
      }
      await navigateHash(cdp, '#/_hot');
      await delay(150);
    });

    await runCheck('Mobile Dark: tab-slide replay leaves no lingering animate-tab-slide-* class', async () => {
      // Switch BoardsPanel tabs once and confirm animation class clears.
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '看板');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="boards-tab-cls"]'))`, 8_000, 'boards-tab-cls');
      await clickSelector(cdp, '[data-testid="boards-tab-bookmarks"]');
      await delay(420);
      await clickSelector(cdp, '[data-testid="boards-tab-history"]');
      await delay(420);
      const boardsLingering = await evalJs(
        cdp,
        `Boolean(document.querySelector('[data-testid="boards-list-scroll"]')?.querySelector('.animate-tab-slide-left, .animate-tab-slide-right')) || Boolean(document.querySelector('[data-testid="boards-list-scroll"].animate-tab-slide-left, [data-testid="boards-list-scroll"].animate-tab-slide-right'))`,
      );
      assert(!boardsLingering, 'BoardsPanel retained lingering animate-tab-slide-* class after tab switch');

      // Switch back to Hot and toggle 全站/最愛 tab (or window) to verify ArticleList clears animation class.
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '熱門');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="article-list-scroll"]'))`, 8_000, 'article-list-scroll');
      await evalJs(
        cdp,
        `(() => {
          const btns = Array.from(document.querySelectorAll('button')).filter((b) => {
            const t = (b.textContent || '').trim();
            return t === '24h' || t === '7d' || t === '我的最愛' || t === '最愛';
          });
          if (btns[0]) btns[0].click();
        })()`,
      );
      await delay(420);
      const listLingering = await evalJs(
        cdp,
        `Boolean(document.querySelector('.animate-tab-slide-left, .animate-tab-slide-right'))`,
      );
      assert(!listLingering, 'ArticleList retained lingering animate-tab-slide-* class after tab switch');
    });

    await runCheck('Mobile Dark: reverseArticleList pins board at bottom, leaves Hot normal, and resets scrollTop on toggle off', async () => {
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '設定');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="settings-reverse-article-list"]'))`, 8_000, 'reverseArticleList toggle');
      await clickSelector(cdp, '[data-testid="settings-reverse-article-list"]');
      await waitUntil(
        cdp,
        `document.querySelector('[data-testid="settings-reverse-article-list"]')?.getAttribute('aria-checked') === 'true'`,
        3_000,
        'reverseArticleList enabled',
      );

      // Hot Feed stays normal (scrollTop === 0).
      await navigateHash(cdp, '#/_hot');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-article-key]'))`, 8_000, 'hot articles');
      await delay(200);
      const hotTop = await evalJs(cdp, `document.querySelector('[data-testid="article-list-scroll"]')?.scrollTop ?? -1`);
      assert(hotTop <= 2, `Expected Hot Feed scrollTop near 0 when reverseArticleList=true, got ${hotTop}`);

      // Regular board C_Chat pins near bottom when overflowing.
      await navigateHash(cdp, '#/C_Chat');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-article-key^="C_Chat:"]'))`, 8_000, 'C_Chat rows');
      await delay(300);
      const revMetrics = await evalJs(
        cdp,
        `(() => {
          const s = document.querySelector('[data-testid="article-list-scroll"]');
          if (!s) return null;
          return { top: s.scrollTop, max: Math.max(0, s.scrollHeight - s.clientHeight) };
        })()`,
      );
      assert(revMetrics !== null, 'Missing article-list-scroll in reversed C_Chat');
      if (revMetrics.max >= 80) {
        assert(
          revMetrics.max - revMetrics.top <= 48,
          `Expected reversed C_Chat pinned near bottom, got ${JSON.stringify(revMetrics)}`,
        );
      }
      // Verify bottom search dock stays visible, clears newest bottom row, and survives keyboard clamp in reversed mode
      const revDockHidden = await evalJs(
        cdp,
        `document.querySelector('[data-testid="board-category-dock"]')?.getAttribute('data-dock-hidden')`,
      );
      assert(revDockHidden === 'false', `Expected board dock visible at newest bottom in reversed mode, got ${revDockHidden}`);
      await saveShot(cdp, opts.outDir, 'mobile-reversed-board-dark.png');
      const revClearance = await evalJs(
        cdp,
        `(() => {
          const rows = Array.from(document.querySelectorAll('[data-article-key^="C_Chat:"]'));
          const newest = rows[rows.length - 1];
          const trigger = document.querySelector('[data-testid="board-mobile-search-trigger"]');
          if (!newest || !trigger) return null;
          return {
            newestBottom: Math.round(newest.getBoundingClientRect().bottom),
            dockTop: Math.round(trigger.closest('[data-no-swipe="true"]')?.getBoundingClientRect().top ?? trigger.getBoundingClientRect().top),
          };
        })()`,
      );
      assert(
        revClearance && revClearance.newestBottom <= revClearance.dockTop + 4,
        `Expected newest reversed row to clear bottom search dock (${JSON.stringify(revClearance)})`,
      );
      await clickSelector(cdp, '[data-testid="board-mobile-search-trigger"]');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="board-search-sheet"]'))`, 3_000, 'reversed sheet open');
      // Simulate fixed-viewport keyboard open (hides mobile-bottom-nav, growing clientHeight & clamping scrollTop)
      try {
        await evalJs(cdp, `document.documentElement.setAttribute('data-keyboard-open', 'true')`);
        await delay(100);
        await clickButtonByText(cdp, '[data-testid="board-search-sheet"]', '取消');
        await waitUntil(cdp, `!document.querySelector('[data-testid="board-search-sheet"]')`, 3_000, 'reversed sheet closed');
      } finally {
        await evalJs(cdp, `document.documentElement.setAttribute('data-keyboard-open', 'false')`);
      }
      await waitUntil(
        cdp,
        `document.querySelector('[data-testid="board-category-dock"]')?.getAttribute('data-dock-hidden') === 'false'`,
        2_000,
        'dock visible after 220ms hold in reversed mode',
      );
      const revAfterKb = await evalJs(
        cdp,
        `(() => {
          const s = document.querySelector('[data-testid="article-list-scroll"]');
          const d = document.querySelector('[data-testid="board-category-dock"]');
          return s ? { top: Math.round(s.scrollTop), max: Math.round(Math.max(0, s.scrollHeight - s.clientHeight)), dockHidden: d?.getAttribute('data-dock-hidden') } : null;
        })()`,
      );
      if (revMetrics.max >= 80) {
        assert(
          revAfterKb && revAfterKb.max - revAfterKb.top <= 4,
          `Expected reversed C_Chat re-pinned at bottom after keyboard clamp, got ${JSON.stringify(revAfterKb)}`,
        );
      }
      assert(revAfterKb?.dockHidden === 'false', `Expected dock visible after 220ms hold in reversed mode, got ${JSON.stringify(revAfterKb)}`);

      // Toggle reverseArticleList back off and confirm scrollTop resets to 0.
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '設定');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="settings-reverse-article-list"]'))`, 8_000, 'reverseArticleList toggle off');
      await clickSelector(cdp, '[data-testid="settings-reverse-article-list"]');
      await waitUntil(
        cdp,
        `document.querySelector('[data-testid="settings-reverse-article-list"]')?.getAttribute('aria-checked') === 'false'`,
        3_000,
        'reverseArticleList disabled',
      );
      await navigateHash(cdp, '#/C_Chat');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-article-key^="C_Chat:"]'))`, 8_000, 'C_Chat normal rows');
      await delay(250);
      const normalTop = await evalJs(cdp, `document.querySelector('[data-testid="article-list-scroll"]')?.scrollTop ?? -1`);
      assert(normalTop <= 2, `Expected C_Chat scrollTop reset to 0 after disabling reverseArticleList, got ${normalTop}`);
    });

    await runCheck('Mobile Dark: real touch swipe-back & data-no-swipe capsule guard + Lightbox swipe-down dismiss', async () => {
      // 1. Swipe right starting on .board-filter-capsule (data-no-swipe="true") must NOT pop C_Chat.
      await navigateHash(cdp, '#/C_Chat');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="board-category-dock"] .board-filter-capsule'))`,
        8_000,
        'board-filter-capsule',
      );
      const capRect = await evalJs(
        cdp,
        `(() => {
          const r = document.querySelector('[data-testid="board-category-dock"] .board-filter-capsule')?.getBoundingClientRect();
          return r && r.width > 40 ? { x: r.left + 20, y: r.top + r.height / 2, right: r.right } : null;
        })()`,
      );
      if (capRect) {
        await dispatchTouchSwipe(cdp, {
          startX: capRect.x,
          startY: capRect.y,
          endX: Math.min(370, capRect.x + 220),
          endY: capRect.y,
          steps: 8,
          stepDelayMs: 14,
        });
        await delay(320);
        const stillInBoard = await evalJs(cdp, `window.location.hash.includes('C_Chat')`);
        assert(stillInBoard, 'Swipe starting on data-no-swipe capsule unexpectedly popped C_Chat');
      }

      // 2. Open 500-push fixture with deterministic image, swipe-down dismiss Lightbox with no stale overlay.
      await navigateHash(cdp, '#/Test/M.1798000500.A.001');
      await waitForArticleTitle(cdp, '500 樓長推文');
      await waitUntil(
        cdp,
        `(() => { const img = document.querySelector('article img'); return Boolean(img && img.complete && img.naturalWidth > 0); })()`,
        8_000,
        'fixture image for swipe-down lightbox',
      );
      await clickSelector(cdp, 'article img');
      await waitUntil(cdp, `Boolean(document.querySelector('[data-testid="lightbox-stage"]'))`, 5_000, 'lightbox-stage swipe-down');
      await delay(200);
      await dispatchTouchSwipe(cdp, {
        startX: 195,
        startY: 320,
        endX: 195,
        endY: 640,
        steps: 10,
        stepDelayMs: 14,
      });
      await waitUntil(cdp, `!document.querySelector('[data-testid="lightbox-stage"]')`, 4_000, 'lightbox dismissed via swipe-down');
      await delay(250);

      // 3. Swipe right inside Reader -> returns to ArticleList with cleared inline transform.
      await dispatchTouchSwipe(cdp, {
        startX: 28,
        startY: 420,
        endX: 290,
        endY: 424,
        steps: 10,
        stepDelayMs: 14,
      });
      await waitUntil(
        cdp,
        `!document.querySelector('article') && Boolean(document.querySelector('[data-testid="article-list-scroll"]'))`,
        5_000,
        'swipe-back returned to ArticleList',
      );
      await delay(320);
      const stuckTransform = await evalJs(
        cdp,
        `(() => {
          const list = document.querySelector('[data-testid="article-list-scroll"]')?.closest('[style*="transform"]');
          return list ? list.getAttribute('style') : null;
        })()`,
      );
      assert(
        !stuckTransform || !/translate3d\([^0]/.test(stuckTransform),
        `Expected cleared transform after swipe-back, found: ${stuckTransform}`,
      );

      await navigateHash(cdp, '#/_hot');
      await delay(150);
    });

    // =========================================================================
    // DESKTOP 1280x804 @ 1x (2-Pane Dark & Light)
    // =========================================================================
    console.log('[verify:ui] Running Desktop 1280x804 checks...');
    await runCheck('Desktop Dark: 2-pane layout + Left Nav Rail + NBA auto Board Mode', async () => {
      // Switch back to dark first
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '設定');
      await waitUntil(
        cdp,
        `Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').includes('深邃暗黑'))`,
        8_000,
        'SettingsPanel dark theme button',
      );
      await clickButtonByText(cdp, null, '深邃暗黑');
      await delay(150);

      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await setViewport(cdp, 1280, 804, 1, false);
      await cdp.send('Page.navigate', { url: 'about:blank' });
      await delay(100);
      await cdp.send('Page.navigate', { url: `${origin}${BASE_PATH}#/_hot/NBA/M.1798265140.A.C62` });

      await waitUntil(
        cdp,
        `(() => {
          const rail = document.querySelector('[data-testid="desktop-nav-rail"]');
          const h1 = document.querySelector('article h1');
          const list = document.querySelector('[data-testid="article-list-scroll"]');
          return Boolean(rail && rail.getBoundingClientRect().width >= 60 && h1 && (h1.textContent || '').includes('Nuggets') && list && list.getBoundingClientRect().width > 200);
        })()`,
        12_000,
        'desktop 2-pane NBA boxscore',
      );
      await delay(250);

      const layout = await evalJs(
        cdp,
        `(() => {
          const rail = document.querySelector('[data-testid="desktop-nav-rail"]').getBoundingClientRect();
          const list = document.querySelector('[data-testid="article-list-scroll"]').getBoundingClientRect();
          const art = document.querySelector('article').getBoundingClientRect();
          const boardPressed = document.querySelector('[data-testid="reader-mode-board"]')?.getAttribute('aria-pressed');
          return { railW: rail.width, listRight: list.right, artLeft: art.left, artW: art.width, boardPressed };
        })()`,
      );
      assert(layout.artLeft >= layout.listRight - 2, `Expected 2-pane side-by-side layout, got ${JSON.stringify(layout)}`);
      assert(layout.artW >= 500, `Expected reader pane width >= 500, got ${layout.artW}`);
      assert(layout.boardPressed === 'true', `Expected NBA auto board mode on desktop, got ${layout.boardPressed}`);
      const desktopVisitedCount = await evalJs(
        cdp,
        `document.querySelectorAll('[data-last-visited="true"]').length`,
      );
      assert(
        desktopVisitedCount === 0,
        `Expected no data-last-visited marker while an article is actively selected in 2-pane desktop, got ${desktopVisitedCount}`,
      );
      const desktopDock = await evalJs(
        cdp,
        `(() => {
          const vis = (sel) => { const el = document.querySelector(sel); return Boolean(el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0); };
          return {
            desktopJump: vis('[data-testid="reader-desktop-jump-actions"]'),
            headerMore: vis('[data-testid="reader-header-more"]'),
            mobileDock: vis('[data-testid="reader-mobile-bottom-actions"]'),
          };
        })()`,
      );
      assert(
        desktopDock.desktopJump && desktopDock.headerMore && !desktopDock.mobileDock,
        `Expected wide desktop dock + header More only, got ${JSON.stringify(desktopDock)}`,
      );
      await clickSelector(cdp, '[data-testid="reader-header-more"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[role="dialog"][data-anchor="header"]'))`,
        5_000,
        'desktop reader header More popover',
      );
      const headerPopoverRect = await evalJs(
        cdp,
        `(() => {
          const dialog = document.querySelector('[role="dialog"][data-anchor="header"]');
          const panel = dialog?.querySelector(':scope > div:not([aria-hidden="true"])');
          if (!panel) return null;
          const r = panel.getBoundingClientRect();
          return { top: r.top, right: r.right, bottom: r.bottom, left: r.left, dialogClass: dialog.className };
        })()`,
      );
      assert(
        headerPopoverRect && headerPopoverRect.top >= 48 && headerPopoverRect.right <= 1280 - 6,
        `Expected desktop header More popover below header & inside right edge, got ${JSON.stringify(headerPopoverRect)}`,
      );
      await pressEscape(cdp);
      await waitUntil(
        cdp,
        `!document.querySelector('[role="dialog"][data-anchor="header"]')`,
        5_000,
        'desktop reader header More popover dismiss',
      );
      await assertNoHorizontalOverflow(cdp, 'desktop-nba-dark');
      await saveShot(cdp, opts.outDir, 'desktop-nba-dark.png');
    });

    await runCheck('Desktop Light: 2-pane layout & Settings reader width row visible', async () => {
      await clickButtonByText(cdp, '[data-testid="desktop-nav-rail"]', '設定');
      await waitUntil(
        cdp,
        `Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').includes('清爽淺色'))`,
        8_000,
        'Desktop SettingsPanel',
      );
      const rwVisible = await evalJs(
        cdp,
        `(() => { const el = document.querySelector('[data-testid="settings-reader-width-row"]'); return Boolean(el && el.getBoundingClientRect().height > 0); })()`,
      );
      assert(rwVisible, 'Reader width setting row should be visible on desktop (>= md)');
      const lmVisible = await evalJs(
        cdp,
        `(() => { const el = document.querySelector('[data-testid="settings-layout-mode-row"]'); return Boolean(el && el.getBoundingClientRect().height > 0); })()`,
      );
      assert(lmVisible, 'Large-screen layout setting row should be visible on desktop (>= md)');
      await clickButtonByText(cdp, null, '清爽淺色');
      await delay(180);
      await clickButtonByText(cdp, '[data-testid="desktop-nav-rail"]', '熱門');
      await delay(250);
      await assertNoHorizontalOverflow(cdp, 'desktop-nba-light');
      await saveShot(cdp, opts.outDir, 'desktop-nba-light.png');
    });

    // =========================================================================
    // TABLET PORTRAIT 768x1024 @ 1x (Narrow 2-Pane Dock + Single-Pane Toggle #71)
    // =========================================================================
    console.log('[verify:ui] Running Tablet 768x1024 checks...');
    await runCheck('Tablet 768x1024: narrow 2-pane shows compact dock & single-pane toggle works (#71)', async () => {
      await clickButtonByText(cdp, '[data-testid="desktop-nav-rail"]', '設定');
      await waitUntil(
        cdp,
        `Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').includes('深邃暗黑'))`,
        8_000,
        'SettingsPanel dark theme button for tablet',
      );
      await clickButtonByText(cdp, null, '深邃暗黑');
      await delay(150);

      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await setViewport(cdp, 768, 1024, 1, true);
      await cdp.send('Page.navigate', { url: 'about:blank' });
      await delay(100);
      await cdp.send('Page.navigate', { url: `${origin}${BASE_PATH}#/_hot/Test/M.1798000500.A.001` });

      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="desktop-nav-rail"]') && document.querySelector('article h1') && document.querySelector('[data-testid="reader-mobile-bottom-actions"]'))`,
        12_000,
        'tablet 2-pane article render',
      );
      await delay(250);

      const narrowDock = await evalJs(
        cdp,
        `(() => {
          const vis = (sel) => { const el = document.querySelector(sel); return Boolean(el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0); };
          const readerW = document.querySelector('[data-testid="article-reader-pane"]').getBoundingClientRect().width;
          return {
            readerW,
            desktopJump: vis('[data-testid="reader-desktop-jump-actions"]'),
            headerMore: vis('[data-testid="reader-header-more"]'),
            mobileDock: vis('[data-testid="reader-mobile-bottom-actions"]'),
          };
        })()`,
      );
      assert(
        narrowDock.readerW < 480 && narrowDock.mobileDock && !narrowDock.desktopJump && !narrowDock.headerMore,
        `Expected compact bottom dock only on narrow tablet 2-pane, got ${JSON.stringify(narrowDock)}`,
      );
      await assertNoHorizontalOverflow(cdp, 'tablet-2pane-dark');
      await saveShot(cdp, opts.outDir, 'tablet-2pane-dark.png');

      // Bottom More button must open anchored bottom sheet (not top-right popover) on tablet
      await evalJs(cdp, `document.querySelector('[data-testid="reader-bottom-more"]').click()`);
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[role="dialog"][data-anchor="bottom"] [data-sheet-grabber="true"]'))`,
        5_000,
        'tablet bottom More sheet',
      );
      await evalJs(cdp, `document.querySelector('[role="dialog"][data-anchor="bottom"]').click()`);
      await delay(150);

      // Switch to single-pane (phone) layout in Settings
      await clickButtonByText(cdp, '[data-testid="desktop-nav-rail"]', '設定');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="settings-layout-mode-single"]'))`,
        8_000,
        'tablet Settings layout toggle',
      );
      await evalJs(cdp, `document.querySelector('[data-testid="settings-layout-mode-single"]').click()`);
      await delay(200);

      const singleSettings = await evalJs(
        cdp,
        `(() => {
          const vis = (sel) => { const el = document.querySelector(sel); return Boolean(el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0); };
          return {
            rail: vis('[data-testid="desktop-nav-rail"]'),
            bottomNav: vis('[data-testid="mobile-bottom-nav"]'),
            layoutRow: vis('[data-testid="settings-layout-mode-row"]'),
            widthRow: vis('[data-testid="settings-reader-width-row"]'),
          };
        })()`,
      );
      assert(
        !singleSettings.rail && singleSettings.bottomNav && singleSettings.layoutRow && singleSettings.widthRow,
        `Expected bottom nav + visible layout/width settings in tablet single-pane, got ${JSON.stringify(singleSettings)}`,
      );
      await evalJs(
        cdp,
        `document.querySelector('[data-testid="settings-layout-mode-row"]')?.scrollIntoView({ block: 'center' })`,
      );
      await delay(100);
      await saveShot(cdp, opts.outDir, 'tablet-single-settings-dark.png');

      // Navigate back to 熱門 -> verify full-width list -> open article -> full-width reader with back button + compact dock
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '熱門');
      await waitUntil(
        cdp,
        `(() => { const el = document.querySelector('[data-testid="article-list-pane"]'); return Boolean(el && el.getBoundingClientRect().width >= 700); })()`,
        8_000,
        'tablet single-pane full-width list',
      );
      await delay(200);
      await saveShot(cdp, opts.outDir, 'tablet-single-list-dark.png');
      const clickedKey = await evalJs(
        cdp,
        `(() => { const row = document.querySelector('[data-testid="article-list-scroll"] button[data-article-key]:not([disabled])'); if (!row) return null; const k = row.getAttribute('data-article-key'); row.click(); return k; })()`,
      );
      assert(Boolean(clickedKey), 'Expected at least one clickable article row in tablet single-pane list');
      await waitUntil(
        cdp,
        `(() => { const back = document.querySelector('[aria-label="返回列表"]'); return Boolean(back && back.getBoundingClientRect().height > 0 && document.querySelector('[data-testid="reader-mobile-bottom-actions"]') && !document.querySelector('[data-testid="reader-swipe-scrim"]')); })()`,
        12_000,
        'tablet single-pane reader',
      );
      await delay(100);

      const singleReader = await evalJs(
        cdp,
        `(() => {
          const vis = (sel) => { const el = document.querySelector(sel); return Boolean(el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0); };
          return {
            readerW: document.querySelector('[data-testid="article-reader-pane"]').getBoundingClientRect().width,
            backBtn: vis('[aria-label="返回列表"]'),
            mobileDock: vis('[data-testid="reader-mobile-bottom-actions"]'),
            desktopJump: vis('[data-testid="reader-desktop-jump-actions"]'),
            headerMore: vis('[data-testid="reader-header-more"]'),
            bottomNav: vis('[data-testid="mobile-bottom-nav"]'),
          };
        })()`,
      );
      assert(
        singleReader.readerW >= 700 &&
          singleReader.backBtn &&
          singleReader.mobileDock &&
          !singleReader.desktopJump &&
          !singleReader.headerMore &&
          !singleReader.bottomNav,
        `Expected full-width single-pane tablet reader with back button + compact dock only, got ${JSON.stringify(singleReader)}`,
      );
      await assertNoHorizontalOverflow(cdp, 'tablet-single-reader-dark');
      await saveShot(cdp, opts.outDir, 'tablet-single-reader-dark.png');

      // Tapping back returns cleanly to the full-width list
      await evalJs(cdp, `document.querySelector('[aria-label="返回列表"]').click()`);
      await waitUntil(
        cdp,
        `(() => { const el = document.querySelector('[data-testid="article-list-pane"]'); return Boolean(el && el.getBoundingClientRect().width >= 700 && getComputedStyle(document.querySelector('[data-testid="article-reader-pane"]')).display === 'none'); })()`,
        5_000,
        'tablet single-pane back to list',
      );
    });

    await runCheck('iOS Regular & Duo outer root font-size scales with Dynamic Type (D6)', async () => {
      const sizes = await evalJs(
        cdp,
        `(() => {
          const root = document.documentElement;
          const prevPlatform = root.getAttribute('data-platform');
          const prevH = root.getAttribute('data-ios-h-size-class');
          const prevVbar = root.getAttribute('data-ios-vertical-bar-edge');
          const prevVar = root.style.getPropertyValue('--ios-root-font-size');
          try {
            root.setAttribute('data-platform', 'ios');
            root.style.setProperty('--ios-root-font-size', '20px');
            root.setAttribute('data-ios-h-size-class', 'regular');
            root.removeAttribute('data-ios-vertical-bar-edge');
            const regularPx = parseFloat(getComputedStyle(root).fontSize);
            root.removeAttribute('data-ios-h-size-class');
            root.setAttribute('data-ios-vertical-bar-edge', 'trailing');
            const duoOuterPx = parseFloat(getComputedStyle(root).fontSize);
            return { regularPx, duoOuterPx };
          } finally {
            if (prevPlatform === null) root.removeAttribute('data-platform'); else root.setAttribute('data-platform', prevPlatform);
            if (prevH === null) root.removeAttribute('data-ios-h-size-class'); else root.setAttribute('data-ios-h-size-class', prevH);
            if (prevVbar === null) root.removeAttribute('data-ios-vertical-bar-edge'); else root.setAttribute('data-ios-vertical-bar-edge', prevVbar);
            if (prevVar) root.style.setProperty('--ios-root-font-size', prevVar); else root.style.removeProperty('--ios-root-font-size');
          }
        })()`,
      );
      assert(sizes.regularPx > 16 && sizes.regularPx <= 19.5, `Expected iOS regular fontSize in (16, 19.5], got ${JSON.stringify(sizes)}`);
      assert(sizes.duoOuterPx > 17 && sizes.duoOuterPx <= 19, `Expected iOS Duo outer fontSize in (17, 19], got ${JSON.stringify(sizes)}`);
    });

    // Guard missing/unknown board in demo mode renders cleanly without console.error or overflow.
    await runCheck('Mobile Dark: Unknown board shows graceful notice without overflow or crash', async () => {
      await setViewport(cdp, 390, 844, 2, true);
      await navigateHash(cdp, '#/NoSuchDemoBoard999');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="article-list-error"]'))`,
        8_000,
        'article-list-error for unknown demo board',
      );
      await assertNoHorizontalOverflow(cdp, 'mobile-unknown-board-error');
    });

    await runCheck('Zero runtime console.error & uncaught page exceptions', async () => {
      assert(consoleErrors.length === 0, `console.error (${consoleErrors.length}):\n${consoleErrors.join('\n')}`);
      assert(pageErrors.length === 0, `pageerror (${pageErrors.length}):\n${pageErrors.join('\n')}`);
    });

    await runCheck('Tier 0 telemetry: zero overflow, clippedPanes, or truncated placeholders across all screens', async () => {
      const summary = {
        screens: telemetryEntries.length,
        overflowCount: telemetryEntries.filter((e) => e.overflow).length,
        clippedPaneCount: telemetryEntries.reduce((n, e) => n + e.clippedPanes.length, 0),
        truncatedPlaceholderCount: telemetryEntries.reduce((n, e) => n + e.truncatedPlaceholders.length, 0),
        truncatedPillCount: telemetryEntries.reduce((n, e) => n + e.truncatedPills.length, 0),
        smallTouchTargetCount: telemetryEntries.reduce((n, e) => n + e.smallTouchTargets.length, 0),
        lingeringAnimationCount: telemetryEntries.reduce((n, e) => n + e.lingeringAnimations.length, 0),
      };
      writeFileSync(
        join(opts.outDir, 'telemetry.json'),
        `${JSON.stringify({ generatedAt: new Date().toISOString(), summary, screens: telemetryEntries }, null, 2)}\n`,
        'utf8',
      );
      const badOverflow = telemetryEntries.filter((e) => e.overflow).map((e) => e.screen);
      const badClip = telemetryEntries.filter((e) => e.clippedPanes.length > 0).map((e) => `${e.screen}(${e.clippedPanes.join(',')})`);
      const badPh = telemetryEntries.filter((e) => e.truncatedPlaceholders.length > 0).map((e) => `${e.screen}(${JSON.stringify(e.truncatedPlaceholders)})`);
      assert(badOverflow.length === 0, `Overflow screens: ${badOverflow.join(', ')}`);
      assert(badClip.length === 0, `Clipped panes: ${badClip.join(', ')}`);
      assert(badPh.length === 0, `Truncated placeholders: ${badPh.join(', ')}`);
    });
  } finally {
    cdp?.close();
    await new Promise((res) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        res();
      };
      if (chromeProc.exitCode !== null || chromeProc.killed) {
        finish();
        return;
      }
      const killTimer = setTimeout(() => {
        try {
          chromeProc.kill('SIGKILL');
        } catch {}
        finish();
      }, 3000);
      chromeProc.once('exit', () => {
        clearTimeout(killTimer);
        finish();
      });
      try {
        chromeProc.kill('SIGTERM');
      } catch {
        clearTimeout(killTimer);
        finish();
      }
    });
    await new Promise((r) => server.close(r));
    try {
      rmSync(tempProfile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // ignore lingering OS temp lock
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  console.log(
    `\n[verify:ui] ${passed}/${results.length} passed, ${failed} failed (shots=${totalShots} in ${totalShotMs}ms, telemetry=${totalTelemetryMs}ms). Screenshots: ${opts.outDir}`,
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[verify:ui] Fatal error:', err);
  process.exit(1);
});

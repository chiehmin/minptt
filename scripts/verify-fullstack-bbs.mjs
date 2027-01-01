#!/usr/bin/env node
// Full-stack Chrome CDP + real Docker `pttbbs` + stale-cache mock `www.ptt.cc` E2E verifier.
//
// Exercises the exact end-to-end T0-3 / T0-4 user journey in a real headless browser
// against the production Web PWA bundle (`dist/`):
//   1. Log in to the real isolated Docker `pttbbs` container (127.0.0.1:3023) via the UI.
//   2. Publish a brand-new article on `TestClassic` and confirm immediate optimistic list
//      insertion above the pinned notice while `/api/boards/TestClassic/articles` is still stale.
//   3. Immediately open the article while `/api/boards/TestClassic/articles/:id` returns HTTP 404
//      and confirm the optimistic body renders without showing a "not found" error.
//   4. Immediately send a push through the quick-push bar into real Docker `pttbbs`.
//   5. Flip the mock article endpoint to HTTP 200 (with the synced push), refresh, and assert
//      zero duplicate pushes.
//   6. Delete the article via Reader More -> 2-step confirmation in real Docker `pttbbs`.
//   7. While `/api/boards/TestClassic/articles` remains STALE (still returning the original
//      non-deleted row), confirm `(本文已被刪除)` appears immediately, survives manual refresh,
//      survives a full page reload (`localStorage` persistence), and does not duplicate once the
//      mock server catches up with a deleted row.
//
// Security invariants:
// - Strictly opt-in (`PTT_DOCKER_BBS_TEST=1`) and strictly loopback-only.
// - Never modifies `server/wsRelay.ts`, `src/bbs/liveGuard.ts`, or native allowlists.
// - Blocks every non-loopback network request via CDP `Fetch` interception (0 PTT hits).
//
// Usage:
//   PTT_DOCKER_BBS_TEST=1 node scripts/verify-fullstack-bbs.mjs
//   PTT_DOCKER_BBS_TEST=1 node scripts/verify-fullstack-bbs.mjs --skip-build

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import NodeWebSocket, { WebSocketServer } from 'ws';
import {
  CdpClient,
  DEFAULT_MIME_TYPES,
  delay,
  evalJs,
  findChrome,
  launchChrome,
  screenshotPng,
  setViewport,
  waitForDebugger,
  waitUntil,
} from './lib/cdp.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DIST_DIR = join(REPO_ROOT, 'dist');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const PROFILE = (process.env.PTT_DOCKER_BBS_PROFILE || 'classic').trim().toLowerCase();
const IS_NEST = PROFILE === 'nest';
const TCP_HOST = (process.env.PTT_DOCKER_BBS_HOST || '127.0.0.1').trim();
const TCP_PORT = Number(process.env.PTT_DOCKER_BBS_PORT || '3023');
const USER1 = (process.env.PTT_TEST_USER1 || 'tester12char').trim();
const PASS1 = process.env.PTT_TEST_PASS1 || 'ptt1234';

const PINNED_NOTICE = {
  id: 'M.1700000001.A.001',
  board: 'TestClassic',
  title: '[公告] 置底公告對照（不可誤抓）',
  category: '公告',
  cleanTitle: '置底公告對照（不可誤抓）',
  isReply: false,
  author: 'SYSOP',
  date: '12/01',
  pushRaw: 'M',
  pushScore: 0,
  url: 'https://www.ptt.cc/bbs/TestClassic/M.1700000001.A.001.html',
  aid: '#1bPin001',
  isPinned: true,
  isDeleted: false,
};

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function deriveAid(articleId) {
  const m = /^([MG])\.(\d+)\.A\.([0-9A-Fa-f]{3})$/.exec(articleId);
  assert(m, `Cannot derive #AID from ${articleId}`);
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';
  const typeBits = m[1] === 'M' ? 0n : 1n;
  const tsBits = BigInt(Number.parseInt(m[2], 10)) & 0xffffffffn;
  const randBits = BigInt(Number.parseInt(m[3], 16)) & 0xfffn;
  let val = (typeBits << 44n) | (tsBits << 12n) | randBits;
  let chars = '';
  for (let i = 0; i < 8; i++) {
    chars = alphabet[Number(val & 0x3fn)] + chars;
    val >>= 6n;
  }
  return `#${chars}`;
}

function assertLoopbackHost(host) {
  if (!LOOPBACK_HOSTS.has(host.toLowerCase())) {
    throw new Error(`Refusing non-loopback host "${host}" in full-stack Docker E2E.`);
  }
}

function parseArgs(argv) {
  const opts = {
    skipBuild: false,
    outDir: join(REPO_ROOT, 'artifacts/fullstack-bbs'),
    chrome: process.env.CHROME_PATH || null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--skip-build') opts.skipBuild = true;
    else if (a === '--out-dir' && i + 1 < argv.length) opts.outDir = resolve(argv[++i]);
    else if (a === '--chrome' && i + 1 < argv.length) opts.chrome = argv[++i];
  }
  return opts;
}

async function waitForTcpReady(host, port, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise((resolveReady) => {
      const sock = net.createConnection({ host, port });
      sock.once('connect', () => {
        sock.destroy();
        resolveReady(true);
      });
      sock.once('error', () => {
        sock.destroy();
        resolveReady(false);
      });
    });
    if (ok) return;
    await delay(250);
  }
  throw new Error(`Docker pttbbs TCP endpoint ${host}:${port} is not reachable after ${timeoutMs}ms.`);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function startFullStackServer(state) {
  const activeTcp = new Set();
  const wss = new WebSocketServer({ noServer: true });

  wss.on('connection', (ws) => {
    const tcp = net.createConnection({ host: TCP_HOST, port: TCP_PORT });
    activeTcp.add(tcp);
    tcp.setNoDelay(true);
    const pending = [];
    let ready = false;

    tcp.on('connect', () => {
      ready = true;
      for (const chunk of pending.splice(0, pending.length)) tcp.write(chunk);
    });
    tcp.on('data', (chunk) => {
      if (ws.readyState === NodeWebSocket.OPEN) ws.send(chunk);
    });
    const closeWs = () => {
      activeTcp.delete(tcp);
      if (ws.readyState === NodeWebSocket.OPEN || ws.readyState === NodeWebSocket.CONNECTING) {
        ws.close();
      }
    };
    tcp.on('close', closeWs);
    tcp.on('error', closeWs);

    ws.on('message', (data) => {
      const buf = Buffer.isBuffer(data)
        ? data
        : data instanceof ArrayBuffer
          ? Buffer.from(data)
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(String(data), 'utf8');
      if (ready && !tcp.destroyed) tcp.write(buf);
      else if (!tcp.destroyed) pending.push(buf);
    });
    ws.on('close', () => {
      if (!tcp.destroyed) tcp.end();
    });
    ws.on('error', () => {
      if (!tcp.destroyed) tcp.destroy();
    });
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    if (pathname === '/api/health') {
      sendJson(res, 200, { ok: true, name: 'MinPtt Full-Stack Test Relay' });
      return;
    }
    if (pathname === '/api/boards/hot') {
      sendJson(res, 200, {
        boards: [
          { name: 'TestClassic', nuser: 1, nuserRaw: '1', className: 'TEST', title: 'Classic E2E' },
          ...(IS_NEST
            ? [{ name: 'TestNest', nuser: 1, nuserRaw: '1', className: 'TEST', title: 'Nest E2E' }]
            : []),
        ],
      });
      return;
    }
    if (pathname === '/api/articles/hot') {
      sendJson(res, 200, {
        mode: 'all',
        articles: [],
        scannedBoards: ['TestClassic'],
        skippedOver18Boards: [],
        failedBoards: [],
        updatedAt: Date.now(),
      });
      return;
    }

    const pollMatch = /^\/api\/boards\/([^/]+)\/articles\/([^/]+)\/poll$/.exec(pathname);
    if (pollMatch) {
      sendJson(res, 200, { status: 'idle', totalPushes: state.syncedPushes.length });
      return;
    }

    const articleMatch = /^\/api\/boards\/([^/]+)\/articles\/([^/]+)$/.exec(pathname);
    if (articleMatch) {
      const board = decodeURIComponent(articleMatch[1]);
      const articleId = decodeURIComponent(articleMatch[2]);
      if (board.toLowerCase() === 'testclassic' && articleId === state.publishedId) {
        state.articleFetches += 1;
        if (state.articleMode === '404') {
          sendJson(res, 404, { error: '文章不存在或已被刪除' });
          return;
        }
        sendJson(res, 200, {
          id: articleId,
          board: 'TestClassic',
          aid: state.publishedAid,
          author: `${USER1} (Tester12)`,
          authorId: USER1,
          title: state.publishedTitle,
          category: null,
          cleanTitle: state.publishedTitle,
          date: 'Thu Dec 31 18:30:00 2026',
          url: `https://www.ptt.cc/bbs/TestClassic/${articleId}.html`,
          lines: [
            { segments: [{ type: 'text', text: state.bodyLine1 }] },
            { segments: [{ type: 'text', text: state.bodyLine2 }] },
          ],
          pushes: state.syncedPushes,
          media: [],
          stats: {
            total: state.syncedPushes.length,
            push: 0,
            boo: 0,
            arrow: state.syncedPushes.length,
            score: 0,
          },
          hasAnsiArt: false,
          commentMode: 'legacy',
        });
        return;
      }
      if (board.toLowerCase() === 'testnest' && articleId === state.nestId) {
        sendJson(res, 200, {
          id: articleId,
          board: 'TestNest',
          aid: state.nestAid,
          author: `${USER1} (Tester12)`,
          authorId: USER1,
          title: state.nestTitle,
          category: null,
          cleanTitle: state.nestTitle,
          date: 'Thu Dec 31 18:31:00 2026',
          url: `https://www.ptt.cc/bbs/TestNest/${articleId}.html`,
          lines: [{ segments: [{ type: 'text', text: state.nestBody }] }],
          pushes: [],
          media: [],
          stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
          hasAnsiArt: false,
          commentMode: 'nest',
          rating: { enabled: true, upvotes: 0, downvotes: 0, score: 0, myVote: 0, commentCount: 0 },
        });
        return;
      }
      sendJson(res, 404, { error: '文章不存在或已被刪除' });
      return;
    }

    const boardMatch = /^\/api\/boards\/([^/]+)\/articles$/.exec(pathname);
    if (boardMatch) {
      const board = decodeURIComponent(boardMatch[1]);
      if (board.toLowerCase() === 'testclassic') {
        state.boardFetches += 1;
        sendJson(res, 200, {
          board: 'TestClassic',
          page: 1,
          prevPage: null,
          nextPage: null,
          query: null,
          articles: state.boardArticles,
          pinnedArticles: [PINNED_NOTICE],
        });
        return;
      }
      if (board.toLowerCase() === 'testover18') {
        const confirmed = url.searchParams.get('over18') === '1';
        if (!confirmed) {
          sendJson(res, 200, {
            board: 'TestOver18',
            page: 1,
            prevPage: null,
            nextPage: null,
            query: null,
            articles: [],
            pinnedArticles: [],
            requiresOver18: true,
          });
          return;
        }
        state.over18Fetches += 1;
        sendJson(res, 200, {
          board: 'TestOver18',
          page: 1,
          prevPage: null,
          nextPage: null,
          query: null,
          articles: [
            {
              id: 'M.1798300099.A.18A',
              board: 'TestOver18',
              title: '[測試] Over18 已通過測試',
              category: '測試',
              cleanTitle: 'Over18 已通過測試',
              isReply: false,
              author: USER1,
              date: '12/31',
              pushRaw: '1',
              pushScore: 1,
              url: 'https://www.ptt.cc/bbs/TestOver18/M.1798300099.A.18A.html',
              aid: deriveAid('M.1798300099.A.18A'),
              isPinned: false,
              isDeleted: false,
            },
          ],
          pinnedArticles: [],
        });
        return;
      }
      sendJson(res, 200, {
        board,
        page: 1,
        prevPage: null,
        nextPage: null,
        query: null,
        articles: [],
        pinnedArticles: [],
      });
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Not found in full-stack E2E mock' });
      return;
    }

    // Static PWA files with SPA fallback to dist/index.html.
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    let filePath = resolve(DIST_DIR, rel);
    if (!filePath.startsWith(DIST_DIR) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
      filePath = join(DIST_DIR, 'index.html');
    }
    const ext = extname(filePath);
    res.writeHead(200, {
      'Content-Type': DEFAULT_MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' || rel === 'sw.js' ? 'no-store' : 'public, max-age=60',
    });
    res.end(readFileSync(filePath));
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/api/ws/bbs') {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
      return;
    }
    socket.destroy();
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const addr = server.address();
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    close: async () => {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      for (const tcp of activeTcp) {
        try {
          tcp.destroy();
        } catch {
          // ignore
        }
      }
      await new Promise((r) => server.close(() => r()));
    },
  };
}

async function setInputValue(cdp, selector, value) {
  const ok = await evalJs(
    cdp,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      el.focus();
      setter.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`,
  );
  assert(ok, `Input selector not found: ${selector}`);
}

async function clickSelector(cdp, selector) {
  const ok = await evalJs(
    cdp,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.click();
      return true;
    })()`,
  );
  assert(ok, `Click selector not found: ${selector}`);
}

async function clickButtonByText(cdp, rootSelector, text, { exact = false } = {}) {
  const ok = await evalJs(
    cdp,
    `(() => {
      const root = ${rootSelector ? `document.querySelector(${JSON.stringify(rootSelector)})` : 'document'};
      if (!root) return false;
      const target = ${JSON.stringify(text)};
      const btn = Array.from(root.querySelectorAll('button')).find((b) => {
        const t = (b.textContent || '').trim();
        return ${exact ? 't === target' : 't.includes(target)'};
      });
      if (!btn || btn.disabled) return false;
      btn.click();
      return true;
    })()`,
  );
  assert(ok, `Button "${text}" not found or disabled (root=${rootSelector || 'document'})`);
}

async function saveShot(cdp, outDir, name) {
  try {
    mkdirSync(outDir, { recursive: true });
    const buf = await screenshotPng(cdp);
    writeFileSync(join(outDir, name), buf);
  } catch {
    // best effort
  }
}

async function waitForPoll(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await delay(100);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

async function main() {
  if (process.env.PTT_DOCKER_BBS_TEST !== '1') {
    console.log('[verify:fullstack] Skipped (set PTT_DOCKER_BBS_TEST=1 with Docker pttbbs running).');
    return;
  }
  assertLoopbackHost(TCP_HOST);
  const opts = parseArgs(process.argv.slice(2));
  const chromeBin = findChrome(opts.chrome);
  assert(chromeBin, 'Chrome/Chromium binary not found. Set CHROME_PATH.');

  if (!opts.skipBuild) {
    console.log('[verify:fullstack] Building Web PWA bundle (`npm run build:web`)...');
    execFileSync('npm', ['run', 'build:web'], {
      cwd: REPO_ROOT,
      env: { ...process.env, VITE_DISABLE_ANALYTICS: 'true' },
      stdio: 'inherit',
    });
  }
  assert(existsSync(join(DIST_DIR, 'index.html')), `Missing ${join(DIST_DIR, 'index.html')}`);

  await waitForTcpReady(TCP_HOST, TCP_PORT);
  mkdirSync(opts.outDir, { recursive: true });

  const state = {
    publishedId: null,
    publishedAid: null,
    publishedTitle: '全端樂觀同步測試',
    editedTitle: '全端編輯後標題',
    bodyLine1: '全端第一行內文',
    bodyLine2: '全端第二行內文',
    editedBodyLine1: '全端編輯後第一行',
    editedBodyLine2: '全端編輯後第二行',
    pushText: '全端即時推文一',
    boardArticles: [],
    syncedPushes: [],
    articleMode: '404',
    boardFetches: 0,
    articleFetches: 0,
    over18Fetches: 0,
    nestId: null,
    nestAid: null,
    nestTitle: '全端巢狀留言測試',
    nestBody: '驗證 CONFIG_NEST 多行留言與獨立評分。',
    nestCommentLine1: '全端巢狀第一行',
    nestCommentLine2: '全端巢狀第二行',
  };

  const server = await startFullStackServer(state);
  const userDataDir = mkdtempSync(join(tmpdir(), 'minptt-fullstack-chrome-'));
  let chromeProc = null;
  let cdp = null;
  const consoleErrors = [];
  const pageErrors = [];

  try {
    const launched = await launchChrome(chromeBin, userDataDir);
    chromeProc = launched.proc;
    const pageTarget = await waitForDebugger(launched.port);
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
    await setViewport(cdp, 390, 844, 2, true);

    cdp.on('Fetch.requestPaused', async (ev) => {
      const reqUrl = ev.request?.url || '';
      const allowed = reqUrl.startsWith(`${server.origin}/`) || reqUrl === server.origin;
      try {
        if (allowed) {
          await cdp.send('Fetch.continueRequest', { requestId: ev.requestId });
        } else {
          await cdp.send('Fetch.failRequest', { requestId: ev.requestId, errorReason: 'BlockedByClient' });
        }
      } catch {
        // ignore closed target races
      }
    });

    cdp.on('Runtime.consoleAPICalled', (ev) => {
      if (ev.type !== 'error') return;
      const text = (ev.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
      if (state.articleMode === '404' && text.includes('404')) return;
      consoleErrors.push(text);
    });
    cdp.on('Runtime.exceptionThrown', (ev) => {
      pageErrors.push(ev.exceptionDetails?.text || 'uncaught exception');
    });

    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { localStorage.setItem('minptt_analytics_opt_out', '1'); } catch {}`,
    });

    let passedSteps = 0;
    const step = async (name, fn) => {
      const t0 = Date.now();
      await fn();
      passedSteps += 1;
      console.log(`  PASS  ${name} (${Date.now() - t0}ms)`);
    };

    console.log(`[verify:fullstack] Running Chrome CDP against ${server.origin} -> ${TCP_HOST}:${TCP_PORT}`);

    await step('1. Load PWA and log in to real Docker pttbbs via UI', async () => {
      await cdp.send('Page.navigate', { url: `${server.origin}/#/TestClassic` });
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="mobile-bottom-nav"]'))`,
        15_000,
        'mobile bottom nav',
      );
      await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '設定');
      await waitUntil(
        cdp,
        `(document.body.textContent || '').includes('尚未登入 PTT')`,
        10_000,
        'SettingsPanel logged-out card',
      );
      await clickButtonByText(cdp, null, '登入', { exact: true });
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('input[placeholder="輸入你的 PTT 帳號"]'))`,
        10_000,
        'LoginModal username input',
      );
      await setInputValue(cdp, 'input[placeholder="輸入你的 PTT 帳號"]', USER1);
      await evalJs(
        cdp,
        `(() => { const cb = document.querySelector('[data-testid="login-accept-terms-checkbox"]'); if (cb && !cb.checked) cb.click(); })()`,
      );

      // Verify wrong-password submission surfaces an error quickly without closing LoginModal.
      await setInputValue(cdp, 'input[placeholder="輸入密碼"]', 'badpw99');
      await clickButtonByText(cdp, null, '登入 PTT');
      await waitUntil(
        cdp,
        `(() => {
          const dlg = document.querySelector('[role="dialog"]');
          if (!dlg || !dlg.querySelector('input[placeholder="輸入密碼"]')) return false;
          const txt = dlg.textContent || '';
          return /密碼不對|密碼錯誤|無此帳號|登入失敗/.test(txt);
        })()`,
        15_000,
        'wrong-password error inside LoginModal',
      );

      await setInputValue(cdp, 'input[placeholder="輸入密碼"]', PASS1);
      await clickButtonByText(cdp, null, '登入 PTT');
      await waitUntil(
        cdp,
        `!document.querySelector('input[placeholder="輸入你的 PTT 帳號"]') && (document.body.textContent || '').includes(${JSON.stringify(USER1)})`,
        15_000,
        'authenticated UI state',
      );
      // Web PWA hides the native-only daily auto-login switch, while showing the recorded last-connected row (#97).
      const webDailyCheck = await evalJs(
        cdp,
        `({
          hasDailyToggle: Boolean(document.querySelector('[data-testid="settings-daily-auto-login-row"]')),
          lastConnectedText: document.querySelector('[data-testid="settings-ptt-last-connected"]')?.textContent || '',
        })`,
      );
      assert(!webDailyCheck.hasDailyToggle, 'Web PWA must hide native-only daily auto-login toggle (#97)');
      assert(
        webDailyCheck.lastConnectedText.includes('上次連線：'),
        `Expected last-connected row after Docker login, got "${webDailyCheck.lastConnectedText}"`,
      );
    });

    await step('2. Publish post on TestClassic & verify immediate optimistic list row (stale board API)', async () => {
      await evalJs(cdp, `window.location.hash = '#/TestClassic'; true`);
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('button[aria-label="發表文章"]'))`,
        10_000,
        'TestClassic compose button',
      );
      await clickSelector(cdp, 'button[aria-label="發表文章"]');
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('input[placeholder="輸入文章標題..."]'))`,
        10_000,
        'PostComposerModal title input',
      );
      await setInputValue(cdp, 'input[placeholder="輸入文章標題..."]', state.publishedTitle);
      await setInputValue(
        cdp,
        'textarea[placeholder^="輸入文章內文"]',
        `${state.bodyLine1}\n${state.bodyLine2}`,
      );
      // Verify composer draft survives closing & reopening on the same board (T1-3).
      await delay(150);
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
      await waitUntil(
        cdp,
        `!document.querySelector('input[placeholder="輸入文章標題..."]')`,
        6_000,
        'PostComposerModal closed to verify draft persistence',
      );
      await clickSelector(cdp, 'button[aria-label="發表文章"]');
      await waitUntil(
        cdp,
        `document.querySelector('input[placeholder="輸入文章標題..."]')?.value === ${JSON.stringify(state.publishedTitle)} && (document.querySelector('textarea[placeholder^="輸入文章內文"]')?.value || '').includes(${JSON.stringify(state.bodyLine2)})`,
        8_000,
        'PostComposerModal draft restored after reopen',
      );
      await clickButtonByText(cdp, '[role="dialog"]', '發表');
      await waitUntil(
        cdp,
        `(() => {
          if (document.querySelector('input[placeholder="輸入文章標題..."]')) return false;
          const rows = Array.from(document.querySelectorAll('[data-article-key^="TestClassic:"]'));
          return rows.some((r) => (r.textContent || '').includes(${JSON.stringify(state.publishedTitle)}));
        })()`,
        20_000,
        'optimistic post row in TestClassic',
      );

      assert(state.boardArticles.length === 0, 'Mock board API must still be empty when optimistic row appears');
      const captured = await evalJs(
        cdp,
        `(() => {
          const row = Array.from(document.querySelectorAll('[data-article-key^="TestClassic:"]')).find((r) =>
            (r.textContent || '').includes(${JSON.stringify(state.publishedTitle)}),
          );
          if (!row) return null;
          const key = row.getAttribute('data-article-key') || '';
          return { key, id: key.replace(/^TestClassic:/, '') };
        })()`,
      );
      assert(captured && /^M\.\d+\.A\.[0-9A-F]{3}$/.test(captured.id), `Unexpected captured article id: ${JSON.stringify(captured)}`);
      state.publishedId = captured.id;
    });

    await step('3. Open newly published post while article API returns HTTP 404 (optimistic body renders)', async () => {
      await clickSelector(cdp, `[data-article-key="TestClassic:${state.publishedId}"]`);
      await waitUntil(
        cdp,
        `(() => {
          const art = document.querySelector('article');
          return Boolean(art && (art.textContent || '').includes(${JSON.stringify(state.bodyLine1)}));
        })()`,
        10_000,
        'optimistic article body rendered',
      );
      await waitForPoll(() => state.articleFetches >= 1, 8_000, 'HTTP 404 article fetch');
      await delay(300);
      const readerText = await evalJs(cdp, `document.body.textContent || ''`);
      assert(readerText.includes(state.bodyLine1), 'Optimistic body vanished after HTTP 404');
      assert(!readerText.includes('文章不存在或已被刪除'), 'False 404 error shown for freshly published post');
      const aidMatch = /#[0-9A-Za-z_-]{8}/.exec(
        await evalJs(cdp, `document.querySelector('article')?.textContent || ''`),
      );
      if (aidMatch) {
        state.publishedAid = aidMatch[0];
      } else {
        state.publishedAid = deriveAid(state.publishedId);
      }
      await saveShot(cdp, opts.outDir, '01-optimistic-404.png');
    });

    await step('4. Send push immediately on brand-new post against real Docker pttbbs', async () => {
      const inputSel = '[data-testid="quick-push-input"], [data-testid="nest-comment-input"]';
      const submitSel = '[data-testid="quick-push-submit"], [data-testid="nest-comment-submit"]';
      await waitUntil(cdp, `Boolean(document.querySelector(${JSON.stringify(inputSel)}))`, 8_000, 'quick push input');

      // Verify expanded classic QuickPushBar toolbar stays on a single row at 390px under iOS 18.5px root.
      const hasLegacyInput = await evalJs(
        cdp,
        `Boolean(document.querySelector('[data-testid="quick-push-input"]'))`,
      );
      if (hasLegacyInput) {
        const prevPlatform = await evalJs(
          cdp,
          `(() => { const p = document.documentElement.getAttribute('data-platform'); document.documentElement.setAttribute('data-platform', 'ios'); return p; })()`,
        );
        try {
          for (const [label, sample] of [
            ['empty', ''],
            ['1-char', '推'],
            ['2-line', '一二三四五六七八九十一二三四五六七八九十'],
            ['10-line', [...Array.from({ length: 9 }, (_, i) => `第${i}行`), '一二三四五六七八九十一二三四五六1'].join('\n')],
          ]) {
            await setInputValue(cdp, '[data-testid="quick-push-input"]', sample);
            await delay(120);
            const metrics = await evalJs(
              cdp,
              `(() => {
                const rootPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 0;
                const sel = document.querySelector('[data-testid="legacy-push-type-selector"]')?.getBoundingClientRect();
                const sub = document.querySelector('[data-testid="quick-push-submit"]')?.getBoundingClientRect();
                return {
                  rootPx,
                  selTop: sel ? Math.round(sel.top + sel.height / 2) : null,
                  selLeft: sel ? sel.left : null,
                  subTop: sub ? Math.round(sub.top + sub.height / 2) : null,
                  subRight: sub ? sub.right : null,
                };
              })()`,
            );
            assert(
              metrics.selTop !== null &&
                metrics.subTop !== null &&
                Math.abs(metrics.selTop - metrics.subTop) <= 4 &&
                metrics.selLeft >= -0.5 &&
                metrics.subRight <= 390.5,
              `QuickPushBar toolbar wrapped/overflowed on iOS 18.5px (${label}): ${JSON.stringify(metrics)}`,
            );
          }
          await saveShot(cdp, opts.outDir, '01b-quickpush-ios-18.5px.png');
        } finally {
          await evalJs(
            cdp,
            prevPlatform === null
              ? `document.documentElement.removeAttribute('data-platform'); true`
              : `document.documentElement.setAttribute('data-platform', ${JSON.stringify(prevPlatform)}); true`,
          );
          await delay(80);
        }
      }

      await setInputValue(cdp, inputSel, state.pushText);
      await delay(100);
      await clickSelector(cdp, submitSel);
      await waitUntil(
        cdp,
        `(() => {
          const input = document.querySelector(${JSON.stringify(inputSel)});
          const container = document.querySelector('[data-testid="push-list-container"]');
          return Boolean(input && input.value === '' && container && (container.textContent || '').includes(${JSON.stringify(state.pushText)}));
        })()`,
        20_000,
        'immediate push rendered & input cleared',
      );
    });

    await step('5. HTTP 200 catch-up refresh keeps body & does not duplicate push', async () => {
      const summary = {
        id: state.publishedId,
        board: 'TestClassic',
        title: state.publishedTitle,
        category: null,
        cleanTitle: state.publishedTitle,
        isReply: false,
        author: USER1,
        date: '12/31',
        pushRaw: '1',
        pushScore: 0,
        url: `https://www.ptt.cc/bbs/TestClassic/${state.publishedId}.html`,
        aid: state.publishedAid,
        isPinned: false,
        isDeleted: false,
      };
      state.boardArticles = [summary];
      state.syncedPushes = [
        {
          floor: 1,
          tag: '→',
          userId: USER1,
          content: state.pushText,
          segments: [{ type: 'text', text: state.pushText }],
          ipDatetime: '12/31 18:30',
          isOp: true,
          media: [],
          mode: 'legacy',
        },
      ];
      state.articleMode = '200';

      const prevFetches = state.articleFetches;
      await clickSelector(cdp, '[data-testid="reader-bottom-refresh"]');
      await waitForPoll(() => state.articleFetches > prevFetches, 8_000, 'HTTP 200 article refresh');
      await delay(400);
      const counts = await evalJs(
        cdp,
        `(() => {
          const art = document.querySelector('article')?.textContent || '';
          const pushes = document.querySelector('[data-testid="push-list-container"]')?.textContent || '';
          const pushMatches = pushes.split(${JSON.stringify(state.pushText)}).length - 1;
          return { hasBody: art.includes(${JSON.stringify(state.bodyLine1)}), pushMatches };
        })()`,
      );
      assert(counts.hasBody, 'Body missing after HTTP 200 refresh');
      assert(counts.pushMatches === 1, `Expected push exactly once after refresh, got ${counts.pushMatches}`);
    });

    await step('5b. Edit title & body via Reader More in real Docker pttbbs & verify stale HTTP 200 preserves edit + push', async () => {
      await clickSelector(cdp, '[data-testid="reader-bottom-more"]');
      await waitUntil(
        cdp,
        `Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').trim() === '編輯文章')`,
        6_000,
        'Reader More 編輯文章 button',
      );
      await clickButtonByText(cdp, null, '編輯文章', { exact: true });
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[role="dialog"] input[placeholder="文章標題"]')) && Boolean(document.querySelector('[role="dialog"] textarea[placeholder="輸入修改後的文章內文..."]:not(:disabled)'))`,
        15_000,
        'PostComposerModal edit mode ready',
      );
      await setInputValue(cdp, '[role="dialog"] input[placeholder="文章標題"]', state.editedTitle);
      await setInputValue(
        cdp,
        '[role="dialog"] textarea[placeholder="輸入修改後的文章內文..."]',
        `${state.editedBodyLine1}\n${state.editedBodyLine2}`,
      );
      await clickButtonByText(cdp, '[role="dialog"]', '儲存修改');
      await waitUntil(
        cdp,
        `(() => {
          if (document.querySelector('[role="dialog"] input[placeholder="文章標題"]')) return false;
          const art = document.querySelector('article')?.textContent || '';
          return art.includes(${JSON.stringify(state.editedTitle)}) && art.includes(${JSON.stringify(state.editedBodyLine1)});
        })()`,
        25_000,
        'edited title & body rendered after save',
      );

      // Refresh while mock HTTP still serves stale pre-edit title & body -> optimistic edit overlay & push remain intact.
      const prevFetches = state.articleFetches;
      await clickSelector(cdp, '[data-testid="reader-bottom-refresh"]');
      await waitForPoll(() => state.articleFetches > prevFetches, 8_000, 'stale HTTP 200 refresh after edit');
      await delay(400);
      const afterStale = await evalJs(
        cdp,
        `(() => {
          const art = document.querySelector('article')?.textContent || '';
          const pushes = document.querySelector('[data-testid="push-list-container"]')?.textContent || '';
          return {
            hasEditedTitle: art.includes(${JSON.stringify(state.editedTitle)}),
            hasEditedBody: art.includes(${JSON.stringify(state.editedBodyLine1)}),
            pushMatches: pushes.split(${JSON.stringify(state.pushText)}).length - 1,
          };
        })()`,
      );
      assert(
        afterStale.hasEditedTitle && afterStale.hasEditedBody && afterStale.pushMatches === 1,
        `Stale HTTP 200 refresh clobbered edit or push: ${JSON.stringify(afterStale)}`,
      );
    });

    await step('6. Delete post via Reader More 2-step confirmation in real Docker pttbbs', async () => {
      await clickSelector(cdp, '[data-testid="reader-bottom-more"]');
      await waitUntil(
        cdp,
        `Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').trim() === '刪除文章')`,
        6_000,
        'Reader More 刪除文章 button',
      );
      await clickButtonByText(cdp, null, '刪除文章', { exact: true });
      await waitUntil(
        cdp,
        `Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').trim() === '確認刪除')`,
        6_000,
        '確認刪除 button',
      );
      await clickButtonByText(cdp, null, '確認刪除', { exact: true });
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="article-list-scroll"]')) && !document.querySelector('article')`,
        20_000,
        'return to TestClassic list after delete',
      );
    });

    await step('7. Tombstone persists across stale refresh, full Page.reload, and server catch-up without duplicates', async () => {
      const checkTombstone = async (label) => {
        const res = await evalJs(
          cdp,
          `(() => {
            const text = document.querySelector('[data-testid="article-list-scroll"]')?.textContent || '';
            return {
              tombstones: text.split('(本文已被刪除)').length - 1,
              hasAuthor: text.includes(${JSON.stringify(USER1)}),
              hasOriginal:
                text.includes(${JSON.stringify(state.publishedTitle)}) ||
                text.includes(${JSON.stringify(state.editedTitle)}),
            };
          })()`,
        );
        assert(
          res.tombstones === 1 && !res.hasOriginal,
          `[${label}] Expected exactly 1 tombstone and no resurrected title, got ${JSON.stringify(res)}`,
        );
      };

      // Immediately after delete (mock still returns stale non-deleted article).
      await delay(300);
      await checkTombstone('immediate');

      // Manual refresh while mock still returns stale non-deleted article.
      const bf1 = state.boardFetches;
      await clickSelector(cdp, 'button[aria-label="重新整理文章列表"]');
      await waitForPoll(() => state.boardFetches > bf1, 8_000, 'stale board refresh');
      await delay(400);
      await checkTombstone('after-stale-refresh');

      const reloadAndWait = async (timeoutMs = 15_000) => {
        await evalJs(cdp, `window.__minpttPreReload = true; true`);
        let off = null;
        let timer = null;
        const loaded = new Promise((resolve, reject) => {
          timer = setTimeout(() => {
            off?.();
            reject(new Error(`Timed out after ${timeoutMs}ms waiting for Page.loadEventFired`));
          }, timeoutMs);
          off = cdp.on('Page.loadEventFired', () => {
            clearTimeout(timer);
            off?.();
            resolve();
          });
        });
        await cdp.send('Page.reload', { ignoreCache: true });
        await loaded;
        await waitUntil(cdp, `!window.__minpttPreReload`, timeoutMs, 'fresh post-reload document');
      };

      // Full page reload (simulates app restart within 15m TTL) while mock is still stale.
      const bf2 = state.boardFetches;
      await reloadAndWait(15_000);
      await waitUntil(
        cdp,
        `Boolean(document.querySelector('[data-testid="article-list-scroll"]'))`,
        15_000,
        'TestClassic list after reload',
      );
      await waitForPoll(() => state.boardFetches > bf2, 10_000, 'board fetch after reload');
      await delay(500);
      await checkTombstone('after-reload');
      await saveShot(cdp, opts.outDir, '02-tombstone-after-reload.png');

      // Mock catches up to server-side deleted row -> still exactly 1 tombstone (no duplicate).
      state.boardArticles = [
        {
          id: state.publishedId,
          board: 'TestClassic',
          title: `(本文已被刪除) [${USER1}]`,
          category: null,
          cleanTitle: `(本文已被刪除) [${USER1}]`,
          isReply: false,
          author: '-',
          date: '12/31',
          pushRaw: '',
          pushScore: 0,
          url: '',
          aid: null,
          isPinned: false,
          isDeleted: true,
        },
      ];
      const bf3 = state.boardFetches;
      await clickSelector(cdp, 'button[aria-label="重新整理文章列表"]');
      await waitForPoll(() => state.boardFetches > bf3, 8_000, 'synced deleted board refresh');
      await delay(400);
      await checkTombstone('after-server-catchup');
    });

    await step('7b. Over-18 gate prompts once, refetches with over18=1, and persists across Page.reload', async () => {
      await evalJs(cdp, `window.location.hash = '#/TestOver18'; true`);
      await waitUntil(
        cdp,
        `Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').includes('我已年滿 18 歲'))`,
        10_000,
        'TestOver18 gate button',
      );
      const prevOver18 = state.over18Fetches;
      await clickButtonByText(cdp, null, '我已年滿 18 歲');
      await waitForPoll(() => state.over18Fetches > prevOver18, 10_000, 'TestOver18 refetch with over18=1');
      await waitUntil(
        cdp,
        `(document.querySelector('[data-testid="article-list-scroll"]')?.textContent || '').includes('Over18 已通過測試')`,
        10_000,
        'TestOver18 unlocked article row',
      );

      const prevOver18Reload = state.over18Fetches;
      await evalJs(cdp, `window.__minpttPreReload = true; true`);
      let offReload = null;
      let timerReload = null;
      const reloadDone = new Promise((resolve, reject) => {
        timerReload = setTimeout(() => {
          offReload?.();
          reject(new Error('Timed out waiting for Page.loadEventFired (Over18)'));
        }, 15_000);
        offReload = cdp.on('Page.loadEventFired', () => {
          clearTimeout(timerReload);
          offReload?.();
          resolve();
        });
      });
      await cdp.send('Page.reload', { ignoreCache: true });
      await reloadDone;
      await waitForPoll(() => state.over18Fetches > prevOver18Reload, 10_000, 'TestOver18 fetch after reload');
      await waitUntil(
        cdp,
        `!window.__minpttPreReload && (document.querySelector('[data-testid="article-list-scroll"]')?.textContent || '').includes('Over18 已通過測試')`,
        15_000,
        'TestOver18 persisted after reload',
      );
    });

    if (IS_NEST) {
      await step('8. CONFIG_NEST UI: publish on TestNest, send multiline comment, upvote, and delete', async () => {
        // Re-authenticate after Page.reload (web PWA does not persist password).
        // Never match `USER1` in document.body because the tombstone & saved ID also contain it.
        await waitUntil(
          cdp,
          `Boolean(document.querySelector('[data-testid="mobile-bottom-nav"]'))`,
          15_000,
          'mobile bottom nav before Nest step',
        );
        await clickButtonByText(cdp, '[data-testid="mobile-bottom-nav"]', '設定');
        await waitUntil(
          cdp,
          `(document.body.textContent || '').includes('尚未登入 PTT') || (document.body.textContent || '').includes('已連線')`,
          10_000,
          'SettingsPanel auth status before Nest step',
        );
        const needsLogin = await evalJs(cdp, `(document.body.textContent || '').includes('尚未登入 PTT')`);
        if (needsLogin) {
          await clickButtonByText(cdp, null, '登入', { exact: true });
          await waitUntil(
            cdp,
            `Boolean(document.querySelector('input[placeholder="輸入你的 PTT 帳號"]'))`,
            10_000,
            'LoginModal username input (Nest)',
          );
          await setInputValue(cdp, 'input[placeholder="輸入你的 PTT 帳號"]', USER1);
          await setInputValue(cdp, 'input[placeholder="輸入密碼"]', PASS1);
          await evalJs(
            cdp,
            `(() => { const cb = document.querySelector('[data-testid="login-accept-terms-checkbox"]'); if (cb && !cb.checked) cb.click(); })()`,
          );
          await clickButtonByText(cdp, null, '登入 PTT');
          await waitUntil(
            cdp,
            `!document.querySelector('input[placeholder="輸入你的 PTT 帳號"]') && (document.body.textContent || '').includes('已連線')`,
            15_000,
            'authenticated UI state (Nest)',
          );
        }

        await evalJs(cdp, `window.location.hash = '#/TestNest'; true`);
        await waitUntil(
          cdp,
          `Boolean(document.querySelector('button[aria-label="發表文章"]'))`,
          10_000,
          'TestNest compose button',
        );
        await clickSelector(cdp, 'button[aria-label="發表文章"]');
        await waitUntil(
          cdp,
          `Boolean(document.querySelector('input[placeholder="輸入文章標題..."]'))`,
          10_000,
          'PostComposerModal title input (Nest)',
        );
        await setInputValue(cdp, 'input[placeholder="輸入文章標題..."]', state.nestTitle);
        await setInputValue(cdp, 'textarea[placeholder^="輸入文章內文"]', state.nestBody);
        await clickButtonByText(cdp, '[role="dialog"]', '發表');
        await waitUntil(
          cdp,
          `(() => {
            if (document.querySelector('input[placeholder="輸入文章標題..."]')) return false;
            return Array.from(document.querySelectorAll('[data-article-key^="TestNest:"]')).some((r) =>
              (r.textContent || '').includes(${JSON.stringify(state.nestTitle)}),
            );
          })()`,
          20_000,
          'optimistic post row in TestNest',
        );
        const captured = await evalJs(
          cdp,
          `(() => {
            const row = Array.from(document.querySelectorAll('[data-article-key^="TestNest:"]')).find((r) =>
              (r.textContent || '').includes(${JSON.stringify(state.nestTitle)}),
            );
            return row ? (row.getAttribute('data-article-key') || '').replace(/^TestNest:/, '') : null;
          })()`,
        );
        assert(captured && /^M\.\d+\.A\.[0-9A-F]{3}$/.test(captured), `Unexpected TestNest article id: ${captured}`);
        state.nestId = captured;
        state.nestAid = deriveAid(captured);

        await clickSelector(cdp, `[data-article-key="TestNest:${state.nestId}"]`);
        await waitUntil(
          cdp,
          `Boolean(document.querySelector('[data-testid="nest-comment-input"]')) && Boolean(document.querySelector('[data-testid="rating-upvote-btn"]'))`,
          15_000,
          'Nest multiline composer and rating bar',
        );

        await setInputValue(
          cdp,
          '[data-testid="nest-comment-input"]',
          `${state.nestCommentLine1}\n${state.nestCommentLine2}`,
        );
        await delay(100);
        await clickSelector(cdp, '[data-testid="nest-comment-submit"]');
        await waitUntil(
          cdp,
          `(() => {
            const input = document.querySelector('[data-testid="nest-comment-input"]');
            const container = document.querySelector('[data-testid="push-list-container"]');
            const txt = container?.textContent || '';
            return Boolean(
              input &&
                input.value === '' &&
                txt.includes(${JSON.stringify(state.nestCommentLine1)}) &&
                txt.includes(${JSON.stringify(state.nestCommentLine2)}),
            );
          })()`,
          20_000,
          'Nest multiline comment rendered & input cleared',
        );

        await clickSelector(cdp, '[data-testid="rating-upvote-btn"]');
        await waitUntil(
          cdp,
          `document.querySelector('[data-testid="rating-upvote-btn"]')?.getAttribute('aria-pressed') === 'true'`,
          15_000,
          'Nest independent upvote aria-pressed=true',
        );
        await saveShot(cdp, opts.outDir, '03-nest-multiline-and-rating.png');

        await clickSelector(cdp, '[data-testid="reader-bottom-more"]');
        await waitUntil(
          cdp,
          `Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').trim() === '刪除文章')`,
          6_000,
          'Reader More 刪除文章 button (Nest)',
        );
        await clickButtonByText(cdp, null, '刪除文章', { exact: true });
        await waitUntil(
          cdp,
          `Array.from(document.querySelectorAll('button')).some((b) => (b.textContent || '').trim() === '確認刪除')`,
          6_000,
          '確認刪除 button (Nest)',
        );
        await clickButtonByText(cdp, null, '確認刪除', { exact: true });
        await waitUntil(
          cdp,
          `Boolean(document.querySelector('[data-testid="article-list-scroll"]')) && !document.querySelector('article')`,
          20_000,
          'return to TestNest list after delete',
        );
      });
    }

    assert(consoleErrors.length === 0, `Unexpected console.error: ${consoleErrors.join(' | ')}`);
    assert(pageErrors.length === 0, `Uncaught page errors: ${pageErrors.join(' | ')}`);
    console.log(`\n[verify:fullstack] ALL ${passedSteps} STEPS PASSED.`);
  } catch (err) {
    if (cdp) await saveShot(cdp, opts.outDir, 'failure.png');
    throw err;
  } finally {
    try {
      cdp?.close();
    } catch {
      // ignore
    }
    if (chromeProc && chromeProc.exitCode === null && chromeProc.signalCode === null) {
      const waitExit = (ms) =>
        new Promise((resolve) => {
          const onExit = () => {
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(() => {
            chromeProc.off('exit', onExit);
            resolve();
          }, ms);
          chromeProc.once('exit', onExit);
        });
      try {
        chromeProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      await waitExit(3_000);
      if (chromeProc.exitCode === null && chromeProc.signalCode === null) {
        try {
          chromeProc.kill('SIGKILL');
        } catch {
          // ignore
        }
        await waitExit(1_000);
      }
    }
    await server.close();
    try {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // ignore transient OS temp-dir cleanup races after Chrome exits
    }
  }
}

main().catch((err) => {
  console.error(`[verify:fullstack] ERROR: ${err instanceof Error ? err.stack || err.message : err}`);
  process.exit(1);
});

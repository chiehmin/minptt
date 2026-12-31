#!/usr/bin/env node
// Automated screenshot, framed README showcase & OG card generator for MinPtt.
// Zero external npm dependencies: uses Node 22+ built-in WebSocket CDP against
// local Chrome/Chromium and encodes WebP via `cwebp` (or `ffmpeg` fallback).
//
// Outputs:
//   - site/screenshots/{desktop,desktop-light,mobile-boards,mobile-list,mobile-reader-light,mobile-reader-dark,mobile-board-mode}.webp
//   - docs/screenshots/{desktop,desktop-light,mobile-boards,mobile-list,mobile-reader-light,mobile-reader-dark,mobile-board-mode}.png
//   - docs/screenshots/readme-{hero,mobile}.png
//   - site/og-image.png
//
// Usage:
//   node .agents/skills/site-screenshots/scripts/capture-screenshots.mjs
//   node .agents/skills/site-screenshots/scripts/capture-screenshots.mjs --skip-build
//   node .agents/skills/site-screenshots/scripts/capture-screenshots.mjs --board Soft_Job --article M.1797814677.A.688
//   node .agents/skills/site-screenshots/scripts/capture-screenshots.mjs --auto
//   node .agents/skills/site-screenshots/scripts/capture-screenshots.mjs --dry-run

import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '../../../..');
const SITE_SHOTS_DIR = join(REPO_ROOT, 'site/screenshots');
const DOCS_SHOTS_DIR = join(REPO_ROOT, 'docs/screenshots');
const SITE_DIR = join(REPO_ROOT, 'site');

// Deterministic evergreen showcase articles so every screenshot run renders
// clean, text-rich Chinese content and a crisp 80-column ANSI NBA boxscore.
const DEFAULT_SHOWCASE_BOARD = 'Soft_Job';
const DEFAULT_SHOWCASE_ARTICLE = 'M.1797814677.A.688'; // #1hA7cLQ8 [請益] 如何讓AI撰寫的程式符合內部規範
const DEFAULT_BOARD_MODE_BOARD = 'NBA';
const DEFAULT_BOARD_MODE_ARTICLE = 'M.1798265140.A.C62'; // #1hBraqnY [BOX ] Nuggets 116:108 Warriors
const DEFAULT_BOARD_MODE_META = {
  title: '[BOX ] Nuggets 116:108 Warriors',
  author: 'jason911152',
  date: '12/26',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

function parseArgs(argv) {
  const opts = {
    skipBuild: false,
    noReadme: false,
    chrome: process.env.CHROME_PATH || null,
    quality: 86,
    dryRun: false,
    auto: false,
    board: DEFAULT_SHOWCASE_BOARD,
    boardExplicit: false,
    article: DEFAULT_SHOWCASE_ARTICLE,
    articleExplicit: false,
    nbaBoard: DEFAULT_BOARD_MODE_BOARD,
    nbaArticle: DEFAULT_BOARD_MODE_ARTICLE,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--skip-build') opts.skipBuild = true;
    else if (a === '--no-readme') opts.noReadme = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--auto') opts.auto = true;
    else if (a === '--chrome' && i + 1 < argv.length) opts.chrome = argv[++i];
    else if (a === '--quality' && i + 1 < argv.length) opts.quality = Number(argv[++i]) || 86;
    else if (a === '--board' && i + 1 < argv.length) {
      opts.board = argv[++i];
      opts.boardExplicit = true;
    } else if (a === '--article' && i + 1 < argv.length) {
      opts.article = argv[++i];
      opts.articleExplicit = true;
    } else if (a === '--nba-board' && i + 1 < argv.length) {
      opts.nbaBoard = argv[++i];
    } else if (a === '--nba-article' && i + 1 < argv.length) {
      opts.nbaArticle = argv[++i];
    }
  }
  return opts;
}

function findExecutable(candidates) {
  for (const cand of candidates) {
    if (!cand) continue;
    if (cand.includes('/')) {
      if (existsSync(cand)) return cand;
      continue;
    }
    try {
      const resolved = execFileSync('which', [cand], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (resolved) return resolved;
    } catch {
      // continue
    }
  }
  return null;
}

function findChrome(explicitPath) {
  return findExecutable([
    explicitPath,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    'google-chrome',
    'google-chrome-stable',
    'chromium',
  ]);
}

function findWebpEncoder() {
  const cwebp = findExecutable(['cwebp', '/opt/homebrew/bin/cwebp', '/usr/local/bin/cwebp']);
  if (cwebp) return { kind: 'cwebp', bin: cwebp };
  const ffmpeg = findExecutable(['ffmpeg', '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg']);
  if (ffmpeg) return { kind: 'ffmpeg', bin: ffmpeg };
  return null;
}

function encodeWebp(encoder, pngPath, webpPath, quality) {
  if (encoder.kind === 'cwebp') {
    execFileSync(encoder.bin, ['-q', String(quality), '-m', '6', '-quiet', pngPath, '-o', webpPath], {
      stdio: 'inherit',
    });
  } else {
    execFileSync(
      encoder.bin,
      ['-y', '-loglevel', 'error', '-i', pngPath, '-c:v', 'libwebp', '-quality', String(quality), webpPath],
      { stdio: 'inherit' },
    );
  }
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function startComposerServer(tempDir) {
  return new Promise((resolveServer, rejectServer) => {
    const srv = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const rel = url.pathname.replace(/^\/+/, '');
      const filePath = resolve(tempDir, rel);
      if (!filePath.startsWith(tempDir) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(readFileSync(filePath));
    });
    srv.on('error', rejectServer);
    srv.listen(0, '127.0.0.1', () => resolveServer({ server: srv, port: srv.address().port }));
  });
}

function startMinPttServer(port) {
  return new Promise((resolveProc, rejectProc) => {
    const proc = spawn('node', ['dist-server/server/index.js'], {
      cwd: REPO_ROOT,
      env: { ...process.env, NODE_ENV: 'production', PORT: String(port), HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill('SIGKILL');
      rejectProc(new Error(`Timed out starting MinPtt server:\n${out}`));
    }, 15_000);

    const onData = (chunk) => {
      out += chunk.toString('utf8');
      if (!settled && out.includes('MinPtt Server running')) {
        settled = true;
        clearTimeout(timer);
        resolveProc(proc);
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectProc(new Error(`MinPtt server exited early (${code}):\n${out}`));
      }
    });
  });
}

function launchHeadlessChrome(chromeBin, userDataDir) {
  return new Promise((resolveChrome, rejectChrome) => {
    const proc = spawn(
      chromeBin,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--hide-scrollbars',
        '--force-color-profile=srgb',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let stderrBuf = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill('SIGKILL');
      rejectChrome(new Error(`Timed out waiting for Chrome DevTools:\n${stderrBuf}`));
    }, 20_000);

    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/[^\s]+)/);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        resolveChrome({ proc, port: Number(m[2]) });
      }
    });
  });
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.ws = null;
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', (e) => rej(new Error(`CDP WS error: ${e}`)), { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else res(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    try {
      this.ws?.close();
    } catch {}
  }
}

async function evalJs(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  return res?.result?.value;
}

async function waitUntil(cdp, predicateExpr, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await evalJs(cdp, predicateExpr);
    if (ok) return true;
    await sleep(180);
  }
  return false;
}

async function setViewport(cdp, width, height, dpr, mobile) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: dpr,
    mobile,
  });
}

async function screenshotPng(cdp) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  return Buffer.from(data, 'base64');
}

async function pickRichArticle(port, board) {
  const boardsToTry = Array.from(new Set([board, 'Soft_Job', 'iOS', 'Tech_Job', 'Stock', 'Baseball']));
  for (const b of boardsToTry) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/boards/${encodeURIComponent(b)}/articles?over18=1`);
      const data = await res.json();
      const candidates = (data.articles || [])
        .filter((a) => !a.isDeleted && !a.isPinned && a.pushScore >= 15)
        .sort((a, b2) => b2.pushScore - a.pushScore)
        .slice(0, 12);

      let fallbackWithPushes = null;
      for (const cand of candidates) {
        const r = await fetch(
          `http://127.0.0.1:${port}/api/boards/${encodeURIComponent(b)}/articles/${encodeURIComponent(cand.id)}?over18=1`,
        );
        if (!r.ok) continue;
        const art = await r.json();
        const nonMetaLines = (art.lines || []).filter((l) => !l.isMeta && !l.isSignature && !l.isQuote);
        const bodyChars = nonMetaLines
          .map((l) => (l.segments || []).filter((s) => s.type === 'text').map((s) => s.text).join(''))
          .join('')
          .replace(/\s+/g, '').length;
        const firstImgLine = nonMetaLines.findIndex((l) => (l.segments || []).some((s) => s.type === 'image'));
        if ((art.pushes?.length || 0) >= 20 && bodyChars >= 220 && (firstImgLine === -1 || firstImgLine >= 10)) {
          return { board: b, id: cand.id, title: art.title || cand.title, aid: art.aid || cand.aid };
        }
        if ((art.pushes?.length || 0) >= 15 && bodyChars >= 120 && !fallbackWithPushes) {
          fallbackWithPushes = { board: b, id: cand.id, title: art.title || cand.title, aid: art.aid || cand.aid };
        }
      }
      if (fallbackWithPushes) return fallbackWithPushes;
    } catch {}
  }
  throw new Error('Could not find a live text-rich article with pushes for showcase screenshots');
}

async function resolveShowcaseArticle(port, opts) {
  const usePinned = !opts.auto && (opts.articleExplicit || !opts.boardExplicit || opts.board === DEFAULT_SHOWCASE_BOARD);
  if (usePinned && opts.article) {
    try {
      const r = await fetch(
        `http://127.0.0.1:${port}/api/boards/${encodeURIComponent(opts.board)}/articles/${encodeURIComponent(opts.article)}?over18=1`,
      );
      if (r.ok) {
        const art = await r.json();
        if ((art.lines?.length || 0) > 0 && (art.pushes?.length || 0) > 0) {
          return {
            board: opts.board,
            id: opts.article,
            title: art.title || opts.article,
            aid: art.aid || '',
            pinned: true,
          };
        }
      }
      console.warn(`Pinned showcase article ${opts.board}/${opts.article} unavailable; falling back to live selection.`);
    } catch (err) {
      console.warn(`Failed to fetch pinned showcase article ${opts.board}/${opts.article}: ${err.message}`);
    }
  }
  return pickRichArticle(port, opts.board);
}

async function resolveBoardModeArticle(port, opts) {
  const board = opts.nbaBoard;
  const id = opts.nbaArticle;
  const r = await fetch(
    `http://127.0.0.1:${port}/api/boards/${encodeURIComponent(board)}/articles/${encodeURIComponent(id)}?over18=1`,
  );
  if (!r.ok) {
    throw new Error(`Failed to fetch NBA Board Mode article ${board}/${id}: HTTP ${r.status}`);
  }
  const art = await r.json();
  const isDefaultPinned = board === DEFAULT_BOARD_MODE_BOARD && id === DEFAULT_BOARD_MODE_ARTICLE;
  return {
    board,
    id,
    aid: art.aid || '',
    title: art.title || (isDefaultPinned ? DEFAULT_BOARD_MODE_META.title : `[BOX] ${board} Boxscore`),
    author: art.author || (isDefaultPinned ? DEFAULT_BOARD_MODE_META.author : ''),
    date: isDefaultPinned ? DEFAULT_BOARD_MODE_META.date : '',
    hasAnsiArt: Boolean(art.hasAnsiArt),
  };
}

function buildHeroCompositeHtml(desktopImg, phoneImg) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 900px; height: 520px; overflow: hidden; background: transparent; font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'PingFang TC', sans-serif; }
  .canvas {
    position: relative;
    width: 900px;
    height: 520px;
    border-radius: 18px;
    overflow: hidden;
    background:
      radial-gradient(480px 300px at 18% 12%, rgba(16, 185, 129, 0.24), transparent 70%),
      radial-gradient(420px 300px at 88% 82%, rgba(34, 211, 238, 0.18), transparent 72%),
      radial-gradient(360px 260px at 64% 18%, rgba(129, 140, 248, 0.14), transparent 70%),
      #09090b;
    border: 1px solid rgba(255, 255, 255, 0.08);
  }
  .browser {
    position: absolute;
    left: 26px;
    top: 22px;
    width: 682px;
    border-radius: 14px;
    overflow: hidden;
    background: #0b0f17;
    border: 1px solid rgba(255, 255, 255, 0.12);
    box-shadow: 0 28px 70px rgba(0, 0, 0, 0.75);
  }
  .bar {
    height: 26px;
    background: #141923;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    display: flex;
    align-items: center;
    padding: 0 11px;
    position: relative;
  }
  .dots { display: flex; gap: 5px; }
  .dots i { width: 7px; height: 7px; border-radius: 50%; display: block; }
  .dots i:nth-child(1) { background: #ef4444; }
  .dots i:nth-child(2) { background: #f59e0b; }
  .dots i:nth-child(3) { background: #22c55e; }
  .url {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    font-size: 9.5px;
    color: #94a3b8;
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid rgba(255, 255, 255, 0.08);
    padding: 2px 14px;
    border-radius: 6px;
  }
  .browser img { width: 100%; display: block; }
  .phone {
    position: absolute;
    right: 24px;
    bottom: 20px;
    width: 196px;
    padding: 7px;
    border-radius: 30px;
    background: linear-gradient(155deg, #27272a, #18181b);
    border: 1px solid rgba(255, 255, 255, 0.18);
    box-shadow: 0 28px 64px rgba(0, 0, 0, 0.85), 0 0 0 1px rgba(0, 0, 0, 0.6);
  }
  .phone-screen {
    position: relative;
    border-radius: 23px;
    overflow: hidden;
    background: #0b0f17;
  }
  .island {
    position: absolute;
    top: 6px;
    left: 50%;
    transform: translateX(-50%);
    width: 52px;
    height: 11px;
    border-radius: 999px;
    background: #000;
    z-index: 2;
  }
  .phone-screen img { width: 100%; display: block; padding-top: 14px; background: #0b0f17; }
</style>
</head>
<body>
  <div class="canvas">
    <div class="browser">
      <div class="bar">
        <div class="dots"><i></i><i></i><i></i></div>
        <div class="url">MinPtt · 零廣告跨平台 PTT 客戶端</div>
      </div>
      <img src="${desktopImg}" alt="" />
    </div>
    <div class="phone">
      <div class="phone-screen">
        <div class="island"></div>
        <img src="${phoneImg}" alt="" />
      </div>
    </div>
  </div>
</body>
</html>`;
}

function buildMobileCompositeHtml(img1, img2, img3, img4, img5) {
  const cols = [
    { src: img1, bg: '#0b0f17', lift: 0, dot: '#34d399', title: '看板與紀錄', sub: '最愛同步 · #AID 直達' },
    { src: img2, bg: '#0b0f17', lift: -8, dot: '#22d3ee', title: '熱門文章', sub: '6h/24h/3天 · 即時縮圖' },
    { src: img3, bg: '#f4f6fa', lift: -14, dot: '#fbbf24', title: '高對比淺色', sub: '日間舒適 · 推文直達底' },
    { src: img4, bg: '#0b0f17', lift: -8, dot: '#818cf8', title: '夜間閱讀', sub: '純淨排版 · 即時推文' },
    { src: img5, bg: '#0b0f17', lift: 0, dot: '#fb7185', title: '80 欄看板模式', sub: 'NBA 計分板 · 零折行' },
  ];
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 1120px; height: 516px; overflow: hidden; background: transparent; font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'PingFang TC', sans-serif; }
  .canvas {
    width: 1120px;
    height: 516px;
    border-radius: 18px;
    overflow: hidden;
    background:
      radial-gradient(420px 260px at 12% 15%, rgba(16, 185, 129, 0.20), transparent 70%),
      radial-gradient(380px 260px at 36% 85%, rgba(34, 211, 238, 0.14), transparent 72%),
      radial-gradient(380px 260px at 64% 18%, rgba(251, 191, 36, 0.12), transparent 72%),
      radial-gradient(400px 260px at 90% 80%, rgba(251, 113, 133, 0.16), transparent 70%),
      #09090b;
    border: 1px solid rgba(255, 255, 255, 0.08);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 18px;
    padding: 26px 26px 14px;
  }
  .col { display: flex; flex-direction: column; align-items: center; gap: 10px; }
  .phone {
    width: 194px;
    padding: 6px;
    border-radius: 28px;
    background: linear-gradient(155deg, #27272a, #18181b);
    border: 1px solid rgba(255, 255, 255, 0.15);
    box-shadow: 0 22px 50px rgba(0, 0, 0, 0.72);
  }
  .screen { position: relative; border-radius: 22px; overflow: hidden; }
  .island {
    position: absolute; top: 5px; left: 50%; transform: translateX(-50%);
    width: 46px; height: 10px; border-radius: 999px; background: #000; z-index: 2;
  }
  .screen img { width: 100%; height: auto; padding-top: 12px; display: block; }
  .cap { text-align: center; }
  .cap-title { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 700; color: #f4f4f5; }
  .cap-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; }
  .cap-sub { font-size: 10.5px; color: #a1a1aa; margin-top: 2px; }
</style>
</head>
<body>
  <div class="canvas">
    ${cols
      .map(
        (c) => `
      <div class="col" style="transform:translateY(${c.lift}px)">
        <div class="phone">
          <div class="screen" style="background:${c.bg}">
            <div class="island"></div>
            <img src="${c.src}" style="background:${c.bg}" alt="" />
          </div>
        </div>
        <div class="cap">
          <div class="cap-title"><span class="cap-dot" style="background:${c.dot}"></span>${c.title}</div>
          <div class="cap-sub">${c.sub}</div>
        </div>
      </div>`,
      )
      .join('')}
  </div>
</body>
</html>`;
}

function buildOgImageHtml(iconDataUrl, desktopImg, phoneImg) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 1200px; height: 630px; overflow: hidden; font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'PingFang TC', sans-serif; }
  .canvas {
    position: relative; width: 1200px; height: 630px; overflow: hidden;
    background:
      radial-gradient(620px 380px at 15% 18%, rgba(16, 185, 129, 0.24), transparent 68%),
      radial-gradient(520px 340px at 85% 80%, rgba(34, 211, 238, 0.18), transparent 70%),
      #09090b;
    display: flex; align-items: center; padding: 54px 60px; gap: 44px;
  }
  .left { width: 470px; z-index: 2; }
  .brand { display: flex; align-items: center; gap: 14px; margin-bottom: 24px; }
  .brand img { width: 54px; height: 54px; border-radius: 14px; }
  .brand span { font-size: 28px; font-weight: 800; color: #fafafa; letter-spacing: -0.02em; }
  .pill {
    display: inline-block; padding: 6px 14px; border-radius: 999px;
    background: rgba(16, 185, 129, 0.15); border: 1px solid rgba(16, 185, 129, 0.35);
    color: #34d399; font-size: 14px; font-weight: 700; margin-bottom: 18px;
  }
  h1 { font-size: 46px; line-height: 1.15; font-weight: 800; color: #fafafa; letter-spacing: -0.02em; }
  .grad { background: linear-gradient(90deg, #34d399, #22d3ee); -webkit-background-clip: text; color: transparent; }
  p { margin-top: 18px; font-size: 18px; line-height: 1.55; color: #a1a1aa; }
  .tags { margin-top: 26px; display: flex; gap: 10px; flex-wrap: wrap; }
  .tag { padding: 6px 12px; border-radius: 10px; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.1); color: #e4e4e7; font-size: 13px; font-weight: 600; }
  .right { position: relative; flex: 1; height: 500px; }
  .desk {
    position: absolute; left: 0; top: 38px; width: 550px; border-radius: 14px; overflow: hidden;
    border: 1px solid rgba(255,255,255,0.14); box-shadow: 0 28px 70px rgba(0,0,0,0.8);
  }
  .desk img { width: 100%; display: block; }
  .phone {
    position: absolute; right: 0; bottom: 16px; width: 196px; padding: 6px; border-radius: 28px;
    background: linear-gradient(155deg, #27272a, #18181b); border: 1px solid rgba(255,255,255,0.18);
    box-shadow: 0 28px 60px rgba(0,0,0,0.9);
  }
  .phone img { width: 100%; border-radius: 22px; display: block; }
</style>
</head>
<body>
  <div class="canvas">
    <div class="left">
      <div class="brand"><img src="${iconDataUrl}" alt="" /><span>MinPtt</span></div>
      <div class="pill">純淨開源 · 進電梯切網路也不斷線</div>
      <h1>把純淨與流暢<br /><span class="grad">還給 PTT 閱讀</span></h1>
      <p>開源無廣告的現代化 PTT App（iOS / Android / Web），進電梯或切換 Wi-Fi / 5G 也不斷線，支援 Sideloadly &amp; Obtainium 安裝。</p>
      <div class="tags">
        <span class="tag">iOS IPA (Sideloadly)</span>
        <span class="tag">Android APK</span>
        <span class="tag">80 欄 ANSI 看板模式</span>
        <span class="tag">開源免費</span>
      </div>
    </div>
    <div class="right">
      <div class="desk"><img src="${desktopImg}" alt="" /></div>
      <div class="phone"><img src="${phoneImg}" alt="" /></div>
    </div>
  </div>
</body>
</html>`;
}

async function captureComposite(cdp, composerPort, tempDir, filename, html, width, height, outPath, dpr = 2) {
  writeFileSync(join(tempDir, filename), html, 'utf8');
  await setViewport(cdp, width, height, dpr, false);
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${composerPort}/${filename}` });
  await waitUntil(cdp, `document.readyState === 'complete' && Array.from(document.images).every(i => i.complete && i.naturalWidth > 0)`, 10_000);
  await sleep(250);
  const buf = await screenshotPng(cdp);
  writeFileSync(outPath, buf);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const chromeBin = findChrome(opts.chrome);
  const encoder = findWebpEncoder();

  if (!chromeBin) {
    console.error('Could not find Google Chrome / Chromium executable.');
    process.exit(1);
  }
  if (!encoder) {
    console.error('Could not find cwebp or ffmpeg WebP encoder.');
    process.exit(1);
  }

  console.log(`Chrome: ${chromeBin}`);
  console.log(`WebP encoder: ${encoder.kind} (${encoder.bin})`);
  if (opts.dryRun) return;

  if (!opts.skipBuild) {
    console.log('\n[1/4] Building MinPtt production bundle...');
    execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'inherit' });
  }

  const tempRoot = mkdtempSync(join(tmpdir(), 'minptt-shots-'));
  const chromeUserDir = join(tempRoot, 'chrome-profile');
  const tempAssetsDir = join(tempRoot, 'assets');
  mkdirSync(tempAssetsDir, { recursive: true });
  mkdirSync(SITE_SHOTS_DIR, { recursive: true });
  mkdirSync(DOCS_SHOTS_DIR, { recursive: true });

  const appPort = 3489;
  let appProc = null;
  let chromeProc = null;
  let composerServer = null;
  let cdp = null;

  try {
    console.log('\n[2/4] Starting local MinPtt server & Headless Chrome...');
    appProc = await startMinPttServer(appPort);
    const { server: cSrv, port: composerPort } = await startComposerServer(tempAssetsDir);
    composerServer = cSrv;

    const picked = await resolveShowcaseArticle(appPort, opts);
    console.log(
      `Selected showcase article (${picked.pinned ? 'pinned' : 'live'}): ${picked.board}/${picked.id} ${picked.aid ? `(${picked.aid}) ` : ''}— ${picked.title}`,
    );

    const boardModePicked = await resolveBoardModeArticle(appPort, opts);
    console.log(
      `Selected Board Mode article: ${boardModePicked.board}/${boardModePicked.id} ${boardModePicked.aid ? `(${boardModePicked.aid}) ` : ''}— ${boardModePicked.title}`,
    );

    const chrome = await launchHeadlessChrome(chromeBin, chromeUserDir);
    chromeProc = chrome.proc;

    const targetsRes = await fetch(`http://127.0.0.1:${chrome.port}/json/list`);
    const targets = await targetsRes.json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setScrollbarsHidden', { hidden: true });

    const saveShot = (name, pngBuf, { copyPngToSite = false, skipWebp = false } = {}) => {
      const tmpPng = join(tempAssetsDir, `${name}.png`);
      writeFileSync(tmpPng, pngBuf);
      writeFileSync(join(DOCS_SHOTS_DIR, `${name}.png`), pngBuf);
      if (copyPngToSite) {
        writeFileSync(join(SITE_SHOTS_DIR, `${name}.png`), pngBuf);
      }
      if (skipWebp) {
        console.log(`  ✓ ${name} (PNG only)`);
        return;
      }
      const webpPath = join(SITE_SHOTS_DIR, `${name}.webp`);
      encodeWebp(encoder, tmpPng, webpPath, opts.quality);
      console.log(
        `  ✓ ${name} (WebP ${(statSync(webpPath).size / 1024).toFixed(1)} KB${copyPngToSite ? ' + site PNG' : ''})`,
      );
    };

    const primeState = async (theme, extraHistory = []) => {
      await evalJs(
        cdp,
        `(() => {
          localStorage.setItem('minptt_state_v1', JSON.stringify({
            favorites: ['NBA','Baseball','Lifeismoney','iOS','PC_Shopping','MobileComm','Tech_Job','Soft_Job','Steam','Coffee'],
            bookmarks: [],
            history: ${JSON.stringify(extraHistory)},
            readIds: {},
            lastReadFloors: {},
            blockedAuthors: [],
            blockedKeywords: [],
            settings: {
              theme: ${JSON.stringify(theme)},
              fontSize: 'md',
              autoLoadImages: true,
              compactList: false,
              over18Confirmed: false,
              pwaBannerDismissed: true
            }
          }));
        })()`,
      );
    };

    const openFreshUrl = async (targetUrl, theme = 'dark', extraHistory = []) => {
      // Navigate to a static same-origin asset first so any previous React page flushes
      // its `pagehide` localStorage write BEFORE we prime fresh state.
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${appPort}/favicon.svg` });
      await waitUntil(cdp, `location.pathname.endsWith('/favicon.svg') && document.readyState === 'complete'`, 8_000);
      await primeState(theme, extraHistory);
      await cdp.send('Page.navigate', { url: targetUrl });
    };

    const articleUrl = `http://127.0.0.1:${appPort}/#/${encodeURIComponent(picked.board)}/${encodeURIComponent(picked.id)}`;
    const boardModeUrl = `http://127.0.0.1:${appPort}/#/${encodeURIComponent(boardModePicked.board)}/${encodeURIComponent(boardModePicked.id)}`;
    const hotUrl = `http://127.0.0.1:${appPort}/#/_hot`;

    console.log('\n[3/4] Capturing live MinPtt Desktop & Mobile (Dark + High-Contrast Light) screenshots...');

    // 1. Desktop 2-pane Dark (fresh load directly into picked article!)
    await setViewport(cdp, 1280, 804, 1.5, false);
    await openFreshUrl(articleUrl, 'dark');
    await waitUntil(
      cdp,
      `Boolean(document.querySelector('[data-testid="desktop-nav-rail"]')) && !document.querySelector('.animate-pulse') && document.querySelectorAll('article h1').length > 0 && Boolean(document.querySelector('#minptt-pushes'))`,
      15_000,
    );
    await waitUntil(
      cdp,
      `Array.from(document.querySelectorAll('article img')).every(i => i.complete)`,
      8_000,
    );
    await sleep(650);
    saveShot('desktop', await screenshotPng(cdp));

    // 2. Desktop 2-pane High-Contrast Light
    await openFreshUrl(articleUrl, 'light');
    await waitUntil(
      cdp,
      `document.documentElement.getAttribute('data-theme') === 'light' && Boolean(document.querySelector('[data-testid="desktop-nav-rail"]')) && !document.querySelector('.animate-pulse') && document.querySelectorAll('article h1').length > 0 && Boolean(document.querySelector('#minptt-pushes'))`,
      15_000,
    );
    await sleep(550);
    saveShot('desktop-light', await screenshotPng(cdp), { skipWebp: true });

    // Switch to iPhone mobile UA so mobile screenshots reflect iOS Dynamic Type comfort scale
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
    });

    // 3. Mobile Reader Dark (414x810 @ 2x)
    await setViewport(cdp, 414, 810, 2, true);
    await openFreshUrl(articleUrl, 'dark');
    await waitUntil(
      cdp,
      `!document.querySelector('.animate-pulse') && document.querySelectorAll('article h1').length > 0 && document.querySelectorAll('#minptt-pushes [id^="minptt-floor-"]').length > 0`,
      15_000,
    );
    await waitUntil(
      cdp,
      `Array.from(document.querySelectorAll('article img')).every(i => i.complete)`,
      8_000,
    );
    await sleep(500);
    saveShot('mobile-reader-dark', await screenshotPng(cdp));

    // 4. Mobile Hot Articles Dark (with unified filter strip, thumbnails + 6h/24h/3天 time filter!)
    await openFreshUrl(hotUrl, 'dark');
    await waitUntil(
      cdp,
      `Boolean(document.querySelector('[data-testid="hot-filter-strip"]')) && document.body.innerText.includes('熱門文章') && Array.from(document.querySelectorAll('button')).filter(b => /\\d+\\s*(分鐘|小時|天)前/.test(b.innerText)).length >= 5`,
      20_000,
    );
    await sleep(1400);
    await waitUntil(
      cdp,
      `Array.from(document.querySelectorAll('img')).every(i => i.complete)`,
      6_000,
    ).catch(() => {});
    await sleep(350);
    saveShot('mobile-list', await screenshotPng(cdp));

    // 5. Mobile Boards Dark (4-tab Favorites / Hot / Bookmarks / History)
    await evalJs(
      cdp,
      `Array.from(document.querySelectorAll('[data-testid="mobile-bottom-nav"] button, nav button')).find(b => b.innerText.includes('看板'))?.click()`,
    );
    await waitUntil(
      cdp,
      `Boolean(document.querySelector('[data-testid="boards-pane"]')) && !document.querySelector('.animate-pulse')`,
      10_000,
    );
    await sleep(450);
    saveShot('mobile-boards', await screenshotPng(cdp));

    // 6. Mobile Reader Light (high-contrast daytime pushes + direct bottom jump!)
    await openFreshUrl(articleUrl, 'light');
    await waitUntil(
      cdp,
      `document.documentElement.getAttribute('data-theme') === 'light' && !document.querySelector('.animate-pulse') && document.querySelectorAll('#minptt-pushes [id^="minptt-floor-"]').length > 0`,
      15_000,
    );
    await evalJs(cdp, `document.getElementById('minptt-pushes')?.scrollIntoView({ behavior: 'instant', block: 'start' })`);
    await sleep(550);
    saveShot('mobile-reader-light', await screenshotPng(cdp));

    // 7. Mobile NBA Boxscore 80-Column ANSI Board Mode (414x810 @ 2x, Dark)
    await openFreshUrl(boardModeUrl, 'dark', [
      {
        id: boardModePicked.id,
        board: boardModePicked.board,
        title: boardModePicked.title,
        author: boardModePicked.author,
        date: boardModePicked.date,
        visitedAt: Date.now(),
      },
    ]);
    await waitUntil(
      cdp,
      `!document.querySelector('.animate-pulse') && document.querySelectorAll('article h1').length > 0`,
      15_000,
    );
    // Ensure 80-col ANSI Board Mode is toggled ON (auto-enabled on ANSI art, or clicked explicitly)
    const alreadyInBoardMode = await evalJs(cdp, `Boolean(document.querySelector('.ptt-board-mode'))`);
    if (!alreadyInBoardMode) {
      await evalJs(
        cdp,
        `(() => {
          const direct = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('切換看板模式'));
          if (direct) { direct.click(); return true; }
          const moreBtn = document.querySelector('button[aria-label="更多功能"]');
          moreBtn?.click();
          return false;
        })()`,
      );
      await sleep(250);
      await evalJs(
        cdp,
        `(() => {
          if (document.querySelector('.ptt-board-mode')) return true;
          const menuBtn = Array.from(document.querySelectorAll('button')).find(b => b.innerText.includes('看板模式'));
          menuBtn?.click();
          return Boolean(menuBtn);
        })()`,
      );
    }
    await waitUntil(cdp, `document.querySelectorAll('.ptt-board-mode .ptt-board-mode-line').length >= 20`, 10_000);
    await sleep(450);
    const boardModeMetrics = await evalJs(
      cdp,
      `(() => {
        const box = document.querySelector('.ptt-board-mode');
        const content = document.querySelector('.ptt-board-mode-content');
        const lines = Array.from(document.querySelectorAll('.ptt-board-mode-line'));
        const fs = content ? parseFloat(getComputedStyle(content).fontSize) : 0;
        const maxLineHeight = lines.reduce((m, el) => Math.max(m, el.getBoundingClientRect().height), 0);
        return {
          lines: lines.length,
          fontSize: Number(fs.toFixed(2)),
          maxLineHeight: Number(maxLineHeight.toFixed(2)),
          wrappedLines: lines.filter(el => el.getBoundingClientRect().height > fs * 1.65).length,
          boxWidth: box ? Math.round(box.clientWidth) : 0,
          contentWidth: content ? Math.round(content.scrollWidth) : 0,
        };
      })()`,
    );
    console.log('  ↳ Board Mode metrics:', JSON.stringify(boardModeMetrics));
    saveShot('mobile-board-mode', await screenshotPng(cdp));

    if (!opts.noReadme) {
      console.log('\n[4/4] Composing framed README showcase mockups & OG social card...');
      const iconB64 = readFileSync(join(REPO_ROOT, 'public/icons/icon-192.png')).toString('base64');
      const iconDataUrl = `data:image/png;base64,${iconB64}`;

      await cdp.send('Emulation.setUserAgentOverride', { userAgent: '' });

      await captureComposite(
        cdp,
        composerPort,
        tempAssetsDir,
        'compose-hero.html',
        buildHeroCompositeHtml(`http://127.0.0.1:${composerPort}/desktop.png`, `http://127.0.0.1:${composerPort}/mobile-reader-dark.png`),
        900,
        520,
        join(DOCS_SHOTS_DIR, 'readme-hero.png'),
        2,
      );
      console.log('  ✓ docs/screenshots/readme-hero.png');

      await captureComposite(
        cdp,
        composerPort,
        tempAssetsDir,
        'compose-mobile.html',
        buildMobileCompositeHtml(
          `http://127.0.0.1:${composerPort}/mobile-boards.png`,
          `http://127.0.0.1:${composerPort}/mobile-list.png`,
          `http://127.0.0.1:${composerPort}/mobile-reader-light.png`,
          `http://127.0.0.1:${composerPort}/mobile-reader-dark.png`,
          `http://127.0.0.1:${composerPort}/mobile-board-mode.png`,
        ),
        1120,
        516,
        join(DOCS_SHOTS_DIR, 'readme-mobile.png'),
        2,
      );
      console.log('  ✓ docs/screenshots/readme-mobile.png');

      await captureComposite(
        cdp,
        composerPort,
        tempAssetsDir,
        'compose-og.html',
        buildOgImageHtml(
          iconDataUrl,
          `http://127.0.0.1:${composerPort}/desktop.png`,
          `http://127.0.0.1:${composerPort}/mobile-reader-dark.png`,
        ),
        1200,
        630,
        join(SITE_DIR, 'og-image.png'),
        1,
      );
      console.log('  ✓ site/og-image.png');
    }

    console.log('\nAll MinPtt screenshots & framed composites generated successfully!');
  } finally {
    cdp?.close();
    if (chromeProc && chromeProc.exitCode === null) {
      chromeProc.kill('SIGTERM');
    }
    if (appProc && appProc.exitCode === null) {
      appProc.kill('SIGTERM');
    }
    composerServer?.close();
    try {
      rmSync(tempRoot, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error(`\nScreenshot capture failed: ${err.message}`);
  process.exit(1);
});

// Shared zero-dependency Chrome discovery, CDP WebSocket client, and static
// HTTP server helpers for MinPtt scripts (requires Node 22+ built-in WebSocket).

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import { extname, resolve } from 'node:path';

export const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  'google-chrome',
  'google-chrome-stable',
  'chromium',
  'chromium-browser',
  'microsoft-edge',
];

export const DEFAULT_MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export function findExecutable(candidates) {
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
      // continue searching
    }
  }
  return null;
}

export function findChrome(explicitPath = process.env.CHROME_PATH || null) {
  return findExecutable([explicitPath, ...CHROME_CANDIDATES]);
}

export function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function waitForDebugger(port, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page;
      }
    } catch {
      // retry until timeout
    }
    await delay(120);
  }
  throw new Error('Chrome debugger timeout');
}

export function launchChrome(chromeBin, userDataDir, extraArgs = []) {
  return new Promise((resolveChrome, rejectChrome) => {
    const proc = spawn(
      chromeBin,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-background-networking',
        '--hide-scrollbars',
        '--force-color-profile=srgb',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        ...extraArgs,
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let stderrBuf = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        proc.kill('SIGKILL');
      } catch {}
      rejectChrome(new Error(`Timed out waiting for Chrome DevTools:\n${stderrBuf}`));
    }, 20_000);

    proc.once('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectChrome(new Error(`Chrome exited early (${code}):\n${stderrBuf}`));
    });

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

export class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.ws = null;
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', (e) => rej(new Error(`CDP WS error: ${e.message || e}`)), {
        once: true,
      });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else res(msg.result);
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) {
          try {
            fn(msg.params || {});
          } catch {
            // ignore listener error
          }
        }
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
    return () => this.listeners.get(method)?.delete(fn);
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
    for (const { reject: rej } of this.pending.values()) {
      rej(new Error('CDP connection closed'));
    }
    this.pending.clear();
    this.listeners.clear();
  }
}

export async function evalJs(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res?.exceptionDetails) {
    const desc =
      res.exceptionDetails.exception?.description ||
      res.exceptionDetails.text ||
      'Runtime.evaluate exception';
    throw new Error(desc);
  }
  return res?.result?.value;
}

export async function waitUntil(cdp, predicateExpr, timeoutMs = 15_000, label = predicateExpr) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await evalJs(cdp, predicateExpr);
    if (ok) return true;
    await delay(100);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
}

export async function setViewport(cdp, width, height, dpr, mobile) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: dpr,
    mobile,
  });
}

export async function screenshotPng(cdp) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  return Buffer.from(data, 'base64');
}

export function startStaticServer(rootDir, { basePath = '/', customHandler } = {}) {
  const normalizedBase = basePath.endsWith('/') ? basePath : `${basePath}/`;
  const absRoot = resolve(rootDir);
  return new Promise((resolveServer, rejectServer) => {
    const srv = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        if (customHandler) {
          const handled = await customHandler(req, res, url);
          if (handled) return;
        }
        let pathname = decodeURIComponent(url.pathname);
        if (normalizedBase !== '/' && pathname.startsWith(normalizedBase)) {
          pathname = pathname.slice(normalizedBase.length);
        } else if (pathname.startsWith('/')) {
          pathname = pathname.slice(1);
        }
        if (!pathname || pathname.endsWith('/')) {
          pathname += 'index.html';
        }
        const filePath = resolve(absRoot, pathname);
        if (!filePath.startsWith(absRoot)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
          // SPA fallback
          const fallback = resolve(absRoot, 'index.html');
          if (existsSync(fallback)) {
            res.writeHead(200, {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store',
            });
            res.end(readFileSync(fallback));
            return;
          }
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        res.writeHead(200, {
          'Content-Type':
            DEFAULT_MIME_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        res.end(readFileSync(filePath));
      } catch (err) {
        res.writeHead(500);
        res.end(String(err));
      }
    });
    srv.on('error', rejectServer);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolveServer({ server: srv, port: addr.port });
    });
  });
}

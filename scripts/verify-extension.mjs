#!/usr/bin/env node
// Automated offline Chrome MV3 extension verification (0 formal PTT hits).
//
// 1. Verifies `dist-extension/` post-build invariants (CSP, manifest, DCE).
// 2. Loads the REAL production `dist-extension/` into headless Chrome via CDP
//    `Extensions.loadUnpacked` with `--host-resolver-rules` blocking all non-loopback DNS,
//    intercepts `https://www.ptt.cc/*` with local golden fixtures, and asserts:
//      - 0 console errors, 0 uncaught page errors, 0 `Log.entryAdded` error/security logs,
//        and 0 `securitypolicyviolation` events
//      - MinPtt desktop 4-tab shell renders cleanly
//      - `chrome.tabs.query` and `chrome.tabs.getCurrent()` work without `tabs` permission
//      - Only MV3 `background.js` SW is registered (never VitePWA `sw.js`)
//      - Base DNR session rules (`Origin: https://term.ptt.cc` + `www.ptt.cc` no-cookie)
//        match exact `initiatorDomains`, `isUrlFilterCaseSensitive`, end anchor, and actions
//      - `showLinkPreviews` defaults to `false`; self-hosted relay, self-update, and
//        daily auto-login toggle are hidden in Settings
// 3. Verifies reverse DCE across `dist/` (and `dist-demo*` / synced native `public/` if present,
//    unless `--dist-only` is passed to avoid scanning stale pre-build directories inside `verify:gate`).
//    Also self-checks that every forbidden sentinel actually survives inside `dist-extension/assets/`.
//    Pass `--require-dist` to fail if `dist/` is missing.
// 4. Runs a real Chrome 127.0.0.1 loopback DNR + WebSocket `Origin` + end anchor +
//    `isUrlFilterCaseSensitive` + `tabIds` cross-tab `over18` isolation + `Set-Cookie` strip
//    (with `credentials: 'include'`) + cross-tab Web Locks smoke test.

import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { verifyExtensionOutput } from './build-extension.mjs';
import { findChrome } from './lib/cdp.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXT_DIR = join(ROOT, 'dist-extension');
const ARTIFACT_DIR = join(ROOT, 'artifacts/verify-extension');
const CHROME = findChrome();

const REVERSE_DCE_FORBIDDEN = [
  'minptt_ext_bbs_ws_lock',
  'minptt_ext_dnr_over18_lock',
  'ALREADY_CONNECTED_IN_OTHER_TAB',
  'declarativeNetRequest',
  'globalThis.chrome',
  '.permissions',
  'https://*/*',
  '未授與網站存取權限',
  '選用 HTTPS',
  '擴充功能明文',
  '不會永久儲存密碼',
];

function assert(cond, msg) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function collectJsFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) collectJsFiles(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

class PipeCdp {
  constructor(chromeProc) {
    this.proc = chromeProc;
    this.decoder = new StringDecoder('utf8');
    this.buf = '';
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Set();
    this.closed = false;

    const failAll = (reason) => {
      if (this.closed) return;
      this.closed = true;
      const err = new Error(reason);
      for (const { reject, timer } of this.pending.values()) {
        clearTimeout(timer);
        reject(err);
      }
      this.pending.clear();
    };

    this.proc.once('error', (err) => failAll(`Chrome process error: ${err.message}`));
    this.proc.once('exit', (code, signal) =>
      failAll(`Chrome exited unexpectedly (code=${code}, signal=${signal})`),
    );
    this.proc.stdio[3].on('error', (err) => failAll(`CDP write error: ${err.message}`));
    this.proc.stdio[4].on('error', (err) => failAll(`CDP read error: ${err.message}`));
    this.proc.stdio[4].on('data', (chunk) => {
      this.buf += this.decoder.write(chunk);
      for (let idx; (idx = this.buf.indexOf('\0')) !== -1; ) {
        const raw = this.buf.slice(0, idx);
        this.buf = this.buf.slice(idx + 1);
        if (!raw) continue;
        const msg = JSON.parse(raw);
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject, timer } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(timer);
          if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
          else resolve(msg.result);
        } else if (msg.method) {
          for (const h of this.eventHandlers) h(msg);
        }
      }
    });
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 8000) {
    if (this.closed) return Promise.reject(new Error(`CDP closed before ${method}`));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
      this.proc.stdio[3].write(`${JSON.stringify(payload)}\0`);
    });
  }

  async evalValue(expression, sessionId, timeoutMs = 8000) {
    const res = await this.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
      timeoutMs,
    );
    if (res?.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Runtime.evaluate threw';
      throw new Error(`Page evaluation failed: ${desc}`);
    }
    return res?.result?.value;
  }

  onEvent(handler) {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }
}

async function withChrome(fn) {
  assert(CHROME, 'Chrome binary not found');
  const profileDir = mkdtempSync(join(tmpdir(), 'minptt-ext-profile-'));
  const chromeArgs = [
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,804',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging',
    `--user-data-dir=${profileDir}`,
  ];
  if (process.platform === 'linux') {
    chromeArgs.push('--no-sandbox', '--disable-dev-shm-usage');
  }
  chromeArgs.push('about:blank');

  const chrome = spawn(CHROME, chromeArgs, {
    stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
  });
  // Drain stdout/stderr so Chrome never blocks on a full 64 KiB pipe buffer.
  let stderrTail = '';
  chrome.stdout.resume();
  chrome.stderr.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-8192);
  });

  const cdp = new PipeCdp(chrome);
  const cleanup = async () => {
    if (chrome.pid !== undefined && chrome.exitCode === null && chrome.signalCode === null) {
      const exited = new Promise((r) => {
        chrome.once('exit', r);
        chrome.once('error', r);
        chrome.once('close', r);
      });
      chrome.kill('SIGTERM');
      const timer = setTimeout(() => {
        if (chrome.exitCode === null && chrome.signalCode === null) {
          chrome.kill('SIGKILL');
        }
      }, 1000);
      await exited;
      clearTimeout(timer);
    }
    try {
      rmSync(profileDir, { recursive: true, force: true });
    } catch {
      // ignore macOS temp lock races
    }
  };
  try {
    return await fn(cdp);
  } catch (err) {
    if (stderrTail.trim()) {
      console.error('--- Chrome stderr tail ---\n' + stderrTail.trim());
    }
    throw err;
  } finally {
    await cleanup();
  }
}

function buildHotboardsFixtureHtml() {
  return `<!doctype html><html><body>
    <div class="b-ent"><a class="board" href="/bbs/Gossiping/index.html"><div class="board-name">Gossiping</div><div class="board-nuser"><span class="hl f1">9999</span></div><div class="board-class">綜合</div><div class="board-title">◎八卦板</div></a></div>
    <div class="b-ent"><a class="board" href="/bbs/NBA/index.html"><div class="board-name">NBA</div><div class="board-nuser"><span class="hl f2">3200</span></div><div class="board-class">籃球</div><div class="board-title">◎NBA 板</div></a></div>
  </body></html>`;
}

async function verifyProductionExtension() {
  console.log('1. Verifying dist-extension/ static invariants...');
  verifyExtensionOutput(EXT_DIR);

  const boardFixture = readFileSync(
    join(ROOT, 'scripts/fixtures/ui-golden/html/board-index-mixed.html'),
    'utf8',
  );
  const hotboardsFixture = buildHotboardsFixtureHtml();

  console.log('2. Loading real production dist-extension/ into headless Chrome (0 live PTT hits)...');
  await withChrome(async (cdp) => {
    const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR });
    assert(typeof extId === 'string' && extId.length === 32, `Unexpected extension ID: ${extId}`);

    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Log.enable', {}, sessionId);
    await cdp.send(
      'Page.addScriptToEvaluateOnNewDocument',
      {
        source: `
          window.__minpttCspViolations = [];
          document.addEventListener('securitypolicyviolation', (e) => {
            window.__minpttCspViolations.push({
              directive: e.violatedDirective,
              blockedURI: e.blockedURI,
              sourceFile: e.sourceFile,
            });
          });
        `,
      },
      sessionId,
    );
    await cdp.send(
      'Fetch.enable',
      { patterns: [{ urlPattern: 'https://*' }, { urlPattern: 'http://*' }] },
      sessionId,
    );

    const consoleErrors = [];
    const logErrors = [];
    const pageErrors = [];
    const interceptedUrls = [];

    cdp.onEvent((msg) => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === 'Fetch.requestPaused') {
        const { requestId, request } = msg.params;
        interceptedUrls.push(request.url);
        let body = boardFixture;
        let status = 200;
        if (request.url.startsWith('https://www.ptt.cc/bbs/hotboards.html')) {
          body = hotboardsFixture;
        } else if (request.url.startsWith('https://www.ptt.cc/')) {
          body = boardFixture;
        } else {
          status = 403;
          body = '';
        }
        void cdp
          .send(
            'Fetch.fulfillRequest',
            {
              requestId,
              responseCode: status,
              responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }],
              body: Buffer.from(body, 'utf8').toString('base64'),
            },
            sessionId,
          )
          .catch(() => {});
      } else if (msg.method === 'Runtime.exceptionThrown') {
        pageErrors.push(
          msg.params.exceptionDetails?.exception?.description ||
            msg.params.exceptionDetails?.text ||
            'Unknown runtime exception',
        );
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        consoleErrors.push(text);
      } else if (msg.method === 'Log.entryAdded') {
        const entry = msg.params.entry;
        if (entry && (entry.level === 'error' || entry.source === 'security')) {
          logErrors.push(`${entry.source}:${entry.level}:${entry.text}`);
        }
      }
    });

    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1280, height: 804, deviceScaleFactor: 2, mobile: false },
      sessionId,
    );
    await cdp.send('Page.navigate', { url: `chrome-extension://${extId}/index.html` }, sessionId);

    const deadline = Date.now() + 10_000;
    let probe = null;
    while (Date.now() < deadline) {
      let val = null;
      try {
        val = await cdp.evalValue(
          `(async () => {
            const rootText = document.getElementById('root')?.innerText || '';
            if (!rootText.includes('熱門') || !rootText.includes('看板') || !rootText.includes('設定')) {
              return null;
            }
            const ownTabs = await chrome.tabs.query({ url: chrome.runtime.getURL('index.html') + '*' });
            const currentTab = await chrome.tabs.getCurrent();
            const swReg = await navigator.serviceWorker?.getRegistration?.();
            const swUrl = swReg?.active?.scriptURL || swReg?.installing?.scriptURL || swReg?.waiting?.scriptURL || null;
            const pwaPrompt = Boolean(document.querySelector('[data-top-banner="true"]'));
            return {
              hasTabs: rootText.includes('熱門') && rootText.includes('看板') && rootText.includes('信箱') && rootText.includes('設定'),
              ownTabCount: ownTabs.length,
              currentTabId: typeof currentTab?.id === 'number' ? currentTab.id : null,
              swUrl,
              pwaPrompt,
            };
          })()`,
          sessionId,
        );
      } catch (err) {
        if (!/Execution context was destroyed/i.test(err instanceof Error ? err.message : String(err))) {
          throw err;
        }
      }
      if (val) {
        probe = val;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    assert(
      probe,
      `Extension UI failed to render. pageErrors=${JSON.stringify(pageErrors)} consoleErrors=${JSON.stringify(consoleErrors)} logErrors=${JSON.stringify(logErrors)}`,
    );
    assert(probe.hasTabs, 'Missing 4-tab shell in extension UI');
    assert(probe.ownTabCount >= 1, `chrome.tabs.query without tabs permission failed: ${probe.ownTabCount}`);
    assert(probe.currentTabId !== null, 'chrome.tabs.getCurrent() without tabs permission returned null');
    assert(
      !probe.swUrl || (!probe.swUrl.endsWith('/sw.js') && probe.swUrl.endsWith('/background.js')),
      `Expected only MV3 background.js service worker (never sw.js), got ${probe.swUrl}`,
    );
    assert(!probe.pwaPrompt, 'Extension page must not show PWA install banner');

    const existingTargetIds = new Set(
      ((await cdp.send('Target.getTargets')).targetInfos || []).map((t) => t.targetId),
    );
    const popupCreated = await cdp.evalValue(
      `(async () => {
        const win = await chrome.windows.create({
          url: 'about:blank',
          type: 'popup',
          width: 1280,
          height: 840,
          focused: true,
        });
        return {
          winType: win?.type ?? null,
          winId: typeof win?.id === 'number' ? win.id : null,
          tabId: typeof win?.tabs?.[0]?.id === 'number' ? win.tabs[0].id : null,
        };
      })()`,
      sessionId,
    );
    assert(
      popupCreated?.winType === 'popup' && popupCreated?.winId !== null && popupCreated?.tabId !== null,
      `Standalone popup app window creation failed: ${JSON.stringify(popupCreated)}`,
    );
    let popupSessionId = null;
    try {
      const { targetInfos } = await cdp.send('Target.getTargets');
      const popupTarget = (targetInfos || []).find(
        (t) => t.type === 'page' && !existingTargetIds.has(t.targetId),
      );
      assert(popupTarget, 'Could not locate newly created popup window page target');
      const attached = await cdp.send('Target.attachToTarget', {
        targetId: popupTarget.targetId,
        flatten: true,
      });
      popupSessionId = attached.sessionId;
      await cdp.send('Page.enable', {}, popupSessionId);
      await cdp.send('Runtime.enable', {}, popupSessionId);
      await cdp.send(
        'Fetch.enable',
        { patterns: [{ urlPattern: 'https://*' }, { urlPattern: 'http://*' }] },
        popupSessionId,
      );
      const onPopupFetch = (msg) => {
        if (!popupSessionId || msg.sessionId !== popupSessionId) return;
        if (msg.method === 'Fetch.requestPaused') {
          void cdp
            .send(
              'Fetch.failRequest',
              { requestId: msg.params.requestId, errorReason: 'BlockedByClient' },
              popupSessionId,
            )
            .catch(() => {});
        }
      };
      cdp.onEvent(onPopupFetch);
      await cdp.send(
        'Page.navigate',
        { url: `chrome-extension://${extId}/index.html` },
        popupSessionId,
      );
      const popupDeadline = Date.now() + 8_000;
      let popupCurrentTabId = null;
      while (Date.now() < popupDeadline) {
        try {
          const id = await cdp.evalValue(
            `(async () => {
              const t = await chrome.tabs.getCurrent();
              return typeof t?.id === 'number' ? t.id : null;
            })()`,
            popupSessionId,
          );
          if (id !== null) {
            popupCurrentTabId = id;
            break;
          }
        } catch {
          // retry while navigation commits
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      assert(
        popupCurrentTabId === popupCreated.tabId,
        `Popup chrome.tabs.getCurrent() mismatch: expected ${popupCreated.tabId}, got ${popupCurrentTabId}`,
      );
      const popupDiscovered = await cdp.evalValue(
        `(async () => {
          const ownTabs = await chrome.tabs.query({ url: chrome.runtime.getURL('index.html') + '*' });
          const fetchedWin = await chrome.windows.get(${popupCreated.winId});
          await chrome.windows.update(${popupCreated.winId}, { focused: true });
          return {
            foundInQuery: ownTabs.some((t) => t.id === ${popupCreated.tabId}),
            fetchedType: fetchedWin?.type ?? null,
          };
        })()`,
        sessionId,
      );
      assert(
        popupDiscovered?.foundInQuery && popupDiscovered?.fetchedType === 'popup',
        `Popup discovery/focus check failed: ${JSON.stringify(popupDiscovered)}`,
      );
      const swTarget = (targetInfos || []).find(
        (t) => t.type === 'service_worker' && t.url === `chrome-extension://${extId}/background.js`,
      );
      if (swTarget) {
        const swAttached = await cdp.send('Target.attachToTarget', {
          targetId: swTarget.targetId,
          flatten: true,
        });
        try {
          const hasSwWindows = await cdp.evalValue(
            `typeof chrome.windows?.create === 'function' && typeof chrome.windows?.get === 'function' && typeof chrome.windows?.update === 'function'`,
            swAttached.sessionId,
          );
          assert(hasSwWindows === true, 'MV3 background service worker missing chrome.windows API');
        } finally {
          await cdp.send('Target.detachFromTarget', { sessionId: swAttached.sessionId }).catch(() => {});
        }
      }
    } finally {
      if (popupSessionId) {
        await cdp.send('Target.detachFromTarget', { sessionId: popupSessionId }).catch(() => {});
      }
      await cdp
        .evalValue(`chrome.windows.remove(${popupCreated.winId}).catch(() => {})`, sessionId)
        .catch(() => {});
    }

    await new Promise((r) => setTimeout(r, 500));
    const rules = (await cdp.evalValue(`chrome.declarativeNetRequest.getSessionRules()`, sessionId)) || [];
    const wsRule = rules.find((r) => r.id === 1);
    const httpRule = rules.find((r) => r.id === 2);
    assert(wsRule, `Missing base WS Origin DNR rule. rules=${JSON.stringify(rules)}`);
    assert(
      wsRule.condition?.urlFilter === '|wss://ws.ptt.cc/bbs|',
      `WS DNR rule must anchor strictly to /bbs: ${JSON.stringify(wsRule)}`,
    );
    assert(
      wsRule.condition?.isUrlFilterCaseSensitive === true,
      `WS DNR rule must be case-sensitive: ${JSON.stringify(wsRule)}`,
    );
    assert(
      wsRule.condition?.initiatorDomains?.length === 1 && wsRule.condition.initiatorDomains[0] === extId,
      `WS DNR rule must be scoped to initiatorDomains=[extId]: ${JSON.stringify(wsRule)}`,
    );
    assert(
      wsRule.action?.requestHeaders?.some((h) => h.header === 'Origin' && h.value === 'https://term.ptt.cc') &&
        wsRule.action?.requestHeaders?.some((h) => h.header === 'Cookie' && h.operation === 'remove') &&
        wsRule.action?.responseHeaders?.some((h) => h.header === 'Set-Cookie' && h.operation === 'remove'),
      `WS DNR rule headers incomplete: ${JSON.stringify(wsRule)}`,
    );
    assert(httpRule, `Missing base HTTP no-cookie DNR rule. rules=${JSON.stringify(rules)}`);
    assert(
      httpRule.condition?.initiatorDomains?.length === 1 &&
        httpRule.condition.initiatorDomains[0] === extId &&
        httpRule.condition?.requestDomains?.length === 1 &&
        httpRule.condition.requestDomains[0] === 'www.ptt.cc' &&
        httpRule.action?.requestHeaders?.some((h) => h.header === 'Cookie' && h.operation === 'remove') &&
        httpRule.action?.responseHeaders?.some((h) => h.header === 'Set-Cookie' && h.operation === 'remove'),
      `HTTP DNR rule incomplete: ${JSON.stringify(httpRule)}`,
    );

    const sc = await cdp.evalValue(
      `(async () => {
        const btns = [...document.querySelectorAll('button')];
        const settingsBtn = btns.find((b) => {
          const rect = b.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && ((b.textContent || '').trim() === '設定' || (b.getAttribute('aria-label') || '').includes('設定'));
        });
        settingsBtn?.click();
        let lpToggle = null;
        const waitEnd = Date.now() + 3000;
        while (Date.now() < waitEnd) {
          lpToggle = document.querySelector('[data-testid="settings-show-link-previews"]');
          if (lpToggle) break;
          await new Promise((r) => setTimeout(r, 80));
        }
        const text = document.body.innerText || '';
        return {
          lpChecked: lpToggle?.getAttribute('aria-checked') ?? null,
          hasRelayInput: text.includes('自訂 BBS WebSocket 中繼'),
          hasSelfUpdateBtn: text.includes('檢查更新'),
          hasDailyAutoLogin: text.includes('每日自動登入'),
        };
      })()`,
      sessionId,
    );
    assert(sc?.lpChecked === 'false', `Expected showLinkPreviews default false, got ${sc?.lpChecked}`);
    assert(!sc?.hasRelayInput, 'Self-hosted WS relay input must be hidden in extension Settings');
    assert(!sc?.hasSelfUpdateBtn, 'Self-update button must be hidden in extension Settings');
    assert(!sc?.hasDailyAutoLogin, 'Daily auto-login toggle must be hidden in extension Settings');

    await cdp.evalValue(
      `(async () => {
        const btns = [...document.querySelectorAll('button')];
        const hotBtn = btns.find((b) => {
          const rect = b.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && ((b.textContent || '').trim() === '熱門' || (b.getAttribute('aria-label') || '').includes('熱門'));
        });
        hotBtn?.click();
        await new Promise((r) => setTimeout(r, 200));
      })()`,
      sessionId,
    );
    mkdirSync(ARTIFACT_DIR, { recursive: true });
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
    writeFileSync(join(ARTIFACT_DIR, 'extension-home.png'), Buffer.from(shot.data, 'base64'));

    const cspViolations = (await cdp.evalValue(`window.__minpttCspViolations || []`, sessionId)) || [];
    const nonPttRequests = interceptedUrls.filter((u) => !u.startsWith('https://www.ptt.cc/'));
    assert(nonPttRequests.length === 0, `Unexpected non-PTT requests: ${JSON.stringify(nonPttRequests)}`);
    assert(interceptedUrls.some((u) => u.startsWith('https://www.ptt.cc/')), 'Expected direct https://www.ptt.cc fetch');
    assert(cspViolations.length === 0, `CSP violations: ${JSON.stringify(cspViolations)}`);
    assert(pageErrors.length === 0, `Uncaught page errors: ${JSON.stringify(pageErrors)}`);
    assert(consoleErrors.length === 0, `Console errors: ${JSON.stringify(consoleErrors)}`);
    assert(logErrors.length === 0, `Browser security/error log entries: ${JSON.stringify(logErrors)}`);
    console.log(`   ✓ Rendered cleanly (extId=${extId}, tabId=${probe.currentTabId}, rules=${rules.length}, intercepted=${interceptedUrls.length} PTT URLs, 0 errors/CSP)`);
  });
}

function verifyReverseDce(requireDist, distOnly) {
  console.log('3. Checking reverse DCE across non-extension bundles...');
  const extAssetsBundle = collectJsFiles(join(EXT_DIR, 'assets'))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');
  for (const token of REVERSE_DCE_FORBIDDEN) {
    assert(
      extAssetsBundle.includes(token),
      `REVERSE_DCE_FORBIDDEN sentinel "${token}" does not appear in dist-extension/assets/ (minifier drift?)`,
    );
  }
  const distDir = join(ROOT, 'dist');
  if (requireDist && !existsSync(join(distDir, 'index.html'))) {
    throw new Error('dist/index.html missing with --require-dist');
  }
  const targets = distOnly
    ? ['dist']
    : [
        'dist',
        'dist-demo',
        'dist-demo-nightly',
        'ios/App/App/public',
        'android/app/src/main/assets/public',
      ];
  let checked = 0;
  for (const rel of targets) {
    const abs = join(ROOT, rel);
    if (!existsSync(abs)) continue;
    checked += 1;
    for (const file of collectJsFiles(abs)) {
      const content = readFileSync(file, 'utf8');
      for (const token of REVERSE_DCE_FORBIDDEN) {
        assert(!content.includes(token), `Extension token "${token}" leaked into ${relative(ROOT, file)}`);
      }
    }
  }
  console.log(`   ✓ Zero extension-only symbols across ${checked} bundle director${checked === 1 ? 'y' : 'ies'}`);
}

async function verifyLoopbackDnrAndWebLocks() {
  console.log('4. Verifying real Chrome DNR (Origin, anchor, case-sensitivity, tabIds isolation, Set-Cookie strip) & Web Locks on 127.0.0.1...');
  const observed = {
    wsOriginBbs: null,
    wsOriginOther: null,
    over18Tab1: null,
    over18Tab2: null,
    over18Upper: null,
    plainIncludeAfterSetCookie: null,
  };
  const server = http.createServer((req, res) => {
    const url = req.url || '';
    if (url === '/over18') {
      const tag = req.headers['x-tab-tag'];
      if (tag === '1') observed.over18Tab1 = req.headers.cookie ?? null;
      else if (tag === '2') observed.over18Tab2 = req.headers.cookie ?? null;
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Set-Cookie': 'leak=1; Path=/' });
      res.end('ok-18');
      return;
    }
    if (url === '/OVER18') {
      observed.over18Upper = req.headers.cookie ?? null;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok-upper');
      return;
    }
    if (url === '/plain') {
      observed.plainIncludeAfterSetCookie = req.headers.cookie ?? null;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok-plain');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, req) => {
    if (req.url === '/bbs') observed.wsOriginBbs = req.headers.origin ?? null;
    else observed.wsOriginOther = req.headers.origin ?? null;
    ws.send(Buffer.from('bbs-hello'));
    setTimeout(() => ws.close(), 150);
  });

  const tmpExt = mkdtempSync(join(tmpdir(), 'minptt-ext-loopback-'));
  try {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    writeFileSync(
      join(tmpExt, 'manifest.json'),
      JSON.stringify({
        manifest_version: 3,
        name: 'MinPtt Loopback Test',
        version: '0.0.1',
        permissions: ['declarativeNetRequestWithHostAccess'],
        host_permissions: ['http://127.0.0.1/*', 'ws://127.0.0.1/*'],
      }),
    );
    writeFileSync(join(tmpExt, 'test.html'), '<!doctype html><html><body></body></html>');

    await withChrome(async (cdp) => {
      const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: tmpExt });
      const t1 = await cdp.send('Target.createTarget', { url: `chrome-extension://${extId}/test.html` });
      const s1 = (await cdp.send('Target.attachToTarget', { targetId: t1.targetId, flatten: true })).sessionId;
      const t2 = await cdp.send('Target.createTarget', { url: `chrome-extension://${extId}/test.html` });
      const s2 = (await cdp.send('Target.attachToTarget', { targetId: t2.targetId, flatten: true })).sessionId;
      await cdp.send('Runtime.enable', {}, s1);
      await cdp.send('Runtime.enable', {}, s2);
      await new Promise((r) => setTimeout(r, 200));

      const r1 = await cdp.evalValue(
        `(async () => {
          const id = chrome.runtime.id;
          const tab = await chrome.tabs.getCurrent();
          const tabId = tab.id;
          await chrome.declarativeNetRequest.updateSessionRules({
            removeRuleIds: [1, 2, 1000],
            addRules: [
              {
                id: 1, priority: 1,
                action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Origin', operation: 'set', value: 'https://term.ptt.cc' }, { header: 'Cookie', operation: 'remove' }], responseHeaders: [{ header: 'Set-Cookie', operation: 'remove' }] },
                condition: { urlFilter: '|ws://127.0.0.1:${port}/bbs|', isUrlFilterCaseSensitive: true, initiatorDomains: [id], resourceTypes: ['websocket'] }
              },
              {
                id: 2, priority: 1,
                action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Cookie', operation: 'remove' }], responseHeaders: [{ header: 'Set-Cookie', operation: 'remove' }] },
                condition: { requestDomains: ['127.0.0.1'], initiatorDomains: [id], resourceTypes: ['xmlhttprequest', 'other'] }
              },
              {
                id: 1000, priority: 2,
                action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Cookie', operation: 'set', value: 'over18=1' }], responseHeaders: [{ header: 'Set-Cookie', operation: 'remove' }] },
                condition: { urlFilter: '|http://127.0.0.1:${port}/over18|', isUrlFilterCaseSensitive: true, initiatorDomains: [id], tabIds: [tabId], resourceTypes: ['xmlhttprequest', 'other'] }
              }
            ]
          });
          // Use credentials: 'include' so a surviving Set-Cookie would actually be stored and resent!
          await (await fetch('http://127.0.0.1:${port}/over18', { credentials: 'include', headers: { 'X-Tab-Tag': '1' } })).text();
          await (await fetch('http://127.0.0.1:${port}/OVER18', { credentials: 'include' })).text();
          const openWs = (p) => new Promise((res, rej) => {
            const ws = new WebSocket('ws://127.0.0.1:${port}' + p);
            ws.binaryType = 'arraybuffer';
            ws.onmessage = (ev) => res(new TextDecoder().decode(ev.data));
            ws.onerror = () => rej('ws-err');
          });
          const ws1 = await openWs('/bbs');
          const ws2 = await openWs('/bbs2');
          const acquired = await new Promise((resolve, reject) => {
            window.__lockDone = navigator.locks.request('minptt_ext_bbs_ws_lock', { ifAvailable: true }, async (lock) => {
              if (!lock) return resolve(false);
              await new Promise((rel) => { window.__releaseLock = rel; resolve(true); });
            });
            window.__lockDone.catch((err) => reject(err));
          });
          return { ws1, ws2, acquired };
        })()`,
        s1,
      );

      // Tab 2 must NOT receive Tab 1's tabIds-scoped over18=1 cookie, and must be blocked by Web Lock.
      const tab2Blocked = await cdp.evalValue(
        `(async () => {
          await (await fetch('http://127.0.0.1:${port}/over18', { credentials: 'include', headers: { 'X-Tab-Tag': '2' } })).text();
          return navigator.locks.request('minptt_ext_bbs_ws_lock', { ifAvailable: true }, async (lock) => Boolean(lock));
        })()`,
        s2,
      );
      // Remove rule 2 so any Set-Cookie: leak=1 that wasn't stripped on /over18 would be resent on /plain.
      await cdp.evalValue(
        `(async () => {
          await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [2] });
          await (await fetch('http://127.0.0.1:${port}/plain', { credentials: 'include' })).text();
        })()`,
        s1,
      );
      await cdp.evalValue(`(async () => { window.__releaseLock?.(); await window.__lockDone; })()`, s1);
      const tab2AfterRelease = await cdp.evalValue(
        `navigator.locks.request('minptt_ext_bbs_ws_lock', { ifAvailable: true }, async (lock) => Boolean(lock))`,
        s2,
      );

      assert(r1?.ws1 === 'bbs-hello' && r1?.ws2 === 'bbs-hello', 'WS round-trip failed');
      assert(observed.wsOriginBbs === 'https://term.ptt.cc', `WS /bbs Origin mismatch: ${observed.wsOriginBbs}`);
      assert(
        observed.wsOriginOther !== 'https://term.ptt.cc',
        `WS end anchor failed: /bbs2 unexpectedly got ${observed.wsOriginOther}`,
      );
      assert(observed.over18Tab1 === 'over18=1', `Tab 1 missing over18=1: ${observed.over18Tab1}`);
      assert(observed.over18Tab2 === null, `Tab 2 leaked Tab 1 over18=1 cookie: ${observed.over18Tab2}`);
      assert(observed.over18Upper === null, `isUrlFilterCaseSensitive failed: /OVER18 got ${observed.over18Upper}`);
      assert(
        observed.plainIncludeAfterSetCookie === null,
        `Set-Cookie strip failed: /plain received ${observed.plainIncludeAfterSetCookie}`,
      );
      assert(r1?.acquired === true, 'Tab 1 failed to acquire Web Lock');
      assert(tab2Blocked === false, 'Tab 2 should be blocked while Tab 1 holds Web Lock');
      assert(tab2AfterRelease === true, 'Tab 2 should acquire Web Lock after Tab 1 releases');
    });
    console.log('   ✓ Loopback DNR (Origin, anchor, case-sensitivity, tabIds isolation, Set-Cookie strip) & Web Locks verified');
  } finally {
    wss.close();
    server.close();
    server.closeAllConnections?.();
    rmSync(tmpExt, { recursive: true, force: true });
  }
}

const requireDist = process.argv.includes('--require-dist');
const distOnly = process.argv.includes('--dist-only');
await verifyProductionExtension();
verifyReverseDce(requireDist, distOnly);
await verifyLoopbackDnrAndWebLocks();
console.log('ALL CHROME MV3 EXTENSION CHECKS PASSED');

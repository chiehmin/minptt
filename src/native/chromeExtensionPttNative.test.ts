import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createChromeExtensionPttNative,
  MAX_WS_MESSAGE_BYTES,
  normalizeExactDnrRequestUrl,
  PTT_REQUIRED_ORIGIN,
  type ChromeExtensionApi,
  type DnrRule,
  type WebLocksLike,
} from './chromeExtensionPttNative';
import { setExtensionModeOverrideForTests } from './extensionEnv';
import { loadState } from '../store/appStorePersistence';
// @ts-expect-error -- untyped local ESM build script tested directly for manifest/CSP contracts
import { buildChromeManifest, extractSingleInlineThemeScript, isValidChromeVersion, scanHtmlScripts, verifyExtensionOutput } from '../../scripts/build-extension.mjs';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

function createSharedChromeRegistry() {
  const activeRules = new Map<number, DnrRule>();
  return {
    activeRules,
    forTab(tabId: number | null, opts: { linkPreviewGranted?: boolean; extId?: string } = {}) {
      const api: ChromeExtensionApi = {
        runtime: { id: opts.extId ?? 'testextensionid00000000000000000' },
        declarativeNetRequest: {
          async getSessionRules() {
            return [...activeRules.values()].map((r) => structuredClone(r));
          },
          async updateSessionRules({ removeRuleIds = [], addRules = [] }) {
            for (const id of removeRuleIds) activeRules.delete(id);
            for (const rule of addRules) activeRules.set(rule.id, structuredClone(rule));
          },
        },
        tabs: {
          async getCurrent() {
            return tabId === null ? undefined : { id: tabId };
          },
        },
        permissions: {
          async contains() {
            return Boolean(opts.linkPreviewGranted);
          },
        },
      };
      return api;
    },
  };
}

function createMockLocks(): {
  locks: WebLocksLike;
  held: Set<string>;
} {
  const held = new Set<string>();
  const queues = new Map<string, Array<() => void>>();
  const locks: WebLocksLike = {
    async request(name, options, callback) {
      while (held.has(name)) {
        if (options?.ifAvailable) {
          return callback(null);
        }
        await new Promise<void>((resolve) => {
          const q = queues.get(name) ?? [];
          q.push(resolve);
          queues.set(name, q);
        });
      }
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
        const q = queues.get(name);
        if (q && q.length > 0) {
          const next = q.shift()!;
          next();
        }
      }
    },
  };
  return { locks, held };
}

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readonly url: string;
  binaryType = 'blob';
  readyState = 0;
  sent: Uint8Array[] = [];
  throwOnSend = false;
  closedWith: { code?: number; reason?: string } | null = null;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
  send(data: ArrayBufferView | ArrayBuffer | string) {
    if (this.throwOnSend) throw new DOMException('InvalidStateError');
    if (data instanceof Uint8Array) this.sent.push(new Uint8Array(data));
    else if (ArrayBuffer.isView(data)) {
      this.sent.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    }
  }
  close(code?: number, reason?: string) {
    // Enforce WHATWG WebSocket close-code contract (only undefined, 1000, or 3000-4999).
    if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) {
      throw new DOMException(`Invalid close code ${code}`, 'InvalidAccessError');
    }
    this.readyState = 3;
    this.closedWith = { code, reason };
  }
  emitOpen() {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }
  emitBinary(bytes: Uint8Array) {
    const copy = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(copy).set(bytes);
    this.onmessage?.({ data: copy } as MessageEvent);
  }
  emitError() {
    this.onerror?.(new Event('error'));
  }
  emitClose(code = 1000, reason = '') {
    this.readyState = 3;
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

function makeResponse(
  body: string | Uint8Array,
  init: { status?: number; url?: string; headers?: Record<string, string> } = {},
): Response {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  const res = new Response(stream, { status: init.status ?? 200, headers: init.headers });
  if (init.url) {
    Object.defineProperty(res, 'url', { value: init.url, configurable: true });
  }
  return res;
}

afterEach(() => {
  setExtensionModeOverrideForTests(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('chromeExtensionPttNative', () => {
  it('enforces strict https://www.ptt.cc allowlist (incl. schemeless userinfo) and post-redirect host pinning', async () => {
    const reg = createSharedChromeRegistry();
    const fetchFn = vi.fn(async () =>
      makeResponse('<html>ok</html>', { url: 'https://evil.example/phish' }),
    );
    const adapter = createChromeExtensionPttNative({ chrome: reg.forTab(1), fetchFn });

    for (const bad of [
      'http://www.ptt.cc/bbs/Gossiping/index.html',
      'https://www.ptt.cc:8443/bbs/Gossiping/index.html',
      'https://user:pass@www.ptt.cc/bbs/Gossiping/index.html',
      'https:@www.ptt.cc/bbs/Gossiping/index.html',
      'https:/@www.ptt.cc/bbs/Gossiping/index.html',
      'https:\\@www.ptt.cc/bbs/Gossiping/index.html',
      'https://www.ptt.cc.evil.com/bbs/Gossiping/index.html',
      'javascript:alert(1)',
    ]) {
      await expect(adapter.httpGet({ url: bad })).rejects.toMatchObject({ code: 'INVALID_URL' });
    }
    expect(fetchFn).not.toHaveBeenCalled();

    await expect(
      adapter.httpGet({ url: 'https://www.ptt.cc/bbs/Gossiping/index.html' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN_REDIRECT' });
  });

  it('escapes DNR wildcard metacharacters in exact-URL filters', () => {
    const normalized = normalizeExactDnrRequestUrl(
      new URL('https://www.ptt.cc/bbs/Gossiping/search?q=a*b^c|d#frag'),
    );
    expect(normalized).not.toContain('*');
    expect(normalized).not.toContain('^');
    expect(normalized).not.toContain('|');
    expect(normalized).not.toContain('#');
    expect(normalized).toContain('a%2Ab%5Ec%7Cd');
  });

  it('scopes over18 DNR rules by tabId, coordinates rule IDs across tabs, and purges stale reload rules', async () => {
    const reg = createSharedChromeRegistry();
    // Simulate an orphaned rule left by an earlier reload of tab 10 (and a live rule for tab 99)
    reg.activeRules.set(1050, {
      id: 1050,
      priority: 2,
      action: { type: 'modifyHeaders' },
      condition: { tabIds: [10], resourceTypes: ['xmlhttprequest'] },
    });
    reg.activeRules.set(1000, {
      id: 1000,
      priority: 2,
      action: { type: 'modifyHeaders' },
      condition: { tabIds: [99], resourceTypes: ['xmlhttprequest'] },
    });

    const sharedLocks = createMockLocks();
    let releaseTab10!: () => void;
    let tab10RuleId: number | null = null;
    let tab20RuleId: number | null = null;

    const tab10 = createChromeExtensionPttNative({
      chrome: reg.forTab(10),
      locks: sharedLocks.locks,
      fetchFn: vi.fn(async (_input, init) => {
        expect(init?.credentials).toBe('omit');
        expect(init?.referrerPolicy).toBe('no-referrer');
        const r = [...reg.activeRules.values()].find((x) => x.condition.tabIds?.includes(10));
        tab10RuleId = r?.id ?? null;
        expect(r?.condition.isUrlFilterCaseSensitive).toBe(true);
        await new Promise<void>((res) => {
          releaseTab10 = res;
        });
        return makeResponse('ok10', { url: 'https://www.ptt.cc/bbs/Gossiping/index.html' });
      }),
    });
    const tab20 = createChromeExtensionPttNative({
      chrome: reg.forTab(20),
      locks: sharedLocks.locks,
      fetchFn: vi.fn(async () => {
        const r = [...reg.activeRules.values()].find((x) => x.condition.tabIds?.includes(20));
        tab20RuleId = r?.id ?? null;
        return makeResponse('ok20', { url: 'https://www.ptt.cc/bbs/Gossiping/index.html' });
      }),
    });

    const url = 'https://www.ptt.cc/bbs/Gossiping/index.html';
    const p1 = tab10.httpGet({ url, headers: { Cookie: 'over18=1' } });
    while (tab10RuleId === null) await new Promise((r) => setTimeout(r, 0));
    expect(reg.activeRules.has(1050)).toBe(false); // stale tab 10 rule purged on init
    expect(reg.activeRules.has(1000)).toBe(true); // unrelated tab 99 rule untouched
    expect(tab10RuleId).not.toBe(1000);

    // Tab 20 acquires a distinct rule ID scoped to tab 20 without blocking or colliding
    await tab20.httpGet({ url, headers: { Cookie: 'over18=1' } });
    expect(tab20RuleId).not.toBeNull();
    expect(tab20RuleId).not.toBe(tab10RuleId);
    expect(tab20RuleId).not.toBe(1000);

    releaseTab10();
    await p1;
    expect(reg.activeRules.has(tab10RuleId)).toBe(false);
    expect(reg.activeRules.get(1)?.condition.urlFilter).toBe('|wss://ws.ptt.cc/bbs|');
    expect(reg.activeRules.get(1)?.condition.isUrlFilterCaseSensitive).toBe(true);

    // Missing tabId fails closed for over18=true
    const noTab = createChromeExtensionPttNative({ chrome: reg.forTab(null), locks: sharedLocks.locks });
    await expect(noTab.httpGet({ url, headers: { Cookie: 'over18=1' } })).rejects.toMatchObject({
      code: 'EXTENSION_UNAVAILABLE',
    });
  });

  it('serializes same-tab over18 install, failed install, release, and conflicting false requests', async () => {
    const reg = createSharedChromeRegistry();
    const api = reg.forTab(7);
    const origUpdate = api.declarativeNetRequest.updateSessionRules.bind(api.declarativeNetRequest);
    let gateInstall: (() => void) | null = null;
    let failNextInstall = false;
    let gateRemove: (() => void) | null = null;
    let failNextRemove = false;

    api.declarativeNetRequest.updateSessionRules = async (opts) => {
      if (opts.addRules?.some((r) => r.priority === 2)) {
        if (gateInstall) {
          await new Promise<void>((r) => {
            const prev = gateInstall!;
            gateInstall = null;
            prev();
            setTimeout(r, 15);
          });
        }
        if (failNextInstall) {
          failNextInstall = false;
          throw new Error('dnr install failed');
        }
      } else if (opts.removeRuleIds?.some((id) => id >= 1000)) {
        if (gateRemove) {
          await new Promise<void>((r) => {
            const prev = gateRemove!;
            gateRemove = null;
            prev();
            setTimeout(r, 15);
          });
        }
        if (failNextRemove) {
          failNextRemove = false;
          throw new Error('dnr remove failed');
        }
      }
      return origUpdate(opts);
    };

    const events: string[] = [];
    const adapter = createChromeExtensionPttNative({
      chrome: api,
      locks: createMockLocks().locks,
      fetchFn: vi.fn(async (_u, init) => {
        const hasRule = [...reg.activeRules.values()].some((r) => r.priority === 2);
        const tag = ((init?.headers ?? {}) as Record<string, string>)['X-Tag'] ?? '';
        events.push(`${tag}:rule=${hasRule}`);
        return makeResponse('ok', { url: 'https://www.ptt.cc/bbs/Gossiping/index.html' });
      }),
    });
    const url = 'https://www.ptt.cc/bbs/Gossiping/index.html';

    // Concurrent over18=true R2 waits while R1 is installing; if R1 fails, R2 recovers cleanly
    let installStarted = false;
    gateInstall = () => {
      installStarted = true;
    };
    failNextInstall = true;
    const r1 = adapter.httpGet({ url, headers: { Cookie: 'over18=1', 'X-Tag': 'r1' } });
    while (!installStarted) await new Promise((r) => setTimeout(r, 0));
    const r2 = adapter.httpGet({ url, headers: { Cookie: 'over18=1', 'X-Tag': 'r2' } });
    await expect(r1).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    await expect(r2).resolves.toMatchObject({ status: 200 });
    expect(events).toEqual(['r2:rule=true']);

    // over18=false arriving while over18=true is removing its rule waits until removal completes
    events.length = 0;
    let removeStarted = false;
    gateRemove = () => {
      removeStarted = true;
    };
    const r3 = adapter.httpGet({ url, headers: { Cookie: 'over18=1', 'X-Tag': 'r3' } });
    while (!removeStarted) await new Promise((r) => setTimeout(r, 0));
    const r4 = adapter.httpGet({ url, headers: { 'X-Tag': 'r4' } });
    await Promise.all([r3, r4]);
    expect(events).toEqual(['r3:rule=true', 'r4:rule=false']);

    // Failed remove keeps rule ID out of reuse; subsequent over18=false on same URL MUST fail closed
    // while flush fails, and succeeds without over18=1 once flush recovers.
    failNextRemove = true;
    await adapter.httpGet({ url, headers: { Cookie: 'over18=1', 'X-Tag': 'r5' } });
    const stuckIds = [...reg.activeRules.keys()].filter((id) => id >= 1000);
    expect(stuckIds.length).toBe(1);

    failNextRemove = true;
    events.length = 0;
    await expect(adapter.httpGet({ url, headers: { 'X-Tag': 'r5-false-blocked' } })).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });
    expect(events).toEqual([]); // fetchFn never ran while stale over18 rule remained active

    // A subsequent over18=false on the same URL flushes `stuckId` directly and runs without over18=1
    await adapter.httpGet({ url, headers: { 'X-Tag': 'r6-false-after-flush' } });
    expect(events).toEqual(['r6-false-after-flush:rule=false']);
    expect([...reg.activeRules.keys()].filter((id) => id >= 1000)).toEqual([]);

    // Another over18=true on a different URL must pick a distinct ID (never reusing a stuck ID)
    failNextRemove = true;
    await adapter.httpGet({ url, headers: { Cookie: 'over18=1', 'X-Tag': 'r7-stuck' } });
    const stuckId2 = [...reg.activeRules.keys()].find((id) => id >= 1000)!;
    expect(stuckId2).toBeGreaterThanOrEqual(1000);
    failNextRemove = true;
    const otherUrl = 'https://www.ptt.cc/bbs/Gossiping/other.html';
    await adapter.httpGet({ url: otherUrl, headers: { Cookie: 'over18=1', 'X-Tag': 'r7-other' } });
    const otherRuleId = [...reg.activeRules.keys()].find((id) => id >= 1000)!;
    expect(otherRuleId).not.toBe(stuckId2);
    expect(reg.activeRules.has(stuckId2)).toBe(false);
    expect(reg.activeRules.get(otherRuleId)?.condition?.urlFilter).toContain('other.html');
    events.length = 0;
    await adapter.httpGet({ url: otherUrl, headers: { 'X-Tag': 'r8-other-flush' } });
    expect(events).toEqual(['r8-other-flush:rule=false']);
    expect([...reg.activeRules.keys()].filter((id) => id >= 1000)).toEqual([]);
  });

  it('does not poison inFlightUrls on rule exhaustion, reports REQUEST_TIMEOUT on lease wait, retries /ask/over18 once, and enforces 8 MiB overflow cap', async () => {
    const reg = createSharedChromeRegistry();
    reg.activeRules.set(1000, {
      id: 1000,
      priority: 2,
      action: { type: 'modifyHeaders' },
      condition: { tabIds: [999], resourceTypes: ['xmlhttprequest'] },
    });
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u === 'https://www.ptt.cc/bbs/Gossiping') {
        return makeResponse('gate', {
          url: 'https://www.ptt.cc/ask/over18?from=%2Fbbs%2FGossiping%2Findex.html',
        });
      }
      if (u === 'https://www.ptt.cc/bbs/Gossiping/index.html') {
        return makeResponse('board-ok', { url: u });
      }
      if (u.includes('huge')) {
        return makeResponse('x', {
          url: u,
          headers: { 'content-length': String(9 * 1024 * 1024) },
        });
      }
      if (u.includes('slow')) {
        return new Promise<Response>((_res, rej) => {
          setTimeout(() => rej(new DOMException('Aborted', 'AbortError')), 200);
        });
      }
      return makeResponse('ok', { url: u });
    });

    const adapter = createChromeExtensionPttNative({
      chrome: reg.forTab(5),
      locks: createMockLocks().locks,
      fetchFn,
      maxOver18RuleId: 1000,
    });
    const url = 'https://www.ptt.cc/bbs/Gossiping';
    await expect(adapter.httpGet({ url, headers: { Cookie: 'over18=1' } })).rejects.toMatchObject({
      code: 'RESOURCE_EXHAUSTED',
    });
    // Free rule 1000: slot must NOT be poisoned; canonical /ask/over18?from= retries once
    reg.activeRules.delete(1000);
    const recovered = await adapter.httpGet({ url, headers: { Cookie: 'over18=1' } });
    expect(recovered.body).toBe('board-ok');

    // Omitted maxBytes rejects >8 MiB with RESPONSE_TOO_LARGE
    await expect(
      adapter.httpGet({ url: 'https://www.ptt.cc/bbs/Test/huge.html' }),
    ).rejects.toMatchObject({ code: 'RESPONSE_TOO_LARGE' });

    // Timeout while blocked on conflicting lease maps to REQUEST_TIMEOUT (not REQUEST_CANCELLED)
    let releaseHold!: () => void;
    fetchFn.mockImplementationOnce(
      async () =>
        new Promise<Response>((res) => {
          releaseHold = () => res(makeResponse('ok', { url: 'https://www.ptt.cc/bbs/Test/wait.html' }));
        }),
    );
    const hold = adapter.httpGet({
      url: 'https://www.ptt.cc/bbs/Test/wait.html',
      headers: { Cookie: 'over18=1' },
    });
    while (!releaseHold) await new Promise((r) => setTimeout(r, 0));
    const waiter = adapter.httpGet({
      url: 'https://www.ptt.cc/bbs/Test/wait.html',
      timeoutMs: 1000,
    });
    await expect(waiter).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' });
    releaseHold();
    await hold;
  });

  it('truncates explicit positive maxBytes without U+FFFD and supports cancelHttpRequest', async () => {
    const reg = createSharedChromeRegistry();
    const cjk = new TextEncoder().encode('你好世界');
    let cancelled = false;
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('slow')) {
        return new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener('abort', () =>
            rej(new DOMException('Aborted', 'AbortError')),
          );
        });
      }
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(cjk);
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(stream, { status: 200 });
    });

    const adapter = createChromeExtensionPttNative({
      chrome: reg.forTab(1),
      locks: createMockLocks().locks,
      fetchFn,
    });
    const res = await adapter.httpGet({
      url: 'https://www.ptt.cc/bbs/Test/M.1.A.1.html',
      maxBytes: 5,
    });
    expect(res.body).toBe('你');
    expect(res.body).not.toContain('\uFFFD');
    expect(cancelled).toBe(true);

    const slow = adapter.httpGet({
      url: 'https://www.ptt.cc/bbs/Test/slow.html',
      requestId: 'req-42',
    });
    await new Promise((r) => setTimeout(r, 5));
    await adapter.cancelHttpRequest({ requestId: 'req-42' });
    await expect(slow).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' });
  });

  it('gates fetchLinkPreview on optional permission, blocks SSRF/redirects, and checks Content-Type', async () => {
    const reg = createSharedChromeRegistry();
    const fetchFn = vi.fn();
    const a1 = createChromeExtensionPttNative({
      chrome: reg.forTab(1, { linkPreviewGranted: false }),
      fetchFn,
    });
    const res = await a1.fetchLinkPreview({ url: 'https://example.com/post' });
    expect(res.status).toBe(403);
    expect(fetchFn).not.toHaveBeenCalled();

    const a2 = createChromeExtensionPttNative({
      chrome: reg.forTab(1, { linkPreviewGranted: true }),
      fetchFn,
    });
    for (const bad of [
      'http://example.com/post',
      'https://127.0.0.1/admin',
      'https://localhost/admin',
      'https://[::1]/admin',
      'https:@example.com/',
      'https://user:pass@example.com/',
      'https://example.com:8443/',
    ]) {
      await expect(a2.fetchLinkPreview({ url: bad })).rejects.toMatchObject({
        code: 'INVALID_URL',
      });
    }

    fetchFn.mockImplementationOnce(async (_u, init) => {
      expect(init?.redirect).toBe('error');
      expect(init?.credentials).toBe('omit');
      expect(init?.referrerPolicy).toBe('no-referrer');
      return makeResponse('pdf', { headers: { 'content-type': 'application/pdf' } });
    });
    await expect(a2.fetchLinkPreview({ url: 'https://example.com/doc.pdf' })).rejects.toMatchObject({
      code: 'UNSUPPORTED_CONTENT_TYPE',
    });

    // openBrowser rejects invalid URLs and control chars
    await expect(a2.openBrowser({ url: 'https://[invalid' })).rejects.toMatchObject({
      code: 'INVALID_URL',
    });
    await expect(a2.openBrowser({ url: 'https://example.com/\r\nbad' })).rejects.toMatchObject({
      code: 'INVALID_URL',
    });
  });

  it('enforces shortenUrl host pinning, per-provider uploadImage timeout fallback, and cancelUpload', async () => {
    vi.useFakeTimers();
    const reg = createSharedChromeRegistry();
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(init?.credentials).toBe('omit');
      expect(init?.redirect).toBe('error');
      if (url.startsWith('https://is.gd/')) {
        return makeResponse(JSON.stringify({ shorturl: 'https://evil.example/abc' }));
      }
      if (url.startsWith('https://tinyurl.com/')) {
        return makeResponse('https://tinyurl.com/xyz123');
      }
      if (url.startsWith('https://freeimage.host/')) {
        return new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener('abort', () =>
            rej(new DOMException('Aborted', 'AbortError')),
          );
        });
      }
      if (url.startsWith('https://catbox.moe/')) {
        return makeResponse('https://files.catbox.moe/ok.png');
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const adapter = createChromeExtensionPttNative({ chrome: reg.forTab(1), fetchFn });
    await expect(adapter.shortenUrl({ url: 'https://@example.com/x' })).rejects.toMatchObject({
      code: 'INVALID_URL',
    });
    await expect(
      adapter.shortenUrl({ url: 'https://example.com/very/long/path' }),
    ).resolves.toEqual({
      shortUrl: 'https://tinyurl.com/xyz123',
      provider: 'tinyurl.com',
    });

    // Primary stalls past 20s -> falls back to catbox with its own budget
    const uploadPromise = adapter.uploadImage({
      dataBase64: btoa('pngdata'),
      filename: 'a.png',
      mimeType: 'image/png',
    });
    await vi.advanceTimersByTimeAsync(20_500);
    await expect(uploadPromise).resolves.toEqual({
      url: 'https://files.catbox.moe/ok.png',
      provider: 'catbox.moe',
    });

    // cancelUpload rejects with UPLOAD_CANCELLED immediately
    const cancelledUpload = adapter.uploadImage({
      dataBase64: btoa('pngdata'),
      filename: 'b.png',
      mimeType: 'image/png',
      requestId: 'up-1',
    });
    await adapter.cancelUpload?.({ requestId: 'up-1' });
    await expect(cancelledUpload).rejects.toMatchObject({ code: 'UPLOAD_CANCELLED' });
  });

  it('enforces WS allowlists, WHATWG close code 1000, lock races, Blob FIFO order, terminal onerror teardown, and fail-closed vault', async () => {
    FakeWebSocket.instances = [];
    const reg = createSharedChromeRegistry();
    const sharedLocks = createMockLocks();
    const tabA = createChromeExtensionPttNative({
      chrome: reg.forTab(1),
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
      locks: sharedLocks.locks,
      pageTarget: null,
    });
    const tabB = createChromeExtensionPttNative({
      chrome: reg.forTab(2),
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
      locks: sharedLocks.locks,
      pageTarget: null,
    });

    // Missing/rejecting locks fail closed (never silently bypass cross-tab exclusion)
    const noLocks = createChromeExtensionPttNative({
      chrome: reg.forTab(3),
      locks: null,
      pageTarget: null,
    });
    await expect(
      noLocks.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: PTT_REQUIRED_ORIGIN }),
    ).rejects.toMatchObject({ code: 'LOCK_UNAVAILABLE' });

    // Vault fail-closed
    await expect(tabA.saveCredentials({ username: 'u', password: 'p' })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
    await expect(tabA.loadCredentials()).resolves.toEqual({ username: null, password: null });
    await expect(tabA.listSavedAccounts()).resolves.toEqual({ accounts: [], activeUsername: null });

    // WS allowlist
    await expect(
      tabA.wsConnect({ url: 'wss:@ws.ptt.cc/bbs', origin: PTT_REQUIRED_ORIGIN }),
    ).rejects.toMatchObject({ code: 'INVALID_URL' });
    await expect(
      tabA.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: 'https://evil.example' }),
    ).rejects.toMatchObject({ code: 'INVALID_URL' });

    const received: string[] = [];
    const errors: string[] = [];
    await tabA.addListener('wsMessage', (e) => received.push(atob(e.dataBase64)));
    await tabA.addListener('wsError', (e) => errors.push(e.message));

    await tabA.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: PTT_REQUIRED_ORIGIN });
    const ws1 = FakeWebSocket.instances[0];
    ws1.emitOpen();

    // wsSend accepts empty string, rejects whitespace & >1 MiB, wraps send exceptions
    await tabA.wsSend({ dataBase64: '' });
    expect(ws1.sent[0].byteLength).toBe(0);
    await expect(tabA.wsSend({ dataBase64: 'YW Jj' })).rejects.toMatchObject({
      code: 'INVALID_ARGUMENT',
    });
    ws1.throwOnSend = true;
    await expect(tabA.wsSend({ dataBase64: btoa('hi') })).rejects.toMatchObject({
      code: 'SEND_FAILED',
    });
    ws1.throwOnSend = false;

    // Blob FIFO ordering: slow Blob followed by ArrayBuffer arrives in order
    let resolveBlob!: (buf: ArrayBuffer) => void;
    const slowBlob = new Blob(['FIRST']);
    slowBlob.arrayBuffer = () => new Promise<ArrayBuffer>((r) => { resolveBlob = r; });
    ws1.onmessage?.({ data: slowBlob } as MessageEvent);
    ws1.emitBinary(new TextEncoder().encode('SECOND'));
    expect(received).toEqual([]);
    resolveBlob(new TextEncoder().encode('FIRST').buffer);
    await new Promise((r) => setTimeout(r, 10));
    expect(received).toEqual(['FIRST', 'SECOND']);

    // Cross-tab rejection
    await expect(
      tabB.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: PTT_REQUIRED_ORIGIN }),
    ).rejects.toMatchObject({ code: 'ALREADY_CONNECTED_IN_OTHER_TAB' });

    // Oversized frame closes with WHATWG-valid code 1000 (not 1009!) and releases lock
    ws1.emitBinary(new Uint8Array(MAX_WS_MESSAGE_BYTES + 1));
    expect(errors.length).toBe(1);
    expect(ws1.readyState).toBe(3);
    expect(ws1.closedWith?.code).toBe(1000);

    // ws.onerror without ws.onclose tears down socket & releases lock before emitting (no wsClose needed)
    await tabA.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: PTT_REQUIRED_ORIGIN });
    const ws2 = FakeWebSocket.instances[1];
    ws2.emitError();
    expect(ws2.readyState).toBe(3);
    await new Promise((r) => setTimeout(r, 0));
    expect(sharedLocks.held.size).toBe(0);

    // removeAllListeners closes active socket and releases lock
    await tabA.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: PTT_REQUIRED_ORIGIN });
    expect(sharedLocks.held.size).toBe(1);
    await tabA.removeAllListeners();
    expect(sharedLocks.held.size).toBe(0);
    await expect(
      tabB.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: PTT_REQUIRED_ORIGIN }),
    ).resolves.toMatchObject({ token: expect.any(Number) });
    await tabB.wsClose();
  });

  it('handles gated ensureBaseDnrRules, deferred lock callback, and sync wsConnect inside wsClose without false busy', async () => {
    FakeWebSocket.instances = [];
    const reg = createSharedChromeRegistry();
    const api = reg.forTab(1);
    const origUpdate = api.declarativeNetRequest.updateSessionRules.bind(api.declarativeNetRequest);
    let releaseDnr1!: () => void;
    let dnrCalls = 0;
    api.declarativeNetRequest.updateSessionRules = async (opts) => {
      dnrCalls += 1;
      if (dnrCalls === 1) {
        await new Promise<void>((r) => {
          releaseDnr1 = r;
        });
      }
      return origUpdate(opts);
    };
    const sharedLocks = createMockLocks();
    let deferFirstLock = true;
    let releaseDeferredLock!: () => void;
    const wrappedLocks: WebLocksLike = {
      async request(name, opts, cb) {
        if (deferFirstLock && name === 'minptt_ext_bbs_ws_lock') {
          deferFirstLock = false;
          await new Promise<void>((r) => {
            releaseDeferredLock = r;
          });
        }
        return sharedLocks.locks.request(name, opts, cb);
      },
    };
    const tabA = createChromeExtensionPttNative({
      chrome: api,
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
      locks: wrappedLocks,
      pageTarget: null,
    });

    // (a) C2 arrives while C1 is awaiting deferred locks.request callback
    const d1 = tabA.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: PTT_REQUIRED_ORIGIN });
    while (!releaseDeferredLock) await new Promise((r) => setTimeout(r, 0));
    const d2 = tabA.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: PTT_REQUIRED_ORIGIN });
    releaseDeferredLock();
    await expect(d1).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' });

    // (b) d2 now pauses inside gated ensureBaseDnrRules; d3 supersedes it
    while (dnrCalls < 1) await new Promise((r) => setTimeout(r, 0));
    const d3 = tabA.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: PTT_REQUIRED_ORIGIN });
    releaseDnr1();
    await expect(d2).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' });
    const r3 = await d3;
    expect(r3.token).toBeGreaterThan(0);
    expect(sharedLocks.held.size).toBe(1);

    // (c) Synchronous wsConnect inside wsClose listener waits for outgoing lock release
    let reconnectPromise: Promise<{ token: number }> | null = null;
    await tabA.addListener('wsClose', () => {
      if (!reconnectPromise) {
        reconnectPromise = tabA.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: PTT_REQUIRED_ORIGIN });
      }
    });
    const wsActive = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    wsActive.emitClose(1006, 'drop');
    expect(reconnectPromise).not.toBeNull();
    const r4 = await reconnectPromise!;
    expect(r4.token).toBeGreaterThan(r3.token);
    await tabA.wsClose();
    expect(sharedLocks.held.size).toBe(0);
  });

  it('rejects missing/empty fetchLinkPreview Content-Type, !locks over18, and /ask/over18 traversal or aborted retry', async () => {
    const reg = createSharedChromeRegistry();
    const noLocks = createChromeExtensionPttNative({ chrome: reg.forTab(1), locks: null });
    await expect(
      noLocks.httpGet({
        url: 'https://www.ptt.cc/bbs/Gossiping/index.html',
        headers: { Cookie: 'over18=1' },
      }),
    ).rejects.toMatchObject({ code: 'LOCK_UNAVAILABLE' });

    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes('no-ct')) return makeResponse('<html></html>', { headers: {} });
      if (u.includes('empty-ct')) return makeResponse('<html></html>', { headers: { 'content-type': '; charset=utf-8' } });
      if (u.includes('traversal')) {
        return makeResponse('gate', {
          url: 'https://www.ptt.cc/ask/over18?from=%2Fbbs%2F..%2Fsecret',
        });
      }
      if (u.includes('cancel-retry')) {
        return makeResponse('gate', {
          url: 'https://www.ptt.cc/ask/over18?from=%2Fbbs%2FGossiping%2Findex.html',
        });
      }
      return makeResponse('should-not-fetch');
    });

    const adapter = createChromeExtensionPttNative({
      chrome: reg.forTab(1, { linkPreviewGranted: true }),
      locks: createMockLocks().locks,
      fetchFn,
    });
    await expect(adapter.fetchLinkPreview({ url: 'https://example.com/no-ct' })).rejects.toMatchObject({
      code: 'UNSUPPORTED_CONTENT_TYPE',
    });
    await expect(adapter.fetchLinkPreview({ url: 'https://example.com/empty-ct' })).rejects.toMatchObject({
      code: 'UNSUPPORTED_CONTENT_TYPE',
    });

    // Leading extra slash in authority is rejected
    await expect(adapter.httpGet({ url: 'https:///@www.ptt.cc/bbs/Test/index.html' })).rejects.toMatchObject({
      code: 'INVALID_URL',
    });

    // /bbs/../secret, encoded slashes, and backslashes in /ask/over18?from= do not trigger retry
    for (const badFrom of [
      '%2Fbbs%2F..%2Fsecret',
      '%2Fbbs%2F..%252fsecret',
      '%2Fbbs%5CGossiping%2Findex.html',
    ]) {
      fetchFn.mockReset();
      fetchFn.mockResolvedValueOnce(
        makeResponse('gate', { url: `https://www.ptt.cc/ask/over18?from=${badFrom}` }),
      );
      const trav = await adapter.httpGet({
        url: 'https://www.ptt.cc/bbs/traversal',
        headers: { Cookie: 'over18=1' },
      });
      expect(trav.body, badFrom).toBe('gate');
      expect(fetchFn, badFrom).toHaveBeenCalledTimes(1);
    }

    // Superseding while removeOver18Rule is pending rejects the older request with REQUEST_CANCELLED,
    // does not launch a retry, and leaves the superseding request with the same requestId intact.
    fetchFn.mockReset();
    fetchFn.mockImplementation(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes('cancel-retry')) {
        return makeResponse('gate', {
          url: 'https://www.ptt.cc/ask/over18?from=%2Fbbs%2FGossiping%2Findex.html',
        });
      }
      return makeResponse('newer-ok');
    });
    const api = reg.forTab(2);
    const origUpdate = api.declarativeNetRequest.updateSessionRules.bind(api.declarativeNetRequest);
    let onRemove: (() => void) | null = null;
    let blockNextRemove = true;
    api.declarativeNetRequest.updateSessionRules = async (opts) => {
      if (
        blockNextRemove &&
        (!opts.addRules || opts.addRules.length === 0) &&
        opts.removeRuleIds?.some((id) => id >= 1000)
      ) {
        blockNextRemove = false;
        await new Promise<void>((r) => {
          onRemove = r;
        });
      }
      return origUpdate(opts);
    };
    const cancelAdapter = createChromeExtensionPttNative({
      chrome: api,
      locks: createMockLocks().locks,
      fetchFn,
    });
    const req = cancelAdapter.httpGet({
      url: 'https://www.ptt.cc/bbs/cancel-retry',
      headers: { Cookie: 'over18=1' },
      requestId: 'r-same',
    });
    while (!onRemove) await new Promise((r) => setTimeout(r, 0));
    // Supersede `r-same` with a newer request while the older removeOver18Rule is still pending
    const newerReq = cancelAdapter.httpGet({
      url: 'https://www.ptt.cc/bbs/Test/newer.html',
      requestId: 'r-same',
    });
    (onRemove as () => void)();
    await expect(req).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' });
    await expect(newerReq).resolves.toMatchObject({ status: 200, body: 'newer-ok' });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('recovers reload orphan purge after transient getCurrentTabId failure, preserves REQUEST_CANCELLED past timeoutMs, and guards missing getSessionRules / pagehide / wsConnect errors', async () => {
    const reg = createSharedChromeRegistry();
    reg.activeRules.set(1234, {
      id: 1234,
      priority: 2,
      action: { type: 'modifyHeaders' },
      condition: { tabIds: [7], resourceTypes: ['xmlhttprequest'] },
    });
    let tabCalls = 0;
    const api = reg.forTab(7);
    api.tabs = {
      async getCurrent() {
        tabCalls += 1;
        if (tabCalls <= 2) throw new Error('transient');
        return { id: 7 };
      },
    };
    const pageListeners = new Map<string, Set<EventListener>>();
    const pageTarget = {
      addEventListener(type: string, fn: EventListener) {
        const s = pageListeners.get(type) ?? new Set();
        s.add(fn);
        pageListeners.set(type, s);
      },
      removeEventListener(type: string, fn: EventListener) {
        pageListeners.get(type)?.delete(fn);
      },
    };
    const origUpdate = api.declarativeNetRequest.updateSessionRules.bind(api.declarativeNetRequest);
    let failRemoveOnce = false;
    let onNextRemoveEnter: (() => void) | null = null;
    let releaseHeldRemove: (() => void) | null = null;
    api.declarativeNetRequest.updateSessionRules = async (opts) => {
      if ((!opts.addRules || opts.addRules.length === 0) && opts.removeRuleIds?.length) {
        if (failRemoveOnce) {
          failRemoveOnce = false;
          throw new Error('remove boom');
        }
        if (onNextRemoveEnter) {
          const notify = onNextRemoveEnter;
          onNextRemoveEnter = null;
          await new Promise<void>((r) => {
            releaseHeldRemove = r;
            notify();
          });
        }
      }
      return origUpdate(opts);
    };
    const fetchFn = vi.fn(async () => makeResponse('ok'));
    const adapter = createChromeExtensionPttNative({
      chrome: api,
      locks: createMockLocks().locks,
      fetchFn,
      pageTarget,
    });

    // First call: getCurrent() fails transiently twice (fast path + inside lock); base rules install, orphan 1234 remains
    await expect(adapter.httpGet({ url: 'https://www.ptt.cc/bbs/Test/1.html' })).resolves.toMatchObject({
      status: 200,
    });
    expect(reg.activeRules.has(1234)).toBe(true);

    // Second call: getCurrent() recovers to tab 7 -> orphan 1234 is purged without re-skipping
    await expect(adapter.httpGet({ url: 'https://www.ptt.cc/bbs/Test/2.html' })).resolves.toMatchObject({
      status: 200,
    });
    expect(reg.activeRules.has(1234)).toBe(false);

    // Failed remove retains pagehide listener; subsequent flush unbinds pagehide once empty
    failRemoveOnce = true;
    await adapter.httpGet({
      url: 'https://www.ptt.cc/bbs/Gossiping/flush.html',
      headers: { Cookie: 'over18=1' },
    });
    expect(pageListeners.get('pagehide')?.size ?? 0).toBe(1);
    await adapter.httpGet({ url: 'https://www.ptt.cc/bbs/Gossiping/flush.html' });
    expect(pageListeners.get('pagehide')?.size ?? 0).toBe(0);

    // Explicit cancel before timeoutMs still reports REQUEST_CANCELLED even after the real timeout
    // timer fires AND Date.now() passes timeoutMs while removeOver18Rule is still pending.
    vi.useFakeTimers();
    try {
      const removeEntered = new Promise<void>((resolve) => {
        onNextRemoveEnter = resolve;
      });
      const cancelSlow = adapter.httpGet({
        url: 'https://www.ptt.cc/bbs/Gossiping/slow.html',
        headers: { Cookie: 'over18=1' },
        requestId: 'r-slow',
        timeoutMs: 1000,
      });
      await removeEntered;
      await adapter.cancelHttpRequest({ requestId: 'r-slow' });
      await vi.advanceTimersByTimeAsync(1_500);
      const release = releaseHeldRemove as (() => void) | null;
      release?.();
      releaseHeldRemove = null;
      await expect(cancelSlow).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' });
    } finally {
      vi.useRealTimers();
    }

    // Missing getSessionRules fails closed with EXTENSION_UNAVAILABLE on over18=true
    const noGetApi = reg.forTab(8);
    delete (noGetApi.declarativeNetRequest as Partial<ChromeExtensionApi['declarativeNetRequest']>).getSessionRules;
    const noGetAdapter = createChromeExtensionPttNative({
      chrome: noGetApi,
      locks: createMockLocks().locks,
      fetchFn,
    });
    await expect(
      noGetAdapter.httpGet({
        url: 'https://www.ptt.cc/bbs/Gossiping/x.html',
        headers: { Cookie: 'over18=1' },
      }),
    ).rejects.toMatchObject({ code: 'EXTENSION_UNAVAILABLE' });

    // wsConnect wraps non-coded ensureBaseDnrRules error as NETWORK_ERROR, and superseded wsConnect gets REQUEST_CANCELLED
    const errApi = reg.forTab(9);
    let rejectBase!: (e: Error) => void;
    errApi.declarativeNetRequest.updateSessionRules = () =>
      new Promise<void>((_, rej) => {
        rejectBase = rej;
      });
    const sharedLocks = createMockLocks();
    const errWs = createChromeExtensionPttNative({
      chrome: errApi,
      locks: sharedLocks.locks,
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
    });
    const c1 = errWs.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: PTT_REQUIRED_ORIGIN });
    while (!rejectBase) await new Promise((r) => setTimeout(r, 0));
    rejectBase(new Error('raw dnr failure'));
    await expect(c1).rejects.toMatchObject({ code: 'NETWORK_ERROR' });

    let rejectBase2!: (e: Error) => void;
    errApi.declarativeNetRequest.updateSessionRules = () =>
      new Promise<void>((_, rej) => {
        rejectBase2 = rej;
      });
    const c2 = errWs.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: PTT_REQUIRED_ORIGIN });
    while (!rejectBase2) await new Promise((r) => setTimeout(r, 0));
    const closeP = errWs.wsClose();
    rejectBase2(new Error('raw dnr failure 2'));
    await expect(c2).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' });
    await closeP;

    // closeActiveSocket skips ws.close() when readyState >= 2
    FakeWebSocket.instances.length = 0;
    const okWs = createChromeExtensionPttNative({
      chrome: reg.forTab(10),
      locks: sharedLocks.locks,
      WebSocketCtor: FakeWebSocket as unknown as typeof WebSocket,
    });
    await okWs.wsConnect({ url: 'wss://ws.ptt.cc/bbs', origin: PTT_REQUIRED_ORIGIN });
    const sock = FakeWebSocket.instances[0];
    sock.readyState = 2; // CLOSING
    await okWs.wsClose();
    expect(sock.closedWith).toBeNull();
  });

  it('validates Chrome manifest version bounds, quote-aware HTML script scanning, and extension legacy showLinkPreviews hydration', () => {
    expect(isValidChromeVersion('0.6.2')).toBe(true);
    expect(isValidChromeVersion('0.0.0')).toBe(false);
    expect(isValidChromeVersion('0.06.2')).toBe(false);
    expect(isValidChromeVersion('1.2.70000')).toBe(false);

    const manifest = buildChromeManifest('0.7.0-nightly+abc1234');
    expect(manifest.version).toBe('0.7.0');
    expect(manifest.version_name).toBe('0.7.0-nightly+abc1234');
    expect(manifest.content_security_policy.extension_pages).toBe(
      "script-src 'self'; object-src 'none'",
    );

    const { scriptBody, updatedHtml } = extractSingleInlineThemeScript(
      '<head><!-- <script>ignored()</script> --><script data-src="fake.js">window.__x=1;</script ><script src = "/app.js"></script></head>',
    );
    expect(scriptBody).toBe('window.__x=1;');
    expect(updatedHtml).toContain('<script src="/theme-init.js"></script>');
    expect(() =>
      extractSingleInlineThemeScript('<script>alert(1)</script><script data-src="x">y</script>'),
    ).toThrow(/Expected exactly 1/);
    expect(() =>
      extractSingleInlineThemeScript('<script src="/app.js"/>evil()</script>'),
    ).toThrow(/self-closing/);

    // HTML5 comments, quoted/unquoted attributes, end tags, and RCDATA elements cannot hide a following <script>
    for (const tricky of [
      '<meta name="description" content="<!--"><script>alert(1)</script>',
      '<meta content="<!--"><script>alert(1)</script><meta content="-->">',
      '<!--><script>alert(1)</script>',
      '<!---><script>alert(1)</script>',
      '<!-- hi --!><script>alert(1)</script>',
      '<title><!--</title><script>alert(1)</script>',
      "<div title=it's><script>alert(1)</script>",
      '<meta name=foo"bar><script>alert(1)</script>',
      '</div title="><!--"><script>alert(1)</script>',
      '<style></style title="><!--"><script>alert(1)</script>',
    ]) {
      expect(scanHtmlScripts(tricky), tricky).toHaveLength(1);
    }

    // Legacy localStorage with `autoLoadImages: true` and no `showLinkPreviews` stays false in extension mode
    const store = new Map<string, string>([
      ['minptt_state_v1', JSON.stringify({ settings: { autoLoadImages: true } })],
    ]);
    let throwOnGetItem = false;
    const mockStorage = {
      getItem: (k: string) => {
        if (throwOnGetItem) throw new Error('storage blocked');
        return store.get(k) ?? null;
      },
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    vi.stubGlobal('localStorage', mockStorage);
    vi.stubGlobal('window', { localStorage: mockStorage });
    setExtensionModeOverrideForTests(true);
    expect(loadState().settings.showLinkPreviews).toBe(false);
    // Empty, corrupt JSON, and throwing storage also default showLinkPreviews to false in extension mode
    store.clear();
    expect(loadState().settings.showLinkPreviews).toBe(false);
    store.set('minptt_state_v1', '{not-json');
    expect(loadState().settings.showLinkPreviews).toBe(false);
    throwOnGetItem = true;
    expect(loadState().settings.showLinkPreviews).toBe(false);
    throwOnGetItem = false;
    store.set('minptt_state_v1', JSON.stringify({ settings: { autoLoadImages: true } }));
    // In non-extension mode, legacy fallback to `autoLoadImages: true` is preserved
    setExtensionModeOverrideForTests(false);
    expect(loadState().settings.showLinkPreviews).toBe(true);

    // verifyExtensionOutput rejects inline handlers, javascript: URIs, remote scripts, workbox, and extra manifest fields
    const tmp = mkdtempSync(join(tmpdir(), 'minptt-ext-verify-unit-'));
    try {
      mkdirSync(join(tmp, 'icons'));
      for (const s of [16, 32, 48, 128]) writeFileSync(join(tmp, `icons/icon-${s}.png`), 'png');
      writeFileSync(join(tmp, 'background.js'), '// bg');
      writeFileSync(join(tmp, 'theme-init.js'), 'localStorage.getItem("minptt_theme_v1");');
      writeFileSync(join(tmp, 'app.js'), 'const x = "minptt_ext_bbs_ws_lock";');
      const goodManifest = buildChromeManifest('0.6.2');
      const goodHtml = '<!doctype html><html><head><script src="/theme-init.js"></script><script type="module" src="/app.js"></script></head><body></body></html>';
      writeFileSync(join(tmp, 'manifest.json'), JSON.stringify(goodManifest));
      writeFileSync(join(tmp, 'index.html'), goodHtml);
      expect(() => verifyExtensionOutput(tmp)).not.toThrow();

      writeFileSync(join(tmp, 'index.html'), goodHtml.replace('<body>', '<body onload="x()">'));
      expect(() => verifyExtensionOutput(tmp)).toThrow(/inline event handler/);

      writeFileSync(join(tmp, 'index.html'), goodHtml.replace('<body>', '<body><!-- hi --!><img onerror="x()">'));
      expect(() => verifyExtensionOutput(tmp)).toThrow(/inline event handler/);

      writeFileSync(join(tmp, 'index.html'), goodHtml.replace('<body>', '<body><div title=it\'s><img onerror="x()"></div>'));
      expect(() => verifyExtensionOutput(tmp)).toThrow(/inline event handler/);

      writeFileSync(join(tmp, 'index.html'), goodHtml.replace('<body>', '<body></div title="><!--"><img onerror="x()">'));
      expect(() => verifyExtensionOutput(tmp)).toThrow(/inline event handler/);

      writeFileSync(join(tmp, 'index.html'), goodHtml.replace('<body>', '<body><textarea><img onerror="x()"></textarea>'));
      expect(() => verifyExtensionOutput(tmp)).not.toThrow();

      writeFileSync(join(tmp, 'index.html'), goodHtml.replace('<body>', '<body><a href="javascript:alert(1)"></a>'));
      expect(() => verifyExtensionOutput(tmp)).toThrow(/javascript: URI/);

      writeFileSync(join(tmp, 'index.html'), goodHtml.replace('src="/app.js"', 'src="https://cdn.example/app.js"'));
      expect(() => verifyExtensionOutput(tmp)).toThrow(/non-local script src/);

      writeFileSync(join(tmp, 'index.html'), goodHtml);
      writeFileSync(join(tmp, 'workbox-abc.js'), '// wb');
      expect(() => verifyExtensionOutput(tmp)).toThrow(/Forbidden PWA artifact/);
      rmSync(join(tmp, 'workbox-abc.js'));

      writeFileSync(
        join(tmp, 'manifest.json'),
        JSON.stringify({ ...goodManifest, web_accessible_resources: [] }),
      );
      expect(() => verifyExtensionOutput(tmp)).toThrow(/web_accessible_resources/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('background service worker opens a standalone popup app window, restores minimized windows, deduplicates pendingUrl, handles vanished windows, and falls back to a tab', async () => {
    const bgSrc = readFileSync(resolve(process.cwd(), 'extension/background.js'), 'utf8');
    const appUrl = 'chrome-extension://testext123/index.html';

    let onClicked: (() => void) | null = null;
    let onTabRemoved: ((tabId: number) => void) | null = null;
    let onWindowRemoved: ((windowId: number) => void) | null = null;
    let existingTabs: Array<{ id: number; windowId: number }> = [];
    let pendingTabById = new Map<number, { id: number; windowId: number; url?: string; pendingUrl?: string }>();
    let windowState: string | null = 'normal';
    let windowGetShouldReject = false;
    let windowUpdateShouldReject = false;
    let windowExistsAfterUpdateFailure = true;
    let shouldFailWindowCreate = false;

    const tabsUpdate = vi.fn(async () => ({}));
    const tabsGet = vi.fn(async (id: number) => {
      const found = pendingTabById.get(id);
      if (!found) throw new Error('No tab');
      return found;
    });
    const tabsCreate = vi.fn(async () => ({ id: 99, windowId: 500 }));
    const windowsCreate = vi.fn(async () => {
      if (shouldFailWindowCreate) throw new Error('popup unsupported');
      return { id: 77, type: 'popup', tabs: [{ id: 12, windowId: 77 }] };
    });
    const windowsGet = vi.fn(async (id: number) => {
      if (windowGetShouldReject) throw new Error('window gone');
      if (windowState === null) return null;
      return { id, state: windowState };
    });
    const windowsUpdate = vi.fn(async () => {
      if (windowUpdateShouldReject) {
        if (!windowExistsAfterUpdateFailure) windowGetShouldReject = true;
        throw new Error('update failed');
      }
      return {};
    });

    const mockChrome: Record<string, unknown> = {
      runtime: {
        id: 'testext123',
        getURL: (p: string) => `chrome-extension://testext123/${p}`,
        onInstalled: { addListener: vi.fn() },
        onStartup: { addListener: vi.fn() },
      },
      declarativeNetRequest: {
        getSessionRules: vi.fn(async () => []),
        updateSessionRules: vi.fn(async () => {}),
      },
      tabs: {
        query: vi.fn(async () => existingTabs),
        get: tabsGet,
        update: tabsUpdate,
        create: tabsCreate,
        onRemoved: {
          addListener: vi.fn((fn: (tabId: number) => void) => {
            onTabRemoved = fn;
          }),
        },
      },
      windows: {
        create: windowsCreate,
        get: windowsGet,
        update: windowsUpdate,
        onRemoved: {
          addListener: vi.fn((fn: (windowId: number) => void) => {
            onWindowRemoved = fn;
          }),
        },
      },
      action: {
        onClicked: {
          addListener: vi.fn((fn: () => void) => {
            onClicked = fn;
          }),
        },
      },
    };

    const runBg = new Function('chrome', 'navigator', bgSrc);
    runBg(mockChrome, { locks: undefined });
    expect(onClicked).toBeTypeOf('function');

    // 1. Concurrent clicks while no MinPtt tab exists coalesce into a single standalone popup window
    let releaseCreate!: () => void;
    windowsCreate.mockImplementationOnce(
      () =>
        new Promise((resolveWin) => {
          releaseCreate = () => resolveWin({ id: 77, type: 'popup', tabs: [{ id: 12, windowId: 77 }] });
        }),
    );
    onClicked!();
    onClicked!();
    await vi.waitFor(() => expect(windowsCreate).toHaveBeenCalledTimes(1));
    releaseCreate();
    await new Promise((r) => setTimeout(r, 0));
    expect(windowsCreate).toHaveBeenCalledWith({
      url: appUrl,
      type: 'popup',
      width: 1280,
      height: 840,
      focused: true,
    });
    expect(tabsCreate).not.toHaveBeenCalled();

    // 1b. Second click before index.html commits (`tabs.query` returns [], tab only has `pendingUrl`) focuses instead of duplicating
    existingTabs = [];
    pendingTabById.set(12, { id: 12, windowId: 77, url: '', pendingUrl: appUrl });
    onClicked!();
    await vi.waitFor(() => expect(tabsUpdate).toHaveBeenCalledWith(12, { active: true }));
    expect(windowsCreate).toHaveBeenCalledTimes(1);

    // 2. Clicking when an existing window is minimized restores state: 'normal' and focuses it
    pendingTabById.clear();
    existingTabs = [{ id: 12, windowId: 77 }];
    windowState = 'minimized';
    onClicked!();
    await vi.waitFor(() => expect(windowsUpdate).toHaveBeenCalledTimes(2));
    expect(windowsUpdate).toHaveBeenLastCalledWith(77, { focused: true, state: 'normal' });
    expect(windowsCreate).toHaveBeenCalledTimes(1);

    // 3. Clicking when maximized keeps maximized state (only passes focused: true)
    windowState = 'maximized';
    onClicked!();
    await vi.waitFor(() => expect(windowsUpdate).toHaveBeenCalledTimes(3));
    expect(windowsUpdate).toHaveBeenLastCalledWith(77, { focused: true });

    // 3b. windows.get returning null or rejecting still focuses without throwing or duplicating
    windowState = null;
    onClicked!();
    await vi.waitFor(() => expect(windowsUpdate).toHaveBeenCalledTimes(4));
    expect(windowsCreate).toHaveBeenCalledTimes(1);

    windowGetShouldReject = true;
    onClicked!();
    await vi.waitFor(() => expect(windowsUpdate).toHaveBeenCalledTimes(5));
    expect(windowsCreate).toHaveBeenCalledTimes(1);
    windowGetShouldReject = false;
    windowState = 'normal';

    // 3c. windows.update rejecting while window still exists does NOT spawn a duplicate
    windowUpdateShouldReject = true;
    windowExistsAfterUpdateFailure = true;
    onClicked!();
    await vi.waitFor(() => expect(windowsUpdate).toHaveBeenCalledTimes(6));
    await new Promise((r) => setTimeout(r, 0));
    expect(windowsCreate).toHaveBeenCalledTimes(1);

    // 3d. windows.update rejecting because window vanished falls through to creating a new popup
    windowExistsAfterUpdateFailure = false;
    onClicked!();
    await vi.waitFor(() => expect(windowsCreate).toHaveBeenCalledTimes(2));
    windowUpdateShouldReject = false;
    windowGetShouldReject = false;
    windowExistsAfterUpdateFailure = true;

    // 3e. tabs.update rejecting (stale tab) falls through to creating a new popup
    tabsUpdate.mockRejectedValueOnce(new Error('No tab'));
    onClicked!();
    await vi.waitFor(() => expect(windowsCreate).toHaveBeenCalledTimes(3));

    // 4. Falls back to chrome.tabs.create if chrome.windows.create rejects (after clearing removed IDs)
    expect(onTabRemoved).toBeTypeOf('function');
    expect(onWindowRemoved).toBeTypeOf('function');
    (onTabRemoved as unknown as (id: number) => void)(12);
    (onWindowRemoved as unknown as (id: number) => void)(77);
    existingTabs = [];
    shouldFailWindowCreate = true;
    onClicked!();
    await vi.waitFor(() => expect(tabsCreate).toHaveBeenCalledTimes(1));
    expect(tabsCreate).toHaveBeenCalledWith({ url: appUrl });

    // 5. Falls back to chrome.tabs.create when chrome.windows is completely unavailable
    (onTabRemoved as unknown as (id: number) => void)(99);
    (onWindowRemoved as unknown as (id: number) => void)(500);
    mockChrome.windows = undefined;
    onClicked!();
    await vi.waitFor(() => expect(tabsCreate).toHaveBeenCalledTimes(2));
  });
});

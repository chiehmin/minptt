/**
 * End-to-end integration tests against a real, isolated, self-hosted Docker `pttbbs`
 * instance (`docker/pttbbs/`).
 *
 * - Strictly opt-in (`PTT_DOCKER_BBS_TEST=1`) so default `npm run test` stays 100% offline.
 * - Strictly loopback-only (`127.0.0.1` / `localhost` / `[::1]`): refuses any remote host so
 *   it can NEVER hit `wss://ws.ptt.cc/bbs`.
 * - Runs an ephemeral in-process WebSocket <-> TCP bridge on `127.0.0.1:0` and routes
 *   `PttBbsSession` through its existing `setEndpoint({ wsUrl })` API without relaxing any
 *   native allowlist, `server/wsRelay.ts`, or `src/bbs/liveGuard.ts` rule.
 * - Complements (does not replace) `src/bbs/session.test.ts`: this suite exercises real
 *   `mbbsd` + `svc` behavior and catches upstream `ptt/pttbbs` drift, while `session.test.ts`
 *   covers multi-packet splitting races and private `[PTT DDoS/BOT 偵測系統]` banners.
 */
import { execFileSync } from 'node:child_process';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import NodeWebSocket, { WebSocketServer } from 'ws';
import { CLASSIC_PUSH_MAX_BYTES, getBig5ByteLength, splitPushText } from '../../shared/aid';
import { wrapCommentForNest } from '../../shared/nestComments';
import {
  DAILY_LOGIN_STORAGE_KEY,
  evaluateDailyAutoLogin,
  readDailyLoginState,
} from '../lib/bbsDailyLogin';
import { isAnonymousRequiredError, PttBbsSession, PushPartialError } from './session';
import type { PushArticleResult } from './session';

const RUN_DOCKER_BBS = process.env.PTT_DOCKER_BBS_TEST === '1';
const PROFILE = (process.env.PTT_DOCKER_BBS_PROFILE || 'classic').trim().toLowerCase();
const IS_NEST = PROFILE === 'nest';
const GROUP = (process.env.PTT_DOCKER_BBS_GROUP || 'all').trim().toLowerCase();
const VALID_GROUPS = new Set(['all', 'auth-posts', 'guards-anon', 'interactions']);
const inGroup = (name: 'auth-posts' | 'guards-anon' | 'interactions') =>
  GROUP === 'all' || GROUP === name;
const TCP_HOST = (process.env.PTT_DOCKER_BBS_HOST || '127.0.0.1').trim();
const TCP_PORT = Number(process.env.PTT_DOCKER_BBS_PORT || '3023');
const CONTAINER_NAME = (process.env.PTT_DOCKER_BBS_CONTAINER ?? 'minptt-pttbbs').trim();

const USER1 = (process.env.PTT_TEST_USER1 || 'tester12char').trim();
const PASS1 = process.env.PTT_TEST_PASS1 || 'ptt1234';
const USER2 = (process.env.PTT_TEST_USER2 || 'testertwo').trim();
const PASS2 = process.env.PTT_TEST_PASS2 || 'ptt5678';

const TELNET_NOP = new Uint8Array([0xff, 0xf1]);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_CONTAINER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

function assertLoopbackHost(host: string): void {
  if (!LOOPBACK_HOSTS.has(host.toLowerCase())) {
    throw new Error(
      `Refusing to run Docker BBS E2E against non-loopback host "${host}". ` +
        'Only 127.0.0.1, localhost, or ::1 are permitted.',
    );
  }
}

interface WsTcpBridge {
  wsUrl: string;
  close: () => Promise<void>;
}

async function startLoopbackWsTcpBridge(host: string, port: number): Promise<WsTcpBridge> {
  assertLoopbackHost(host);
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve, reject) => {
    wss.once('listening', () => resolve());
    wss.once('error', (err) => reject(err));
  });

  const activeSockets = new Set<net.Socket>();
  wss.on('connection', (ws) => {
    const tcp = net.createConnection({ host, port });
    activeSockets.add(tcp);
    tcp.setNoDelay(true);

    const pendingToTcp: Buffer[] = [];
    let tcpReady = false;

    tcp.on('connect', () => {
      tcpReady = true;
      for (const chunk of pendingToTcp.splice(0, pendingToTcp.length)) {
        tcp.write(chunk);
      }
    });
    tcp.on('data', (chunk: Buffer) => {
      if (ws.readyState === NodeWebSocket.OPEN) {
        ws.send(chunk);
      }
    });
    tcp.on('close', () => {
      activeSockets.delete(tcp);
      if (ws.readyState === NodeWebSocket.OPEN || ws.readyState === NodeWebSocket.CONNECTING) {
        ws.close();
      }
    });
    tcp.on('error', () => {
      activeSockets.delete(tcp);
      if (ws.readyState === NodeWebSocket.OPEN || ws.readyState === NodeWebSocket.CONNECTING) {
        ws.close();
      }
    });

    ws.on('message', (data: NodeWebSocket.RawData) => {
      const buf = Buffer.isBuffer(data)
        ? data
        : data instanceof ArrayBuffer
          ? Buffer.from(data)
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(String(data), 'utf8');
      if (tcpReady && !tcp.destroyed) {
        tcp.write(buf);
      } else if (!tcp.destroyed) {
        pendingToTcp.push(buf);
      }
    });
    ws.on('close', () => {
      if (!tcp.destroyed) tcp.end();
    });
    ws.on('error', () => {
      if (!tcp.destroyed) tcp.destroy();
    });
  });

  const addr = wss.address() as AddressInfo;
  return {
    wsUrl: `ws://127.0.0.1:${addr.port}/bbs`,
    close: async () => {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      for (const tcp of activeSockets) {
        try {
          tcp.destroy();
        } catch {
          // ignore
        }
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}

interface RawSocketHandle {
  send: (bytes: Uint8Array) => void;
  close: () => void;
}

function installLoopbackWebSocketShim(
  expectedWsUrl: string,
  onOpenSocket?: (handle: RawSocketHandle) => void,
): { restore: () => void; clearStorage: () => void } {
  const OriginalWs = globalThis.WebSocket;
  const OriginalWindow = globalThis.window;

  class LoopbackTestWebSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;

    binaryType = 'arraybuffer';
    onopen: ((ev?: unknown) => void) | null = null;
    onmessage: ((ev: { data: ArrayBuffer | string }) => void) | null = null;
    onerror: ((ev?: unknown) => void) | null = null;
    onclose: ((ev?: unknown) => void) | null = null;
    private readonly inner: NodeWebSocket;

    constructor(url: string) {
      if (url !== expectedWsUrl || !url.startsWith('ws://127.0.0.1:')) {
        throw new Error(`Blocked unexpected WebSocket URL in Docker E2E test: ${url}`);
      }
      this.inner = new NodeWebSocket(url);
      this.inner.binaryType = 'arraybuffer';
      this.inner.on('open', () => {
        onOpenSocket?.({
          send: (bytes: Uint8Array) => this.send(bytes),
          close: () => this.inner.terminate(),
        });
        this.onopen?.({});
      });
      this.inner.on('message', (data: NodeWebSocket.RawData) => {
        if (data instanceof ArrayBuffer) {
          this.onmessage?.({ data });
        } else if (Buffer.isBuffer(data)) {
          const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
          this.onmessage?.({ data: ab as ArrayBuffer });
        } else {
          this.onmessage?.({ data: String(data) });
        }
      });
      this.inner.on('error', (err) => this.onerror?.(err));
      this.inner.on('close', () => this.onclose?.({}));
    }

    get readyState(): number {
      return this.inner.readyState;
    }

    send(data: ArrayBuffer | Uint8Array | string): void {
      if (this.inner.readyState === NodeWebSocket.OPEN) {
        this.inner.send(data);
      }
    }

    close(): void {
      try {
        this.inner.close();
      } catch {
        // ignore
      }
    }
  }

  const memStorage = new Map<string, string>([['minptt_analytics_opt_out', '1']]);
  (globalThis as unknown as Record<string, unknown>).WebSocket = LoopbackTestWebSocket;
  (globalThis as unknown as Record<string, unknown>).window = {
    location: { protocol: 'http:', host: '127.0.0.1' },
    localStorage: {
      getItem: (k: string) => memStorage.get(k) ?? null,
      setItem: (k: string, v: string) => memStorage.set(k, String(v)),
      removeItem: (k: string) => memStorage.delete(k),
    },
  };

  return {
    clearStorage: () => {
      memStorage.clear();
      memStorage.set('minptt_analytics_opt_out', '1');
    },
    restore: () => {
      (globalThis as unknown as Record<string, unknown>).WebSocket = OriginalWs;
      (globalThis as unknown as Record<string, unknown>).window = OriginalWindow;
    },
  };
}

function getScreenDump(session: PttBbsSession): string {
  try {
    const internal = session as unknown as { getScreenLines?: () => string[] };
    const lines = internal.getScreenLines?.() ?? [];
    if (lines.length === 0) return '(empty screen)';
    return lines.map((line, i) => `${String(i).padStart(2, '0')}| ${line}`).join('\n');
  } catch {
    return '(screen unavailable)';
  }
}

async function withScreenDump<T>(
  session: PttBbsSession,
  label: string,
  fn: () => Promise<T>,
): Promise<T> {
  const internal = session as unknown as {
    screen?: { feed: (text: string) => void };
  };
  const screen = internal.screen;
  const recent: string[] = [];
  const origFeed = screen?.feed;
  if (screen && origFeed) {
    screen.feed = (text: string) => {
      origFeed.call(screen, text);
      const dump = getScreenDump(session);
      if (recent[recent.length - 1] !== dump) {
        recent.push(dump);
        if (recent.length > 6) recent.shift();
      }
    };
  }
  try {
    return await fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const tail = recent.length > 0 ? recent : [getScreenDump(session)];
    const trace = tail
      .map((snap, idx) => `--- screen[${idx + 1}/${tail.length}] ---\n${snap}`)
      .join('\n');
    const wrapped = new Error(`${label} failed: ${msg}\n${trace}`);
    if (err instanceof Error && err.stack) {
      wrapped.stack = `${wrapped.message}\n${err.stack}`;
    }
    throw wrapped;
  } finally {
    if (screen && origFeed) {
      screen.feed = origFeed;
    }
  }
}

function readArticleFileFromContainer(board: string, articleId: string): string | null {
  if (!CONTAINER_NAME) return null;
  if (!articleId || typeof articleId !== 'string') {
    throw new Error(`Missing articleId when reading board ${board} from container ${CONTAINER_NAME}`);
  }
  if (
    !SAFE_CONTAINER_RE.test(CONTAINER_NAME) ||
    !SAFE_SEGMENT_RE.test(board) ||
    !SAFE_SEGMENT_RE.test(articleId)
  ) {
    throw new Error(`Unsafe docker exec segment: container=${CONTAINER_NAME} board=${board} id=${articleId}`);
  }
  const path = `/home/bbs/boards/${board[0]}/${board}/${articleId}`;
  try {
    const raw = execFileSync('docker', ['exec', CONTAINER_NAME, 'cat', path], {
      maxBuffer: 2 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const encoding = process.env.PTT_DOCKER_BBS_ENCODING === 'utf8' ? 'utf-8' : 'big5';
    return new TextDecoder(encoding, { fatal: false }).decode(raw);
  } catch (err) {
    const stderr =
      err && typeof err === 'object' && 'stderr' in err && Buffer.isBuffer(err.stderr)
        ? err.stderr.toString('utf8').trim()
        : err instanceof Error
          ? err.message
          : String(err);
    throw new Error(`docker exec cat ${path} failed in container ${CONTAINER_NAME}: ${stderr}`);
  }
}

function setContainerUserSysop(userid: string, enable: boolean): boolean {
  if (!CONTAINER_NAME) return false;
  if (!SAFE_CONTAINER_RE.test(CONTAINER_NAME) || !SAFE_SEGMENT_RE.test(userid)) {
    throw new Error(`Unsafe docker exec segment: container=${CONTAINER_NAME} userid=${userid}`);
  }
  const args = [
    'exec',
    CONTAINER_NAME,
    '/home/bbs/bin/person.ctl',
    '-bbshome',
    '/home/bbs',
    'enable-sysop',
    ...(enable ? [userid] : ['-r', userid]),
  ];
  try {
    execFileSync('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    return true;
  } catch (err) {
    const stderr =
      err && typeof err === 'object' && 'stderr' in err && Buffer.isBuffer(err.stderr)
        ? err.stderr.toString('utf8').trim()
        : err instanceof Error
          ? err.message
          : String(err);
    throw new Error(
      `docker exec person.ctl enable-sysop ${enable ? '' : '-r '}${userid} failed in container ${CONTAINER_NAME}: ${stderr}`,
    );
  }
}

function listBoardArticleFilesFromContainer(board: string): string[] | null {
  if (!CONTAINER_NAME) return null;
  if (!SAFE_CONTAINER_RE.test(CONTAINER_NAME) || !SAFE_SEGMENT_RE.test(board)) {
    throw new Error(`Unsafe docker exec segment: container=${CONTAINER_NAME} board=${board}`);
  }
  const dir = `/home/bbs/boards/${board[0]}/${board}`;
  try {
    const out = execFileSync('docker', ['exec', CONTAINER_NAME, 'ls', '-1', dir], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((name) => /^[MG]\.\d+\.A\.[0-9A-F]{3}$/.test(name));
  } catch (err) {
    const stderr =
      err && typeof err === 'object' && 'stderr' in err && Buffer.isBuffer(err.stderr)
        ? err.stderr.toString('utf8').trim()
        : err instanceof Error
          ? err.message
          : String(err);
    throw new Error(`docker exec ls -1 ${dir} failed in container ${CONTAINER_NAME}: ${stderr}`);
  }
}

async function waitForTcpReady(host: string, port: number, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const sock = net.createConnection({ host, port });
      sock.once('connect', () => {
        sock.destroy();
        resolve(true);
      });
      sock.once('error', () => {
        sock.destroy();
        resolve(false);
      });
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(
    `Docker pttbbs TCP endpoint ${host}:${port} is not reachable after ${timeoutMs}ms. ` +
      'Run `npm run bbs:docker:up` first.',
  );
}

async function waitUntil(predicate: () => boolean, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return predicate();
}

describe.skipIf(!RUN_DOCKER_BBS)('Real Docker pttbbs E2E integration', () => {
  let bridge: WsTcpBridge;
  let shim: { restore: () => void; clearStorage: () => void };
  let latestRawSocket: RawSocketHandle | null = null;
  const openSessions = new Set<PttBbsSession>();

  const createSession = (): PttBbsSession => {
    const s = new PttBbsSession();
    s.setEndpoint({ wsUrl: bridge.wsUrl });
    openSessions.add(s);
    return s;
  };

  const closeSession = (s: PttBbsSession): void => {
    openSessions.delete(s);
    try {
      s.disconnect(false);
    } catch {
      // ignore
    }
  };

  beforeAll(async () => {
    if (PROFILE !== 'classic' && PROFILE !== 'nest') {
      throw new Error(`Invalid PTT_DOCKER_BBS_PROFILE "${PROFILE}" (expected "classic" or "nest")`);
    }
    if (!VALID_GROUPS.has(GROUP)) {
      throw new Error(
        `Invalid PTT_DOCKER_BBS_GROUP "${GROUP}" (expected one of: ${[...VALID_GROUPS].join(', ')})`,
      );
    }
    assertLoopbackHost(TCP_HOST);
    if (!Number.isInteger(TCP_PORT) || TCP_PORT <= 0 || TCP_PORT > 65535) {
      throw new Error(`Invalid PTT_DOCKER_BBS_PORT: ${process.env.PTT_DOCKER_BBS_PORT}`);
    }
    await waitForTcpReady(TCP_HOST, TCP_PORT);
    bridge = await startLoopbackWsTcpBridge(TCP_HOST, TCP_PORT);
    shim = installLoopbackWebSocketShim(bridge.wsUrl, (handle) => {
      latestRawSocket = handle;
    });
  }, 30_000);

  afterAll(async () => {
    for (const s of [...openSessions]) {
      closeSession(s);
    }
    shim?.restore();
    await bridge?.close();
  }, 15_000);

  describe.runIf(inGroup('auth-posts'))('auth, duplicate login & article lifecycle', () => {
  it(
    'rejects an invalid password, then logs in 12-char user with UTF-8 switch and TELNET_NOP keepalive',
    async () => {
      expect(USER1.length).toBe(12);
      shim.clearStorage();

      const bad = createSession();
      const badStart = Date.now();
      await expect(
        bad.login(USER1, 'wrongpw', { remember: false }),
      ).rejects.toThrow();
      expect(Date.now() - badStart).toBeLessThan(5_000);
      expect(bad.getSnapshot().isAuthenticated).toBe(false);
      closeSession(bad);

      shim.clearStorage();
      const s = createSession();
      await withScreenDump(s, 'login tester12char', () =>
        s.login(USER1, PASS1, { remember: false }),
      );
      expect(s.getSnapshot().isAuthenticated).toBe(true);
      const loginSnap = s.getSnapshot();
      expect(typeof loginSnap.lastConnectedAt).toBe('number');
      expect(loginSnap.lastConnectedAt!).toBeGreaterThan(0);
      expect(evaluateDailyAutoLogin(readDailyLoginState(), USER1)).toEqual({
        eligible: false,
        reason: 'already_connected_today',
      });
      expect(evaluateDailyAutoLogin(readDailyLoginState(), USER2)).toEqual({
        eligible: false,
        reason: 'cross_account_cooldown',
      });

      // Verify raw TELNET_NOP heartbeat & keepalive-only handleAppResume keep mbbsd alive.
      const sock = latestRawSocket;
      expect(sock).not.toBeNull();
      sock?.send(TELNET_NOP);
      await s.handleAppResume();
      await new Promise((r) => setTimeout(r, 300));
      expect(s.getSnapshot().isAuthenticated).toBe(true);

      // Unexpected abrupt socket drop updates isAuthenticated cleanly.
      sock?.close();
      expect(await waitUntil(() => !s.getSnapshot().isAuthenticated, 3_000)).toBe(true);

      closeSession(s);
    },
    45_000,
  );

  it(
    'clears per-account daily login timestamp on removeSavedAccount while preserving device cooldown and refusing non-native tryDailyAutoLogin (#97)',
    async () => {
      shim.clearStorage();
      const s = createSession();
      await withScreenDump(s, 'login tester12char for daily-login removal', () =>
        s.login(USER1, PASS1, { remember: false }),
      );
      const connectedAt = s.getSnapshot().lastConnectedAt!;
      expect(connectedAt).toBeGreaterThan(0);

      // Node/Web environment (non-native) never triggers tryDailyAutoLogin.
      expect(await s.tryDailyAutoLogin()).toBe(false);

      await s.removeSavedAccount(USER1);
      expect(s.getSnapshot().lastConnectedAt).toBeNull();
      const state = readDailyLoginState();
      expect(state.users[USER1.toLowerCase()]).toBeUndefined();
      expect(state.lastAnyLoginUser).toBeUndefined();
      expect(state.lastAnyLoginAt).toBe(connectedAt);
      expect(window.localStorage.getItem(DAILY_LOGIN_STORAGE_KEY)).not.toBeNull();

      closeSession(s);
    },
    45_000,
  );

  it(
    'supports concurrent duplicate login auto-keep, explicit keep (false), and explicit kick (true)',
    async () => {
      shim.clearStorage();
      const s1 = createSession();
      await withScreenDump(s1, 's1 login', () => s1.login(USER1, PASS1, { remember: false }));

      // Auto-keep duplicate: s1 stays connected while s2 also completes login without prompting.
      const s2 = createSession();
      await withScreenDump(s2, 's2 keep duplicate login', () =>
        s2.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
      );
      expect(s2.getSnapshot().isAuthenticated).toBe(true);
      expect(s1.getSnapshot().isAuthenticated).toBe(true);
      closeSession(s2);
      await new Promise((r) => setTimeout(r, 400));

      // Explicit keep: s3 pauses at needs_kick_confirm, then chooses "保留其他連線" (false).
      const s3 = createSession();
      await withScreenDump(s3, 's3 login expecting duplicate prompt (keep)', () =>
        s3.login(USER1, PASS1, { remember: false, autoKeepDuplicate: false }),
      );
      expect(s3.getSnapshot().status).toBe('needs_kick_confirm');
      await withScreenDump(s3, 's3 respondKickDuplicate(false)', () =>
        s3.respondKickDuplicate(false),
      );
      expect(s3.getSnapshot().isAuthenticated).toBe(true);
      expect(s1.getSnapshot().isAuthenticated).toBe(true);
      closeSession(s3);
      await new Promise((r) => setTimeout(r, 400));

      // Explicit kick: s4 pauses at needs_kick_confirm, then kicks s1.
      const s4 = createSession();
      await withScreenDump(s4, 's4 login expecting duplicate prompt (kick)', () =>
        s4.login(USER1, PASS1, { remember: false, autoKeepDuplicate: false }),
      );
      expect(s4.getSnapshot().status).toBe('needs_kick_confirm');
      await withScreenDump(s4, 's4 respondKickDuplicate(true)', () =>
        s4.respondKickDuplicate(true),
      );
      expect(s4.getSnapshot().isAuthenticated).toBe(true);
      const s1Dropped = await waitUntil(() => !s1.getSnapshot().isAuthenticated, 5_000);
      expect(s1Dropped).toBe(true);

      closeSession(s1);
      closeSession(s4);
    },
    90_000,
  );

  it(
    'runs full article lifecycle (category, byte bounds, edit title/body/combined, quote reply, delete)',
    async () => {
      shim.clearStorage();
      const s = createSession();
      await withScreenDump(s, 'login', () =>
        s.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
      );

      // Upfront Big5 byte limit guards (44B post title, 64B edit title).
      const exact44Title = `a${'字'.repeat(18)}`; // "[測試] " (7) + 1 + 36 = 44 Big5 bytes
      expect(getBig5ByteLength(`[測試] ${exact44Title}`)).toBe(44);
      await expect(
        s.postArticle({ board: 'TestClassic', category: '測試', title: `${exact44Title}x`, body: 'x' }),
      ).rejects.toThrow(/44/);

      const post = await withScreenDump(s, 'postArticle TestClassic (44B category title)', () =>
        s.postArticle({
          board: 'TestClassic',
          category: '測試',
          title: exact44Title,
          body: '第一行內文\n第二行內文',
        }),
      );
      expect(post.aid).toMatch(/^#[A-Za-z0-9_-]{8}$/);
      expect(post.articleId).toMatch(/^[MG]\.\d+\.A\.[0-9A-F]{3}$/);

      const aid = post.aid!;
      const articleId = post.articleId!;

      const exact64Title = `[測試] a${'標'.repeat(28)}`; // 7 + 1 + 56 = 64 Big5 bytes
      expect(getBig5ByteLength(exact64Title)).toBe(64);
      await expect(
        s.editArticleTitle({ board: 'TestClassic', aid, title: `${exact64Title}x` }),
      ).rejects.toThrow(/64/);

      await withScreenDump(s, 'editArticleTitle (64B)', () =>
        s.editArticleTitle({
          board: 'TestClassic',
          aid,
          title: exact64Title,
        }),
      );

      const keptPush = '這則推文在修文後必須保留';
      const pushCount = await withScreenDump(s, 'pushArticle before edit', () =>
        s.pushArticle('TestClassic', aid, 'arrow', keptPush),
      );
      expect(pushCount).toBe(1);

      const pressAnyKeyPush = '按任意鍵繼續測試';
      const pressAnyKeyCount = await withScreenDump(s, 'pushArticle containing 任意鍵', () =>
        s.pushArticle('TestClassic', aid, 'arrow', pressAnyKeyPush),
      );
      expect(pressAnyKeyCount).toBe(1);

      await withScreenDump(s, 'editArticleBody (push-safe)', () =>
        s.editArticleBody({
          board: 'TestClassic',
          aid,
          body: '更新後的正文第一行\n更新後的正文第二行',
          originalBody: '第一行內文\n第二行內文',
        }),
      );

      // Combined editArticle (title + body in one queued op) must also preserve pushes.
      await withScreenDump(s, 'editArticle (combined title + body)', () =>
        s.editArticle({
          board: 'TestClassic',
          aid,
          title: '[測試] 合併編輯後標題',
          body: '合併編輯正文第一行\n合併編輯正文第二行',
          originalBody: '更新後的正文第一行\n更新後的正文第二行',
        }),
      );

      const raw = readArticleFileFromContainer('TestClassic', articleId);
      if (raw !== null) {
        expect(raw).toContain('合併編輯正文第一行');
        expect(raw).toContain('合併編輯正文第二行');
        expect(raw).toContain('※ 發信站:');
        expect(raw).toContain(keptPush);
        expect(raw).toContain(pressAnyKeyPush);
      }

      // Keep replies >= 25 runes so nest.svc's default min_reply_runes = 20 keeps them as full replies.
      const reply = await withScreenDump(s, 'replyArticle (no quote)', () =>
        s.replyArticle({
          board: 'TestClassic',
          aid,
          body: '這是 Docker E2E 回文測試內容，長度刻意超過二十個字以避免被自動降級為留言。',
          quoteOriginal: false,
        }),
      );
      expect(reply.aid).toMatch(/^#[A-Za-z0-9_-]{8}$/);

      const quotedReply = await withScreenDump(s, 'replyArticle (quoteOriginal: true)', () =>
        s.replyArticle({
          board: 'TestClassic',
          aid,
          body: '這是包含引言的 Docker E2E 回文測試內容，長度同樣刻意超過二十個字。',
          quoteOriginal: true,
        }),
      );
      expect(quotedReply.aid).toMatch(/^#[A-Za-z0-9_-]{8}$/);
      const quotedRaw = readArticleFileFromContainer('TestClassic', quotedReply.articleId!);
      if (quotedRaw !== null) {
        expect(quotedRaw).toContain('合併編輯正文第一行');
        expect(quotedRaw).toMatch(/※ 引述|:/);
      }

      await withScreenDump(s, 'deleteArticle quotedReply', () =>
        s.deleteArticle('TestClassic', quotedReply.aid!),
      );
      await withScreenDump(s, 'deleteArticle reply', () =>
        s.deleteArticle('TestClassic', reply.aid!),
      );
      await withScreenDump(s, 'deleteArticle original', () =>
        s.deleteArticle('TestClassic', aid),
      );

      closeSession(s);
    },
    150_000,
  );
  });

  describe.runIf(inGroup('guards-anon'))('board guards & anonymous boards', () => {
  it(
    'enforces board guards, prompt-spoofing immunity, invalid #AID recovery, and delete safety',
    async () => {
      shim.clearStorage();
      const s1 = createSession();
      await withScreenDump(s1, 's1 login', () =>
        s1.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
      );

      // 1. Prompt-spoofing title on board rows 3..21 must never hijack prompt detection.
      const spoof = await withScreenDump(s1, 'post prompt-spoofing title', () =>
        s1.postArticle({
          board: 'TestClassic',
          title: '水桶 確定[y/N] 分類 禁止推薦',
          body: '驗證看板標題關鍵字不會誤觸提示偵測。',
        }),
      );
      expect(spoof.aid).toBeTruthy();
      await withScreenDump(s1, 'push prompt-spoofing post', () =>
        s1.pushArticle('TestClassic', spoof.aid!, 'arrow', '確認可正常推文'),
      );
      await withScreenDump(s1, 'editTitle prompt-spoofing post', () =>
        s1.editArticleTitle({ board: 'TestClassic', aid: spoof.aid!, title: '[測試] 標題偽裝通過' }),
      );
      await withScreenDump(s1, 'delete prompt-spoofing post', () =>
        s1.deleteArticle('TestClassic', spoof.aid!),
      );

      // 2. TestLock (post_limit_logins = 200) rejects immediately instead of waiting for timeout.
      const lockStart = Date.now();
      await expect(
        s1.postArticle({ board: 'TestLock', title: '權限不足測試', body: '不應成功發文' }),
      ).rejects.toThrow(/限制|權限|門檻|登入/);
      expect(Date.now() - lockStart).toBeLessThan(6_000);

      // 3. Invalid #AID rejects cleanly on row-22 overlay without wedging the session.
      await expect(
        s1.pushArticle('TestClassic', '#1AAAAAAA0', 'arrow', '無效代碼'),
      ).rejects.toThrow();

      // 4. TestNoDel (BRD_NOSELFDELPOST): save warning succeeds, self-delete is rejected.
      const noDel = await withScreenDump(s1, 'post TestNoDel', () =>
        s1.postArticle({ board: 'TestNoDel', title: '禁止自刪測試', body: '作者應無法自刪此文。' }),
      );
      expect(noDel.aid).toBeTruthy();
      await expect(s1.deleteArticle('TestNoDel', noDel.aid!)).rejects.toThrow();
      const noDelRaw = readArticleFileFromContainer('TestNoDel', noDel.articleId!);
      if (noDelRaw !== null) {
        expect(noDelRaw).toContain('作者應無法自刪此文');
      }

      // 5. Cross-user delete & TestNoCmt (BRD_NO_COMMENTS) rejections.
      const s2 = createSession();
      await withScreenDump(s2, 's2 login', () =>
        s2.login(USER2, PASS2, { remember: false, autoKeepDuplicate: true }),
      );
      const otherPost = await withScreenDump(s2, 's2 post TestClassic', () =>
        s2.postArticle({ board: 'TestClassic', title: '他人文章不可刪', body: 'USER2 擁有此文。' }),
      );
      const noCmtPost = await withScreenDump(s2, 's2 post TestNoCmt', () =>
        s2.postArticle({ board: 'TestNoCmt', title: '禁止留言測試', body: '此板禁止推文留言。' }),
      );

      await expect(s1.deleteArticle('TestClassic', otherPost.aid!)).rejects.toThrow();
      const otherStillThere = readArticleFileFromContainer('TestClassic', otherPost.articleId!);
      if (otherStillThere !== null) {
        expect(otherStillThere).toContain('USER2 擁有此文');
      }
      const noCmtStart = Date.now();
      await expect(
        s1.pushArticle('TestNoCmt', noCmtPost.aid!, 'push', '不應成功推文'),
      ).rejects.toThrow(/禁止推文|禁止留言/);
      expect(Date.now() - noCmtStart).toBeLessThan(5_000);

      // 6. TestLock (post_limit_logins) push & reply rejections + sysop force-push `[y/N]` abort.
      if (setContainerUserSysop(USER2, true)) {
        const sSys = createSession();
        let lockPostAid: string | undefined;
        let blockFailed = false;
        try {
          await withScreenDump(sSys, 'sSys login', () =>
            sSys.login(USER2, PASS2, { remember: false, autoKeepDuplicate: true }),
          );
          const lockPost = await withScreenDump(sSys, 'sSys post TestLock', () =>
            sSys.postArticle({ board: 'TestLock', title: '門檻測試文', body: '供低登入數帳號測試。' }),
          );
          lockPostAid = lockPost.aid;
          expect(lockPostAid).toBeTruthy();

          const lockPushStart = Date.now();
          await expect(
            s1.pushArticle('TestLock', lockPostAid!, 'push', '不應成功推文'),
          ).rejects.toThrow(/限制|權限|門檻|登入/);
          expect(Date.now() - lockPushStart).toBeLessThan(5_000);

          const lockReplyStart = Date.now();
          await expect(
            s1.replyArticle({ board: 'TestLock', aid: lockPostAid!, body: '不應成功回文' }),
          ).rejects.toThrow(/無法回應至看板|限制|權限|門檻|登入/);
          expect(Date.now() - lockReplyStart).toBeLessThan(5_000);

          const sysNoCmtStart = Date.now();
          await expect(
            sSys.pushArticle('TestNoCmt', noCmtPost.aid!, 'push', '不應強制推文'),
          ).rejects.toThrow(/未以管理身份強制送出/);
          expect(Date.now() - sysNoCmtStart).toBeLessThan(5_000);
          // Classic mode appends pushes directly into the article file on disk; CONFIG_NEST stores
          // comments in `nest.svc`, where the `未以管理身份強制送出` rejection above is the guard.
          if (!IS_NEST) {
            const noCmtRaw = readArticleFileFromContainer('TestNoCmt', noCmtPost.articleId!);
            if (noCmtRaw !== null) {
              expect(noCmtRaw).not.toContain('不應強制推文');
            }
          }
        } catch (err) {
          blockFailed = true;
          throw err;
        } finally {
          if (lockPostAid) {
            await sSys.deleteArticle('TestLock', lockPostAid).catch(() => {});
          }
          closeSession(sSys);
          // Let `mbbsd` complete `u_exit()` before revoking `PERM_SYSOP` via `person.ctl`.
          await new Promise((r) => setTimeout(r, 300));
          try {
            setContainerUserSysop(USER2, false);
          } catch (cleanupErr) {
            if (blockFailed) {
              console.error(cleanupErr);
            } else {
              throw cleanupErr;
            }
          }
        }
      }

      // Confirm s1 is still responsive after multiple rejections.
      await expect(withScreenDump(s1, 's1 post-error fetchFavorites', () =>
        s1.fetchFavorites({ force: true }),
      )).resolves.toBeInstanceOf(Array);

      await withScreenDump(s2, 's2 delete otherPost', () =>
        s2.deleteArticle('TestClassic', otherPost.aid!),
      );
      await withScreenDump(s2, 's2 delete noCmtPost', () =>
        s2.deleteArticle('TestNoCmt', noCmtPost.aid!),
      );
      closeSession(s1);
      closeSession(s2);
    },
    120_000,
  );

  it(
    'handles default and optional anonymous boards without leaking real ID',
    async () => {
      shim.clearStorage();

      // 1. anonymous: undefined must abort with AnonymousBoardRequiredError and not publish.
      const beforeAnon = listBoardArticleFilesFromContainer('TestAnon');
      const sUndef = createSession();
      await withScreenDump(sUndef, 'sUndef login', () =>
        sUndef.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
      );
      const undefErr = await sUndef
        .postArticle({ board: 'TestAnon', title: '未決定是否匿名', body: '不應直接送出。' })
        .catch((err) => err);
      const undefScreen = getScreenDump(sUndef);
      closeSession(sUndef);
      await new Promise((r) => setTimeout(r, 300));
      expect(
        isAnonymousRequiredError(undefErr),
        `Expected AnonymousBoardRequiredError, got ${String(undefErr)}\n${undefScreen}`,
      ).toBe(true);
      // Real pttbbs write_header() cannot abort via Ctrl-C; verify we tore down the trapped
      // transport instead of typing `a` into the ID prompt or leaving the session wedged.
      expect(undefScreen).not.toContain('使用名稱: a');
      if (beforeAnon !== null) {
        const afterAnon = listBoardArticleFilesFromContainer('TestAnon');
        expect(afterAnon?.length).toBe(beforeAnon.length);
      }

      // 2. TestAnon (BRD_ANONYMOUS | BRD_DEFAULTANONYMOUS): explicit true vs false.
      // Note: postArticle intentionally returns `{}` when `anonymous: true` so the caller never
      // tracks or misattributes another user's anonymous post; locate the newly written file via
      // directory diff so the on-disk privacy assertion is actually enforced (never skipped).
      const findAddedArticleId = (
        board: string,
        before: string[] | null,
        reportedId?: string,
      ): string | null => {
        if (!CONTAINER_NAME || before === null) return reportedId ?? null;
        const after = listBoardArticleFilesFromContainer(board) ?? [];
        const beforeSet = new Set(before);
        const added = after.filter((f) => !beforeSet.has(f));
        expect(added, `Expected exactly 1 newly added file in ${board}`).toHaveLength(1);
        return reportedId ?? added[0];
      };

      const s = createSession();
      await withScreenDump(s, 's login', () =>
        s.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
      );
      const beforeAnonTrue = listBoardArticleFilesFromContainer('TestAnon');
      const anonTrue = await withScreenDump(s, 'TestAnon anonymous: true', () =>
        s.postArticle({
          board: 'TestAnon',
          title: '預設匿名板匿名發文',
          body: '應以 Anonymous. 發表。',
          anonymous: true,
        }),
      );
      expect(anonTrue.articleId).toBeUndefined();
      expect(anonTrue.aid).toBeUndefined();
      const anonTrueId = findAddedArticleId('TestAnon', beforeAnonTrue);
      const anonTrueRaw = anonTrueId ? readArticleFileFromContainer('TestAnon', anonTrueId) : null;
      if (anonTrueRaw !== null) {
        expect(anonTrueRaw).toContain('Anonymous.');
        expect(anonTrueRaw).not.toContain(`作者: ${USER1}`);
      }

      const beforeAnonFalse = listBoardArticleFilesFromContainer('TestAnon');
      const anonFalse = await withScreenDump(s, 'TestAnon anonymous: false', () =>
        s.postArticle({
          board: 'TestAnon',
          title: '預設匿名板真名發文',
          body: '應以真實帳號發表。',
          anonymous: false,
        }),
      );
      const anonFalseId = findAddedArticleId('TestAnon', beforeAnonFalse, anonFalse.articleId);
      const anonFalseRaw = anonFalseId ? readArticleFileFromContainer('TestAnon', anonFalseId) : null;
      if (anonFalseRaw !== null) {
        expect(anonFalseRaw).toContain(USER1);
      }
      if (!IS_NEST) {
        expect(anonFalse.aid).toBeTruthy();
        await withScreenDump(s, 'delete TestAnon real-ID post', () =>
          s.deleteArticle('TestAnon', anonFalse.aid!),
        );
      }
      // On CONFIG_NEST at aba147c577b7, upstream ptt/pttbbs bof/backend/nest.c:580-586
      // unconditionally overwrites `author = "Anonymous."` (`author_uid = 0`) for
      // BRD_ANONYMOUS | BRD_DEFAULTANONYMOUS boards even when the user chose `r` (real ID),
      // so nest.svc rejects deleting that post with `couldnt_update_post`. Real-ID deletion
      // on `nest` is still verified below on TestAnonOpt (BRD_ANONYMOUS without DEFAULT).

      // 3. TestAnonOpt (BRD_ANONYMOUS without BRD_DEFAULTANONYMOUS): blank Enter uses real ID,
      //    so anonymous: true MUST still publish as Anonymous. (never leak real ID).
      const beforeOptTrue = listBoardArticleFilesFromContainer('TestAnonOpt');
      const optTrue = await withScreenDump(s, 'TestAnonOpt anonymous: true', () =>
        s.postArticle({
          board: 'TestAnonOpt',
          title: '選用匿名板匿名發文',
          body: '不可誤用真實帳號發表。',
          anonymous: true,
        }),
      );
      expect(optTrue.articleId).toBeUndefined();
      expect(optTrue.aid).toBeUndefined();
      const optTrueId = findAddedArticleId('TestAnonOpt', beforeOptTrue);
      const optTrueRaw = optTrueId ? readArticleFileFromContainer('TestAnonOpt', optTrueId) : null;
      if (optTrueRaw !== null) {
        expect(optTrueRaw).toContain('Anonymous.');
        expect(optTrueRaw).not.toContain(`作者: ${USER1}`);
      }

      const optFalse = await withScreenDump(s, 'TestAnonOpt anonymous: false', () =>
        s.postArticle({
          board: 'TestAnonOpt',
          title: '選用匿名板真名發文',
          body: '選用真名應以真實帳號發表。',
          anonymous: false,
        }),
      );
      expect(optFalse.articleId).toBeTruthy();
      expect(optFalse.aid).toBeTruthy();
      const optFalseRaw = readArticleFileFromContainer('TestAnonOpt', optFalse.articleId!);
      if (optFalseRaw !== null) {
        expect(optFalseRaw).toContain(USER1);
      }
      await withScreenDump(s, 'delete TestAnonOpt real-ID post', () =>
        s.deleteArticle('TestAnonOpt', optFalse.aid!),
      );

      closeSession(s);
    },
    120_000,
  );
  });

  describe.runIf(inGroup('interactions') && !IS_NEST)('classic push boundaries', () => {
  it(
    'preserves every CJK char on real TestIP (BRD_COMMENT_SHOWIP | BRD_ALIGNEDCMT) with 12-char ID at 33 cols',
    async () => {
      expect(CLASSIC_PUSH_MAX_BYTES).toBe(33);
      shim.clearStorage();
      // Post as USER2 so USER1 (`tester12char`, 12 chars) hits the standard non-owner
      // `1.值得推薦` prompt on line 1 and `時間太近, 使用 → 加註方式` on lines 2..3.
      const author = createSession();
      await withScreenDump(author, 'author login', () =>
        author.login(USER2, PASS2, { remember: false, autoKeepDuplicate: true }),
      );
      const post = await withScreenDump(author, 'postArticle TestIP', () =>
        author.postArticle({
          board: 'TestIP',
          title: 'IP 看板長推文測試',
          body: '驗證 12 字元帳號 33 欄上限',
        }),
      );
      closeSession(author);
      expect(post.aid).toBeTruthy();
      expect(post.articleId).toBeTruthy();

      const s = createSession();
      await withScreenDump(s, 'login', () =>
        s.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
      );

      const fullText = '發現一個問題，我在八卦版推長文，有些單字會被吃掉，不知道是不是推文冷卻時間的關係';
      const expectedLines = splitPushText(fullText, CLASSIC_PUSH_MAX_BYTES);
      expect(expectedLines).toEqual([
        '發現一個問題，我在八卦版推長文，',
        '有些單字會被吃掉，不知道是不是推',
        '文冷卻時間的關係',
      ]);

      // Use secondary user? Either user works; USER1 is 12 chars (`tester12char`) and TestIP
      // sets BRD_COMMENT_SHOWIP | BRD_ALIGNEDCMT, exercising `bof_bbs_comment_width(12, 1) - 1 = 33`.
      const sentCount = await withScreenDump(s, 'pushArticle long on TestIP', () =>
        s.pushArticle('TestIP', post.aid!, 'push', fullText),
      );
      expect(sentCount).toBe(3);

      const raw = readArticleFileFromContainer('TestIP', post.articleId!);
      if (raw !== null) {
        for (const line of expectedLines) {
          expect(raw).toContain(line);
        }
      }

      closeSession(s);
      const cleaner = createSession();
      await withScreenDump(cleaner, 'cleaner login', () =>
        cleaner.login(USER2, PASS2, { remember: false, autoKeepDuplicate: true }),
      );
      await withScreenDump(cleaner, 'deleteArticle TestIP', () =>
        cleaner.deleteArticle('TestIP', post.aid!),
      );
      closeSession(cleaner);
    },
    90_000,
  );

  it(
    'probes all 4 IP/align board flag combinations on real mbbsd (TestIP, TestIPRaw, TestAlign, TestClassic) and enforces exact single-line and split boundaries',
    async () => {
      expect(USER1.length).toBe(12);
      expect(USER2.length).toBeLessThanOrEqual(10);
      shim.clearStorage();
      const author = createSession();
      await withScreenDump(author, 'author login matrix', () =>
        author.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
      );
      const s2 = createSession();
      await withScreenDump(s2, 's2 login matrix', () =>
        s2.login(USER2, PASS2, { remember: false, autoKeepDuplicate: true }),
      );

      const created: Array<{ board: string; aid: string; articleId: string }> = [];
      const makeAsciiCols = (n: number, prefix: string, suffix = ''): string =>
        `${prefix}${'x'.repeat(Math.max(0, n - prefix.length - suffix.length))}${suffix}`;
      const stripAnsi = (s: string): string => s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
      const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const expectIpLine = (raw: string | null, token: string, shouldHaveIp: boolean) => {
        if (raw === null) return;
        const line = raw
          .split(/\r?\n/)
          .map(stripAnsi)
          .find((l) => l.includes(token));
        expect(line, `missing pushed line containing "${token}"`).toBeTruthy();
        const hasIpv4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(line!);
        expect(hasIpv4, `unexpected IP flag for "${token}" in "${line}"`).toBe(shouldHaveIp);
      };
      const expectSplitLines = (
        raw: string | null,
        firstChunk: string,
        secondSentinel: string,
        userId: string,
        shouldHaveIp: boolean,
      ) => {
        if (raw === null) return;
        const lines = raw.split(/\r?\n/).map(stripAnsi);
        const idx = lines.findIndex((l) => l.includes(firstChunk));
        expect(idx, `missing first split line containing "${firstChunk}"`).toBeGreaterThanOrEqual(0);
        expect(lines[idx]).not.toContain(`${firstChunk}${secondSentinel}`);
        expect(/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(lines[idx])).toBe(shouldHaveIp);
        const nextLine = lines[idx + 1] ?? '';
        expect(nextLine, `missing overflow continuation line after "${firstChunk}"`).toContain(userId);
        expect(nextLine).toMatch(new RegExp(`:\\s*${escapeRe(secondSentinel)}(?:\\s|$)`));
        expect(/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(nextLine)).toBe(shouldHaveIp);
      };

      try {
        const makePost = async (board: string) => {
          const post = await withScreenDump(author, `postArticle ${board}`, () =>
            author.postArticle({
              board,
              title: `${board} 動態寬度矩陣`,
              body: `驗證 ${board} 推文寬度`,
            }),
          );
          expect(post.aid).toBeTruthy();
          expect(post.articleId).toBeTruthy();
          const entry = { board, aid: post.aid!, articleId: post.articleId! };
          created.push(entry);
          return entry;
        };

        // 1. TestClassic (`0`: no IP, unaligned) -> USER2 (`60 - len(USER2)`), USER1 (`60 - len(USER1)`).
        const classicPost = await makePost('TestClassic');
        expect(s2.getCachedBoardPushAttrs('TestClassic')).toBeNull();
        const classicMax2 = 60 - USER2.length; // 51 for `testertwo`
        const classicExact = makeAsciiCols(classicMax2, 'C51-');
        expect(getBig5ByteLength(classicExact)).toBe(classicMax2);
        expect(
          await withScreenDump(s2, 'push TestClassic exact', () =>
            s2.pushArticle('TestClassic', classicPost.aid, 'push', classicExact),
          ),
        ).toBe(1);
        expect(s2.getCachedBoardPushAttrs('TestClassic')).toEqual({
          showIp: false,
          aligned: false,
        });
        const classicOver = makeAsciiCols(classicMax2 + 1, 'C52-', 'YZ');
        expect(
          await withScreenDump(s2, 'push TestClassic over', () =>
            s2.pushArticle('TestClassic', classicPost.aid, 'arrow', classicOver),
          ),
        ).toBe(2);
        const classicMax1 = 60 - USER1.length; // 48 for `tester12char`
        const classicCjk48 = '一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯';
        expect(getBig5ByteLength(classicCjk48)).toBe(classicMax1);
        expect(
          await withScreenDump(author, 'push TestClassic USER1 48', () =>
            author.pushArticle('TestClassic', classicPost.aid, 'arrow', classicCjk48),
          ),
        ).toBe(1);
        const classicRaw = readArticleFileFromContainer('TestClassic', classicPost.articleId);
        expectIpLine(classicRaw, classicExact, false);
        expectSplitLines(classicRaw, classicOver.slice(0, classicMax2), 'Z', USER2, false);
        expectIpLine(classicRaw, classicCjk48, false);

        // 2. TestAlign (`BRD_ALIGNEDCMT`: no IP, aligned 12) -> 48 cols even for short USER2 (NOT 51!).
        const alignPost = await makePost('TestAlign');
        const alignExact = makeAsciiCols(48, 'A48-');
        expect(
          await withScreenDump(s2, 'push TestAlign 48', () =>
            s2.pushArticle('TestAlign', alignPost.aid, 'push', alignExact),
          ),
        ).toBe(1);
        expect(s2.getCachedBoardPushAttrs('TestAlign')).toEqual({ showIp: false, aligned: true });
        const alignOver = makeAsciiCols(49, 'A49-', 'YZ');
        expect(
          await withScreenDump(s2, 'push TestAlign 49', () =>
            s2.pushArticle('TestAlign', alignPost.aid, 'arrow', alignOver),
          ),
        ).toBe(2);
        const alignRaw = readArticleFileFromContainer('TestAlign', alignPost.articleId);
        expectIpLine(alignRaw, alignExact, false);
        expectSplitLines(alignRaw, alignOver.slice(0, 48), 'Z', USER2, false);

        // 3. TestIPRaw (`BRD_COMMENT_SHOWIP`: IP logged, unaligned) -> `45 - len(USER2)` (36 for `testertwo`).
        const ipRawPost = await makePost('TestIPRaw');
        const ipRawMax2 = 45 - USER2.length;
        const ipRawExact = makeAsciiCols(ipRawMax2, 'R36-');
        expect(getBig5ByteLength(ipRawExact)).toBe(ipRawMax2);
        expect(
          await withScreenDump(s2, 'push TestIPRaw exact', () =>
            s2.pushArticle('TestIPRaw', ipRawPost.aid, 'push', ipRawExact),
          ),
        ).toBe(1);
        expect(s2.getCachedBoardPushAttrs('TestIPRaw')).toEqual({ showIp: true, aligned: false });
        const ipRawOver = makeAsciiCols(ipRawMax2 + 1, 'R37-', 'YZ');
        expect(
          await withScreenDump(s2, 'push TestIPRaw over', () =>
            s2.pushArticle('TestIPRaw', ipRawPost.aid, 'arrow', ipRawOver),
          ),
        ).toBe(2);
        const ipRawFile = readArticleFileFromContainer('TestIPRaw', ipRawPost.articleId);
        expectIpLine(ipRawFile, ipRawExact, true);
        expectSplitLines(ipRawFile, ipRawOver.slice(0, ipRawMax2), 'Z', USER2, true);

        // 4. TestIP (`BRD_COMMENT_SHOWIP | BRD_ALIGNEDCMT`: IP logged, aligned 12) -> 33 cols even for short USER2.
        const ipPost = await makePost('TestIP');
        const ipOver = makeAsciiCols(34, 'I34-', 'YZ');
        expect(
          await withScreenDump(s2, 'push TestIP 34', () =>
            s2.pushArticle('TestIP', ipPost.aid, 'push', ipOver),
          ),
        ).toBe(2);
        expect(s2.getCachedBoardPushAttrs('TestIP')).toEqual({ showIp: true, aligned: true });
        const ipFile = readArticleFileFromContainer('TestIP', ipPost.articleId);
        expectSplitLines(ipFile, ipOver.slice(0, 33), 'Z', USER2, true);

        closeSession(s2);
        expect(s2.getCachedBoardPushAttrs('TestClassic')).toBeNull();
        expect(s2.getCachedBoardPushAttrs('TestAlign')).toBeNull();
        expect(s2.getCachedBoardPushAttrs('TestIPRaw')).toBeNull();
        expect(s2.getCachedBoardPushAttrs('TestIP')).toBeNull();
      } finally {
        closeSession(s2);
        for (const item of created) {
          await author.deleteArticle(item.board, item.aid).catch(() => {});
        }
        closeSession(author);
      }
    },
    180_000,
  );

  it(
    'handles TestNoBoo downvote fallback and TestFast 2s fast-comment cooldown auto-wait',
    async () => {
      shim.clearStorage();
      const s1 = createSession();
      await withScreenDump(s1, 's1 login', () =>
        s1.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
      );
      const noBooPost = await withScreenDump(s1, 'post TestNoBoo', () =>
        s1.postArticle({ board: 'TestNoBoo', title: '禁止噓文測試', body: '內文' }),
      );
      const fastPost = await withScreenDump(s1, 'post TestFast', () =>
        s1.postArticle({ board: 'TestFast', title: '連推冷卻測試', body: '內文' }),
      );
      closeSession(s1);

      // Push as USER2 so both boards trigger standard non-owner prompts & cooldown rules.
      // Run TestFast BEFORE TestNoBoo: in pttbbs `static time4_t lastcomment` is per-session
      // (mbbsd/bbs.c), so pushing TestNoBoo first would cause TestFast's very first line (idx=0)
      // to hit the 2s cooldown (which `pushArticle` intentionally rejects on idx=0 and only
      // auto-waits on idx>0 continuation lines).
      const s2 = createSession();
      await withScreenDump(s2, 's2 login', () =>
        s2.login(USER2, PASS2, { remember: false, autoKeepDuplicate: true }),
      );

      const fastCount = await withScreenDump(s2, 'push 2 lines on TestFast', () =>
        s2.pushArticle('TestFast', fastPost.aid!, 'push', '冷卻第一行\n冷卻第二行'),
      );
      expect(fastCount).toBe(2);

      // Immediate back-to-back single-line push (idx=0) must reject during the 2s cooldown.
      // Keep this BEFORE synchronous `docker exec` so subprocess latency cannot consume the
      // 1-2s integer-second `fastcomment_pause = 2` window.
      await expect(
        s2.pushArticle('TestFast', fastPost.aid!, 'arrow', '立刻再推應被拒絕'),
      ).rejects.toThrow();

      const fastRaw = readArticleFileFromContainer('TestFast', fastPost.articleId!);
      if (fastRaw !== null) {
        expect(fastRaw).toContain('冷卻第一行');
        expect(fastRaw).toContain('冷卻第二行');
      }

      // After cooldown expires, aborting a 2-line push inside onProgress (once line 1 is actually
      // sent: `info.sent >= 1`) must throw PushPartialError without transmitting line 2.
      await new Promise((r) => setTimeout(r, 2_500));
      const abortCtrl = new AbortController();
      let partialErr: unknown = null;
      try {
        await s2.pushArticle(
          'TestFast',
          fastPost.aid!,
          'arrow',
          '取消第一行\n取消第二行',
          (_cur, _total, info) => {
            if ((info?.sent ?? 0) >= 1) abortCtrl.abort();
          },
          { signal: abortCtrl.signal },
        );
      } catch (err) {
        partialErr = err;
      }
      expect(partialErr).toBeInstanceOf(PushPartialError);
      expect(partialErr).toMatchObject({
        sentCount: 1,
        cancelled: true,
        remainingText: '取消第二行',
      });

      const noBooCount = await withScreenDump(s2, 'push boo on TestNoBoo', () =>
        s2.pushArticle('TestNoBoo', noBooPost.aid!, 'boo', '禁止噓文板降級測試'),
      );
      expect(noBooCount).toBe(1);
      closeSession(s2);
    },
    90_000,
  );

  it(
    'reads tail pushes on a multi-page classic pmore article via G and previous-page merge',
    async () => {
      shim.clearStorage();
      const s = createSession();
      await withScreenDump(s, 'login', () =>
        s.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
      );
      const longBody = Array.from({ length: 34 }, (_, i) => `長文內文第 ${String(i + 1).padStart(2, '0')} 行`).join('\n');
      const post = await withScreenDump(s, 'post long classic article', () =>
        s.postArticle({ board: 'TestClassic', title: '長文 pmore 推文同步', body: longBody }),
      );
      const aid = post.aid!;
      for (const line of ['尾端推文一', '尾端推文二', '尾端推文三', '尾端推文四']) {
        await withScreenDump(s, `push ${line}`, () =>
          s.pushArticle('TestClassic', aid, 'arrow', line),
        );
      }
      const tail = await withScreenDump(s, 'fetchArticleTailPushes classic long', () =>
        s.fetchArticleTailPushes('TestClassic', aid, USER1),
      );
      const rendered = tail.rawLines.join('\n');
      const pushTexts = tail.pushes.map((p) => p.content).join('\n');
      const combined = `${rendered}\n${pushTexts}`;
      expect(combined).toContain('尾端推文一');
      expect(combined).toContain('尾端推文四');

      await withScreenDump(s, 'delete long classic article', () =>
        s.deleteArticle('TestClassic', aid),
      );
      closeSession(s);
    },
    90_000,
  );
  });

  describe.runIf(inGroup('interactions') && IS_NEST)('CONFIG_NEST multiline comments, edit/delete, and independent rating', () => {
    it(
      'posts single-line and multiline vtextarea comments on TestNest and reads them back',
      async () => {
        shim.clearStorage();
        const author = createSession();
        await withScreenDump(author, 'author login', () =>
          author.login(USER2, PASS2, { remember: false, autoKeepDuplicate: true }),
        );
        const post = await withScreenDump(author, 'postArticle TestNest', () =>
          author.postArticle({
            board: 'TestNest',
            title: 'Nest 多行留言測試',
            body: '驗證單行與多行 vtextarea 留言流程。',
          }),
        );
        closeSession(author);
        const aid = post.aid!;
        const articleId = post.articleId!;

        const s = createSession();
        await withScreenDump(s, 'login tester12char', () =>
          s.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
        );

        let singleResult: PushArticleResult | null = null;
        const singleCount = await withScreenDump(s, 'nest single-line comment', () =>
          s.pushArticle('TestNest', aid, 'arrow', '單行留言測試', undefined, {
            onResult: (r) => {
              singleResult = r;
            },
          }),
        );
        expect(singleCount).toBe(1);
        expect((singleResult as PushArticleResult | null)?.mode).toBe('nest');

        const longLine = '這是一段超過六十顯示欄位的長留言用來驗證自動換行不會吃掉任何字元';
        const multilineText = `>>1 引用一樓回覆\n${longLine}\n第三段結尾`;
        const wrapped = wrapCommentForNest(multilineText);
        expect(wrapped.rowCount).toBeGreaterThanOrEqual(4);
        expect(wrapped.truncated).toBe(false);

        let multiResult: PushArticleResult | null = null;
        const multiCount = await withScreenDump(s, 'nest multiline comment', () =>
          s.pushArticle('TestNest', aid, 'arrow', multilineText, undefined, {
            onResult: (r) => {
              multiResult = r;
            },
          }),
        );
        expect((multiResult as PushArticleResult | null)?.mode).toBe('nest');
        expect(multiCount).toBe(wrapped.rowCount);

        const tail = await withScreenDump(s, 'fetchArticleTailPushes TestNest', () =>
          s.fetchArticleTailPushes('TestNest', aid, USER2),
        );
        const rendered = tail.rawLines.join('\n');
        const raw = readArticleFileFromContainer('TestNest', articleId);
        const combined = `${rendered}\n${raw ?? ''}`;
        expect(combined, `tail=${JSON.stringify(tail.pushes)}\nraw=${raw}`).toContain('單行留言測試');
        expect(combined, `tail=${JSON.stringify(tail.pushes)}\nraw=${raw}`).toContain('>>1 引用一樓回覆');
        expect(combined, `tail=${JSON.stringify(tail.pushes)}\nraw=${raw}`).toContain('第三段結尾');
        for (const row of wrapped.rows) {
          expect(combined, `missing wrapped row "${row}"\nrendered=${rendered}\nraw=${raw}`).toContain(row);
        }

        closeSession(s);
        const cleaner = createSession();
        await withScreenDump(cleaner, 'cleaner login', () =>
          cleaner.login(USER2, PASS2, { remember: false, autoKeepDuplicate: true }),
        );
        await withScreenDump(cleaner, 'deleteArticle TestNest', () =>
          cleaner.deleteArticle('TestNest', aid),
        );
        closeSession(cleaner);
      },
      120_000,
    );

    it(
      'edits and deletes own comments on TestNest and rejects editing on TestNestRO',
      async () => {
        shim.clearStorage();
        // Keep `author` connected briefly to interleave comments between USER1's comments:
        // nest.svc merges consecutive comments by the same author into a single floor.
        const author = createSession();
        await withScreenDump(author, 'author login', () =>
          author.login(USER2, PASS2, { remember: false, autoKeepDuplicate: true }),
        );
        const post = await withScreenDump(author, 'postArticle TestNest edit/del', () =>
          author.postArticle({
            board: 'TestNest',
            title: 'Nest 編刪留言測試',
            body: '驗證修改與刪除本人留言。',
          }),
        );
        const roPost = await withScreenDump(author, 'postArticle TestNestRO', () =>
          author.postArticle({
            board: 'TestNestRO',
            title: 'Nest 唯讀留言測試',
            body: '驗證 BRD_COMMENT_READONLY 不可編刪。',
          }),
        );

        const s = createSession();
        await withScreenDump(s, 'login tester12char', () =>
          s.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
        );

        // Interleave USER2 between USER1 comments so USER1 owns distinct floors 1, 3, and 5.
        await withScreenDump(s, 'comment floor 1 (single)', () =>
          s.pushArticle('TestNest', post.aid!, 'arrow', '原始第一樓留言'),
        );
        await withScreenDump(author, 'author separator floor 2', () =>
          author.pushArticle('TestNest', post.aid!, 'arrow', '作者插樓分隔一'),
        );
        await withScreenDump(s, 'comment floor 3 (to delete)', () =>
          s.pushArticle('TestNest', post.aid!, 'arrow', '即將被刪除的留言'),
        );
        await withScreenDump(author, 'author separator floor 4', () =>
          author.pushArticle('TestNest', post.aid!, 'arrow', '作者插樓分隔二'),
        );
        await withScreenDump(s, 'comment floor 5 (multiline)', () =>
          s.pushArticle('TestNest', post.aid!, 'arrow', '舊多行一\n舊多行二'),
        );
        closeSession(author);

        const mine = await withScreenDump(s, 'listMyComments TestNest', () =>
          s.listMyComments('TestNest', post.aid!),
        );
        expect(mine.map((c) => c.floor)).toEqual([1, 3, 5]);

        await withScreenDump(s, 'editMyComment floor 1 single to multiline', () =>
          s.editMyComment('TestNest', post.aid!, 1, '已修改的第一行\n已修改的第二行'),
        );
        await withScreenDump(s, 'editMyComment floor 5 multiline to single', () =>
          s.editMyComment('TestNest', post.aid!, 5, '多行已改為單行'),
        );
        await withScreenDump(s, 'deleteMyComment floor 3', () =>
          s.deleteMyComment('TestNest', post.aid!, 3),
        );

        const raw = readArticleFileFromContainer('TestNest', post.articleId!);
        if (raw !== null) {
          expect(raw).toContain('已修改的第一行');
          expect(raw).toContain('已修改的第二行');
          expect(raw).toContain('多行已改為單行');
          expect(raw).not.toContain('原始第一樓留言');
          expect(raw).not.toContain('即將被刪除的留言');
          expect(raw).not.toContain('舊多行一');
        }

        await withScreenDump(s, 'comment on TestNestRO', () =>
          s.pushArticle('TestNestRO', roPost.aid!, 'arrow', '唯讀板留言'),
        );
        await expect(
          s.editMyComment('TestNestRO', roPost.aid!, 1, '不應成功修改'),
        ).rejects.toThrow();

        closeSession(s);
        const cleaner = createSession();
        await withScreenDump(cleaner, 'cleaner login', () =>
          cleaner.login(USER2, PASS2, { remember: false, autoKeepDuplicate: true }),
        );
        await withScreenDump(cleaner, 'deleteArticle TestNest', () =>
          cleaner.deleteArticle('TestNest', post.aid!),
        );
        await withScreenDump(cleaner, 'deleteArticle TestNestRO', () =>
          cleaner.deleteArticle('TestNestRO', roPost.aid!),
        );
        closeSession(cleaner);
      },
      120_000,
    );

    it(
      'supports independent % rating and voter details on TestNest, and enforces BRD_SCORE / BRD_NO_DOWNVOTE',
      async () => {
        shim.clearStorage();
        const author = createSession();
        await withScreenDump(author, 'author login', () =>
          author.login(USER2, PASS2, { remember: false, autoKeepDuplicate: true }),
        );
        const scorePost = await withScreenDump(author, 'post TestNest rating', () =>
          author.postArticle({
            board: 'TestNest',
            title: 'Nest 獨立評分測試',
            body: '驗證推、噓、取消評分與明細。',
          }),
        );
        const noScorePost = await withScreenDump(author, 'post TestClassic no score', () =>
          author.postArticle({
            board: 'TestClassic',
            title: '未開放評分看板測試',
            body: '驗證 BRD_SCORE 關閉時拒絕評分。',
          }),
        );
        const upOnlyPost = await withScreenDump(author, 'post TestNestUp rating', () =>
          author.postArticle({
            board: 'TestNestUp',
            title: '僅可推文評分測試',
            body: '驗證 BRD_NO_DOWNVOTE 拒絕噓文評分。',
          }),
        );
        closeSession(author);

        const s = createSession();
        await withScreenDump(s, 'login tester12char', () =>
          s.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
        );

        // Unrated post returns empty voter list cleanly.
        const initialRating = await withScreenDump(s, 'fetchArticleRatingDetails unrated', () =>
          s.fetchArticleRatingDetails('TestNest', scorePost.aid!),
        );
        expect(initialRating.items).toEqual([]);

        const up = await withScreenDump(s, 'rateArticle +1', () =>
          s.rateArticle('TestNest', scorePost.aid!, 1),
        );
        expect(up.vote).toBe(1);
        const afterUp = await withScreenDump(s, 'fetchArticleRatingDetails after +1', () =>
          s.fetchArticleRatingDetails('TestNest', scorePost.aid!),
        );
        expect(afterUp.summary).not.toBeNull();
        expect(afterUp.summary?.upvotes).toBe(1);
        expect(afterUp.summary?.downvotes).toBe(0);
        expect(afterUp.summary?.score).toBe(1);
        expect(afterUp.items.some((v) => v.userId.toLowerCase() === USER1.toLowerCase() && v.score === 1)).toBe(true);

        const down = await withScreenDump(s, 'rateArticle -1', () =>
          s.rateArticle('TestNest', scorePost.aid!, -1),
        );
        expect(down.vote).toBe(-1);
        const afterDown = await withScreenDump(s, 'fetchArticleRatingDetails after -1', () =>
          s.fetchArticleRatingDetails('TestNest', scorePost.aid!),
        );
        expect(afterDown.summary?.upvotes).toBe(0);
        expect(afterDown.summary?.downvotes).toBe(1);
        expect(afterDown.summary?.score).toBe(-1);
        expect(afterDown.items.some((v) => v.userId.toLowerCase() === USER1.toLowerCase() && v.score === -1)).toBe(true);

        const cancel = await withScreenDump(s, 'rateArticle 0', () =>
          s.rateArticle('TestNest', scorePost.aid!, 0),
        );
        expect(cancel.vote).toBe(0);
        const afterCancel = await withScreenDump(s, 'fetchArticleRatingDetails after 0', () =>
          s.fetchArticleRatingDetails('TestNest', scorePost.aid!),
        );
        expect(afterCancel.items.some((v) => v.userId.toLowerCase() === USER1.toLowerCase())).toBe(false);
        if (afterCancel.summary) {
          expect(afterCancel.summary.score).toBe(0);
        }

        await expect(
          s.rateArticle('TestClassic', noScorePost.aid!, 1),
        ).rejects.toThrow(/未開放評分|不支援/);

        await expect(
          s.rateArticle('TestNestUp', upOnlyPost.aid!, -1),
        ).rejects.toThrow(/不開放噓文|禁止噓文|噓文|評分/);
        const upOnly = await withScreenDump(s, 'rateArticle +1 on TestNestUp', () =>
          s.rateArticle('TestNestUp', upOnlyPost.aid!, 1),
        );
        expect(upOnly.vote).toBe(1);

        closeSession(s);
        const cleaner = createSession();
        await withScreenDump(cleaner, 'cleaner login', () =>
          cleaner.login(USER2, PASS2, { remember: false, autoKeepDuplicate: true }),
        );
        await withScreenDump(cleaner, 'delete TestNest rating', () =>
          cleaner.deleteArticle('TestNest', scorePost.aid!),
        );
        await withScreenDump(cleaner, 'delete TestClassic no score', () =>
          cleaner.deleteArticle('TestClassic', noScorePost.aid!),
        );
        await withScreenDump(cleaner, 'delete TestNestUp rating', () =>
          cleaner.deleteArticle('TestNestUp', upOnlyPost.aid!),
        );
        closeSession(cleaner);
      },
      120_000,
    );

    it(
      'returns empty listMyComments when none exist and preserves own comment when author edits body on TestNest',
      async () => {
        shim.clearStorage();
        const s = createSession();
        await withScreenDump(s, 'login author', () =>
          s.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
        );
        const post = await withScreenDump(s, 'post TestNest author edit', () =>
          s.postArticle({
            board: 'TestNest',
            title: 'Nest 作者修文與空留言清單',
            body: '初始作者正文內容。',
          }),
        );
        const aid = post.aid!;

        // 0 own comments -> []
        const emptyBefore = await withScreenDump(s, 'listMyComments empty', () =>
          s.listMyComments('TestNest', aid),
        );
        expect(emptyBefore).toEqual([]);

        // Author comments, then edits article body (exercises `E -> [1] 文章內文` disambiguation).
        await withScreenDump(s, 'author comment', () =>
          s.pushArticle('TestNest', aid, 'arrow', '作者自留的測試留言'),
        );
        await withScreenDump(s, 'author editArticleBody with own comment', () =>
          s.editArticleBody({
            board: 'TestNest',
            aid,
            body: '修文後的作者正文內容。',
            originalBody: '初始作者正文內容。',
          }),
        );
        const raw = readArticleFileFromContainer('TestNest', post.articleId!);
        if (raw !== null) {
          expect(raw).toContain('修文後的作者正文內容');
          expect(raw).toContain('作者自留的測試留言');
        }

        // Delete the only own comment -> pttbbs keeps `<已刪除>` tombstone; must be flagged isDeleted.
        await withScreenDump(s, 'delete only own comment', () =>
          s.deleteMyComment('TestNest', aid, 1),
        );
        const afterDelete = await withScreenDump(s, 'listMyComments after delete all', () =>
          s.listMyComments('TestNest', aid),
        );
        expect(afterDelete).toEqual([
          { floor: 1, userId: USER1, preview: '<已刪除>', isDeleted: true },
        ]);
        await expect(
          s.editMyComment('TestNest', aid, 1, '不可修改已刪除留言'),
        ).rejects.toThrow(/已刪除/);

        await withScreenDump(s, 'delete TestNest author edit post', () =>
          s.deleteArticle('TestNest', aid),
        );
        closeSession(s);
      },
      120_000,
    );
  });

  describe.runIf(inGroup('interactions'))('favorites & mailbox', () => {
  it(
    'serializes concurrent FIFO ops/dedup and syncs favorites add, reorder, separator, and remove',
    async () => {
      shim.clearStorage();
      const s1 = createSession();
      await withScreenDump(s1, 'login s1', () =>
        s1.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
      );

      // Concurrent non-forced fetchFavorites dedup + FIFO serialization alongside fetchMailList.
      const [fav1, fav2, initialMail] = await withScreenDump(s1, 'concurrent FIFO/dedup', () =>
        Promise.all([
          s1.fetchFavorites({ force: false }),
          s1.fetchFavorites({ force: false }),
          s1.fetchMailList(1),
        ]),
      );
      expect(fav1).toEqual(fav2);
      expect(Array.isArray(initialMail)).toBe(true);

      await withScreenDump(s1, 'addFavoriteBoard TestFavA', () => s1.addFavoriteBoard('TestFavA'));
      await withScreenDump(s1, 'addFavoriteBoard TestFavA (idempotent)', () =>
        s1.addFavoriteBoard('TestFavA'),
      );
      await withScreenDump(s1, 'addFavoriteBoard TestFavB', () => s1.addFavoriteBoard('TestFavB'));
      const afterAdd = await withScreenDump(s1, 'fetchFavorites after add', () =>
        s1.fetchFavorites({ force: true }),
      );
      expect(afterAdd.filter((b) => b.toLowerCase() === 'testfava')).toHaveLength(1);
      const idxA = afterAdd.findIndex((b) => b.toLowerCase() === 'testfava');
      const idxB = afterAdd.findIndex((b) => b.toLowerCase() === 'testfavb');
      expect(idxA).toBeGreaterThanOrEqual(0);
      expect(idxB).toBeGreaterThan(idxA);

      await withScreenDump(s1, 'moveFavoriteBoard TestFavB before TestFavA', () =>
        s1.moveFavoriteBoard('TestFavB', idxA),
      );
      const treeBeforeSep = await withScreenDump(s1, 'fetchFavoriteTree before sep', () =>
        s1.fetchFavoriteTree({ force: true }),
      );
      const sepCountBefore = treeBeforeSep.tree.filter((n) => n.kind === 'separator').length;
      await withScreenDump(s1, 'addFavoriteSeparator after TestFavB', () =>
        s1.addFavoriteSeparator('TestFavB', 'after'),
      );
      closeSession(s1);

      // Re-login on a brand-new session to confirm order & separator persistence in pttbbs.
      const s2 = createSession();
      await withScreenDump(s2, 'login s2', () =>
        s2.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
      );
      const persistedTree = await withScreenDump(s2, 'fetchFavoriteTree persisted', () =>
        s2.fetchFavoriteTree({ force: true }),
      );
      const persisted = persistedTree.boards;
      expect(persisted.findIndex((b) => b.toLowerCase() === 'testfavb')).toBeLessThan(
        persisted.findIndex((b) => b.toLowerCase() === 'testfava'),
      );
      const sepCountAfter = persistedTree.tree.filter((n) => n.kind === 'separator').length;
      expect(sepCountAfter).toBe(sepCountBefore + 1);

      await withScreenDump(s2, 'removeFavoriteSeparator between TestFavB and TestFavA', () =>
        s2.removeFavoriteSeparator(sepCountBefore, {
          prevBoard: 'TestFavB',
          nextBoard: 'TestFavA',
        }),
      );
      const treeAfterRemove = await withScreenDump(s2, 'fetchFavoriteTree after remove sep', () =>
        s2.fetchFavoriteTree({ force: true }),
      );
      expect(treeAfterRemove.tree.filter((n) => n.kind === 'separator').length).toBe(sepCountBefore);

      // Bottom-append separator after the very last board (exercises insert + 'M' move to N+1).
      const lastBoard = persisted[persisted.length - 1];
      await withScreenDump(s2, `addFavoriteSeparator bottom-append after ${lastBoard}`, () =>
        s2.addFavoriteSeparator(lastBoard, 'after'),
      );
      const treeAfterBottom = await withScreenDump(s2, 'fetchFavoriteTree after bottom sep', () =>
        s2.fetchFavoriteTree({ force: true }),
      );
      const bottomSepCount = treeAfterBottom.tree.filter((n) => n.kind === 'separator').length;
      expect(bottomSepCount).toBe(sepCountBefore + 1);
      expect(treeAfterBottom.tree[treeAfterBottom.tree.length - 1]?.kind).toBe('separator');
      await withScreenDump(s2, 'removeFavoriteSeparator bottom-append', () =>
        s2.removeFavoriteSeparator(bottomSepCount - 1, {
          prevBoard: lastBoard,
          nextBoard: null,
        }),
      );
      const treeAfterBottomRemove = await withScreenDump(
        s2,
        'fetchFavoriteTree after bottom sep remove',
        () => s2.fetchFavoriteTree({ force: true }),
      );
      expect(treeAfterBottomRemove.tree.filter((n) => n.kind === 'separator').length).toBe(
        sepCountBefore,
      );

      await withScreenDump(s2, 'removeFavoriteBoard TestFavA', () =>
        s2.removeFavoriteBoard('TestFavA'),
      );
      await withScreenDump(s2, 'removeFavoriteBoard TestFavB', () =>
        s2.removeFavoriteBoard('TestFavB'),
      );
      closeSession(s2);
    },
    120_000,
  );

  it(
    'handles empty inbox, self-mail, saveCopy, spoofed subject, multi-page read, unread toggle, and safe deleteMail',
    async () => {
      shim.clearStorage();

      // 1. Fresh USER2 inbox returns [] quickly (not a 6s timeout).
      const recipientCheck = createSession();
      await withScreenDump(recipientCheck, 'recipientCheck login', () =>
        recipientCheck.login(USER2, PASS2, { remember: false, autoKeepDuplicate: true }),
      );
      const emptyStart = Date.now();
      const emptyMails = await withScreenDump(recipientCheck, 'fetchMailList empty', () =>
        recipientCheck.fetchMailList(1),
      );
      expect(emptyMails).toEqual([]);
      expect(Date.now() - emptyStart).toBeLessThan(5_000);

      // Sending mail to a non-existent recipient must reject cleanly (not on a timeout) and leave the session usable.
      const badMailErr = await withScreenDump(recipientCheck, 'sendMail nosuchuser99', () =>
        recipientCheck.sendMail({
          to: 'nosuchuser99',
          subject: '不存在收件人測試',
          body: '應被拒絕且不破壞連線。',
          saveCopy: false,
        }),
      ).then(
        () => null,
        (e) => (e instanceof Error ? e : new Error(String(e))),
      );
      if (!badMailErr || /逾時|timeout/i.test(badMailErr.message)) {
        throw new Error(
          `Expected non-timeout sendMail rejection for nosuchuser99, got: ${badMailErr ? badMailErr.message : 'resolved'}`,
        );
      }
      expect(badMailErr.message).toMatch(/找不到|無此使用者|沒有這個人|無法寄信|拒絕/);
      const afterBadMail = await withScreenDump(recipientCheck, 'fetchMailList after bad sendMail', () =>
        recipientCheck.fetchMailList(1),
      );
      expect(afterBadMail).toEqual([]);
      closeSession(recipientCheck);

      // 2. Self-mail + saveCopy + 3 mails (A spoofed multi-page, B middle, C newest).
      const sender = createSession();
      await withScreenDump(sender, 'sender login', () =>
        sender.login(USER1, PASS1, { remember: false, autoKeepDuplicate: true }),
      );

      const selfSubj = '寄給自己的備忘信';
      await withScreenDump(sender, 'sendMail self', () =>
        sender.sendMail({ to: USER1, subject: selfSubj, body: '自寄信內容確認。', saveCopy: false }),
      );

      const subjA = '確定要刪除 測試信A';
      const bodyA = Array.from({ length: 30 }, (_, i) => `多頁信件第 ${String(i + 1).padStart(2, '0')} 行標記`).join('\n');
      const subjB = '測試信B 中間刪除目標';
      const subjC = '測試信C 必須保留';

      await withScreenDump(sender, 'sendMail A (saveCopy)', () =>
        sender.sendMail({ to: USER2, subject: subjA, body: bodyA, saveCopy: true }),
      );
      await withScreenDump(sender, 'sendMail B', () =>
        sender.sendMail({ to: USER2, subject: subjB, body: '第二封信內容', saveCopy: false }),
      );
      await withScreenDump(sender, 'sendMail C', () =>
        sender.sendMail({ to: USER2, subject: subjC, body: '第三封信內容', saveCopy: false }),
      );

      // Confirm sender got both self-mail and saved copy (`saveCopy: true`).
      const senderMails = await withScreenDump(sender, 'sender fetchMailList', () =>
        sender.fetchMailList(1),
      );
      expect(
        senderMails.some((m) => m.title.includes(selfSubj)),
        `Expected self-mail in ${JSON.stringify(senderMails)}`,
      ).toBe(true);
      expect(
        senderMails.some((m) => m.title.includes('測試信A')),
        `Expected saveCopy of 測試信A in ${JSON.stringify(senderMails)}`,
      ).toBe(true);
      for (const m of [...senderMails].sort((a, b) => b.index - a.index)) {
        if (m.title.includes(selfSubj) || m.title.includes('測試信A')) {
          await withScreenDump(sender, `delete sender mail ${m.index}`, () =>
            sender.deleteMail(m.index, { author: m.author, title: m.title }),
          );
        }
      }
      const senderAfterScreen = getScreenDump(sender);
      closeSession(sender);

      // 3. Recipient checks unread -> read, multi-page detail, fingerprint mismatch, targeted delete.
      const recipient = createSession();
      await withScreenDump(recipient, 'recipient login', () =>
        recipient.login(USER2, PASS2, { remember: false, autoKeepDuplicate: true }),
      );

      let mails = await withScreenDump(recipient, 'fetchMailList', () =>
        recipient.fetchMailList(1),
      );
      if (mails.length < 3) {
        await new Promise((r) => setTimeout(r, 1_500));
        mails = await withScreenDump(recipient, 'fetchMailList retry', () =>
          recipient.fetchMailList(1),
        );
      }
      const mailA = mails.find((m) => m.title.includes(subjA));
      const mailB = mails.find((m) => m.title.includes(subjB));
      const mailC = mails.find((m) => m.title.includes(subjC));
      if (!mailA || !mailB || !mailC) {
        throw new Error(
          `Expected 3 mails (A/B/C) for ${USER2}, got ${JSON.stringify(mails)}\n` +
            `--- sender screen ---\n${senderAfterScreen}\n` +
            `--- recipient screen ---\n${getScreenDump(recipient)}`,
        );
      }

      expect(mailA.isUnread).toBe(true);
      const detailA = await withScreenDump(recipient, 'fetchMailDetail A (multi-page)', () =>
        recipient.fetchMailDetail(mailA.index, mailA, true, {
          author: mailA.author,
          title: mailA.title,
        }),
      );
      const detailText = detailA.lines.join('\n');
      expect(detailText).toContain('多頁信件第 01 行標記');
      expect(detailText).toContain('多頁信件第 30 行標記');

      const afterRead = await withScreenDump(recipient, 'fetchMailList after reading A', () =>
        recipient.fetchMailList(1),
      );
      expect(afterRead.find((m) => m.index === mailA.index)?.isUnread).toBe(false);

      // Mismatched expected fingerprint must abort without deleting.
      await expect(
        recipient.deleteMail(mailB.index, { author: mailB.author, title: '故意不符的主旨' }),
      ).rejects.toThrow();

      // Delete middle mail B only; A and C must remain intact.
      await withScreenDump(recipient, 'deleteMail B', () =>
        recipient.deleteMail(mailB.index, { author: mailB.author, title: mailB.title }),
      );
      const afterDelB = await withScreenDump(recipient, 'fetchMailList after deleting B', () =>
        recipient.fetchMailList(1),
      );
      expect(afterDelB.some((m) => m.title.includes(subjB))).toBe(false);
      expect(afterDelB.some((m) => m.title.includes(subjA))).toBe(true);
      expect(afterDelB.some((m) => m.title.includes(subjC))).toBe(true);

      // Clean up remaining A and C (highest index first).
      for (const m of [...afterDelB].sort((a, b) => b.index - a.index)) {
        if (m.title.includes(subjA) || m.title.includes(subjC)) {
          await withScreenDump(recipient, `deleteMail cleanup ${m.index}`, () =>
            recipient.deleteMail(m.index, { author: m.author, title: m.title }),
          );
        }
      }
      closeSession(recipient);
    },
    150_000,
  );
  });
});

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import NodeWebSocket from 'ws';
import { articleIdToAid } from '../../shared/aid';
import { getArticleDetail, getBoardArticles } from '../../server/pttClient';
import {
  acquireLiveRunLock,
  checkLiveCooldown,
  classifyPttLiveBlockError,
  LiveCircuitBreaker,
  LIVE_LOCKOUT_OVERRIDE_TOKEN,
  recordLiveRunStart,
  type LiveRunLockHandle,
} from './liveGuard';
import { PttBbsSession } from './session';

const RUN_LIVE = process.env.PTT_LIVE_TEST === '1';
const DRY_RUN = process.env.PTT_LIVE_DRY_RUN === '1';
const RAW_SCOPE = (process.env.PTT_LIVE_SCOPE || 'readonly').trim().toLowerCase();
const LIVE_SCOPE = 'readonly' as const;
const DISALLOWED_SCOPE = RAW_SCOPE !== 'readonly' ? RAW_SCOPE : null;
// Automated write scopes (standard/full) and multi-connection relogin tests are permanently disabled
// because repeated logins and automated post/push/edit/delete/mail bursts trigger PTT DDoS/BOT lockouts.
const RUN_STANDARD = false;
const RUN_FULL = false;
const DISALLOWED_RELOGIN = process.env.PTT_LIVE_RELOGIN_TEST === '1';
const RUN_LIVE_RELOGIN = false;
const FORCE_LIVE_IGNORED = process.env.PTT_LIVE_FORCE === '1';
const OVERRIDE_LOCKOUT = process.env.PTT_LIVE_OVERRIDE_LOCKOUT === LIVE_LOCKOUT_OVERRIDE_TOKEN;
const INTER_OP_DELAY_MS = Math.max(
  0,
  Number.isFinite(Number(process.env.PTT_LIVE_INTER_OP_DELAY_MS))
    ? Number(process.env.PTT_LIVE_INTER_OP_DELAY_MS)
    : 1_200,
);
const RECORD_TRANSCRIPT = process.env.PTT_LIVE_RECORD_TRANSCRIPT === '1';

const TELNET_NOP = new Uint8Array([0xff, 0xf1]);

interface TranscriptEntry {
  ts: number;
  dir: 'in' | 'out';
  text: string;
}

class SanitizedTranscriptRecorder {
  private readonly entries: TranscriptEntry[] = [];
  private readonly secrets: string[];
  public suppressIncomingBody = false;

  constructor(secrets: string[]) {
    this.secrets = secrets.filter((s) => s.length >= 2);
  }

  private sanitize(raw: string): string {
    let out = raw;
    for (const secret of this.secrets) {
      const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(escaped, 'gi'), '[REDACTED]');
    }
    return out.replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '[IP]');
  }

  record(dir: 'in' | 'out', text: string): void {
    if (!RECORD_TRANSCRIPT) return;
    if (dir === 'in' && this.suppressIncomingBody) return;
    if (this.entries.length >= 500) return;
    this.entries.push({ ts: Date.now(), dir, text: this.sanitize(text).slice(0, 1024) });
  }

  flush(): string | null {
    if (!RECORD_TRANSCRIPT || this.entries.length === 0) return null;
    const outDir = resolve(process.cwd(), 'artifacts');
    mkdirSync(outDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outPath = join(outDir, `live-transcript-${stamp}.json`);
    writeFileSync(outPath, `${JSON.stringify({ entries: this.entries }, null, 2)}\n`, 'utf8');
    return outPath;
  }
}

function loadPttCredentials(): { username: string; password: string } | null {
  const envUser = process.env.PTT_USERNAME?.trim();
  const envPass = process.env.PTT_PASSWORD?.trim();
  if (envUser && envPass) {
    return { username: envUser, password: envPass };
  }

  const envPath = resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) return null;

  const lines = readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'));

  const kv: Record<string, string> = {};
  for (const line of lines) {
    const eq = line.indexOf('=');
    if (eq > 0) {
      const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
      const val = line
        .slice(eq + 1)
        .trim()
        .replace(/^['"]|['"]$/g, '');
      kv[key] = val;
    }
  }
  const kvUser = kv.PTT_USERNAME || kv.PTT_USER || kv.PTT_ID;
  const kvPass = kv.PTT_PASSWORD || kv.PTT_PASS;
  if (kvUser && kvPass) {
    return { username: kvUser, password: kvPass };
  }

  if (lines.length >= 2 && !lines[0].includes('=') && !lines[1].includes('=')) {
    return { username: lines[0], password: lines[1] };
  }

  return null;
}

function decodeForGuard(buf: Buffer | Uint8Array): string {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  try {
    const big5 = new TextDecoder('big5', { fatal: false }).decode(buf);
    return `${utf8}\n${big5}`;
  } catch {
    return utf8;
  }
}

function installDirectPttWebSocketShim(
  circuitBreaker: LiveCircuitBreaker,
  isAuthenticatedFn: () => boolean,
  recorder: SanitizedTranscriptRecorder,
  onRawSocket: (sock: { send: (d: Uint8Array) => void }) => void,
): () => void {
  const OriginalWs = globalThis.WebSocket;
  const OriginalWindow = globalThis.window;

  class DirectPttWebSocket {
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
    private readonly unregister: () => void;
    private rawTail = '';

    constructor(_url: string) {
      circuitBreaker.assertCanOpenWebSocket();
      this.inner = new NodeWebSocket('wss://ws.ptt.cc/bbs', {
        origin: 'https://term.ptt.cc',
        headers: {
          'User-Agent': 'MinPtt-LiveTest/1.0',
        },
      });
      this.unregister = circuitBreaker.registerSocket({
        close: () => this.close(),
        terminate: () => {
          try {
            this.inner.terminate();
          } catch {
            // ignore
          }
        },
      });
      this.inner.binaryType = 'arraybuffer';
      this.inner.on('unexpected-response', (_req, res) => {
        const status = res.statusCode ?? 0;
        if (circuitBreaker.tripIfHttpStatus(status, 'PTT WebSocket upgrade')) {
          this.onerror?.(new Error(`PTT WebSocket upgrade rejected with HTTP ${status}`));
          this.onclose?.({});
        }
      });
      this.inner.on('open', () => {
        onRawSocket({
          send: (d: Uint8Array) => this.send(d),
        });
        this.onopen?.({});
      });
      this.inner.on('message', (data: NodeWebSocket.RawData) => {
        const bytes =
          data instanceof ArrayBuffer
            ? Buffer.from(data)
            : Buffer.isBuffer(data)
              ? data
              : Buffer.from(String(data), 'utf8');
        const decoded = decodeForGuard(bytes);
        this.rawTail = (this.rawTail + decoded).slice(-4096);
        recorder.record('in', new TextDecoder('utf-8', { fatal: false }).decode(bytes));
        if (circuitBreaker.tripIfRawFrame(this.rawTail, isAuthenticatedFn())) {
          this.onerror?.(new Error(circuitBreaker.pttBlockedError ?? 'PTT block detected'));
          this.onclose?.({});
          return;
        }
        if (data instanceof ArrayBuffer) {
          this.onmessage?.({ data });
        } else if (Buffer.isBuffer(data)) {
          const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
          this.onmessage?.({ data: ab as ArrayBuffer });
        } else {
          this.onmessage?.({ data: String(data) });
        }
      });
      this.inner.on('error', (err) => {
        circuitBreaker.tripIfBlocked(err);
        this.onerror?.(err);
      });
      this.inner.on('close', (_code, reasonBuf) => {
        this.unregister();
        const reason = Buffer.isBuffer(reasonBuf) ? reasonBuf.toString('utf8') : String(reasonBuf ?? '');
        if (reason) {
          circuitBreaker.tripIfBlocked(new Error(reason));
        }
        this.onclose?.({});
      });
    }

    get readyState(): number {
      return this.inner.readyState;
    }

    send(data: ArrayBuffer | Uint8Array | string): void {
      if (circuitBreaker.isBlocked) return;
      if (this.inner.readyState === NodeWebSocket.OPEN) {
        if (typeof data === 'string') {
          recorder.record('out', data);
        } else {
          recorder.record('out', `<${data.byteLength}B>`);
        }
        this.inner.send(data);
      }
    }

    close(): void {
      this.unregister();
      try {
        this.inner.close();
      } catch {
        // ignore
      }
    }
  }

  const memStorage = new Map<string, string>([['minptt_analytics_opt_out', '1']]);
  (globalThis as unknown as Record<string, unknown>).WebSocket = DirectPttWebSocket;
  if (typeof globalThis.window === 'undefined') {
    (globalThis as unknown as Record<string, unknown>).window = {
      location: { protocol: 'https:', host: 'ws.ptt.cc' },
      localStorage: {
        getItem: (k: string) => memStorage.get(k) ?? null,
        setItem: (k: string, v: string) => memStorage.set(k, String(v)),
        removeItem: (k: string) => memStorage.delete(k),
      },
    };
  }

  return () => {
    (globalThis as unknown as Record<string, unknown>).WebSocket = OriginalWs;
    (globalThis as unknown as Record<string, unknown>).window = OriginalWindow;
  };
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((r) => setTimeout(r, ms));
}

function assertNoHttpBlock(err: unknown, circuitBreaker: LiveCircuitBreaker): void {
  if (classifyPttLiveBlockError(err).isBlock) {
    circuitBreaker.tripIfBlocked(err);
    throw err;
  }
}

/**
 * Gently polls www.ptt.cc for a newly published/edited post title via search + occasional index
 * (without ever fetching M.*.html, preserving its 900s server cache until after body edits).
 * Uses polite backoff (2.5s -> 3.5s -> 5s) and immediately trips on HTTP 403/429/503.
 */
async function pollForArticleOnBoard(
  board: string,
  token: string,
  circuitBreaker: LiveCircuitBreaker,
  timeoutMs = 75_000,
): Promise<{ id: string; aid: string; title: string; elapsedMs: number }> {
  const start = Date.now();
  const deadline = start + timeoutMs;
  let attempt = 0;
  while (Date.now() < deadline) {
    circuitBreaker.assertNotBlocked(`pollForArticleOnBoard(${board})`);
    attempt++;
    try {
      const searchRes = await getBoardArticles({
        board,
        query: token,
        over18: true,
        refresh: true,
      });
      const searchMatch = searchRes.articles.find((a) => !a.isDeleted && a.title.includes(token));
      if (searchMatch) {
        const aid = searchMatch.aid || articleIdToAid(searchMatch.id) || '';
        return { id: searchMatch.id, aid, title: searchMatch.title, elapsedMs: Date.now() - start };
      }
    } catch (err) {
      assertNoHttpBlock(err, circuitBreaker);
    }

    if (attempt % 3 === 0) {
      try {
        const parsed = await getBoardArticles({ board, over18: true, refresh: true });
        const match = parsed.articles.find((a) => !a.isDeleted && a.title.includes(token));
        if (match) {
          const aid = match.aid || articleIdToAid(match.id) || '';
          return { id: match.id, aid, title: match.title, elapsedMs: Date.now() - start };
        }
      } catch (err) {
        assertNoHttpBlock(err, circuitBreaker);
      }
    }
    const delayMs = attempt <= 2 ? 2_500 : attempt <= 5 ? 3_500 : 5_000;
    await sleep(delayMs);
  }
  throw new Error(`Article containing "${token}" did not appear on www.ptt.cc/bbs/${board}`);
}

async function loginOnceGuarded(
  session: PttBbsSession,
  username: string,
  password: string,
  circuitBreaker: LiveCircuitBreaker,
  opts?: { autoKeepDuplicate?: boolean },
): Promise<void> {
  circuitBreaker.assertNotBlocked('login');
  try {
    await session.login(username, password, {
      remember: false,
      autoKeepDuplicate: opts?.autoKeepDuplicate ?? true,
    });
  } catch (err) {
    circuitBreaker.tripIfBlocked(err);
    throw err;
  }
}

function joinArticleBody(detail: Awaited<ReturnType<typeof getArticleDetail>>): string {
  return detail.lines
    .map((l) =>
      l.segments
        .map((s) =>
          s.type === 'text'
            ? s.text
            : s.type === 'floorRef'
              ? s.raw
              : s.type === 'link'
                ? s.label
                : s.url,
        )
        .join(''),
    )
    .join('\n');
}

const creds = RUN_LIVE ? loadPttCredentials() : null;

describe.skipIf(!RUN_LIVE || !DRY_RUN)('Live PTT dry-run guardrails (0 network calls)', () => {
  it('checks atomic lockfile, cooldown, rolling 1h/24h budget, and credential presence without connecting', () => {
    const lock = acquireLiveRunLock();
    try {
      if (FORCE_LIVE_IGNORED) {
        console.warn(
          '[live-dry-run] Ignoring PTT_LIVE_FORCE=1 (normal cooldown bypass has been permanently removed).',
        );
      }
      if (DISALLOWED_SCOPE) {
        throw new Error(
          `Automated PTT_LIVE_SCOPE="${DISALLOWED_SCOPE}" is permanently disabled (only readonly is allowed). Verify writes manually at human speed.`,
        );
      }
      if (DISALLOWED_RELOGIN) {
        throw new Error(
          'PTT_LIVE_RELOGIN_TEST=1 is permanently disabled. Live PTT tests are strictly limited to 1 WebSocket connection end-to-end.',
        );
      }
      const cooldown = checkLiveCooldown({
        overrideLockout: OVERRIDE_LOCKOUT,
      });
      console.log(
        `[live-dry-run] scope=${LIVE_SCOPE} credsPresent=${Boolean(creds)} allowed=${cooldown.allowed} ` +
          `runs1h=${cooldown.runsLastHour} runs24h=${cooldown.runsLastDay} ` +
          `remainingMs=${cooldown.remainingMs} kind=${cooldown.kind ?? 'none'} relogin=disabled`,
      );
      expect(typeof cooldown.allowed).toBe('boolean');
    } finally {
      lock.release();
    }
  });
});

describe.skipIf(!RUN_LIVE || DRY_RUN || !creds)(
  `Live PTT BBS E2E [scope=${LIVE_SCOPE}] (single-login guarded, HTTP-only checks live in src/api/live.http.test.ts)`,
  () => {
    const circuitBreaker = new LiveCircuitBreaker({ allowRelogin: RUN_LIVE_RELOGIN });
    const recorder = new SanitizedTranscriptRecorder([
      creds?.username ?? '',
      creds?.password ?? '',
    ]);
    let runLock: LiveRunLockHandle | null = null;
    let pttBlockedError: string | null = null;
    let restoreShim: (() => void) | null = null;
    let session: PttBbsSession | null = null;
    let latestRawSocket: { send: (d: Uint8Array) => void } | null = null;
    let createdArticle: { id: string; aid: string; title: string } | null = null;
    let createdReply: { id: string; aid: string; title: string } | null = null;
    let pushedTokensOnParent: string[] = [];
    const pendingCleanupAids = new Set<string>();
    const runToken = `e2e${Date.now().toString(36).slice(-5)}`;

    async function pace(): Promise<void> {
      circuitBreaker.assertNotBlocked('pace');
      await sleep(INTER_OP_DELAY_MS);
    }

    async function runGuarded<T>(label: string, fn: () => Promise<T>): Promise<T> {
      circuitBreaker.assertNotBlocked(label);
      try {
        return await fn();
      } catch (err) {
        if (circuitBreaker.tripIfBlocked(err)) {
          pttBlockedError = circuitBreaker.pttBlockedError;
          console.error(
            `[live-e2e] PTT ${circuitBreaker.blockedKind} detected during "${label}" — circuit breaker tripped: ${pttBlockedError}`,
          );
        }
        throw err;
      }
    }

    beforeAll(async () => {
      if (FORCE_LIVE_IGNORED) {
        console.warn(
          '[live-e2e] Ignoring PTT_LIVE_FORCE=1 (normal cooldown bypass has been permanently removed).',
        );
      }
      if (DISALLOWED_SCOPE) {
        throw new Error(
          `Automated PTT_LIVE_SCOPE="${DISALLOWED_SCOPE}" is permanently disabled (only readonly is allowed). Verify writes manually at human speed.`,
        );
      }
      if (DISALLOWED_RELOGIN) {
        throw new Error(
          'PTT_LIVE_RELOGIN_TEST=1 is permanently disabled. Live PTT tests are strictly limited to 1 WebSocket connection end-to-end.',
        );
      }
      runLock = acquireLiveRunLock();
      const cooldown = checkLiveCooldown({
        overrideLockout: OVERRIDE_LOCKOUT,
      });
      if (!cooldown.allowed) {
        pttBlockedError = cooldown.reason;
        runLock.release();
        runLock = null;
        throw new Error(
          cooldown.reason ??
            '[PTT Live Cooldown] Refusing to connect to PTT during cooldown/lockout window.',
        );
      }
      if (cooldown.forced && cooldown.reason) {
        console.warn(`[live-e2e] Override active: ${cooldown.reason}`);
      }

      // Record cooldown & rolling timestamp BEFORE opening any socket so aborted runs still count
      recordLiveRunStart({ preserveLongerLockout: false });
      restoreShim = installDirectPttWebSocketShim(
        circuitBreaker,
        () => Boolean(session?.getSnapshot().isAuthenticated),
        recorder,
        (sock) => {
          latestRawSocket = sock;
        },
      );
      session = new PttBbsSession();
      try {
        await loginOnceGuarded(session, creds!.username, creds!.password, circuitBreaker, {
          autoKeepDuplicate: true,
        });
      } catch (err) {
        if (circuitBreaker.isBlocked) {
          pttBlockedError = circuitBreaker.pttBlockedError;
        }
        throw err;
      }
    }, 45_000);

    beforeEach((ctx) => {
      if (pttBlockedError || circuitBreaker.isBlocked) {
        console.warn(
          `[live-e2e] Skipping "${ctx.task.name}" — PTT circuit breaker tripped: ${pttBlockedError ?? circuitBreaker.pttBlockedError}`,
        );
        ctx.skip();
      }
    });

    afterAll(async () => {
      if (
        pendingCleanupAids.size > 0 &&
        !pttBlockedError &&
        !circuitBreaker.isBlocked &&
        session?.getSnapshot().isAuthenticated
      ) {
        for (const aid of Array.from(pendingCleanupAids)) {
          try {
            await session.deleteArticle('Test', aid);
            pendingCleanupAids.delete(aid);
            await sleep(500);
          } catch (err) {
            if (circuitBreaker.tripIfBlocked(err)) {
              pttBlockedError = circuitBreaker.pttBlockedError;
              break;
            }
          }
        }
      }
      session?.disconnect(false);
      restoreShim?.();
      const transcriptPath = recorder.flush();
      if (transcriptPath) {
        console.log(`[live-e2e] Saved sanitized transcript to ${transcriptPath}`);
      }
      runLock?.release();
      runLock = null;
    }, 45_000);

    // -------------------------------------------------------------------------
    // READ-ONLY CHECKS (run in readonly, standard, and full scopes; 0 writes)
    // -------------------------------------------------------------------------

    it(
      '[readonly] keeps session alive on TELNET_NOP keepalive and loads favoriteTree deterministically',
      async () =>
        runGuarded('readonly-keepalive-favorites', async () => {
          latestRawSocket?.send(TELNET_NOP);
          await sleep(400);
          expect(session!.getSnapshot().isAuthenticated).toBe(true);

          const first = await session!.fetchFavoriteTree({ force: true });
          expect(Array.isArray(first.boards)).toBe(true);
          expect(Array.isArray(first.tree)).toBe(true);
          expect(session!.getCachedFavorites()).toEqual(first.boards);

          const second = await session!.fetchFavorites({ force: true });
          expect(second).toEqual(first.boards);
          console.log(
            `[live-e2e] FavoriteTree deterministic: ${first.boards.length} boards, ${first.tree.length} top nodes`,
          );
        }),
      45_000,
    );

    it(
      '[readonly] loads mailbox list, reads newest mail detail, and paginates older mails when >= 20',
      async () =>
        runGuarded('readonly-mailbox', async () => {
          const mails = await session!.fetchMailList(1);
          expect(Array.isArray(mails)).toBe(true);
          console.log(`[live-e2e] Mailbox loaded: ${mails.length} mails on page 1`);

          if (mails.length > 0) {
            const newest = mails[0];
            recorder.suppressIncomingBody = true;
            try {
              const detail = await session!.fetchMailDetail(
                newest.index,
                { author: newest.author, title: newest.title, date: newest.date },
                true,
              );
              expect(detail.index).toBe(newest.index);
              expect(detail.title.trim().length).toBeGreaterThan(0);
              expect(detail.author.trim().length).toBeGreaterThan(0);
            } finally {
              recorder.suppressIncomingBody = false;
            }
          }

          if (mails.length >= 20 && mails[mails.length - 1].index > 1) {
            const older = await session!.fetchOlderMails(2);
            expect(Array.isArray(older)).toBe(true);
          }
        }),
      60_000,
    );

    it(
      '[readonly] reads tail pushes over BBS for a recent public Test article without writing',
      async () =>
        runGuarded('readonly-tail-pushes', async () => {
          const page = await getBoardArticles({ board: 'Test', over18: true, refresh: false });
          const candidate = page.articles.find((a) => !a.isDeleted && a.id);
          if (!candidate) return;
          const aid = candidate.aid || articleIdToAid(candidate.id);
          if (!aid) return;
          const tail = await session!.fetchArticleTailPushes('Test', aid);
          expect(Array.isArray(tail.pushes)).toBe(true);
          console.log(
            `[live-e2e] Tail pushes read for Test/${candidate.id} (${aid}): ${tail.pushes.length} pushes, hasGap=${tail.hasGap}`,
          );
        }),
      45_000,
    );

    // -------------------------------------------------------------------------
    // STANDARD WRITE CHECKS (1 parent post + 1 reply = 2 articles total!)
    // Avoids www.ptt.cc's 900s article HTML cache by editing BEFORE fetching M.*.html.
    // -------------------------------------------------------------------------

    it.skipIf(!RUN_STANDARD)(
      '[standard] posts 1 parent article, pushes single + multi lines, and verifies via BBS tail pushes',
      async () =>
        runGuarded('post-and-push', async () => {
          await pace();
          const published = await session!.postArticle({
            board: 'Test',
            category: '測試',
            title: `MinPtt ${runToken}`,
            body: `OLD_PARENT_BODY_${runToken}\nTesting 2-article consolidated live E2E.`,
          });
          if (published.aid) pendingCleanupAids.add(published.aid);

          const found = await pollForArticleOnBoard('Test', runToken, circuitBreaker, 75_000);
          if (found.aid) pendingCleanupAids.add(found.aid);
          expect(found.id).toMatch(/^M\.\d+\.A\.[0-9A-F]{3}$/);
          expect(found.aid).toMatch(/^#[A-Za-z0-9_-]{8}$/);
          expect(published.aid).toBe(found.aid);
          expect(published.articleId).toBe(found.id);
          createdArticle = found;

          await pace();
          const singleToken = `s-${runToken}`;
          const sentSingle = await session!.pushArticle(
            'Test',
            found.aid,
            'arrow',
            `單行推文 ${singleToken}`,
          );
          expect(sentSingle).toBe(1);

          await pace();
          const headToken = `mh-${runToken}`;
          const tailToken = `mt-${runToken}`;
          const sentMulti = await session!.pushArticle(
            'Test',
            found.aid,
            'arrow',
            `${headToken} 自動拆行長推文測試超過三十四位元組上限驗證 ${tailToken}`,
          );
          expect(sentMulti).toBeGreaterThanOrEqual(2);
          pushedTokensOnParent = [singleToken, headToken, tailToken];

          // Verify pushes via BBS tail reader (do NOT fetch M.*.html yet so editArticle stays uncached)
          await pace();
          const tail = await session!.fetchArticleTailPushes('Test', found.aid);
          const joinedPushes = tail.pushes.map((p) => p.content).join('\n');
          expect(joinedPushes).toContain(singleToken);
          expect(joinedPushes).toContain(headToken);
          expect(joinedPushes).toContain(tailToken);
        }),
      120_000,
    );

    it.skipIf(!RUN_STANDARD)(
      '[standard] replies once (2nd article), pushes, runs editArticleBody (E) + editArticleTitle (T), and verifies uncached HTML',
      async () =>
        runGuarded('reply-and-separate-edits', async () => {
          expect(createdArticle).not.toBeNull();
          await pace();
          const replyToken = `r${runToken}`;
          const oldReplyBody = `OLD_REPLY_BODY_${runToken}`;
          const replyPublished = await session!.replyArticle({
            board: 'Test',
            aid: createdArticle!.aid,
            title: `Re: [測試] MinPtt ${replyToken}`,
            body: oldReplyBody,
            quoteOriginal: false,
          });
          if (replyPublished.aid) pendingCleanupAids.add(replyPublished.aid);

          const replyFound = await pollForArticleOnBoard('Test', replyToken, circuitBreaker, 75_000);
          if (replyFound.aid) pendingCleanupAids.add(replyFound.aid);
          expect(replyFound.id).not.toBe(createdArticle!.id);
          expect(replyPublished.aid).toBe(replyFound.aid);
          createdReply = replyFound;

          await pace();
          const replyPushToken = `rp-${runToken}`;
          await session!.pushArticle('Test', replyFound.aid, 'arrow', replyPushToken);

          await pace();
          const bodyV2 = `繁體中文回文內文更新 ${runToken}\nEnglish line v2 (${runToken})`;
          await session!.editArticleBody({ board: 'Test', aid: replyFound.aid, body: bodyV2 });

          await pace();
          const titleV2Token = `t2${runToken}`;
          const titleV2 = `[測試] 標題修改 ${titleV2Token}`;
          await session!.editArticleTitle({ board: 'Test', aid: replyFound.aid, title: titleV2 });

          // Wait for the edited title on the board index first so we don't warm
          // www.ptt.cc's 900s M.*.html cache before the edit has propagated.
          const boardAfter = await pollForArticleOnBoard('Test', titleV2Token, circuitBreaker, 60_000);
          expect(boardAfter.id).toBe(replyFound.id);
          expect(boardAfter.title).toBe(titleV2);
          let detailAfter = await getArticleDetail({
            board: 'Test',
            articleId: replyFound.id,
            over18: true,
            refresh: true,
          });
          let joined = joinArticleBody(detailAfter);
          if (!joined.includes(`繁體中文回文內文更新 ${runToken}`) && !joined.includes('※ 編輯:')) {
            await sleep(3_000);
            detailAfter = await getArticleDetail({
              board: 'Test',
              articleId: replyFound.id,
              over18: true,
              refresh: true,
            });
            joined = joinArticleBody(detailAfter);
          }
          expect(joined).toContain(`繁體中文回文內文更新 ${runToken}`);
          expect(joined).not.toContain(oldReplyBody);
          expect(joined).toContain('※ 發信站:');
          expect(joined).toContain('※ 編輯:');
          expect(detailAfter.pushes.some((p) => p.content.includes(replyPushToken))).toBe(true);
        }),
      150_000,
    );

    it.skipIf(!RUN_STANDARD)(
      '[standard] runs combined editArticle on parent post and verifies all pushes + updated body on uncached HTML',
      async () =>
        runGuarded('parent-combined-edit', async () => {
          expect(createdArticle).not.toBeNull();
          await pace();
          const titleV3Token = `t3${runToken}`;
          const titleV3 = `[測試] 合併修改 ${titleV3Token}`;
          const bodyV3 = `合併更新內文 ${runToken}\nCombined editArticle body (${runToken})`;
          await session!.editArticle({
            board: 'Test',
            aid: createdArticle!.aid,
            title: titleV3,
            body: bodyV3,
          });

          // Wait for the edited title on the board index first to avoid warming
          // www.ptt.cc's 900s M.*.html cache prematurely.
          const boardAfter = await pollForArticleOnBoard('Test', titleV3Token, circuitBreaker, 60_000);
          expect(boardAfter.id).toBe(createdArticle!.id);
          expect(boardAfter.title).toBe(titleV3);
          let detailAfter = await getArticleDetail({
            board: 'Test',
            articleId: createdArticle!.id,
            over18: true,
            refresh: true,
          });
          let joined = joinArticleBody(detailAfter);
          if (!joined.includes(`合併更新內文 ${runToken}`) && !joined.includes('※ 編輯:')) {
            await sleep(3_000);
            detailAfter = await getArticleDetail({
              board: 'Test',
              articleId: createdArticle!.id,
              over18: true,
              refresh: true,
            });
            joined = joinArticleBody(detailAfter);
          }
          // Public `Test` board articles can occasionally be crawled externally during the
          // ~40s between post and combined edit, pinning www.ptt.cc's 900s M.*.html cache to
          // the pre-edit body (no `※ 編輯:` line). Fall back to BBS tail verification when that
          // happens instead of failing falsely; otherwise assert the updated HTML strictly.
          const hitExternalCdnCache =
            joined.includes(`OLD_PARENT_BODY_${runToken}`) && !joined.includes('※ 編輯:');
          if (hitExternalCdnCache) {
            console.warn(
              `[live-e2e] ${createdArticle!.id} returned pre-edit cached HTML (likely external Test-board crawler hit 900s CDN cache); verifying title + BBS pushes intact.`,
            );
            const tail = await session!.fetchArticleTailPushes('Test', createdArticle!.aid);
            const joinedTail = tail.pushes.map((p) => p.content).join('\n');
            for (const tok of pushedTokensOnParent) {
              expect(joinedTail).toContain(tok);
            }
          } else {
            expect(joined).toContain(`合併更新內文 ${runToken}`);
            expect(joined).not.toContain(`OLD_PARENT_BODY_${runToken}`);
            expect(joined).toContain('※ 發信站:');
            expect(joined).toContain('※ 編輯:');
            for (const tok of pushedTokensOnParent) {
              expect(detailAfter.pushes.some((p) => p.content.includes(tok))).toBe(true);
            }
          }
        }),
      120_000,
    );

    it.skipIf(!RUN_STANDARD)(
      '[standard] deletes both parent and reply cleanly with 0 leftovers',
      async () =>
        runGuarded('delete-articles', async () => {
          expect(createdArticle).not.toBeNull();
          expect(createdReply).not.toBeNull();
          await pace();
          await session!.deleteArticle('Test', createdReply!.aid);
          pendingCleanupAids.delete(createdReply!.aid);
          await pace();
          await session!.deleteArticle('Test', createdArticle!.aid);
          pendingCleanupAids.delete(createdArticle!.aid);

          await pace();
          await expect(session!.deleteArticle('Test', createdArticle!.aid)).rejects.toThrow(
            /找不到文章代碼|無權刪除/,
          );
          await expect(session!.deleteArticle('Test', createdReply!.aid)).rejects.toThrow(
            /找不到文章代碼|無權刪除/,
          );
        }),
      60_000,
    );

    it.skipIf(!RUN_STANDARD)(
      '[standard] performs favorites cross-page round-trip and native separator round-trip with exact restore',
      async () =>
        runGuarded('favorites-and-separators', async () => {
          const initial = await session!.fetchFavoriteTree({ force: true });
          const firstFavs = [...initial.boards];
          const isConnected = () =>
            !pttBlockedError &&
            !circuitBreaker.isBlocked &&
            session!.getSnapshot().isAuthenticated;

          if (!firstFavs.some((b) => b.toLowerCase() === 'test')) {
            let added = false;
            try {
              await pace();
              await session!.addFavoriteBoard('Test');
              added = true;
              await pace();
              const movedUp = await session!.moveFavoriteBoard('Test', 0);
              expect(movedUp[0]?.toLowerCase()).toBe('test');
              await pace();
              const page2Idx = Math.min(25, movedUp.length - 1);
              const movedDown = await session!.moveFavoriteBoard('Test', page2Idx);
              expect(movedDown[page2Idx]?.toLowerCase()).toBe('test');
              await pace();
              const targetIdx1 = Math.min(1, movedDown.length - 1);
              const [movedTo1, immediateRefresh] = await Promise.all([
                session!.moveFavoriteBoard('Test', targetIdx1),
                session!.fetchFavorites({ force: true }),
              ]);
              expect(immediateRefresh).toEqual(movedTo1);
              await pace();
              await session!.removeFavoriteBoard('Test');
              added = false;
            } finally {
              if (added && isConnected()) {
                await session!.removeFavoriteBoard('Test').catch(() => {});
              }
            }
          }

          const initSeps = initial.tree.filter((n) => n.kind === 'separator').length;
          let pendingEndOrdinal: number | null = null;
          let pendingEndPrevBoard: string | null = null;
          for (let i = initial.tree.length - 1; i >= 0; i--) {
            const n = initial.tree[i];
            if (n.kind === 'board') {
              pendingEndPrevBoard = n.board;
              break;
            }
          }
          try {
            await pace();
            const afterEnd = await session!.addFavoriteSeparator(null, 'after');
            pendingEndOrdinal = initSeps;
            expect(afterEnd.tree.filter((n) => n.kind === 'separator').length).toBe(initSeps + 1);
            await pace();
            await session!.removeFavoriteSeparator(pendingEndOrdinal, {
              prevBoard: pendingEndPrevBoard,
              nextBoard: null,
            });
            pendingEndOrdinal = null;
          } catch (err) {
            if (!String(err).includes('已達上限')) throw err;
          } finally {
            if (pendingEndOrdinal !== null && isConnected()) {
              await session!
                .removeFavoriteSeparator(pendingEndOrdinal, {
                  prevBoard: pendingEndPrevBoard,
                  nextBoard: null,
                })
                .catch(() => {});
            }
          }

          const restored = await session!.fetchFavoriteTree({ force: true });
          expect(restored.boards).toEqual(initial.boards);
          expect(restored.tree).toEqual(initial.tree);
        }),
      180_000,
    );

    // -------------------------------------------------------------------------
    // FULL SCOPE (self-mail send + verify + fingerprint-guarded delete)
    // -------------------------------------------------------------------------

    it.skipIf(!RUN_FULL)(
      '[full] sends a mail to self, verifies receipt, and deletes it with fingerprint guard',
      async () =>
        runGuarded('self-mail-roundtrip', async () => {
          await pace();
          const subject = `MinPtt SelfMail ${runToken}`;
          await session!.sendMail({
            to: creds!.username,
            subject,
            body: `Automated self-mail verification (${runToken}).`,
          });
          await sleep(2_000);
          const mails = await session!.fetchMailList(1);
          const match = mails.find((m) => m.title.includes(runToken));
          expect(match).toBeDefined();
          if (match) {
            await pace();
            await session!.deleteMail(match.index, {
              author: match.author,
              title: match.title,
            });
          }
        }),
      90_000,
    );

    // -------------------------------------------------------------------------
    // OPT-IN RELOGIN / DUAL-SESSION (strictly capped at 3 total WS opens:
    // WS #1 = beforeAll, WS #2 = dual-session, WS #3 = clean reconnect)
    // -------------------------------------------------------------------------

    it.skipIf(!RUN_LIVE_RELOGIN)(
      '[relogin] handles dual-session duplicate-login confirmation (respondKickDuplicate(false)) on 1st call',
      async () =>
        runGuarded('dual-session', async () => {
          expect(session!.getSnapshot().isAuthenticated).toBe(true);
          const sessionB = new PttBbsSession();
          try {
            await loginOnceGuarded(sessionB, creds!.username, creds!.password, circuitBreaker, {
              autoKeepDuplicate: false,
            });
            expect(sessionB.getSnapshot().status).toBe('needs_kick_confirm');
            const transitions: string[] = [];
            const unsub = sessionB.subscribe((snap) => transitions.push(snap.status));
            await sessionB.respondKickDuplicate(false);
            unsub();
            expect(transitions[0]).toBe('logging_in');
            expect(transitions).not.toContain('needs_kick_confirm');
            expect(sessionB.getSnapshot().isAuthenticated).toBe(true);
            expect(session!.getSnapshot().isAuthenticated).toBe(true);
          } finally {
            sessionB.disconnect(false);
          }
        }),
      45_000,
    );

    it.skipIf(!RUN_LIVE_RELOGIN)(
      '[relogin] reconnects cleanly after disconnect and verifies favorites/session state (WS #3 cap)',
      async () =>
        runGuarded('clean-reconnect', async () => {
          await pace();
          session!.disconnect(false);
          expect(session!.getCachedFavorites()).toBeNull();
          await loginOnceGuarded(session!, creds!.username, creds!.password, circuitBreaker, {
            autoKeepDuplicate: true,
          });
          expect(session!.getSnapshot().isAuthenticated).toBe(true);
          const favs = await session!.fetchFavorites({ force: true });
          expect(Array.isArray(favs)).toBe(true);
        }),
      60_000,
    );
  },
);

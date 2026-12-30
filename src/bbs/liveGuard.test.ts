import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACCOUNT_WARNING_COOLDOWN_MS,
  acquireLiveRunLock,
  checkLiveCooldown,
  classifyPreAuthRawFrame,
  classifyPttLiveBlockError,
  DDOS_LIVE_COOLDOWN_MS,
  DEFAULT_LIVE_COOLDOWN_MS,
  formatRemainingDuration,
  isPttBlockError,
  LIVE_COOLDOWN_FILENAME,
  LIVE_LOCK_FILENAME,
  LIVE_LOCKOUT_OVERRIDE_TOKEN,
  LiveCircuitBreaker,
  MAX_RELOGIN_WS_CONNECTIONS,
  OVERLOAD_LIVE_COOLDOWN_MS,
  parsePttRecoveryMs,
  readLiveCooldownState,
  recordLiveRunBlocked,
  recordLiveRunStart,
} from './liveGuard';

describe('liveGuard — PTT anti-DDoS cooldown, budget, lockfile & circuit-breaker guardrails', () => {
  let tempDir: string;
  let cooldownFile: string;
  let lockFile: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'minptt-live-guard-test-'));
    cooldownFile = join(tempDir, LIVE_COOLDOWN_FILENAME);
    lockFile = join(tempDir, LIVE_LOCK_FILENAME);
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('classifies DDoS/BOT, rate-limit, account warnings, auth failures, HTTP blocks, overload & maintenance', () => {
    expect(
      classifyPttLiveBlockError(
        new Error('[PTT DDoS/BOT 偵測系統] 疑似不當連續登入，暫停連線約 3 小時後恢復'),
      ),
    ).toMatchObject({
      isBlock: true,
      kind: 'ddos_bot',
      recommendedBlockMs: Math.ceil(3 * 60 * 60_000 * 1.25),
    });

    expect(parsePttRecoveryMs('約 15 分鐘後恢復')).toBe(15 * 60_000);
    expect(parsePttRecoveryMs('約 2 天後恢復')).toBe(2 * 24 * 60 * 60_000);

    expect(classifyPttLiveBlockError(new Error('登入太頻繁，請稍候再試'))).toMatchObject({
      isBlock: true,
      kind: 'rate_limit',
      recommendedBlockMs: DDOS_LIVE_COOLDOWN_MS,
    });

    expect(classifyPttLiveBlockError(new Error('此帳號已被停權，禁止登入'))).toMatchObject({
      isBlock: true,
      kind: 'account_warning',
      recommendedBlockMs: ACCOUNT_WARNING_COOLDOWN_MS,
    });

    expect(classifyPttLiveBlockError(new Error('密碼不對或無此帳號'))).toMatchObject({
      isBlock: true,
      kind: 'auth_failure',
      recommendedBlockMs: ACCOUNT_WARNING_COOLDOWN_MS,
    });

    expect(classifyPttLiveBlockError(new Error('Unexpected server response: 429'))).toMatchObject({
      isBlock: true,
      kind: 'http_block',
      recommendedBlockMs: DDOS_LIVE_COOLDOWN_MS,
    });

    expect(classifyPttLiveBlockError(new Error('PTT 目前系統過載'))).toMatchObject({
      isBlock: true,
      kind: 'overload',
      recommendedBlockMs: OVERLOAD_LIVE_COOLDOWN_MS,
    });

    expect(classifyPttLiveBlockError(new Error('系統正在維護中'))).toMatchObject({
      isBlock: true,
      kind: 'maintenance',
      recommendedBlockMs: OVERLOAD_LIVE_COOLDOWN_MS,
    });

    expect(isPttBlockError(new Error('請勿頻繁登入'))).toBe(true);
    expect(isPttBlockError(new Error('找不到文章代碼 #1a2b3c4d'))).toBe(false);
    expect(isPttBlockError(new Error('網路逾時'))).toBe(false);
  });

  it('scans raw frames broadly before auth, without false-tripping on board titles after auth', () => {
    expect(classifyPreAuthRawFrame('密碼不對，請重新輸入', false)).toMatchObject({
      isBlock: true,
      kind: 'auth_failure',
    });
    expect(classifyPreAuthRawFrame('此帳號已被停權', false)).toMatchObject({
      isBlock: true,
      kind: 'account_warning',
    });
    // Interactive MOTD mentioning upcoming maintenance must NOT abort login
    expect(classifyPreAuthRawFrame('明日 05:00 系統維護\n請輸入代號，或以 guest 參觀：', false).isBlock).toBe(
      false,
    );
    // After login, random Test board article titles must NOT false-trip 24h lock
    expect(classifyPreAuthRawFrame('[閒聊] 昨天密碼不對差點被停權', true).isBlock).toBe(false);
    // Unambiguous DDoS/BOT banner still trips even after auth
    expect(classifyPreAuthRawFrame('[PTT DDoS/BOT 偵測系統] 暫停連線', true)).toMatchObject({
      isBlock: true,
      kind: 'ddos_bot',
    });
  });

  it('enforces 15-minute default cooldown (overridable via force) and blocks force on lockouts', () => {
    const t0 = 1_700_000_000_000;
    expect(DEFAULT_LIVE_COOLDOWN_MS).toBe(15 * 60_000);

    expect(checkLiveCooldown({ now: t0, filePath: cooldownFile })).toMatchObject({
      allowed: true,
      forced: false,
      runsLastHour: 0,
      runsLastDay: 0,
    });

    const started = recordLiveRunStart({ now: t0, filePath: cooldownFile });
    expect(started.blockedUntil).toBe(t0 + DEFAULT_LIVE_COOLDOWN_MS);
    expect(started.kind).toBe('normal');

    const check5m = checkLiveCooldown({ now: t0 + 5 * 60_000, filePath: cooldownFile });
    expect(check5m.allowed).toBe(false);
    expect(check5m.remainingMs).toBe(10 * 60_000);
    expect(check5m.reason).toContain('PTT_LIVE_FORCE=1');

    expect(
      checkLiveCooldown({ now: t0 + 5 * 60_000, force: true, filePath: cooldownFile }),
    ).toMatchObject({ allowed: true, forced: true });

    // Lockout (ddos_bot) CANNOT be bypassed with PTT_LIVE_FORCE=1
    recordLiveRunBlocked('[PTT DDoS/BOT 偵測系統] 暫停連線', {
      now: t0,
      filePath: cooldownFile,
      kind: 'ddos_bot',
    });
    expect(
      checkLiveCooldown({ now: t0 + 20 * 60_000, force: true, filePath: cooldownFile }),
    ).toMatchObject({ allowed: false, kind: 'ddos_bot' });

    // Explicit override token unlocks lockout
    expect(
      checkLiveCooldown({
        now: t0 + 20 * 60_000,
        overrideLockout: LIVE_LOCKOUT_OVERRIDE_TOKEN,
        filePath: cooldownFile,
      }),
    ).toMatchObject({ allowed: true, forced: true });

    // After full 60m lockout expires -> allowed automatically
    expect(
      checkLiveCooldown({ now: t0 + DDOS_LIVE_COOLDOWN_MS, filePath: cooldownFile }).allowed,
    ).toBe(true);
  });

  it('enforces rolling 1h (max 2) and 24h (max 5) login budgets', () => {
    const t0 = 1_700_000_000_000;
    recordLiveRunStart({ now: t0, filePath: cooldownFile });
    recordLiveRunStart({ now: t0 + 20 * 60_000, filePath: cooldownFile });

    // 40m later: past 15m normal cooldown, but 2/2 runs used in last 60m
    const blocked1h = checkLiveCooldown({
      now: t0 + 40 * 60_000,
      force: true,
      filePath: cooldownFile,
    });
    expect(blocked1h.allowed).toBe(false);
    expect(blocked1h.budgetExceeded).toBe(true);
    expect(blocked1h.runsLastHour).toBe(2);

    // 61m later: oldest drops out of 1h window -> allowed
    expect(checkLiveCooldown({ now: t0 + 61 * 60_000, filePath: cooldownFile }).allowed).toBe(true);

    // Add 3 more runs spaced 2h apart -> 5 runs in 24h
    recordLiveRunStart({ now: t0 + 2 * 60 * 60_000, filePath: cooldownFile });
    recordLiveRunStart({ now: t0 + 4 * 60 * 60_000, filePath: cooldownFile });
    recordLiveRunStart({ now: t0 + 6 * 60 * 60_000, filePath: cooldownFile });
    const blocked24h = checkLiveCooldown({
      now: t0 + 10 * 60 * 60_000,
      force: true,
      filePath: cooldownFile,
    });
    expect(blocked24h.allowed).toBe(false);
    expect(blocked24h.budgetExceeded).toBe(true);
    expect(blocked24h.runsLastDay).toBe(5);
  });

  it('prevents concurrent runs via atomic lockfile and recovers stale dead-PID locks', () => {
    const t0 = 1_700_000_000_000;
    const handle = acquireLiveRunLock({ lockPath: lockFile, now: t0 });
    expect(() => acquireLiveRunLock({ lockPath: lockFile, now: t0 + 1_000 })).toThrow(
      /already running/,
    );
    handle.release();

    // Dead PID lock is treated as stale and reclaimed
    writeFileSync(lockFile, JSON.stringify({ pid: 999_999_999, startedAt: t0 }), 'utf8');
    const reclaimed = acquireLiveRunLock({ lockPath: lockFile, now: t0 + 1_000 });
    reclaimed.release();

    // Expired lock (even with live PID) is reclaimed after staleMs
    writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: t0 }), 'utf8');
    const expired = acquireLiveRunLock({ lockPath: lockFile, now: t0 + 20 * 60_000 });
    expired.release();
  });

  it('ignores malformed cooldown files gracefully instead of crashing', () => {
    writeFileSync(cooldownFile, '{not valid json', 'utf8');
    expect(readLiveCooldownState(cooldownFile)).toBeNull();
    expect(checkLiveCooldown({ now: 1_700_000_000_000, filePath: cooldownFile }).allowed).toBe(
      true,
    );
  });

  it('enforces single-login cap, hard relogin cap (3), and terminates registered sockets on trip', () => {
    const t0 = 1_700_000_000_000;
    const single = new LiveCircuitBreaker({ allowRelogin: false, filePath: cooldownFile, now: () => t0 });
    single.assertCanOpenWebSocket();
    expect(() => single.assertCanOpenWebSocket()).toThrow(/Single-Login Guard/);

    const relogin = new LiveCircuitBreaker({
      allowRelogin: true,
      filePath: cooldownFile,
      now: () => t0,
    });
    const terminate = vi.fn();
    relogin.registerSocket({ close: vi.fn(), terminate });
    for (let i = 0; i < MAX_RELOGIN_WS_CONNECTIONS; i++) {
      relogin.assertCanOpenWebSocket();
    }
    expect(() => relogin.assertCanOpenWebSocket()).toThrow(/Single-Login Guard/);

    expect(relogin.tripIfHttpStatus(429)).toBe(true);
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(relogin.isBlocked).toBe(true);
    expect(relogin.blockedKind).toBe('http_block');
  });

  it('formats remaining durations cleanly', () => {
    expect(formatRemainingDuration(45_000)).toBe('45s');
    expect(formatRemainingDuration(15 * 60_000)).toBe('15m');
    expect(formatRemainingDuration(59 * 60_000 + 12_300)).toBe('59m 13s');
    expect(formatRemainingDuration(3 * 60 * 60_000 + 15 * 60_000)).toBe('3h 15m');
  });
});

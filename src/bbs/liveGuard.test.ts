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
    expect(parsePttRecoveryMs('約 335 小時後恢復')).toBe(335 * 60 * 60_000);
    expect(parsePttRecoveryMs('約 14 天後恢復')).toBe(14 * 24 * 60 * 60_000);
    expect(parsePttRecoveryMs('約 90 天後恢復')).toBe(30 * 24 * 60 * 60_000);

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

  it('enforces 24-hour default cooldown (ignores force) and allows explicit lockout override token', () => {
    const t0 = 1_700_000_000_000;
    const hourMs = 60 * 60_000;
    expect(DEFAULT_LIVE_COOLDOWN_MS).toBe(24 * hourMs);

    expect(checkLiveCooldown({ now: t0, filePath: cooldownFile })).toMatchObject({
      allowed: true,
      forced: false,
      runsLastHour: 0,
      runsLastDay: 0,
    });

    const started = recordLiveRunStart({ now: t0, filePath: cooldownFile });
    expect(started.blockedUntil).toBe(t0 + DEFAULT_LIVE_COOLDOWN_MS);
    expect(started.kind).toBe('normal');

    // Even when testing the normal cooldown branch with a relaxed budget, force: true is ignored
    const check5m = checkLiveCooldown({
      now: t0 + 5 * 60_000,
      filePath: cooldownFile,
      maxRunsPerHour: 10,
      maxRunsPerDay: 10,
    });
    expect(check5m.allowed).toBe(false);
    expect(check5m.remainingMs).toBe(DEFAULT_LIVE_COOLDOWN_MS - 5 * 60_000);
    expect(check5m.reason).toContain('permanently removed');

    expect(
      checkLiveCooldown({
        now: t0 + 5 * 60_000,
        force: true,
        filePath: cooldownFile,
        maxRunsPerHour: 10,
        maxRunsPerDay: 10,
      }),
    ).toMatchObject({ allowed: false, forced: false, kind: 'normal' });

    // Lockout (ddos_bot) CANNOT be bypassed with force: true
    recordLiveRunBlocked('[PTT DDoS/BOT 偵測系統] 暫停連線', {
      now: t0,
      filePath: cooldownFile,
      kind: 'ddos_bot',
    });
    // Shorter less-severe block must preserve longer ddos_bot kind/reason
    const afterShortOverload = recordLiveRunBlocked('系統過載', {
      now: t0 + 60_000,
      filePath: cooldownFile,
      kind: 'overload',
      blockMs: OVERLOAD_LIVE_COOLDOWN_MS,
    });
    expect(afterShortOverload.kind).toBe('ddos_bot');
    expect(afterShortOverload.reason).toContain('DDoS/BOT');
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

    // After full 24h cooldown & rolling window expire -> allowed automatically
    expect(
      checkLiveCooldown({ now: t0 + 24 * hourMs + 1_000, filePath: cooldownFile }).allowed,
    ).toBe(true);
  });

  it('enforces rolling 1h (max 1) and 24h (max 1) login budgets and ignores force', () => {
    const t0 = 1_700_000_000_000;
    const hourMs = 60 * 60_000;
    recordLiveRunStart({ now: t0, filePath: cooldownFile });

    // 2h later: 24h budget (1/1) blocks even with force: true
    const blocked24h = checkLiveCooldown({
      now: t0 + 2 * hourMs,
      force: true,
      filePath: cooldownFile,
    });
    expect(blocked24h.allowed).toBe(false);
    expect(blocked24h.budgetExceeded).toBe(true);
    expect(blocked24h.runsLastHour).toBe(0);
    expect(blocked24h.runsLastDay).toBe(1);

    // 20m later with relaxed 24h limit: 1h budget (1/1) blocks
    const blocked1h = checkLiveCooldown({
      now: t0 + 20 * 60_000,
      force: true,
      filePath: cooldownFile,
      maxRunsPerDay: 5,
    });
    expect(blocked1h.allowed).toBe(false);
    expect(blocked1h.budgetExceeded).toBe(true);
    expect(blocked1h.runsLastHour).toBe(1);

    // 24h + 1s later: old run drops out -> allowed
    expect(
      checkLiveCooldown({ now: t0 + 24 * hourMs + 1_000, filePath: cooldownFile }).allowed,
    ).toBe(true);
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

  it('enforces strictly 1 single WebSocket cap even when allowRelogin is true, and terminates sockets on trip', () => {
    const t0 = 1_700_000_000_000;
    expect(MAX_RELOGIN_WS_CONNECTIONS).toBe(1);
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
    relogin.assertCanOpenWebSocket();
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
    expect(formatRemainingDuration(335 * 60 * 60_000)).toBe('13d 23h');
    expect(formatRemainingDuration(48 * 60 * 60_000)).toBe('2d');
  });

  it('never shrinks a 24h normal cooldown when recording a shorter overload or ddos_bot block', () => {
    const t0 = 1_700_000_000_000;
    const started = recordLiveRunStart({ now: t0, filePath: cooldownFile });
    expect(started.blockedUntil).toBe(t0 + DEFAULT_LIVE_COOLDOWN_MS);

    const afterOverload = recordLiveRunBlocked('系統過載，請稍後再來', {
      now: t0 + 1_000,
      filePath: cooldownFile,
      kind: 'overload',
      blockMs: OVERLOAD_LIVE_COOLDOWN_MS,
    });
    expect(afterOverload.blockedUntil).toBe(t0 + DEFAULT_LIVE_COOLDOWN_MS);
    expect(afterOverload.kind).toBe('overload');
    expect(afterOverload.reason).toContain('系統過載');
    expect(
      checkLiveCooldown({
        now: t0 + 2 * 60 * 60_000,
        filePath: cooldownFile,
        maxRunsPerHour: 10,
        maxRunsPerDay: 10,
      }),
    ).toMatchObject({ allowed: false, kind: 'overload' });

    // A 14-day DDoS lockout supersedes both timestamp and metadata, and a later shorter block preserves it.
    const fourteenDays = 14 * 24 * 60 * 60_000;
    const ddos = recordLiveRunBlocked('[PTT DDoS/BOT 偵測系統] 約 335 小時後恢復', {
      now: t0 + 2_000,
      filePath: cooldownFile,
      kind: 'ddos_bot',
      blockMs: fourteenDays,
    });
    expect(ddos.blockedUntil).toBe(t0 + 2_000 + fourteenDays);
    expect(ddos.kind).toBe('ddos_bot');

    const afterShortDdos = recordLiveRunBlocked('系統過載', {
      now: t0 + 3_000,
      filePath: cooldownFile,
      kind: 'overload',
      blockMs: OVERLOAD_LIVE_COOLDOWN_MS,
    });
    expect(afterShortDdos.blockedUntil).toBe(ddos.blockedUntil);
    expect(afterShortDdos.kind).toBe('ddos_bot');
    expect(afterShortDdos.reason).toContain('335 小時');

    // Legacy state file without runTimestamps still preserves its lastRunAt when normal.
    writeFileSync(
      cooldownFile,
      JSON.stringify({
        lastRunAt: t0,
        blockedUntil: t0 + DEFAULT_LIVE_COOLDOWN_MS,
        kind: 'normal',
      }),
      'utf8',
    );
    const legacyBlocked = recordLiveRunBlocked('暫停連線', {
      now: t0 + 1_000,
      filePath: cooldownFile,
      kind: 'ddos_bot',
      blockMs: DDOS_LIVE_COOLDOWN_MS,
    });
    expect(legacyBlocked.blockedUntil).toBe(t0 + DEFAULT_LIVE_COOLDOWN_MS);
    expect(legacyBlocked.runTimestamps).toEqual([t0]);
  });
});

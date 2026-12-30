import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectPttLoginBlock } from './prompts';

export const LIVE_COOLDOWN_FILENAME = 'minptt-ptt-live-cooldown.json';
export const LIVE_LOCK_FILENAME = 'minptt-ptt-live.lock';
export const DEFAULT_LIVE_COOLDOWN_MS = 24 * 60 * 60_000;
export const OVERLOAD_LIVE_COOLDOWN_MS = 10 * 60_000;
export const DDOS_LIVE_COOLDOWN_MS = 60 * 60_000;
export const ACCOUNT_WARNING_COOLDOWN_MS = 24 * 60 * 60_000;
export const MAX_PARSED_RETRY_AFTER_MS = 30 * 24 * 60 * 60_000;
export const LIVE_MAX_RUNS_PER_HOUR = 1;
export const LIVE_MAX_RUNS_PER_DAY = 1;
export const MAX_RELOGIN_WS_CONNECTIONS = 1;
export const LIVE_LOCK_STALE_MS = 15 * 60_000;
export const LIVE_LOCKOUT_OVERRIDE_TOKEN = 'I_VERIFIED_UNLOCKED';

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

export type LiveCooldownKind =
  | 'normal'
  | 'ddos_bot'
  | 'rate_limit'
  | 'account_warning'
  | 'auth_failure'
  | 'overload'
  | 'maintenance'
  | 'http_block';

export type LiveBlockKind = Exclude<LiveCooldownKind, 'normal'>;

const VALID_KINDS = new Set<LiveCooldownKind>([
  'normal',
  'ddos_bot',
  'rate_limit',
  'account_warning',
  'auth_failure',
  'overload',
  'maintenance',
  'http_block',
]);

export interface LiveCooldownState {
  lastRunAt: number;
  blockedUntil: number;
  kind: LiveCooldownKind;
  reason?: string;
  runTimestamps?: number[];
}

export interface LiveCooldownCheckResult {
  allowed: boolean;
  forced: boolean;
  remainingMs: number;
  kind: LiveCooldownKind | null;
  budgetExceeded: boolean;
  runsLastHour: number;
  runsLastDay: number;
  reason: string | null;
  state: LiveCooldownState | null;
}

export interface PttBlockClassification {
  isBlock: boolean;
  kind: LiveBlockKind | null;
  message: string;
  recommendedBlockMs: number;
}

export interface LiveRunLockHandle {
  lockPath: string;
  release: () => void;
}

export interface AbortableLiveSocket {
  close: () => void;
  terminate?: () => void;
}

const DDOS_BLOCK_MARKERS = [
  'DDoS/BOT',
  '暫停連線',
  'PTT 防護系統',
  '暫時限制連線',
  '暫停登入',
  '疑似不當連續登入',
  '偵測到頻繁連線',
];

const RATE_LIMIT_MARKERS = ['登入太頻繁', '請勿頻繁登入'];

const ACCOUNT_WARNING_MARKERS = [
  '帳號已被砍除',
  '帳號已停權',
  '已被停權',
  '停權中',
  '退註',
  '禁止登入',
  '拒絕連線',
  '違規停權',
  '帳號鎖定',
  '異常登入',
  '請重新認證',
  '錯誤次數過多',
  '黑名單',
  '驗證碼',
  'IP 已被封鎖',
  '已被封鎖',
];

const AUTH_FAILURE_MARKERS = [
  '密碼不對',
  '密碼錯誤',
  '無此帳號',
  '代號錯誤',
  '請檢查帳號密碼',
  '密碼有誤',
];

const OVERLOAD_MARKERS = ['系統過載', '人數已達上限', '由於人數過多', '目前系統忙碌'];
const MAINTENANCE_MARKERS = ['系統維護', '系統正在維護', '系統目前維護中', '停機維護'];
const HTTP_BLOCK_RE =
  /(?:Unexpected server response|HTTP(?:\s+status)?|狀態碼)\s*:?\s*\(?\s*(403|429|503)\b/i;
const RECOVERY_DURATION_RE = /約\s*(\d+(?:\.\d+)?)\s*(秒鐘?|分鐘?|小時|天)\s*後恢復/;

export function getLiveCooldownFilePath(filePath?: string): string {
  return filePath ?? join(tmpdir(), LIVE_COOLDOWN_FILENAME);
}

export function getLiveLockFilePath(lockPath?: string): string {
  return lockPath ?? join(tmpdir(), LIVE_LOCK_FILENAME);
}

export function parsePttRecoveryMs(text: string): number | null {
  if (!text) return null;
  const unwrapped = text.replace(/\r?\n/g, '');
  const m = RECOVERY_DURATION_RE.exec(unwrapped);
  if (!m) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = m[2];
  let ms = 0;
  if (unit.startsWith('秒')) ms = value * 1_000;
  else if (unit.startsWith('分')) ms = value * 60_000;
  else if (unit === '小時') ms = value * HOUR_MS;
  else if (unit === '天') ms = value * DAY_MS;
  if (ms <= 0) return null;
  return Math.min(MAX_PARSED_RETRY_AFTER_MS, Math.ceil(ms));
}

function computeDdosBlockMs(message: string): number {
  const parsed = parsePttRecoveryMs(message);
  if (parsed === null) return DDOS_LIVE_COOLDOWN_MS;
  return Math.min(MAX_PARSED_RETRY_AFTER_MS, Math.max(DDOS_LIVE_COOLDOWN_MS, Math.ceil(parsed * 1.25)));
}

/**
 * Classifies an error (raw PTT BBS screen text, HTTP upgrade status, or formatted
 * PttBbsSession error message) as a PTT warning/lockout/block that MUST immediately
 * halt all remaining live tests without retrying or opening another WebSocket.
 */
export function classifyPttLiveBlockError(err: unknown): PttBlockClassification {
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (!message) {
    return { isBlock: false, kind: null, message: '', recommendedBlockMs: 0 };
  }

  const detected = detectPttLoginBlock(message);
  if (detected) {
    if (detected.kind === 'ddos_bot') {
      return {
        isBlock: true,
        kind: 'ddos_bot',
        message,
        recommendedBlockMs: computeDdosBlockMs(message),
      };
    }
    if (detected.kind === 'rate_limit') {
      return {
        isBlock: true,
        kind: 'rate_limit',
        message,
        recommendedBlockMs: DDOS_LIVE_COOLDOWN_MS,
      };
    }
    if (detected.kind === 'overload' || detected.kind === 'maintenance') {
      return {
        isBlock: true,
        kind: detected.kind,
        message,
        recommendedBlockMs: OVERLOAD_LIVE_COOLDOWN_MS,
      };
    }
  }

  if (DDOS_BLOCK_MARKERS.some((marker) => message.includes(marker))) {
    return {
      isBlock: true,
      kind: 'ddos_bot',
      message,
      recommendedBlockMs: computeDdosBlockMs(message),
    };
  }

  if (ACCOUNT_WARNING_MARKERS.some((marker) => message.includes(marker))) {
    return {
      isBlock: true,
      kind: 'account_warning',
      message,
      recommendedBlockMs: ACCOUNT_WARNING_COOLDOWN_MS,
    };
  }

  if (AUTH_FAILURE_MARKERS.some((marker) => message.includes(marker))) {
    return {
      isBlock: true,
      kind: 'auth_failure',
      message,
      recommendedBlockMs: ACCOUNT_WARNING_COOLDOWN_MS,
    };
  }

  if (RATE_LIMIT_MARKERS.some((marker) => message.includes(marker))) {
    return {
      isBlock: true,
      kind: 'rate_limit',
      message,
      recommendedBlockMs: DDOS_LIVE_COOLDOWN_MS,
    };
  }

  if (HTTP_BLOCK_RE.test(message)) {
    return {
      isBlock: true,
      kind: 'http_block',
      message,
      recommendedBlockMs: DDOS_LIVE_COOLDOWN_MS,
    };
  }

  if (OVERLOAD_MARKERS.some((marker) => message.includes(marker))) {
    return {
      isBlock: true,
      kind: 'overload',
      message,
      recommendedBlockMs: OVERLOAD_LIVE_COOLDOWN_MS,
    };
  }

  if (MAINTENANCE_MARKERS.some((marker) => message.includes(marker))) {
    return {
      isBlock: true,
      kind: 'maintenance',
      message,
      recommendedBlockMs: OVERLOAD_LIVE_COOLDOWN_MS,
    };
  }

  return { isBlock: false, kind: null, message, recommendedBlockMs: 0 };
}

/**
 * Scans decoded raw WebSocket bytes for PTT lockouts/warnings.
 * - Unambiguous system DDoS/rate-limit banners are ALWAYS checked.
 * - Broader account/auth/overload markers are checked ONLY while `!isAuthenticated`
 *   so random `Test` board article titles (e.g. "停權", "密碼錯誤") cannot trigger
 *   a false-positive 24h lock after login succeeds.
 */
export function classifyPreAuthRawFrame(
  text: string,
  isAuthenticated: boolean,
): PttBlockClassification {
  if (!text) {
    return { isBlock: false, kind: null, message: '', recommendedBlockMs: 0 };
  }
  if (DDOS_BLOCK_MARKERS.some((m) => text.includes(m))) {
    return {
      isBlock: true,
      kind: 'ddos_bot',
      message: text.slice(-240).trim(),
      recommendedBlockMs: computeDdosBlockMs(text),
    };
  }
  if (RATE_LIMIT_MARKERS.some((m) => text.includes(m))) {
    return {
      isBlock: true,
      kind: 'rate_limit',
      message: text.slice(-240).trim(),
      recommendedBlockMs: DDOS_LIVE_COOLDOWN_MS,
    };
  }
  if (isAuthenticated) {
    return { isBlock: false, kind: null, message: '', recommendedBlockMs: 0 };
  }
  // Ignore advance maintenance banners while PTT is actively offering an interactive prompt
  const unwrapped = text.replace(/\r?\n/g, '');
  const hasInteractivePrompt =
    unwrapped.includes('請輸入代號') ||
    unwrapped.includes('請輸入您的密碼') ||
    unwrapped.includes('請按任意鍵繼續');
  const classified = classifyPttLiveBlockError(text);
  if (
    hasInteractivePrompt &&
    (classified.kind === 'overload' || classified.kind === 'maintenance')
  ) {
    return { isBlock: false, kind: null, message: '', recommendedBlockMs: 0 };
  }
  return classified;
}

export function isPttBlockError(err: unknown): boolean {
  return classifyPttLiveBlockError(err).isBlock;
}

export function formatRemainingDuration(ms: number): string {
  const totalSec = Math.max(1, Math.ceil(ms / 1_000));
  const hours = Math.floor(totalSec / 3_600);
  const mins = Math.floor((totalSec % 3_600) / 60);
  const secs = totalSec % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
  }
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  if (mins === 0) return `${secs}s`;
  if (secs === 0) return `${mins}m`;
  return `${mins}m ${secs}s`;
}

function pruneRunTimestamps(timestamps: unknown, now: number): number[] {
  if (!Array.isArray(timestamps)) return [];
  return timestamps
    .filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && t > now - DAY_MS && t <= now + 60_000)
    .sort((a, b) => a - b);
}

export function readLiveCooldownState(filePath?: string): LiveCooldownState | null {
  const target = getLiveCooldownFilePath(filePath);
  if (!existsSync(target)) return null;
  try {
    const raw = readFileSync(target, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LiveCooldownState>;
    if (
      typeof parsed.lastRunAt === 'number' &&
      Number.isFinite(parsed.lastRunAt) &&
      typeof parsed.blockedUntil === 'number' &&
      Number.isFinite(parsed.blockedUntil) &&
      parsed.kind !== undefined &&
      VALID_KINDS.has(parsed.kind)
    ) {
      return {
        lastRunAt: parsed.lastRunAt,
        blockedUntil: parsed.blockedUntil,
        kind: parsed.kind,
        ...(typeof parsed.reason === 'string' && parsed.reason.trim()
          ? { reason: parsed.reason }
          : {}),
        ...(Array.isArray(parsed.runTimestamps)
          ? {
              runTimestamps: parsed.runTimestamps.filter(
                (t): t is number => typeof t === 'number' && Number.isFinite(t),
              ),
            }
          : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeLiveCooldownState(state: LiveCooldownState, filePath?: string): void {
  const target = getLiveCooldownFilePath(filePath);
  const tmpTarget = `${target}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmpTarget, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(tmpTarget, target);
}

export function isLockoutKind(kind: LiveCooldownKind | null): kind is LiveBlockKind {
  return kind !== null && kind !== 'normal';
}

export function checkLiveCooldown(opts?: {
  now?: number;
  /** @deprecated Ignored. PTT_LIVE_FORCE=1 cooldown bypass has been permanently removed. */
  force?: boolean;
  overrideLockout?: string | boolean;
  filePath?: string;
  maxRunsPerHour?: number;
  maxRunsPerDay?: number;
}): LiveCooldownCheckResult {
  const now = opts?.now ?? Date.now();
  const lockoutOverridden =
    opts?.overrideLockout === true || opts?.overrideLockout === LIVE_LOCKOUT_OVERRIDE_TOKEN;
  const maxRunsPerHour = opts?.maxRunsPerHour ?? LIVE_MAX_RUNS_PER_HOUR;
  const maxRunsPerDay = opts?.maxRunsPerDay ?? LIVE_MAX_RUNS_PER_DAY;
  const state = readLiveCooldownState(opts?.filePath);

  const recentRuns = pruneRunTimestamps(
    state?.runTimestamps ?? (state ? [state.lastRunAt] : []),
    now,
  );
  const runsLastHour = recentRuns.filter((t) => t > now - HOUR_MS).length;
  const runsLastDay = recentRuns.length;

  // 1. Active lockout/block (ddos_bot, rate_limit, account_warning, auth_failure, overload, maintenance, http_block)
  if (state && state.blockedUntil > now && isLockoutKind(state.kind)) {
    const remainingMs = state.blockedUntil - now;
    const remainingLabel = formatRemainingDuration(remainingMs);
    const reason =
      `[PTT Anti-DDoS Lockout] Previous live run hit PTT ${state.kind} (${state.reason ?? 'unknown'}). ` +
      `Locked for ${remainingLabel} more. Do NOT retry or probe PTT — retries extend lockout timers. ` +
      `PTT_LIVE_FORCE=1 cannot override lockouts; only pass PTT_LIVE_OVERRIDE_LOCKOUT=${LIVE_LOCKOUT_OVERRIDE_TOKEN} after manually confirming the account is unlocked.`;
    return {
      allowed: lockoutOverridden,
      forced: lockoutOverridden,
      remainingMs,
      kind: state.kind,
      budgetExceeded: false,
      runsLastHour,
      runsLastDay,
      reason,
      state,
    };
  }

  // 2. Rolling 24h / 1h login budget
  if (runsLastDay >= maxRunsPerDay) {
    const oldestInDay = recentRuns[0] ?? now;
    const remainingMs = Math.max(1_000, oldestInDay + DAY_MS - now);
    const reason =
      `[PTT Live Budget] Reached rolling 24h login limit (${runsLastDay}/${maxRunsPerDay}). ` +
      `Wait ${formatRemainingDuration(remainingMs)} or pass PTT_LIVE_OVERRIDE_LOCKOUT=${LIVE_LOCKOUT_OVERRIDE_TOKEN} explicitly.`;
    return {
      allowed: lockoutOverridden,
      forced: lockoutOverridden,
      remainingMs,
      kind: 'rate_limit',
      budgetExceeded: true,
      runsLastHour,
      runsLastDay,
      reason,
      state,
    };
  }

  if (runsLastHour >= maxRunsPerHour) {
    const hourRuns = recentRuns.filter((t) => t > now - HOUR_MS);
    const oldestInHour = hourRuns[0] ?? now;
    const remainingMs = Math.max(1_000, oldestInHour + HOUR_MS - now);
    const reason =
      `[PTT Live Budget] Reached rolling 1h login limit (${runsLastHour}/${maxRunsPerHour}). ` +
      `Wait ${formatRemainingDuration(remainingMs)} or pass PTT_LIVE_OVERRIDE_LOCKOUT=${LIVE_LOCKOUT_OVERRIDE_TOKEN} explicitly.`;
    return {
      allowed: lockoutOverridden,
      forced: lockoutOverridden,
      remainingMs,
      kind: 'rate_limit',
      budgetExceeded: true,
      runsLastHour,
      runsLastDay,
      reason,
      state,
    };
  }

  // 3. Normal inter-run cooldown (24h default; PTT_LIVE_FORCE=1 bypass is permanently removed)
  if (state && state.blockedUntil > now && state.kind === 'normal') {
    const remainingMs = state.blockedUntil - now;
    const remainingLabel = formatRemainingDuration(remainingMs);
    const reason =
      `[PTT Live Cooldown] Last live test ran too recently. Wait ${remainingLabel} before connecting to PTT again ` +
      `(24h minimum cooldown; 1h: ${runsLastHour}/${maxRunsPerHour}, 24h: ${runsLastDay}/${maxRunsPerDay}). ` +
      `PTT_LIVE_FORCE=1 bypass has been permanently removed; only pass PTT_LIVE_OVERRIDE_LOCKOUT=${LIVE_LOCKOUT_OVERRIDE_TOKEN} explicitly if truly necessary.`;
    return {
      allowed: lockoutOverridden,
      forced: lockoutOverridden,
      remainingMs,
      kind: 'normal',
      budgetExceeded: false,
      runsLastHour,
      runsLastDay,
      reason,
      state,
    };
  }

  return {
    allowed: true,
    forced: false,
    remainingMs: 0,
    kind: null,
    budgetExceeded: false,
    runsLastHour,
    runsLastDay,
    reason: null,
    state,
  };
}

export function recordLiveRunStart(opts?: {
  now?: number;
  filePath?: string;
  cooldownMs?: number;
  preserveLongerLockout?: boolean;
}): LiveCooldownState {
  const now = opts?.now ?? Date.now();
  const cooldownMs = opts?.cooldownMs ?? DEFAULT_LIVE_COOLDOWN_MS;
  const existing = readLiveCooldownState(opts?.filePath);
  const runTimestamps = [...pruneRunTimestamps(existing?.runTimestamps, now), now];
  const preserve =
    opts?.preserveLongerLockout !== false &&
    existing &&
    isLockoutKind(existing.kind) &&
    existing.blockedUntil > now + cooldownMs;
  const state: LiveCooldownState = preserve
    ? {
        ...existing,
        lastRunAt: now,
        runTimestamps,
      }
    : {
        lastRunAt: now,
        blockedUntil: now + cooldownMs,
        kind: 'normal',
        runTimestamps,
      };
  writeLiveCooldownState(state, opts?.filePath);
  return state;
}

export function recordLiveRunBlocked(
  reason: string,
  opts?: {
    now?: number;
    filePath?: string;
    blockMs?: number;
    kind?: LiveBlockKind;
  },
): LiveCooldownState {
  const now = opts?.now ?? Date.now();
  const kind = opts?.kind ?? 'ddos_bot';
  const defaultBlockMs =
    kind === 'account_warning' || kind === 'auth_failure'
      ? ACCOUNT_WARNING_COOLDOWN_MS
      : kind === 'overload' || kind === 'maintenance'
        ? OVERLOAD_LIVE_COOLDOWN_MS
        : DDOS_LIVE_COOLDOWN_MS;
  const blockMs = opts?.blockMs ?? defaultBlockMs;
  const existing = readLiveCooldownState(opts?.filePath);
  const rawTimestamps =
    existing?.runTimestamps !== undefined
      ? existing.runTimestamps
      : existing && Number.isFinite(existing.lastRunAt) && existing.lastRunAt > 0
        ? [existing.lastRunAt]
        : undefined;
  const runTimestamps = pruneRunTimestamps(rawTimestamps, now);
  const candidateUntil = now + blockMs;
  const keepExistingLockout =
    existing !== null && isLockoutKind(existing.kind) && existing.blockedUntil > candidateUntil;
  const state: LiveCooldownState = {
    lastRunAt: now,
    blockedUntil: Math.max(existing?.blockedUntil ?? 0, candidateUntil),
    kind: keepExistingLockout ? existing.kind : kind,
    reason: keepExistingLockout ? (existing.reason ?? reason) : reason,
    runTimestamps,
  };
  writeLiveCooldownState(state, opts?.filePath);
  return state;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    return code === 'EPERM';
  }
}

/**
 * Cross-process atomic lockfile (`O_CREAT | O_EXCL`) preventing two concurrent
 * `npm run test:live` terminals from racing past the cooldown check and opening
 * simultaneous PTT logins.
 */
export function acquireLiveRunLock(opts?: {
  lockPath?: string;
  now?: number;
  staleMs?: number;
}): LiveRunLockHandle {
  const target = getLiveLockFilePath(opts?.lockPath);
  const now = opts?.now ?? Date.now();
  const staleMs = opts?.staleMs ?? LIVE_LOCK_STALE_MS;

  const tryCreate = (): number => {
    const fd = openSync(target, 'wx');
    try {
      writeFileSync(fd, `${JSON.stringify({ pid: process.pid, startedAt: now })}\n`, 'utf8');
    } finally {
      closeSync(fd);
    }
    return fd;
  };

  try {
    tryCreate();
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code !== 'EEXIST') {
      throw err;
    }
    let existingPid = -1;
    let existingStartedAt = 0;
    try {
      const parsed = JSON.parse(readFileSync(target, 'utf8')) as {
        pid?: number;
        startedAt?: number;
      };
      if (typeof parsed.pid === 'number') existingPid = parsed.pid;
      if (typeof parsed.startedAt === 'number') existingStartedAt = parsed.startedAt;
    } catch {
      // Treat malformed lock as stale only after staleMs (startedAt=0)
    }
    const alive = existingPid > 0 && isPidAlive(existingPid);
    const fresh = existingStartedAt > 0 && now - existingStartedAt < staleMs;
    if (alive && fresh) {
      throw new Error(
        `[PTT Live Lock] Another live PTT test process (pid=${existingPid}) is already running (lock: ${target}). Refusing to open a concurrent login.`,
      );
    }
    try {
      unlinkSync(target);
    } catch {
      // Ignore race if lock was just released
    }
    try {
      tryCreate();
    } catch {
      throw new Error(
        `[PTT Live Lock] Concurrent live PTT test acquired ${target} simultaneously. Refusing to open a duplicate login.`,
      );
    }
  }

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      unlinkSync(target);
    } catch {
      // ignore already removed
    }
  };

  return { lockPath: target, release };
}

/**
 * In-process circuit breaker and single-login WebSocket budget guard for `live.integration.test.ts`.
 * - Once ANY login, raw frame, HTTP upgrade response, or test hits a PTT warning/block,
 *   immediately closes all active sockets, persists a cooldown/lockout file, and refuses
 *   all further WebSocket opens and BBS ops.
 * - Enforces strictly 1 WebSocket connection end-to-end (`MAX_RELOGIN_WS_CONNECTIONS = 1`).
 */
export class LiveCircuitBreaker {
  public pttBlockedError: string | null = null;
  public blockedKind: LiveBlockKind | null = null;
  private wsOpenCount = 0;
  private readonly maxWsConnections: number;
  private readonly filePath: string;
  private readonly now: () => number;
  private readonly blockMsOverride?: number;
  private readonly maxRunsPerHour: number;
  private readonly maxRunsPerDay: number;
  private readonly sockets = new Set<AbortableLiveSocket>();

  constructor(opts?: {
    allowRelogin?: boolean;
    maxWsConnections?: number;
    filePath?: string;
    now?: () => number;
    blockMs?: number;
    maxRunsPerHour?: number;
    maxRunsPerDay?: number;
  }) {
    this.maxWsConnections =
      opts?.maxWsConnections ?? (opts?.allowRelogin ? MAX_RELOGIN_WS_CONNECTIONS : 1);
    this.filePath = getLiveCooldownFilePath(opts?.filePath);
    this.now = opts?.now ?? (() => Date.now());
    this.blockMsOverride = opts?.blockMs;
    this.maxRunsPerHour = opts?.maxRunsPerHour ?? LIVE_MAX_RUNS_PER_HOUR;
    this.maxRunsPerDay = opts?.maxRunsPerDay ?? LIVE_MAX_RUNS_PER_DAY;
  }

  get isBlocked(): boolean {
    return this.pttBlockedError !== null;
  }

  get openCount(): number {
    return this.wsOpenCount;
  }

  get remainingConnections(): number {
    return Math.max(0, this.maxWsConnections - this.wsOpenCount);
  }

  registerSocket(sock: AbortableLiveSocket): () => void {
    this.sockets.add(sock);
    return () => {
      this.sockets.delete(sock);
    };
  }

  abortAllSockets(): void {
    for (const sock of Array.from(this.sockets)) {
      try {
        if (typeof sock.terminate === 'function') {
          sock.terminate();
        } else {
          sock.close();
        }
      } catch {
        // ignore close errors during emergency abort
      }
    }
    this.sockets.clear();
  }

  assertNotBlocked(context = 'live PTT test'): void {
    if (this.pttBlockedError !== null) {
      throw new Error(
        `[PTT Circuit Breaker] Aborting ${context} without connecting — earlier PTT ${this.blockedKind ?? 'block'} detected: ${this.pttBlockedError}`,
      );
    }
  }

  assertCanOpenWebSocket(): void {
    this.assertNotBlocked('WebSocket connection');
    if (this.wsOpenCount >= this.maxWsConnections) {
      throw new Error(
        `[PTT Single-Login Guard] Refused to open WebSocket #${this.wsOpenCount + 1} (limit=${this.maxWsConnections}). Live PTT tests are strictly limited to 1 single WebSocket connection end-to-end.`,
      );
    }
    // Additional sockets (only if a caller explicitly raises maxWsConnections) still obey cooldown/budget
    if (this.wsOpenCount > 0) {
      const check = checkLiveCooldown({
        now: this.now(),
        filePath: this.filePath,
        maxRunsPerHour: Math.max(this.maxRunsPerHour, this.maxWsConnections),
        maxRunsPerDay: Math.max(this.maxRunsPerDay, this.maxWsConnections),
      });
      if (!check.allowed) {
        throw new Error(check.reason ?? '[PTT Live Budget] Rolling login budget exceeded.');
      }
      recordLiveRunStart({ now: this.now(), filePath: this.filePath });
    }
    this.wsOpenCount += 1;
  }

  private trip(kind: LiveBlockKind, message: string, recommendedBlockMs: number): void {
    if (this.pttBlockedError === null) {
      this.pttBlockedError = message;
      this.blockedKind = kind;
    }
    this.abortAllSockets();
    recordLiveRunBlocked(message, {
      now: this.now(),
      filePath: this.filePath,
      blockMs: this.blockMsOverride ?? recommendedBlockMs,
      kind,
    });
  }

  tripIfBlocked(err: unknown): boolean {
    const classified = classifyPttLiveBlockError(err);
    if (!classified.isBlock || !classified.kind) return false;
    this.trip(classified.kind, classified.message, classified.recommendedBlockMs);
    return true;
  }

  tripIfRawFrame(text: string, isAuthenticated: boolean): boolean {
    const classified = classifyPreAuthRawFrame(text, isAuthenticated);
    if (!classified.isBlock || !classified.kind) return false;
    this.trip(classified.kind, classified.message, classified.recommendedBlockMs);
    return true;
  }

  tripIfHttpStatus(statusCode: number, context = 'WebSocket upgrade'): boolean {
    if (statusCode !== 403 && statusCode !== 429 && statusCode !== 503) return false;
    const msg = `${context} rejected with HTTP ${statusCode}`;
    this.trip('http_block', msg, DDOS_LIVE_COOLDOWN_MS);
    return true;
  }
}

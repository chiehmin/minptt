import { formatUtc8DateKey } from '../../shared/polling';
import { safeStorageGet, safeStorageRemove, safeStorageSet } from './safeStorage';

export const DAILY_LOGIN_STORAGE_KEY = 'minptt_bbs_daily_login_v1';
/** Minimum gap before the same account can trigger again across UTC+8 midnight (15 min). */
export const DAILY_LOGIN_SAME_USER_MIN_GAP_MS = 15 * 60_000;
/** Minimum gap across different accounts on the same device (30 min). */
export const DAILY_LOGIN_CROSS_ACCOUNT_MIN_GAP_MS = 30 * 60_000;
/** Clamp persisted timestamps skewed more than 5 minutes into the future back to `now` (fail-closed on backward NTP steps; self-heals next UTC+8 day). */
export const DAILY_LOGIN_MAX_FUTURE_SKEW_MS = 5 * 60_000;
export const DAILY_LOGIN_MAX_USERS = 20;
export const DAILY_LOGIN_JITTER_MIN_MS = 2_000;
export const DAILY_LOGIN_JITTER_MAX_MS = 5_000;

const MAX_VALID_CLOCK_MS = 8_640_000_000_000_000 - 8 * 3_600_000;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
/** Populated strictly when `safeStorageSet` fails so the live process remains fail-closed even without `localStorage`. */
let memoryFallbackState: DailyLoginState | null = null;
let storageListenerTarget: EventTarget | null = null;

function isValidClockMs(now: number): boolean {
  return Number.isFinite(now) && now > 0 && now <= MAX_VALID_CLOCK_MS;
}

function handleCrossTabStorageEvent(ev: Event): void {
  const e = ev as StorageEvent;
  if (e.key === null || (e.key === DAILY_LOGIN_STORAGE_KEY && e.newValue === null)) {
    memoryFallbackState = null;
  }
}

function ensureCrossTabStorageListener(): void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  if (storageListenerTarget === window) return;
  window.addEventListener('storage', handleCrossTabStorageEvent);
  storageListenerTarget = window;
}

export interface DailyLoginUserRecord {
  lastConnectedAt?: number;
  lastAttemptAt?: number;
}

export interface DailyLoginState {
  version: 1;
  lastAnyLoginAt?: number;
  lastAnyLoginUser?: string;
  users: Record<string, DailyLoginUserRecord>;
}

export type DailyLoginSkipReason =
  | 'invalid_clock'
  | 'missing_user'
  | 'already_connected_today'
  | 'already_attempted_today'
  | 'same_user_min_gap'
  | 'cross_account_cooldown';

export interface DailyLoginEvaluation {
  eligible: boolean;
  reason: DailyLoginSkipReason | null;
}

export function normalizeDailyLoginUserKey(username: string | null | undefined): string | null {
  const norm = username?.trim().replace(/,$/, '').toLowerCase() || '';
  if (!norm || FORBIDDEN_KEYS.has(norm)) return null;
  return norm;
}

function sanitizeTimestamp(
  raw: unknown,
  now: number,
  onClamped?: () => void,
): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return undefined;
  if (raw > now + DAILY_LOGIN_MAX_FUTURE_SKEW_MS) {
    onClamped?.();
    return now;
  }
  return raw;
}

function createEmptyState(): DailyLoginState {
  return { version: 1, users: {} };
}

function mergeParsedIntoState(
  target: DailyLoginState,
  parsed: unknown,
  now: number,
  onClamped?: () => void,
): void {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
  const obj = parsed as {
    lastAnyLoginAt?: unknown;
    lastAnyLoginUser?: unknown;
    users?: unknown;
  };
  const lastAnyLoginAt = sanitizeTimestamp(obj.lastAnyLoginAt, now, onClamped);
  const prevLastAny = target.lastAnyLoginAt;
  if (
    lastAnyLoginAt !== undefined &&
    (prevLastAny === undefined || lastAnyLoginAt >= prevLastAny)
  ) {
    target.lastAnyLoginAt = lastAnyLoginAt;
    if (typeof obj.lastAnyLoginUser === 'string') {
      const lastAnyUser = normalizeDailyLoginUserKey(obj.lastAnyLoginUser);
      if (lastAnyUser) {
        target.lastAnyLoginUser = lastAnyUser;
      } else {
        delete target.lastAnyLoginUser;
      }
    } else if (prevLastAny !== undefined) {
      delete target.lastAnyLoginUser;
    }
  }
  if (obj.users && typeof obj.users === 'object' && !Array.isArray(obj.users)) {
    for (const [rawKey, rawEntry] of Object.entries(obj.users as Record<string, unknown>)) {
      const userKey = normalizeDailyLoginUserKey(rawKey);
      if (!userKey || !rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        continue;
      }
      const entry = rawEntry as { lastConnectedAt?: unknown; lastAttemptAt?: unknown };
      const lastConnectedAt = sanitizeTimestamp(entry.lastConnectedAt, now, onClamped);
      const lastAttemptAt = sanitizeTimestamp(entry.lastAttemptAt, now, onClamped);
      if (lastConnectedAt === undefined && lastAttemptAt === undefined) continue;
      const existing = Object.hasOwn(target.users, userKey) ? target.users[userKey] : undefined;
      const merged: DailyLoginUserRecord = {};
      const maxConnected = Math.max(existing?.lastConnectedAt ?? 0, lastConnectedAt ?? 0);
      const maxAttempt = Math.max(existing?.lastAttemptAt ?? 0, lastAttemptAt ?? 0);
      if (maxConnected > 0) merged.lastConnectedAt = maxConnected;
      if (maxAttempt > 0) merged.lastAttemptAt = maxAttempt;
      target.users[userKey] = merged;
    }
  }
}

export function computeDailyLoginJitterMs(random: () => number = Math.random): number {
  const sample = random();
  const clamped = Number.isFinite(sample) ? Math.max(0, Math.min(1, sample)) : 0.5;
  return Math.round(
    DAILY_LOGIN_JITTER_MIN_MS + clamped * (DAILY_LOGIN_JITTER_MAX_MS - DAILY_LOGIN_JITTER_MIN_MS),
  );
}

export function readDailyLoginState(now = Date.now()): DailyLoginState {
  if (!isValidClockMs(now)) return createEmptyState();
  const state = createEmptyState();
  let clamped = false;
  const markClamped = () => {
    clamped = true;
  };
  if (memoryFallbackState !== null) {
    mergeParsedIntoState(state, memoryFallbackState, now, markClamped);
  }
  const raw = safeStorageGet(DAILY_LOGIN_STORAGE_KEY);
  if (raw) {
    try {
      mergeParsedIntoState(state, JSON.parse(raw) as unknown, now, markClamped);
    } catch {
      // Ignore corrupt storage payload; keep any in-memory fallback gate intact.
    }
  }
  if (clamped) {
    writeDailyLoginState(state);
  }
  return state;
}

function writeDailyLoginState(state: DailyLoginState): boolean {
  const entries = Object.entries(state.users)
    .filter(([key, rec]) => {
      if (!key || FORBIDDEN_KEYS.has(key)) return false;
      return rec.lastConnectedAt !== undefined || rec.lastAttemptAt !== undefined;
    })
    .sort((a, b) => {
      const aLatest = Math.max(a[1].lastConnectedAt ?? 0, a[1].lastAttemptAt ?? 0);
      const bLatest = Math.max(b[1].lastConnectedAt ?? 0, b[1].lastAttemptAt ?? 0);
      return bLatest - aLatest;
    })
    .slice(0, DAILY_LOGIN_MAX_USERS);

  if (entries.length === 0 && state.lastAnyLoginAt === undefined) {
    memoryFallbackState = null;
    safeStorageRemove(DAILY_LOGIN_STORAGE_KEY);
    return true;
  }

  const users: Record<string, DailyLoginUserRecord> = {};
  for (const [key, rec] of entries) {
    users[key] = { ...rec };
  }
  const payload: DailyLoginState = { version: 1, users };
  if (state.lastAnyLoginAt !== undefined) {
    payload.lastAnyLoginAt = state.lastAnyLoginAt;
    if (state.lastAnyLoginUser) {
      payload.lastAnyLoginUser = state.lastAnyLoginUser;
    }
  }
  const saved = safeStorageSet(DAILY_LOGIN_STORAGE_KEY, JSON.stringify(payload));
  if (saved) {
    memoryFallbackState = null;
    return true;
  }
  memoryFallbackState = payload;
  ensureCrossTabStorageListener();
  return false;
}

function touchLastAnyLogin(state: DailyLoginState, userKey: string, now: number): void {
  if (state.lastAnyLoginAt === undefined || now >= state.lastAnyLoginAt) {
    state.lastAnyLoginAt = now;
    state.lastAnyLoginUser = userKey;
  }
}

export function evaluateDailyAutoLogin(
  state: DailyLoginState,
  username: string | null | undefined,
  now = Date.now(),
): DailyLoginEvaluation {
  if (!isValidClockMs(now)) return { eligible: false, reason: 'invalid_clock' };
  const userKey = normalizeDailyLoginUserKey(username);
  if (!userKey) return { eligible: false, reason: 'missing_user' };

  const todayKey = formatUtc8DateKey(new Date(now));
  const record = Object.hasOwn(state.users, userKey) ? state.users[userKey] : undefined;
  const lastConnectedAt = sanitizeTimestamp(record?.lastConnectedAt, now);
  const lastAttemptAt = sanitizeTimestamp(record?.lastAttemptAt, now);

  if (lastConnectedAt !== undefined) {
    if (formatUtc8DateKey(new Date(lastConnectedAt)) === todayKey) {
      return { eligible: false, reason: 'already_connected_today' };
    }
    if (now - lastConnectedAt < DAILY_LOGIN_SAME_USER_MIN_GAP_MS) {
      return { eligible: false, reason: 'same_user_min_gap' };
    }
  }

  if (lastAttemptAt !== undefined) {
    if (formatUtc8DateKey(new Date(lastAttemptAt)) === todayKey) {
      return { eligible: false, reason: 'already_attempted_today' };
    }
    if (now - lastAttemptAt < DAILY_LOGIN_SAME_USER_MIN_GAP_MS) {
      return { eligible: false, reason: 'same_user_min_gap' };
    }
  }

  const lastAnyLoginAt = sanitizeTimestamp(state.lastAnyLoginAt, now);
  if (lastAnyLoginAt !== undefined) {
    const isSameUser = state.lastAnyLoginUser === userKey;
    const elapsed = now - lastAnyLoginAt;
    if (!isSameUser && elapsed < DAILY_LOGIN_CROSS_ACCOUNT_MIN_GAP_MS) {
      return { eligible: false, reason: 'cross_account_cooldown' };
    }
    if (isSameUser && elapsed < DAILY_LOGIN_SAME_USER_MIN_GAP_MS) {
      return { eligible: false, reason: 'same_user_min_gap' };
    }
  }

  return { eligible: true, reason: null };
}

export function getLastBbsConnectedAt(
  username: string | null | undefined,
  now = Date.now(),
): number | null {
  if (!isValidClockMs(now)) return null;
  const userKey = normalizeDailyLoginUserKey(username);
  if (!userKey) return null;
  const state = readDailyLoginState(now);
  const record = Object.hasOwn(state.users, userKey) ? state.users[userKey] : undefined;
  return sanitizeTimestamp(record?.lastConnectedAt, now) ?? null;
}

/** Records any login attempt for cross-account / same-device cooldown tracking without locking out the user's daily slot. */
export function recordBbsLoginActivity(
  username: string | null | undefined,
  now = Date.now(),
): void {
  const userKey = normalizeDailyLoginUserKey(username);
  if (!userKey || !isValidClockMs(now)) return;
  const state = readDailyLoginState(now);
  touchLastAnyLogin(state, userKey, now);
  writeDailyLoginState(state);
}

/** Records a successful BBS authentication (manual, interactive, 2FA, or automatic). */
export function recordBbsLoginConnected(
  username: string | null | undefined,
  now = Date.now(),
): void {
  const userKey = normalizeDailyLoginUserKey(username);
  if (!userKey || !isValidClockMs(now)) return;
  const state = readDailyLoginState(now);
  const existing = Object.hasOwn(state.users, userKey) ? { ...state.users[userKey] } : {};
  existing.lastConnectedAt = Math.max(existing.lastConnectedAt ?? 0, now);
  state.users[userKey] = existing;
  touchLastAnyLogin(state, userKey, now);
  writeDailyLoginState(state);
}

/**
 * Records a daily automatic login attempt right before issuing Keychain/network work (zero retries on failure).
 * Returns `false` when the attempt could not be persisted to storage (callers must fail closed to avoid
 * repeating logins across restarts on quota-full or read-only storage).
 */
export function recordDailyAutoLoginAttempt(
  username: string | null | undefined,
  now = Date.now(),
): boolean {
  const userKey = normalizeDailyLoginUserKey(username);
  if (!userKey || !isValidClockMs(now)) return false;
  const state = readDailyLoginState(now);
  const existing = Object.hasOwn(state.users, userKey) ? { ...state.users[userKey] } : {};
  existing.lastAttemptAt = Math.max(existing.lastAttemptAt ?? 0, now);
  state.users[userKey] = existing;
  touchLastAnyLogin(state, userKey, now);
  return writeDailyLoginState(state);
}

/** Removes a single account's record while preserving device-level `lastAnyLoginAt` cooldown timing. */
export function clearDailyLoginUser(
  username: string | null | undefined,
  now = Date.now(),
): void {
  const userKey = normalizeDailyLoginUserKey(username);
  if (!userKey || !isValidClockMs(now)) return;
  const state = readDailyLoginState(now);
  let changed = false;
  if (Object.hasOwn(state.users, userKey)) {
    delete state.users[userKey];
    changed = true;
  }
  if (state.lastAnyLoginUser === userKey) {
    delete state.lastAnyLoginUser;
    changed = true;
  }
  if (memoryFallbackState !== null) {
    delete memoryFallbackState.users[userKey];
    if (memoryFallbackState.lastAnyLoginUser === userKey) {
      delete memoryFallbackState.lastAnyLoginUser;
    }
    if (
      Object.keys(memoryFallbackState.users).length === 0 &&
      memoryFallbackState.lastAnyLoginAt === undefined
    ) {
      memoryFallbackState = null;
    }
  }
  if (changed) {
    writeDailyLoginState(state);
  }
}

export function clearAllDailyLoginState(): void {
  memoryFallbackState = null;
  safeStorageRemove(DAILY_LOGIN_STORAGE_KEY);
}

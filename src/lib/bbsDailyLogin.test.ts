// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatUtc8DateKey } from '../../shared/polling';
import {
  clearAllDailyLoginState,
  clearDailyLoginUser,
  computeDailyLoginJitterMs,
  DAILY_LOGIN_CROSS_ACCOUNT_MIN_GAP_MS,
  DAILY_LOGIN_JITTER_MAX_MS,
  DAILY_LOGIN_JITTER_MIN_MS,
  DAILY_LOGIN_MAX_USERS,
  DAILY_LOGIN_SAME_USER_MIN_GAP_MS,
  DAILY_LOGIN_STORAGE_KEY,
  evaluateDailyAutoLogin,
  getLastBbsConnectedAt,
  readDailyLoginState,
  recordBbsLoginActivity,
  recordBbsLoginConnected,
  recordDailyAutoLoginAttempt,
} from './bbsDailyLogin';

function utc8(isoLocal: string): number {
  return Date.parse(`${isoLocal}+08:00`);
}

function installMemoryStorage() {
  const map = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  };
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
  return map;
}

describe('bbsDailyLogin (Issue #97)', () => {
  beforeEach(() => {
    installMemoryStorage();
  });

  afterEach(() => {
    clearAllDailyLoginState();
  });

  it('formats UTC+8 calendar day keys consistently across UTC midnight', () => {
    // 2027-01-01 23:59:59+08:00 is still 2027-01-01 in Taiwan (15:59:59Z)
    expect(formatUtc8DateKey(new Date(utc8('2027-01-01T23:59:59')))).toBe('2027-01-01');
    // 2027-01-02 00:00:00+08:00 rolls over immediately (16:00:00Z on Jan 1)
    expect(formatUtc8DateKey(new Date(utc8('2027-01-02T00:00:00')))).toBe('2027-01-02');
    // 2027-01-02 07:30:00+08:00 (still Jan 1 23:30Z) is already 2027-01-02
    expect(formatUtc8DateKey(new Date(utc8('2027-01-02T07:30:00')))).toBe('2027-01-02');
  });

  it('allows first login on a clean state and skips same-day connections or failed attempts', () => {
    const t1 = utc8('2027-01-01T09:00:00');
    expect(evaluateDailyAutoLogin(readDailyLoginState(t1), 'Alice', t1)).toEqual({
      eligible: true,
      reason: null,
    });
    expect(evaluateDailyAutoLogin(readDailyLoginState(t1), '', t1)).toEqual({
      eligible: false,
      reason: 'missing_user',
    });

    // Recording a daily attempt locks out the entire rest of the UTC+8 day (zero retries)
    recordDailyAutoLoginAttempt('Alice,', t1);
    const t1Later = utc8('2027-01-01T23:59:00');
    expect(evaluateDailyAutoLogin(readDailyLoginState(t1Later), 'alice', t1Later)).toEqual({
      eligible: false,
      reason: 'already_attempted_today',
    });
    expect(getLastBbsConnectedAt('alice', t1Later)).toBeNull();

    // Recording a successful connection also skips the rest of the day and persists lastConnectedAt
    const t2 = utc8('2027-01-02T08:00:00');
    expect(evaluateDailyAutoLogin(readDailyLoginState(t2), 'alice', t2)).toEqual({
      eligible: true,
      reason: null,
    });
    recordBbsLoginConnected('ALICE', t2);
    expect(getLastBbsConnectedAt('alice', t2 + 1000)).toBe(t2);
    expect(evaluateDailyAutoLogin(readDailyLoginState(t2 + 60_000), 'alice', t2 + 60_000)).toEqual({
      eligible: false,
      reason: 'already_connected_today',
    });
  });

  it('enforces the 15-minute same-user buffer across UTC+8 midnight (not blocked by 30m cross-account gap)', () => {
    const lateNight = utc8('2027-01-01T23:50:00');
    recordBbsLoginConnected('alice', lateNight);

    const tooSoon = lateNight + DAILY_LOGIN_SAME_USER_MIN_GAP_MS - 1_000; // 00:04:59
    expect(evaluateDailyAutoLogin(readDailyLoginState(tooSoon), 'alice', tooSoon)).toEqual({
      eligible: false,
      reason: 'same_user_min_gap',
    });

    const afterSameUserGap = lateNight + DAILY_LOGIN_SAME_USER_MIN_GAP_MS; // 00:05:00
    expect(
      evaluateDailyAutoLogin(readDailyLoginState(afterSameUserGap), 'alice', afterSameUserGap),
    ).toEqual({
      eligible: true,
      reason: null,
    });
  });

  it('enforces the 30-minute cross-account cooldown without consuming the other account slot', () => {
    const tAlice = utc8('2027-01-02T10:00:00');
    recordBbsLoginActivity('alice', tAlice);

    const duringCooldown = tAlice + DAILY_LOGIN_CROSS_ACCOUNT_MIN_GAP_MS - 1_000;
    expect(evaluateDailyAutoLogin(readDailyLoginState(duringCooldown), 'bob', duringCooldown)).toEqual({
      eligible: false,
      reason: 'cross_account_cooldown',
    });
    // Bob's slot was NOT marked attempted
    expect(readDailyLoginState(duringCooldown).users.bob).toBeUndefined();

    const afterCooldown = tAlice + DAILY_LOGIN_CROSS_ACCOUNT_MIN_GAP_MS;
    expect(evaluateDailyAutoLogin(readDailyLoginState(afterCooldown), 'bob', afterCooldown)).toEqual({
      eligible: true,
      reason: null,
    });
  });

  it('removes a single account ID while preserving device-level cross-account cooldown', () => {
    const tAlice = utc8('2027-01-02T10:00:00');
    recordBbsLoginConnected('alice', tAlice);
    clearDailyLoginUser('alice', tAlice + 1_000);

    const state = readDailyLoginState(tAlice + 60_000);
    expect(state.users.alice).toBeUndefined();
    expect(state.lastAnyLoginUser).toBeUndefined();
    expect(state.lastAnyLoginAt).toBe(tAlice);

    // Bob is still held back for the remaining 30-minute cross-account cooldown
    expect(evaluateDailyAutoLogin(state, 'bob', tAlice + 60_000)).toEqual({
      eligible: false,
      reason: 'cross_account_cooldown',
    });
  });

  it('clamps far-future skewed timestamps (self-healing next UTC+8 day), skips forbidden prototype keys, and caps stored users at 20', () => {
    const now = utc8('2027-01-02T12:00:00');
    const farFuture = now + 30 * 86_400_000;
    window.localStorage.setItem(
      DAILY_LOGIN_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        lastAnyLoginAt: farFuture,
        lastAnyLoginUser: '__proto__',
        users: {
          alice: { lastConnectedAt: farFuture },
          constructor: { lastConnectedAt: now - 10_000 },
          prototype: { lastConnectedAt: now - 10_000 },
        },
      }),
    );
    const parsed = readDailyLoginState(now);
    expect(parsed.lastAnyLoginAt).toBe(now);
    expect(parsed.lastAnyLoginUser).toBeUndefined();
    expect(parsed.users.alice?.lastConnectedAt).toBe(now);
    expect(Object.hasOwn(parsed.users, 'constructor')).toBe(false);
    expect(Object.hasOwn(parsed.users, 'prototype')).toBe(false);
    const persisted = JSON.parse(window.localStorage.getItem(DAILY_LOGIN_STORAGE_KEY) || '{}') as {
      lastAnyLoginAt?: number;
      users?: Record<string, { lastConnectedAt?: number }>;
    };
    expect(persisted.lastAnyLoginAt).toBe(now);
    expect(persisted.users?.alice?.lastConnectedAt).toBe(now);
    expect(evaluateDailyAutoLogin(parsed, 'alice', now)).toEqual({
      eligible: false,
      reason: 'already_connected_today',
    });
    // Self-heals on the next UTC+8 calendar day (only possible because the 30-day skew was persisted as clamped)
    const tomorrow = utc8('2027-01-03T01:00:00');
    expect(evaluateDailyAutoLogin(readDailyLoginState(tomorrow), 'alice', tomorrow)).toEqual({
      eligible: true,
      reason: null,
    });

    // Rejects invalid/non-finite/out-of-range clock values fail-closed
    expect(evaluateDailyAutoLogin(readDailyLoginState(tomorrow), 'alice', Number.NaN)).toEqual({
      eligible: false,
      reason: 'invalid_clock',
    });
    expect(evaluateDailyAutoLogin(readDailyLoginState(tomorrow), 'alice', 0)).toEqual({
      eligible: false,
      reason: 'invalid_clock',
    });
    expect(evaluateDailyAutoLogin(readDailyLoginState(tomorrow), 'alice', Number.MAX_SAFE_INTEGER)).toEqual({
      eligible: false,
      reason: 'invalid_clock',
    });
    expect(getLastBbsConnectedAt('alice', Number.NaN)).toBeNull();
    expect(getLastBbsConnectedAt('alice', -1)).toBeNull();

    clearAllDailyLoginState();
    for (let i = 0; i < DAILY_LOGIN_MAX_USERS + 5; i++) {
      recordBbsLoginConnected(`user${i}`, now + i * 1_000);
    }
    const capped = readDailyLoginState(now + 100_000);
    expect(Object.keys(capped.users)).toHaveLength(DAILY_LOGIN_MAX_USERS);
    expect(capped.users.user0).toBeUndefined();
    expect(capped.users[`user${DAILY_LOGIN_MAX_USERS + 4}`]).toBeDefined();
  });

  it('fails closed and preserves in-memory fallback when localStorage.setItem throws, and handles corrupt JSON & mixed-case keys', () => {
    const now = utc8('2027-01-04T10:00:00');
    clearAllDailyLoginState();
    const origSetItem = window.localStorage.setItem.bind(window.localStorage);
    window.localStorage.setItem = () => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError');
    };
    try {
      expect(recordDailyAutoLoginAttempt('alice', now)).toBe(false);
      // Even though storage write failed, in-memory fallback keeps the live process gated today
      expect(evaluateDailyAutoLogin(readDailyLoginState(now + 60_000), 'alice', now + 60_000)).toEqual({
        eligible: false,
        reason: 'already_attempted_today',
      });
    } finally {
      window.localStorage.setItem = origSetItem;
      clearAllDailyLoginState();
    }

    // Corrupt JSON and non-object payloads are ignored safely
    for (const bad of ['{bad json', 'null', '[]']) {
      window.localStorage.setItem(DAILY_LOGIN_STORAGE_KEY, bad);
      expect(readDailyLoginState(now)).toEqual({ version: 1, users: {} });
    }

    // Mixed-case keys merge via Math.max
    window.localStorage.setItem(
      DAILY_LOGIN_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        users: {
          Alice: { lastConnectedAt: now - 5_000, lastAttemptAt: now - 1_000 },
          alice: { lastConnectedAt: now - 2_000 },
        },
      }),
    );
    expect(readDailyLoginState(now).users.alice).toEqual({
      lastConnectedAt: now - 2_000,
      lastAttemptAt: now - 1_000,
    });

    // Equal-timestamp merge without lastAnyLoginUser clears stale user (fail-closed) and cross-tab storage clear resets memory fallback
    clearAllDailyLoginState();
    const origSet = window.localStorage.setItem.bind(window.localStorage);
    window.localStorage.setItem = () => {
      throw new Error('QuotaExceededError');
    };
    try {
      expect(recordDailyAutoLoginAttempt('alice', now)).toBe(false);
    } finally {
      window.localStorage.setItem = origSet;
    }
    origSet(DAILY_LOGIN_STORAGE_KEY, JSON.stringify({ version: 1, lastAnyLoginAt: now, users: {} }));
    const mergedEqual = readDailyLoginState(now);
    expect(mergedEqual.lastAnyLoginAt).toBe(now);
    expect(mergedEqual.lastAnyLoginUser).toBeUndefined();

    // Cross-tab removal clears memoryFallbackState so stale in-memory state cannot resurface
    window.localStorage.removeItem(DAILY_LOGIN_STORAGE_KEY);
    const ev = new Event('storage');
    Object.defineProperty(ev, 'key', { value: DAILY_LOGIN_STORAGE_KEY });
    Object.defineProperty(ev, 'newValue', { value: null });
    window.dispatchEvent(ev);
    expect(readDailyLoginState(now)).toEqual({ version: 1, users: {} });
  });

  it('clamps jitter duration strictly within 2-5 seconds', () => {
    expect(computeDailyLoginJitterMs(() => 0)).toBe(DAILY_LOGIN_JITTER_MIN_MS);
    expect(computeDailyLoginJitterMs(() => 1)).toBe(DAILY_LOGIN_JITTER_MAX_MS);
    expect(computeDailyLoginJitterMs(() => -5)).toBe(DAILY_LOGIN_JITTER_MIN_MS);
    expect(computeDailyLoginJitterMs(() => 9)).toBe(DAILY_LOGIN_JITTER_MAX_MS);
    expect(computeDailyLoginJitterMs(() => Number.NaN)).toBe(3_500);
  });
});

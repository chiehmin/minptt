import type { BbsSnapshot, PttBbsSession } from '../bbs/session';
import {
  clearAllDailyLoginState,
  evaluateDailyAutoLogin,
  getLastBbsConnectedAt,
  readDailyLoginState,
} from '../lib/bbsDailyLogin';
import { isNativeApp, PttNative } from '../native/pttNative';
import type { BbsSessionFacade } from './types';

type SnapshotListener = (snapshot: BbsSnapshot) => void;

const LAST_USER_STORAGE_KEY = 'minptt_last_username';
const SAVED_USER_STORAGE_KEY = 'minptt_bbs_saved_user';
const SAVED_ACCOUNTS_STORAGE_KEY = 'minptt_bbs_saved_accounts';
const LEGACY_LOGIN_COOLDOWN_STORAGE_KEY = 'minptt_bbs_login_cooldown';
const LOGIN_COOLDOWN_STORAGE_KEY = 'minptt_bbs_login_cooldown_v2';
const AUTO_LOGIN_GUARD_STORAGE_KEY = 'minptt_bbs_autologin_guard_v1';
const STANDBY_STATUS_MESSAGE = '待命中 · 操作時自動連線';
const DISCONNECTED_STATUS_MESSAGE = '尚未連線至 PTT';
const MAX_SAVED_ACCOUNTS = 20;
const MAX_PERSISTED_COOLDOWN_MS = 14 * 24 * 60 * 60_000;
const AUTO_LOGIN_MIN_INTERVAL_MS = 3 * 60_000;
const AUTO_LOGIN_WINDOW_MS = 15 * 60_000;
const AUTO_LOGIN_MAX_PER_WINDOW = 3;
const MAX_AUTO_LOGIN_BACKOFF_MS = 15 * 60_000;

let loadedSession: PttBbsSession | null = null;
let loadingPromise: Promise<PttBbsSession> | null = null;
let unsubscribeLoaded: (() => void) | null = null;
let pendingAllowOver18: boolean | null = null;
let pendingDisconnectBeforeLoad: { clearSavedCredentials: boolean } | null = null;
let pendingAuthSuppressesDisconnect = false;
let standbyAutoLoginSuppressed = false;
let standbySnapshot: BbsSnapshot | null = null;
let standbyVersion = 0;
let standbyAuthEpoch = 0;
let standbyPendingAuthSeq = 0;
let standbyDailyAuthSeq = 0;
let standbyExplicitAuthCount = 0;
let standbyPendingRemoveCount = 0;
let standbyCooldownRaw: string | null = null;
let standbyCooldownClampNow: number | null = null;
let inFlightDailyAutoLogin: Promise<boolean> | null = null;
const listeners = new Set<SnapshotListener>();

function normalizeSavedAccounts(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(clean);
    if (out.length >= MAX_SAVED_ACCOUNTS) break;
  }
  return out;
}

function readStorageItem(key: string): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorageItem(key: string, value: string | null): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage quota / private browsing errors
  }
}

function normalizeUserKey(username: string | null | undefined): string | null {
  const norm = username?.trim().replace(/,$/, '').toLowerCase() || '';
  return norm || null;
}

/**
 * Pure read-only mirror of `PttBbsSession.getDdosBlockedUntil` so UI surfaces can disable
 * reconnect buttons for persisted server-side PTT DDoS/BOT lockouts before `bbs-core` loads.
 */
function readPersistedDdosBlockedUntil(
  username: string | null | undefined,
  now = Date.now(),
): number | null {
  const userKey = normalizeUserKey(username);
  if (!userKey) return null;
  const rawCooldown = readStorageItem(LOGIN_COOLDOWN_STORAGE_KEY);
  if (!rawCooldown) {
    standbyCooldownRaw = null;
    standbyCooldownClampNow = null;
    return null;
  }
  // Anchor the 14-day clamp to the first read of each persisted payload (matching
  // PttBbsSession.hydratePersistedLoginCooldown) so a backward clock jump cannot shift
  // the returned expiry upward on every render and spin useCooldownNow().
  if (
    rawCooldown !== standbyCooldownRaw ||
    standbyCooldownClampNow === null ||
    now < standbyCooldownClampNow
  ) {
    standbyCooldownRaw = rawCooldown;
    standbyCooldownClampNow = now;
  }
  const clampNow = standbyCooldownClampNow;
  let until = 0;
  try {
    const parsed = JSON.parse(rawCooldown) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [rawKey, rawEntry] of Object.entries(parsed as Record<string, unknown>)) {
        if (normalizeUserKey(rawKey) !== userKey || !rawEntry || typeof rawEntry !== 'object') {
          continue;
        }
        const rec = rawEntry as { until?: unknown; kind?: unknown; reason?: unknown };
        if (
          (rec.kind === undefined || rec.kind === 'ddos_bot') &&
          typeof rec.until === 'number' &&
          Number.isFinite(rec.until) &&
          rec.until > now &&
          typeof rec.reason === 'string' &&
          rec.reason.trim().length > 0
        ) {
          until = Math.max(until, Math.min(rec.until, clampNow + MAX_PERSISTED_COOLDOWN_MS));
        }
      }
    }
  } catch {
    // Ignore malformed storage; PttBbsSession cleans it up when loaded
  }
  return until > now ? until : null;
}

/**
 * Pure read-only mirror of `PttBbsSession.getAutoLoginBlockedUntil` so `LoginModal`
 * and diagnostics display active cooldown countdowns before `bbs-core` is lazy-loaded.
 */
function readPersistedBlockedUntil(username: string | null | undefined, now = Date.now()): number | null {
  const userKey = normalizeUserKey(username);
  if (!userKey) return null;
  let until = readPersistedDdosBlockedUntil(username, now) ?? 0;

  const rawGuard = readStorageItem(AUTO_LOGIN_GUARD_STORAGE_KEY);
  if (rawGuard) {
    try {
      const parsed = JSON.parse(rawGuard) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [rawKey, rawEntry] of Object.entries(parsed as Record<string, unknown>)) {
          if (normalizeUserKey(rawKey) !== userKey || !rawEntry || typeof rawEntry !== 'object') {
            continue;
          }
          const rec = rawEntry as {
            attemptTimestamps?: unknown;
            lastAutoAttemptAt?: unknown;
            backoffUntil?: unknown;
          };
          if (
            typeof rec.backoffUntil === 'number' &&
            Number.isFinite(rec.backoffUntil) &&
            rec.backoffUntil > now
          ) {
            until = Math.max(until, Math.min(rec.backoffUntil, now + MAX_AUTO_LOGIN_BACKOFF_MS));
          }
          if (
            typeof rec.lastAutoAttemptAt === 'number' &&
            Number.isFinite(rec.lastAutoAttemptAt) &&
            rec.lastAutoAttemptAt > 0 &&
            rec.lastAutoAttemptAt <= now &&
            now - rec.lastAutoAttemptAt < AUTO_LOGIN_MIN_INTERVAL_MS
          ) {
            until = Math.max(until, rec.lastAutoAttemptAt + AUTO_LOGIN_MIN_INTERVAL_MS);
          }
          if (Array.isArray(rec.attemptTimestamps)) {
            const recent = rec.attemptTimestamps
              .filter(
                (ts): ts is number =>
                  typeof ts === 'number' &&
                  Number.isFinite(ts) &&
                  ts <= now &&
                  now - ts < AUTO_LOGIN_WINDOW_MS,
              )
              .sort((a, b) => a - b);
            if (recent.length >= AUTO_LOGIN_MAX_PER_WINDOW) {
              until = Math.max(
                until,
                recent[recent.length - AUTO_LOGIN_MAX_PER_WINDOW] + AUTO_LOGIN_WINDOW_MS,
              );
            }
          }
        }
      }
    } catch {
      // Ignore malformed storage
    }
  }

  return until > now ? until : null;
}

function buildInitialStandbySnapshot(): BbsSnapshot {
  let savedUsername: string | null = null;
  let savedAccounts: string[] = [];
  let hasSavedCredentials = false;
  let statusMessage = DISCONNECTED_STATUS_MESSAGE;

  if (isNativeApp()) {
    const rawAccounts = readStorageItem(SAVED_ACCOUNTS_STORAGE_KEY);
    if (rawAccounts) {
      try {
        savedAccounts = normalizeSavedAccounts(JSON.parse(rawAccounts));
      } catch {
        savedAccounts = [];
      }
    }
    const hydrated = readStorageItem(SAVED_USER_STORAGE_KEY)?.trim() || null;
    if (hydrated) {
      savedUsername = hydrated;
      hasSavedCredentials = true;
      statusMessage = STANDBY_STATUS_MESSAGE;
      if (!savedAccounts.some((u) => u.toLowerCase() === hydrated.toLowerCase())) {
        savedAccounts = [hydrated, ...savedAccounts].slice(0, MAX_SAVED_ACCOUNTS);
      }
    }
  }

  return {
    status: 'disconnected',
    isAuthenticated: false,
    isBusy: false,
    username: null,
    savedUsername,
    effectiveUsername: savedUsername,
    savedAccounts,
    isReconnecting: false,
    accountState: hasSavedCredentials ? 'offline_ready' : 'logged_out',
    statusMessage,
    lastError: null,
    hasSavedCredentials,
    autoLoginBlockedUntil: readPersistedBlockedUntil(savedUsername),
    ddosBlockedUntil: readPersistedDdosBlockedUntil(savedUsername),
    lastConnectedAt: getLastBbsConnectedAt(savedUsername),
    version: standbyVersion,
  };
}

function ensureStandbySnapshot(): BbsSnapshot {
  if (!standbySnapshot) {
    standbySnapshot = buildInitialStandbySnapshot();
    return standbySnapshot;
  }
  const now = Date.now();
  const cachedBlocked = standbySnapshot.autoLoginBlockedUntil ?? null;
  const cachedDdos = standbySnapshot.ddosBlockedUntil ?? null;
  if (
    (cachedBlocked !== null && cachedBlocked <= now) ||
    (cachedDdos !== null && cachedDdos <= now)
  ) {
    const nextBlocked = readPersistedBlockedUntil(standbySnapshot.effectiveUsername, now);
    const nextDdos = readPersistedDdosBlockedUntil(standbySnapshot.effectiveUsername, now);
    if (nextBlocked !== cachedBlocked || nextDdos !== cachedDdos) {
      standbyVersion += 1;
      standbySnapshot = {
        ...standbySnapshot,
        autoLoginBlockedUntil: nextBlocked,
        ddosBlockedUntil: nextDdos,
        version: standbyVersion,
      };
    }
  }
  return standbySnapshot;
}

function notifyListeners(snapshot: BbsSnapshot): void {
  for (const listener of Array.from(listeners)) {
    listener(snapshot);
  }
}

function attachLoadedSubscription(session: PttBbsSession): void {
  if (unsubscribeLoaded) return;
  unsubscribeLoaded = session.subscribe((snapshot) => {
    notifyListeners(snapshot);
  });
}

/** Returns the already-loaded `PttBbsSession` singleton without triggering a chunk fetch. */
export function getLoadedBbsSession(): PttBbsSession | null {
  return loadedSession;
}

/**
 * Dynamically imports `src/bbs/session.ts` (`bbs-core`) on first interactive use,
 * deduplicating concurrent callers and replaying pre-load `setAllowOver18` / `disconnect`.
 */
export function loadBbsSession(): Promise<PttBbsSession> {
  if (loadedSession) {
    return Promise.resolve(loadedSession);
  }
  if (loadingPromise) {
    return loadingPromise;
  }
  const promise = import('../bbs/session')
    .then((mod) => {
      const session = mod.pttBbsSession;
      loadedSession = session;
      if (pendingAllowOver18 !== null) {
        session.setAllowOver18(pendingAllowOver18);
      }
      const suppressDisconnect = pendingAuthSuppressesDisconnect;
      pendingAuthSuppressesDisconnect = false;
      const pendingDisconnect = pendingDisconnectBeforeLoad;
      pendingDisconnectBeforeLoad = null;
      if (suppressDisconnect) {
        standbyAutoLoginSuppressed = false;
      } else if (pendingDisconnect) {
        session.disconnect(pendingDisconnect.clearSavedCredentials);
      }
      if (listeners.size > 0) {
        attachLoadedSubscription(session);
        notifyListeners(session.getSnapshot());
      }
      return session;
    })
    .catch((err) => {
      pendingAuthSuppressesDisconnect = false;
      standbyExplicitAuthCount = 0;
      if (loadingPromise === promise) {
        loadingPromise = null;
      }
      throw err;
    });
  loadingPromise = promise;
  return promise;
}

async function runExplicitAuthAction<T>(
  action: (session: PttBbsSession) => Promise<T>,
): Promise<T> {
  // Bump epoch/seq even when `loadedSession` is already assigned so any pre-load
  // continuation still queued in the loadBbsSession() microtask window is invalidated.
  standbyAuthEpoch += 1;
  standbyPendingAuthSeq += 1;
  if (loadedSession) {
    return action(loadedSession);
  }
  const epoch = standbyAuthEpoch;
  const authSeq = standbyPendingAuthSeq;
  standbyExplicitAuthCount += 1;
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      standbyExplicitAuthCount = Math.max(0, standbyExplicitAuthCount - 1);
    }
  };
  pendingAuthSuppressesDisconnect = true;
  let session: PttBbsSession;
  try {
    session = await loadBbsSession();
  } catch (err) {
    release();
    throw err;
  }
  if (epoch !== standbyAuthEpoch || authSeq !== standbyPendingAuthSeq) {
    release();
    throw new Error('登入已取消');
  }
  // Invoke `action(session)` synchronously before releasing `standbyExplicitAuthCount`
  // so `session.activeLoginPromise` is already installed before subsequent calls can enter.
  try {
    return action(session);
  } finally {
    release();
  }
}

async function loadForReconnectAction(): Promise<PttBbsSession | null> {
  if (standbyExplicitAuthCount > 0) {
    return null;
  }
  if (loadedSession) return loadedSession;
  const epoch = standbyAuthEpoch;
  const authSeq = standbyPendingAuthSeq;
  pendingAuthSuppressesDisconnect = true;
  const session = await loadBbsSession();
  if (epoch !== standbyAuthEpoch || authSeq !== standbyPendingAuthSeq || standbyExplicitAuthCount > 0) {
    return null;
  }
  return session;
}

async function loadForQueuedAction(): Promise<PttBbsSession> {
  if (standbyExplicitAuthCount > 0) {
    throw new Error('操作已取消');
  }
  if (loadedSession) return loadedSession;
  const epoch = standbyAuthEpoch;
  const session = await loadBbsSession();
  if (epoch !== standbyAuthEpoch || standbyExplicitAuthCount > 0) {
    throw new Error('操作已取消');
  }
  return session;
}

/**
 * Lazy proxy around `PttBbsSession` that keeps `bbs-core` out of the initial
 * bundle for stateless HTTPS reading while preserving the exact `PttBbsSession`
 * contract (including synchronous cold-boot standby state and synchronous logout).
 */
export const pttBbsSession: BbsSessionFacade = {
  getSnapshot() {
    if (loadedSession) return loadedSession.getSnapshot();
    return ensureStandbySnapshot();
  },

  subscribe(listener) {
    listeners.add(listener);
    if (loadedSession) {
      attachLoadedSubscription(loadedSession);
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && unsubscribeLoaded) {
        unsubscribeLoaded();
        unsubscribeLoaded = null;
      }
    };
  },

  getLastUsername() {
    if (loadedSession) return loadedSession.getLastUsername();
    return readStorageItem(LAST_USER_STORAGE_KEY) || '';
  },

  getDdosBlockedUntil(username, now) {
    if (loadedSession) return loadedSession.getDdosBlockedUntil(username, now);
    const target = username !== undefined ? username : ensureStandbySnapshot().effectiveUsername;
    return readPersistedDdosBlockedUntil(target, now);
  },

  setAllowOver18(allow) {
    pendingAllowOver18 = allow;
    loadedSession?.setAllowOver18(allow);
  },

  async refreshSavedAccounts() {
    if (loadedSession) return loadedSession.refreshSavedAccounts();
    const current = ensureStandbySnapshot();
    if (!isNativeApp() || typeof PttNative.listSavedAccounts !== 'function') {
      return [...current.savedAccounts];
    }
    const epoch = standbyAuthEpoch;
    const res = await PttNative.listSavedAccounts().catch(() => null);
    const afterLoad = getLoadedBbsSession();
    if (afterLoad) {
      return afterLoad.refreshSavedAccounts();
    }
    if (!res || !Array.isArray(res.accounts) || epoch !== standbyAuthEpoch) {
      return [...ensureStandbySnapshot().savedAccounts];
    }
    const snap = ensureStandbySnapshot();
    const normalized = normalizeSavedAccounts(res.accounts);
    let changed =
      normalized.length !== snap.savedAccounts.length ||
      normalized.some((u, idx) => u !== snap.savedAccounts[idx]);
    writeStorageItem(SAVED_ACCOUNTS_STORAGE_KEY, normalized.length > 0 ? JSON.stringify(normalized) : null);

    const activeUser =
      typeof res.activeUsername === 'string' && res.activeUsername.trim()
        ? res.activeUsername.trim()
        : null;

    let nextSavedUsername = snap.savedUsername;
    let nextHasSaved = snap.hasSavedCredentials;
    let nextStatusMessage = snap.statusMessage;

    if (activeUser && !standbyAutoLoginSuppressed) {
      if (!nextHasSaved || nextSavedUsername !== activeUser) {
        nextHasSaved = true;
        nextSavedUsername = activeUser;
        writeStorageItem(SAVED_USER_STORAGE_KEY, activeUser);
        nextStatusMessage = STANDBY_STATUS_MESSAGE;
        changed = true;
      }
    } else if (nextHasSaved || nextSavedUsername !== null) {
      nextHasSaved = false;
      nextSavedUsername = null;
      writeStorageItem(SAVED_USER_STORAGE_KEY, null);
      nextStatusMessage = DISCONNECTED_STATUS_MESSAGE;
      changed = true;
    }

    const nextBlockedUntil = readPersistedBlockedUntil(nextSavedUsername);
    const nextDdosBlockedUntil = readPersistedDdosBlockedUntil(nextSavedUsername);
    const nextLastConnectedAt = getLastBbsConnectedAt(nextSavedUsername);
    if (
      nextBlockedUntil !== snap.autoLoginBlockedUntil ||
      nextDdosBlockedUntil !== (snap.ddosBlockedUntil ?? null) ||
      nextLastConnectedAt !== (snap.lastConnectedAt ?? null)
    ) {
      changed = true;
    }

    if (changed) {
      standbyVersion += 1;
      standbySnapshot = {
        ...snap,
        savedAccounts: normalized,
        savedUsername: nextSavedUsername,
        effectiveUsername: nextSavedUsername,
        hasSavedCredentials: nextHasSaved,
        accountState: nextHasSaved ? 'offline_ready' : 'logged_out',
        statusMessage: nextStatusMessage,
        autoLoginBlockedUntil: nextBlockedUntil,
        ddosBlockedUntil: nextDdosBlockedUntil,
        lastConnectedAt: nextLastConnectedAt,
        version: standbyVersion,
      };
      notifyListeners(standbySnapshot);
    }
    return [...normalized];
  },

  async handleAppResume() {
    // Keepalive-only: if the BBS engine was never loaded, there is no open socket.
    if (!loadedSession) return;
    return loadedSession.handleAppResume();
  },

  async tryDailyAutoLogin(opts) {
    if (!isNativeApp()) return false;
    if (standbyPendingRemoveCount > 0) return false;
    if (opts?.isForeground && !opts.isForeground()) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
    if (inFlightDailyAutoLogin) return inFlightDailyAutoLogin;

    if (loadedSession) {
      const snap = loadedSession.getSnapshot();
      const targetUser = snap.hasSavedCredentials ? snap.savedUsername : null;
      if (snap.accountState !== 'offline_ready' || !targetUser) return false;
      const now = Date.now();
      if (!evaluateDailyAutoLogin(readDailyLoginState(now), targetUser, now).eligible) {
        return false;
      }
      const pending = loadedSession
        .tryDailyAutoLogin(opts)
        .catch(() => false)
        .finally(() => {
          if (inFlightDailyAutoLogin === pending) {
            inFlightDailyAutoLogin = null;
          }
        });
      inFlightDailyAutoLogin = pending;
      return pending;
    }

    // Pure sync pre-check before touching the lazy `bbs-core` chunk or Keychain/Keystore.
    if (
      standbyAutoLoginSuppressed ||
      standbyExplicitAuthCount > 0 ||
      pendingDisconnectBeforeLoad !== null
    ) {
      return false;
    }
    const snap = ensureStandbySnapshot();
    const targetUser = snap.hasSavedCredentials ? snap.savedUsername : null;
    if (
      snap.accountState !== 'offline_ready' ||
      !targetUser ||
      snap.status === 'needs_2fa' ||
      snap.status === 'needs_kick_confirm'
    ) {
      return false;
    }
    const now = Date.now();
    if (readPersistedBlockedUntil(targetUser, now) !== null) return false;
    if (!evaluateDailyAutoLogin(readDailyLoginState(now), targetUser, now).eligible) {
      return false;
    }

    const epoch = standbyAuthEpoch;
    const authSeq = standbyPendingAuthSeq;
    const dailySeq = standbyDailyAuthSeq;
    const pending = (async () => {
      // Do NOT set `pendingAuthSuppressesDisconnect = true`: a concurrent manual logout
      // during chunk load must still replay cleanly and abort this silent check-in.
      const session = await loadBbsSession();
      if (
        epoch !== standbyAuthEpoch ||
        authSeq !== standbyPendingAuthSeq ||
        dailySeq !== standbyDailyAuthSeq ||
        standbyExplicitAuthCount > 0 ||
        standbyPendingRemoveCount > 0 ||
        standbyAutoLoginSuppressed ||
        (opts?.isForeground && !opts.isForeground()) ||
        (typeof navigator !== 'undefined' && navigator.onLine === false)
      ) {
        return false;
      }
      const afterSnap = session.getSnapshot();
      if (
        afterSnap.accountState !== 'offline_ready' ||
        !afterSnap.hasSavedCredentials ||
        !afterSnap.savedUsername ||
        afterSnap.savedUsername.trim().toLowerCase() !== targetUser.trim().toLowerCase()
      ) {
        return false;
      }
      return session.tryDailyAutoLogin(opts);
    })()
      .catch(() => false)
      .finally(() => {
        if (inFlightDailyAutoLogin === pending) {
          inFlightDailyAutoLogin = null;
        }
      });
    inFlightDailyAutoLogin = pending;
    return pending;
  },

  disconnect(clearSavedCredentials = false) {
    // Always invalidate pre-load continuations still queued in the loadBbsSession() microtask gap.
    standbyAuthEpoch += 1;
    standbyPendingAuthSeq += 1;
    standbyExplicitAuthCount = 0;
    pendingAuthSuppressesDisconnect = false;
    if (loadedSession) {
      loadedSession.disconnect(clearSavedCredentials);
      return;
    }
    standbyAutoLoginSuppressed = true;
    // Always queue disconnect replay so `autoLoginSuppressed` is carried over whenever
    // `bbs-core` is lazily imported later (unless superseded by an explicit login action).
    pendingDisconnectBeforeLoad = {
      clearSavedCredentials: Boolean(
        pendingDisconnectBeforeLoad?.clearSavedCredentials || clearSavedCredentials,
      ),
    };
    const snap = ensureStandbySnapshot();
    const hadIdentity =
      snap.hasSavedCredentials ||
      snap.savedUsername !== null ||
      (clearSavedCredentials && snap.savedAccounts.length > 0);
    writeStorageItem(SAVED_USER_STORAGE_KEY, null);
    let nextAccounts = snap.savedAccounts;
    if (clearSavedCredentials) {
      nextAccounts = [];
      standbyCooldownRaw = null;
      standbyCooldownClampNow = null;
      writeStorageItem(SAVED_ACCOUNTS_STORAGE_KEY, null);
      writeStorageItem(LEGACY_LOGIN_COOLDOWN_STORAGE_KEY, null);
      writeStorageItem(LOGIN_COOLDOWN_STORAGE_KEY, null);
      writeStorageItem(AUTO_LOGIN_GUARD_STORAGE_KEY, null);
      clearAllDailyLoginState();
      if (isNativeApp()) {
        PttNative.clearCredentials().catch(() => {});
      }
    } else if (isNativeApp()) {
      // Match PttBbsSession.disconnect: deactivate unconditionally even before initial
      // `refreshSavedAccounts()` finishes hydrating `savedUsername` from Keychain/Keystore.
      PttNative.clearCredentials({ deactivateOnly: true }).catch(() => {});
    }
    if (hadIdentity || snap.autoLoginBlockedUntil !== null || (snap.ddosBlockedUntil ?? null) !== null) {
      standbyVersion += 1;
      standbySnapshot = {
        ...snap,
        savedUsername: null,
        effectiveUsername: null,
        savedAccounts: nextAccounts,
        hasSavedCredentials: false,
        accountState: 'logged_out',
        statusMessage: DISCONNECTED_STATUS_MESSAGE,
        lastError: null,
        autoLoginBlockedUntil: null,
        ddosBlockedUntil: null,
        lastConnectedAt: null,
        version: standbyVersion,
      };
      notifyListeners(standbySnapshot);
    }
  },

  getCachedFavorites() {
    return loadedSession ? loadedSession.getCachedFavorites() : null;
  },

  getCachedFavoriteTree() {
    return loadedSession ? loadedSession.getCachedFavoriteTree() : null;
  },

  getCachedMailList() {
    return loadedSession ? loadedSession.getCachedMailList() : { mails: [], updatedAt: 0 };
  },

  getCachedMailDetail(index) {
    return loadedSession ? loadedSession.getCachedMailDetail(index) : null;
  },

  getCachedBoardPushAttrs(board) {
    return loadedSession ? loadedSession.getCachedBoardPushAttrs(board) : null;
  },

  markCachedMailRead(index) {
    loadedSession?.markCachedMailRead(index);
  },

  cancelPendingAuth() {
    standbyPendingAuthSeq += 1;
    standbyExplicitAuthCount = 0;
    pendingAuthSuppressesDisconnect = false;
    if (loadedSession) {
      loadedSession.cancelPendingAuth();
      return;
    }
  },

  async login(...args) {
    return runExplicitAuthAction((session) => session.login(...args));
  },

  async reconnectNow(...args) {
    const session = await loadForReconnectAction();
    if (!session) return false;
    return session.reconnectNow(...args);
  },

  async respondKickDuplicate(...args) {
    if (loadedSession) return loadedSession.respondKickDuplicate(...args);
    const epoch = standbyAuthEpoch;
    const session = await loadBbsSession();
    if (epoch !== standbyAuthEpoch) throw new Error('登入已取消');
    return session.respondKickDuplicate(...args);
  },

  async submit2faCode(...args) {
    if (loadedSession) return loadedSession.submit2faCode(...args);
    const epoch = standbyAuthEpoch;
    const session = await loadBbsSession();
    if (epoch !== standbyAuthEpoch) throw new Error('登入已取消');
    return session.submit2faCode(...args);
  },

  async loginSavedAccount(...args) {
    return runExplicitAuthAction((session) => session.loginSavedAccount(...args));
  },

  async switchAccount(...args) {
    return runExplicitAuthAction((session) => session.switchAccount(...args));
  },

  async removeSavedAccount(...args) {
    // Bump the daily-auto-login sequence BEFORE checking `loadedSession` so a pending
    // cold-load `tryDailyAutoLogin` in the microtask gap right after `loadedSession`
    // is assigned cannot race ahead of removal, without cancelling unrelated explicit
    // `reconnectNow()` / `login()` calls.
    standbyDailyAuthSeq += 1;
    if (loadedSession) return loadedSession.removeSavedAccount(...args);
    standbyPendingRemoveCount += 1;
    try {
      const epoch = standbyAuthEpoch;
      const session = await loadBbsSession();
      if (epoch !== standbyAuthEpoch) throw new Error('操作已取消');
      const removal = session.removeSavedAccount(...args);
      return await removal;
    } finally {
      standbyPendingRemoveCount = Math.max(0, standbyPendingRemoveCount - 1);
    }
  },

  async fetchFavoriteTree(...args) {
    return (await loadForQueuedAction()).fetchFavoriteTree(...args);
  },

  async addFavoriteBoard(...args) {
    return (await loadForQueuedAction()).addFavoriteBoard(...args);
  },

  async removeFavoriteBoard(...args) {
    return (await loadForQueuedAction()).removeFavoriteBoard(...args);
  },

  async moveFavoriteBoard(...args) {
    return (await loadForQueuedAction()).moveFavoriteBoard(...args);
  },

  async addFavoriteSeparator(...args) {
    return (await loadForQueuedAction()).addFavoriteSeparator(...args);
  },

  async removeFavoriteSeparator(...args) {
    return (await loadForQueuedAction()).removeFavoriteSeparator(...args);
  },

  async fetchArticleTailPushes(...args) {
    return (await loadForQueuedAction()).fetchArticleTailPushes(...args);
  },

  async postArticle(...args) {
    return (await loadForQueuedAction()).postArticle(...args);
  },

  async replyArticle(...args) {
    return (await loadForQueuedAction()).replyArticle(...args);
  },

  async editArticle(...args) {
    return (await loadForQueuedAction()).editArticle(...args);
  },

  async deleteArticle(...args) {
    return (await loadForQueuedAction()).deleteArticle(...args);
  },

  async pushArticle(...args) {
    return (await loadForQueuedAction()).pushArticle(...args);
  },

  async editMyComment(...args) {
    return (await loadForQueuedAction()).editMyComment(...args);
  },

  async deleteMyComment(...args) {
    return (await loadForQueuedAction()).deleteMyComment(...args);
  },

  async rateArticle(...args) {
    return (await loadForQueuedAction()).rateArticle(...args);
  },

  async fetchArticleRatingDetails(...args) {
    return (await loadForQueuedAction()).fetchArticleRatingDetails(...args);
  },

  async fetchMailList(...args) {
    return (await loadForQueuedAction()).fetchMailList(...args);
  },

  async fetchOlderMails(...args) {
    return (await loadForQueuedAction()).fetchOlderMails(...args);
  },

  async fetchMailDetail(...args) {
    return (await loadForQueuedAction()).fetchMailDetail(...args);
  },

  async sendMail(...args) {
    return (await loadForQueuedAction()).sendMail(...args);
  },

  async deleteMail(...args) {
    return (await loadForQueuedAction()).deleteMail(...args);
  },
};

export function __resetBbsSessionProxyForTests(): void {
  unsubscribeLoaded?.();
  unsubscribeLoaded = null;
  loadedSession = null;
  loadingPromise = null;
  pendingAllowOver18 = null;
  pendingDisconnectBeforeLoad = null;
  pendingAuthSuppressesDisconnect = false;
  standbyAutoLoginSuppressed = false;
  standbySnapshot = null;
  standbyVersion = 0;
  standbyAuthEpoch = 0;
  standbyPendingAuthSeq = 0;
  standbyDailyAuthSeq = 0;
  standbyExplicitAuthCount = 0;
  standbyPendingRemoveCount = 0;
  standbyCooldownRaw = null;
  standbyCooldownClampNow = null;
  inFlightDailyAutoLogin = null;
  listeners.clear();
}

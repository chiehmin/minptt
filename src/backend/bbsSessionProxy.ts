import type { BbsSnapshot, PttBbsSession } from '../bbs/session';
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

let loadedSession: PttBbsSession | null = null;
let loadingPromise: Promise<PttBbsSession> | null = null;
let unsubscribeLoaded: (() => void) | null = null;
let pendingAllowOver18: boolean | null = null;
let pendingDisconnectBeforeLoad: { clearSavedCredentials: boolean } | null = null;
let standbySnapshot: BbsSnapshot | null = null;
let standbyVersion = 0;
let standbyAuthEpoch = 0;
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
    autoLoginBlockedUntil: null,
    version: standbyVersion,
  };
}

function ensureStandbySnapshot(): BbsSnapshot {
  if (!standbySnapshot) {
    standbySnapshot = buildInitialStandbySnapshot();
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
      const pendingDisconnect = pendingDisconnectBeforeLoad;
      pendingDisconnectBeforeLoad = null;
      if (pendingDisconnect) {
        session.disconnect(pendingDisconnect.clearSavedCredentials);
      }
      if (listeners.size > 0) {
        attachLoadedSubscription(session);
        notifyListeners(session.getSnapshot());
      }
      return session;
    })
    .catch((err) => {
      if (loadingPromise === promise) {
        loadingPromise = null;
      }
      throw err;
    });
  loadingPromise = promise;
  return promise;
}

async function loadForAuthAction(): Promise<PttBbsSession> {
  pendingDisconnectBeforeLoad = null;
  return loadBbsSession();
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

    if (activeUser) {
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

  disconnect(clearSavedCredentials = false) {
    if (loadedSession) {
      loadedSession.disconnect(clearSavedCredentials);
      return;
    }
    standbyAuthEpoch += 1;
    if (loadingPromise) {
      pendingDisconnectBeforeLoad = { clearSavedCredentials };
    }
    const snap = ensureStandbySnapshot();
    const hadIdentity =
      snap.hasSavedCredentials ||
      snap.savedUsername !== null ||
      (clearSavedCredentials && snap.savedAccounts.length > 0);
    writeStorageItem(SAVED_USER_STORAGE_KEY, null);
    let nextAccounts = snap.savedAccounts;
    if (clearSavedCredentials) {
      nextAccounts = [];
      writeStorageItem(SAVED_ACCOUNTS_STORAGE_KEY, null);
      writeStorageItem(LEGACY_LOGIN_COOLDOWN_STORAGE_KEY, null);
      writeStorageItem(LOGIN_COOLDOWN_STORAGE_KEY, null);
      writeStorageItem(AUTO_LOGIN_GUARD_STORAGE_KEY, null);
      if (isNativeApp()) {
        PttNative.clearCredentials().catch(() => {});
      }
    } else if (isNativeApp() && hadIdentity) {
      PttNative.clearCredentials({ deactivateOnly: true }).catch(() => {});
    }
    if (hadIdentity) {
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

  markCachedMailRead(index) {
    loadedSession?.markCachedMailRead(index);
  },

  async login(...args) {
    return (await loadForAuthAction()).login(...args);
  },

  async reconnectNow(...args) {
    return (await loadForAuthAction()).reconnectNow(...args);
  },

  async respondKickDuplicate(...args) {
    return (await loadBbsSession()).respondKickDuplicate(...args);
  },

  async submit2faCode(...args) {
    return (await loadBbsSession()).submit2faCode(...args);
  },

  async loginSavedAccount(...args) {
    return (await loadForAuthAction()).loginSavedAccount(...args);
  },

  async switchAccount(...args) {
    return (await loadForAuthAction()).switchAccount(...args);
  },

  async removeSavedAccount(...args) {
    return (await loadBbsSession()).removeSavedAccount(...args);
  },

  async fetchFavoriteTree(...args) {
    return (await loadBbsSession()).fetchFavoriteTree(...args);
  },

  async addFavoriteBoard(...args) {
    return (await loadBbsSession()).addFavoriteBoard(...args);
  },

  async removeFavoriteBoard(...args) {
    return (await loadBbsSession()).removeFavoriteBoard(...args);
  },

  async moveFavoriteBoard(...args) {
    return (await loadBbsSession()).moveFavoriteBoard(...args);
  },

  async addFavoriteSeparator(...args) {
    return (await loadBbsSession()).addFavoriteSeparator(...args);
  },

  async removeFavoriteSeparator(...args) {
    return (await loadBbsSession()).removeFavoriteSeparator(...args);
  },

  async fetchArticleTailPushes(...args) {
    return (await loadBbsSession()).fetchArticleTailPushes(...args);
  },

  async postArticle(...args) {
    return (await loadBbsSession()).postArticle(...args);
  },

  async replyArticle(...args) {
    return (await loadBbsSession()).replyArticle(...args);
  },

  async editArticle(...args) {
    return (await loadBbsSession()).editArticle(...args);
  },

  async deleteArticle(...args) {
    return (await loadBbsSession()).deleteArticle(...args);
  },

  async pushArticle(...args) {
    return (await loadBbsSession()).pushArticle(...args);
  },

  async editMyComment(...args) {
    return (await loadBbsSession()).editMyComment(...args);
  },

  async deleteMyComment(...args) {
    return (await loadBbsSession()).deleteMyComment(...args);
  },

  async rateArticle(...args) {
    return (await loadBbsSession()).rateArticle(...args);
  },

  async fetchArticleRatingDetails(...args) {
    return (await loadBbsSession()).fetchArticleRatingDetails(...args);
  },

  async fetchMailList(...args) {
    return (await loadBbsSession()).fetchMailList(...args);
  },

  async fetchOlderMails(...args) {
    return (await loadBbsSession()).fetchOlderMails(...args);
  },

  async fetchMailDetail(...args) {
    return (await loadBbsSession()).fetchMailDetail(...args);
  },

  async sendMail(...args) {
    return (await loadBbsSession()).sendMail(...args);
  },

  async deleteMail(...args) {
    return (await loadBbsSession()).deleteMail(...args);
  },
};

export function __resetBbsSessionProxyForTests(): void {
  unsubscribeLoaded?.();
  unsubscribeLoaded = null;
  loadedSession = null;
  loadingPromise = null;
  pendingAllowOver18 = null;
  pendingDisconnectBeforeLoad = null;
  standbySnapshot = null;
  standbyVersion = 0;
  standbyAuthEpoch = 0;
  listeners.clear();
}

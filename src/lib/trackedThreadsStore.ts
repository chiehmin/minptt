import { useSyncExternalStore } from 'react';
import type { ArticleDetail } from '../../shared/types';
import { isValidArticleId, isValidBoardName } from '../../shared/aid';
import {
  fetchArticleDetail,
  hasNativePollingSession,
  pollArticlePushesOnce,
  type PollArticlePushesResult,
} from '../api/pttApi';
import { isAbortError } from '../api/http';
import { isDemoMode } from './demoMode';
import { isNativeApp } from '../native/pttNative';
import {
  applyDeltaToTrackedThread,
  applyDetailToTrackedThread,
  countBadgeUnreadThreads,
  getTrackedThreadKey,
  isArticleNotFoundError,
  loadPersistedTrackedMap,
  mergeTrackedSource,
  normalizeMyFloors,
  normalizeTrackedArticleId,
  pruneTrackedThreads,
  savePersistedTrackedMap,
  sortTrackedThreads,
  TRACKED_GUEST_OWNER_KEY,
  type TrackedThread,
  type TrackedThreadsBadgeSummary,
  type TrackedThreadSource,
} from './trackedThreads';

export const TRACKED_GLOBAL_COOLDOWN_MS = 10 * 60 * 1000;
export const TRACKED_THREAD_COOLDOWN_MS = 5 * 60 * 1000;
export const TRACKED_AUTO_CONCURRENCY = 1;
export const TRACKED_MANUAL_CONCURRENCY = 2;
export const TRACKED_MAX_AUTO_CHECK = 10;
export const TRACKED_MAX_MANUAL_CHECK = 30;
export const TRACKED_AUTO_ACTIVE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const TRACKED_AUTO_YIELD_MS = 150;
export const TRACKED_RESUME_DELAY_MS = 2_500;

export interface TrackedThreadsSnapshot {
  threads: readonly TrackedThread[];
  checking: boolean;
  checkingManual: boolean;
  lastCheckedAt: number;
  badge: TrackedThreadsBadgeSummary;
}

interface InFlightCheckEntry {
  promise: Promise<CheckTrackedResult>;
  force: boolean;
  over18Confirmed: boolean;
  controller: AbortController;
}

export interface UpsertTrackedInput {
  board: string;
  articleId: string;
  title: string;
  author: string;
  date?: string;
  source: TrackedThreadSource;
  lastSeenFloor?: number;
  latestKnownFloor?: number;
  latestKnownPushCount?: number;
  myFloors?: readonly number[];
  now?: number;
}

export interface CheckTrackedOptions {
  over18Confirmed: boolean;
  force?: boolean;
  activeArticleKey?: string | null;
  signal?: AbortSignal;
  now?: number;
  /** Inter-item yield delay (ms) during auto checks; defaults to `TRACKED_AUTO_YIELD_MS` (0 when `force`). */
  yieldMs?: number;
  /** Test seam for deterministic HTTPS check verification without hitting the network. */
  deps?: {
    fetchDetail: typeof fetchArticleDetail;
    pollOnce: (params: Parameters<typeof pollArticlePushesOnce>[0]) => Promise<PollArticlePushesResult>;
    hasPollingSession: (board: string, articleId: string, over18?: boolean) => boolean;
    isNative: () => boolean;
    isDemo: () => boolean;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  };
}

export interface CheckTrackedResult {
  checkedCount: number;
  updatedCount: number;
  skippedByCooldown: boolean;
}

const EMPTY_THREADS: readonly TrackedThread[] = Object.freeze([]);
const EMPTY_BADGE: TrackedThreadsBadgeSummary = Object.freeze({
  totalUnreadPushes: 0,
  unreadThreadCount: 0,
  hasReplyToMe: false,
});

function ownerKeyToUsernameLower(ownerKey: string): string {
  return ownerKey && ownerKey !== TRACKED_GUEST_OWNER_KEY ? ownerKey.trim().toLowerCase() : '';
}

function normalizeActiveKey(raw?: string | null): string | null {
  if (!raw) return null;
  const sep = raw.indexOf(':');
  if (sep <= 0) return null;
  return getTrackedThreadKey(raw.slice(0, sep), raw.slice(sep + 1));
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

class TrackedThreadsStore {
  private hydrated = false;
  private epoch = 0;
  private seededDemoOwners = new Set<string>();
  private byOwner: Record<string, TrackedThread[]> = Object.create(null) as Record<
    string,
    TrackedThread[]
  >;
  private checkingOwners = new Set<string>();
  private lastGlobalCheckByOwner = new Map<string, number>();
  private inFlightByOwner = new Map<string, InFlightCheckEntry>();
  private snapshotCache = new Map<string, TrackedThreadsSnapshot>();
  private badgeCache = new Map<string, TrackedThreadsBadgeSummary>();
  private listeners = new Set<() => void>();

  private isEphemeralDemoMode(): boolean {
    return isDemoMode() && !isNativeApp();
  }

  private persistIfAllowed(ownerKey: string, now: number): void {
    if (this.isEphemeralDemoMode() || this.seededDemoOwners.has(ownerKey)) {
      return;
    }
    if (this.seededDemoOwners.size === 0) {
      savePersistedTrackedMap(this.byOwner, now);
      return;
    }
    const filtered = Object.create(null) as Record<string, TrackedThread[]>;
    for (const [key, list] of Object.entries(this.byOwner)) {
      if (!this.seededDemoOwners.has(key)) {
        filtered[key] = list;
      }
    }
    savePersistedTrackedMap(filtered, now);
  }

  private ensureHydrated(): void {
    if (this.hydrated) return;
    this.hydrated = true;
    this.byOwner = this.isEphemeralDemoMode()
      ? (Object.create(null) as Record<string, TrackedThread[]>)
      : loadPersistedTrackedMap();
  }

  private emit(ownerKey?: string): void {
    if (ownerKey) {
      this.snapshotCache.delete(ownerKey);
    } else {
      this.snapshotCache.clear();
    }
    for (const listener of this.listeners) {
      listener();
    }
  }

  private commitOwner(ownerKey: string, nextList: TrackedThread[], now: number): void {
    const sorted = sortTrackedThreads(pruneTrackedThreads(nextList, now));
    if (sorted.length === 0) {
      delete this.byOwner[ownerKey];
    } else {
      this.byOwner[ownerKey] = sorted;
    }
    this.persistIfAllowed(ownerKey, now);
    this.emit(ownerKey);
  }

  /**
   * Seeds sample tracked threads strictly in-memory for the read-only Web Demo when the owner has
   * no threads yet (and has not already been seeded in this page session unless `force: true`).
   * Never reads from or writes to `localStorage`, even after opening or mutating a demo thread.
   */
  seedDemoThreads(
    ownerKey: string,
    threads: readonly TrackedThread[],
    opts?: { force?: boolean; now?: number },
  ): boolean {
    this.ensureHydrated();
    if (!ownerKey || threads.length === 0) return false;
    const existing = this.byOwner[ownerKey];
    if (!opts?.force && (this.seededDemoOwners.has(ownerKey) || (existing && existing.length > 0))) {
      return false;
    }
    this.seededDemoOwners.add(ownerKey);
    const now = opts?.now ?? Date.now();
    this.byOwner[ownerKey] = sortTrackedThreads(pruneTrackedThreads([...threads], now));
    this.emit(ownerKey);
    return true;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot(ownerKey: string): TrackedThreadsSnapshot {
    this.ensureHydrated();
    const cached = this.snapshotCache.get(ownerKey);
    if (cached) return cached;
    const threads = this.byOwner[ownerKey] ?? EMPTY_THREADS;
    const inFlight = this.inFlightByOwner.get(ownerKey);
    const computedBadge = threads.length > 0 ? countBadgeUnreadThreads(threads) : EMPTY_BADGE;
    const prevBadge = this.badgeCache.get(ownerKey);
    const badge =
      prevBadge &&
      prevBadge.totalUnreadPushes === computedBadge.totalUnreadPushes &&
      prevBadge.unreadThreadCount === computedBadge.unreadThreadCount &&
      prevBadge.hasReplyToMe === computedBadge.hasReplyToMe
        ? prevBadge
        : computedBadge;
    this.badgeCache.set(ownerKey, badge);
    const snap: TrackedThreadsSnapshot = {
      threads,
      checking: this.checkingOwners.has(ownerKey),
      checkingManual: Boolean(inFlight?.force),
      lastCheckedAt: this.lastGlobalCheckByOwner.get(ownerKey) ?? 0,
      badge,
    };
    this.snapshotCache.set(ownerKey, snap);
    return snap;
  }

  getThread(ownerKey: string, board: string, articleId: string): TrackedThread | undefined {
    this.ensureHydrated();
    const list = this.byOwner[ownerKey];
    if (!list || list.length === 0) return undefined;
    const key = getTrackedThreadKey(board, articleId);
    return list.find((t) => getTrackedThreadKey(t.board, t.articleId) === key);
  }

  isTracked(ownerKey: string, board: string, articleId: string): boolean {
    return this.getThread(ownerKey, board, articleId) !== undefined;
  }

  upsert(ownerKey: string, input: UpsertTrackedInput): TrackedThread | null {
    this.ensureHydrated();
    const board = input.board.trim();
    const articleId = normalizeTrackedArticleId(input.articleId);
    if (!board || !isValidBoardName(board) || !articleId || !isValidArticleId(articleId)) {
      return null;
    }
    const now = input.now ?? Date.now();
    const key = getTrackedThreadKey(board, articleId);
    const list = this.byOwner[ownerKey] ?? [];
    const idx = list.findIndex((t) => getTrackedThreadKey(t.board, t.articleId) === key);
    const prev = idx >= 0 ? list[idx] : undefined;

    const incomingSeen =
      input.lastSeenFloor !== undefined && Number.isFinite(input.lastSeenFloor)
        ? Math.max(0, Math.floor(input.lastSeenFloor))
        : 0;
    const incomingKnown =
      input.latestKnownFloor !== undefined && Number.isFinite(input.latestKnownFloor)
        ? Math.max(incomingSeen, Math.floor(input.latestKnownFloor))
        : incomingSeen;

    const lastSeenFloor = prev ? Math.max(prev.lastSeenFloor, incomingSeen) : incomingSeen;
    const latestKnownFloor = prev
      ? Math.max(prev.latestKnownFloor, incomingKnown, lastSeenFloor)
      : incomingKnown;
    const unreadCount = Math.max(0, latestKnownFloor - lastSeenFloor);
    const myFloors = normalizeMyFloors([
      ...(prev?.myFloors ?? []),
      ...(input.myFloors ?? []),
    ]);

    const incomingPushCount =
      input.latestKnownPushCount !== undefined && Number.isFinite(input.latestKnownPushCount)
        ? Math.max(0, Math.floor(input.latestKnownPushCount))
        : undefined;
    const latestKnownPushCount =
      incomingPushCount !== undefined ? incomingPushCount : prev?.latestKnownPushCount;

    const next: TrackedThread = {
      board: prev?.board || board,
      articleId: prev?.articleId || articleId,
      title: input.title.trim() || prev?.title || '(無標題)',
      author: input.author.trim() || prev?.author || '',
      date: input.date?.trim() || prev?.date || '',
      source: prev ? mergeTrackedSource(prev.source, input.source) : input.source,
      lastSeenFloor,
      latestKnownFloor,
      ...(latestKnownPushCount !== undefined ? { latestKnownPushCount } : {}),
      unreadCount,
      myFloors,
      hasReplyToMe: unreadCount > 0 ? Boolean(prev?.hasReplyToMe) : false,
      firstReplyFloor: unreadCount > 0 ? (prev?.firstReplyFloor ?? null) : null,
      hasOpReply: unreadCount > 0 ? Boolean(prev?.hasOpReply) : false,
      firstOpReplyFloor: unreadCount > 0 ? (prev?.firstOpReplyFloor ?? null) : null,
      ...(prev?.requiresOver18 ? { requiresOver18: true } : {}),
      ...(prev?.pinned ? { pinned: true } : {}),
      ...(prev?.muted ? { muted: true } : {}),
      ...(prev?.deleted ? { deleted: true } : {}),
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
      lastCheckedAt: prev?.lastCheckedAt ?? 0,
    };

    const nextList = idx >= 0 ? list.map((t, i) => (i === idx ? next : t)) : [next, ...list];
    this.commitOwner(ownerKey, nextList, now);
    return next;
  }

  remove(ownerKey: string, board: string, articleId: string, now = Date.now()): boolean {
    this.ensureHydrated();
    const list = this.byOwner[ownerKey];
    if (!list || list.length === 0) return false;
    const key = getTrackedThreadKey(board, articleId);
    const filtered = list.filter((t) => getTrackedThreadKey(t.board, t.articleId) !== key);
    if (filtered.length === list.length) return false;
    this.commitOwner(ownerKey, filtered, now);
    return true;
  }

  toggleManual(
    ownerKey: string,
    input: Omit<UpsertTrackedInput, 'source'>,
  ): { tracked: boolean; thread: TrackedThread | null } {
    if (this.isTracked(ownerKey, input.board, input.articleId)) {
      this.remove(ownerKey, input.board, input.articleId, input.now);
      return { tracked: false, thread: null };
    }
    const thread = this.upsert(ownerKey, { ...input, source: 'manual' });
    return { tracked: Boolean(thread), thread };
  }

  recordOwnPost(
    ownerKey: string,
    input: { board: string; articleId: string; title: string; author: string; date?: string },
    now = Date.now(),
  ): TrackedThread | null {
    return this.upsert(ownerKey, {
      ...input,
      source: 'auto_post',
      lastSeenFloor: 0,
      latestKnownFloor: 0,
      now,
    });
  }

  recordOwnPush(
    ownerKey: string,
    input: {
      board: string;
      articleId: string;
      title: string;
      author: string;
      date?: string;
      committedFloors: readonly number[];
      currentMaxFloor: number;
    },
    now = Date.now(),
  ): TrackedThread | null {
    return this.upsert(ownerKey, {
      board: input.board,
      articleId: input.articleId,
      title: input.title,
      author: input.author,
      date: input.date,
      source: 'auto_push',
      lastSeenFloor: input.currentMaxFloor,
      latestKnownFloor: input.currentMaxFloor,
      myFloors: input.committedFloors,
      now,
    });
  }

  /**
   * Synchronizes an already-tracked article when opened or refreshed in `ArticleReader`:
   * reconciles `myFloors` against authoritative pushes, updates title/author, and clears unreads.
   */
  syncOpenedArticle(ownerKey: string, detail: ArticleDetail, now = Date.now()): boolean {
    this.ensureHydrated();
    const list = this.byOwner[ownerKey];
    if (!list || list.length === 0) return false;
    const key = getTrackedThreadKey(detail.board, detail.id);
    const idx = list.findIndex((t) => getTrackedThreadKey(t.board, t.articleId) === key);
    if (idx < 0) return false;
    const prev = list[idx];
    const next = applyDetailToTrackedThread(prev, detail, ownerKeyToUsernameLower(ownerKey), {
      markRead: true,
      now,
    });
    if (
      prev.lastSeenFloor === next.lastSeenFloor &&
      prev.latestKnownFloor === next.latestKnownFloor &&
      prev.latestKnownPushCount === next.latestKnownPushCount &&
      prev.unreadCount === next.unreadCount &&
      prev.title === next.title &&
      prev.author === next.author &&
      prev.hasReplyToMe === next.hasReplyToMe &&
      prev.firstReplyFloor === next.firstReplyFloor &&
      prev.hasOpReply === next.hasOpReply &&
      prev.firstOpReplyFloor === next.firstOpReplyFloor &&
      Boolean(prev.deleted) === Boolean(next.deleted) &&
      Boolean(prev.requiresOver18) === Boolean(next.requiresOver18) &&
      prev.myFloors.length === next.myFloors.length &&
      prev.myFloors.every((f, i) => f === next.myFloors[i])
    ) {
      return false;
    }
    this.commitOwner(ownerKey, list.map((t, i) => (i === idx ? next : t)), now);
    return true;
  }

  markRead(ownerKey: string, board: string, articleId: string, now = Date.now()): void {
    this.ensureHydrated();
    const list = this.byOwner[ownerKey];
    if (!list) return;
    const key = getTrackedThreadKey(board, articleId);
    let changed = false;
    const nextList = list.map((t) => {
      if (getTrackedThreadKey(t.board, t.articleId) !== key) return t;
      if (t.unreadCount === 0 && !t.hasReplyToMe && !t.hasOpReply) return t;
      changed = true;
      return {
        ...t,
        lastSeenFloor: Math.max(t.lastSeenFloor, t.latestKnownFloor),
        unreadCount: 0,
        hasReplyToMe: false,
        firstReplyFloor: null,
        hasOpReply: false,
        firstOpReplyFloor: null,
      };
    });
    if (changed) this.commitOwner(ownerKey, nextList, now);
  }

  markAllRead(ownerKey: string, now = Date.now()): void {
    this.ensureHydrated();
    const list = this.byOwner[ownerKey];
    if (!list || list.length === 0) return;
    let changed = false;
    const nextList = list.map((t) => {
      if (t.unreadCount === 0 && !t.hasReplyToMe && !t.hasOpReply) return t;
      changed = true;
      return {
        ...t,
        lastSeenFloor: Math.max(t.lastSeenFloor, t.latestKnownFloor),
        unreadCount: 0,
        hasReplyToMe: false,
        firstReplyFloor: null,
        hasOpReply: false,
        firstOpReplyFloor: null,
      };
    });
    if (changed) this.commitOwner(ownerKey, nextList, now);
  }

  togglePinned(ownerKey: string, board: string, articleId: string, now = Date.now()): void {
    this.ensureHydrated();
    const list = this.byOwner[ownerKey];
    if (!list) return;
    const key = getTrackedThreadKey(board, articleId);
    let changed = false;
    const nextList = list.map((t) => {
      if (getTrackedThreadKey(t.board, t.articleId) !== key) return t;
      changed = true;
      if (t.pinned) {
        const { pinned: _removed, ...rest } = t;
        return rest;
      }
      return { ...t, pinned: true };
    });
    if (changed) this.commitOwner(ownerKey, nextList, now);
  }

  toggleMuted(ownerKey: string, board: string, articleId: string, now = Date.now()): void {
    this.ensureHydrated();
    const list = this.byOwner[ownerKey];
    if (!list) return;
    const key = getTrackedThreadKey(board, articleId);
    let changed = false;
    const nextList = list.map((t) => {
      if (getTrackedThreadKey(t.board, t.articleId) !== key) return t;
      changed = true;
      if (t.muted) {
        const { muted: _removed, ...rest } = t;
        return rest;
      }
      return { ...t, muted: true };
    });
    if (changed) this.commitOwner(ownerKey, nextList, now);
  }

  markDeleted(ownerKey: string, board: string, articleId: string, now = Date.now()): void {
    this.ensureHydrated();
    const list = this.byOwner[ownerKey];
    if (!list) return;
    const key = getTrackedThreadKey(board, articleId);
    let changed = false;
    const nextList = list.map((t) => {
      if (getTrackedThreadKey(t.board, t.articleId) !== key) return t;
      if (t.deleted) return t;
      changed = true;
      return {
        ...t,
        deleted: true,
        lastCheckedAt: now,
      };
    });
    if (changed) this.commitOwner(ownerKey, nextList, now);
  }

  async checkForUpdates(
    ownerKey: string,
    opts: CheckTrackedOptions,
  ): Promise<CheckTrackedResult> {
    this.ensureHydrated();
    const deps: NonNullable<CheckTrackedOptions['deps']> = opts.deps ?? {
      fetchDetail: fetchArticleDetail,
      pollOnce: pollArticlePushesOnce,
      hasPollingSession: hasNativePollingSession,
      isNative: isNativeApp,
      isDemo: isDemoMode,
    };
    if (!deps.isNative() && deps.isDemo()) {
      return { checkedCount: 0, updatedCount: 0, skippedByCooldown: false };
    }
    if (opts.signal?.aborted) {
      return { checkedCount: 0, updatedCount: 0, skippedByCooldown: false };
    }
    const force = Boolean(opts.force);
    const existing = this.inFlightByOwner.get(ownerKey);
    if (
      existing &&
      (!force || existing.force) &&
      existing.over18Confirmed === opts.over18Confirmed
    ) {
      return existing.promise;
    }

    const list = this.byOwner[ownerKey];
    if (!list || list.length === 0) {
      return { checkedCount: 0, updatedCount: 0, skippedByCooldown: false };
    }

    const now = opts.now ?? Date.now();
    const lastGlobal = this.lastGlobalCheckByOwner.get(ownerKey) ?? 0;
    if (!force && lastGlobal > 0 && now - lastGlobal < TRACKED_GLOBAL_COOLDOWN_MS) {
      return { checkedCount: 0, updatedCount: 0, skippedByCooldown: true };
    }

    const activeKey = normalizeActiveKey(opts.activeArticleKey);
    const limit = force ? TRACKED_MAX_MANUAL_CHECK : TRACKED_MAX_AUTO_CHECK;
    const ordered = sortTrackedThreads(list);
    const candidates: TrackedThread[] = [];
    for (const t of ordered) {
      if (candidates.length >= limit) break;
      if (t.deleted) continue;
      if (t.requiresOver18 && !opts.over18Confirmed) continue;
      const key = getTrackedThreadKey(t.board, t.articleId);
      if (activeKey && key === activeKey) continue;
      if (!force && !t.pinned && now - t.updatedAt > TRACKED_AUTO_ACTIVE_WINDOW_MS) {
        continue;
      }
      if (!force && t.lastCheckedAt > 0 && now - t.lastCheckedAt < TRACKED_THREAD_COOLDOWN_MS) {
        continue;
      }
      candidates.push(t);
    }

    if (candidates.length === 0) {
      return { checkedCount: 0, updatedCount: 0, skippedByCooldown: !force };
    }

    if (
      existing &&
      ((force && !existing.force) || existing.over18Confirmed !== opts.over18Confirmed)
    ) {
      // Upgrade an in-flight background auto-check or replace a check with mismatched over18 mode.
      existing.controller.abort();
    }

    const controller = new AbortController();
    const signal = controller.signal;
    const onExternalAbort = () => controller.abort();
    if (opts.signal) {
      opts.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const ownerUserLower = ownerKeyToUsernameLower(ownerKey);
    const runEpoch = this.epoch;
    const yieldMs = opts.yieldMs !== undefined ? opts.yieldMs : force ? 0 : TRACKED_AUTO_YIELD_MS;
    const sleepFn = deps.sleep ?? abortableSleep;
    let dirty = false;

    const entry: InFlightCheckEntry = {
      promise: Promise.resolve({ checkedCount: 0, updatedCount: 0, skippedByCooldown: false }),
      force,
      over18Confirmed: opts.over18Confirmed,
      controller,
    };
    this.inFlightByOwner.set(ownerKey, entry);
    this.checkingOwners.add(ownerKey);
    this.emit(ownerKey);

    const run = (async (): Promise<CheckTrackedResult> => {
      let cursor = 0;
      let checkedCount = 0;
      let updatedCount = 0;

      const updateOne = (
        key: string,
        updater: (cur: TrackedThread) => TrackedThread,
      ): void => {
        if (this.epoch !== runEpoch) return;
        const curList = this.byOwner[ownerKey];
        if (!curList) return;
        const idx = curList.findIndex((t) => getTrackedThreadKey(t.board, t.articleId) === key);
        if (idx < 0) return;
        const cur = curList[idx];
        const next = updater(cur);
        if (next === cur) return;
        const stamp = opts.now ?? Date.now();
        const sorted = sortTrackedThreads(
          pruneTrackedThreads(
            curList.map((t, i) => (i === idx ? next : t)),
            stamp,
          ),
        );
        if (sorted.length === 0) {
          delete this.byOwner[ownerKey];
        } else {
          this.byOwner[ownerKey] = sorted;
        }
        this.snapshotCache.delete(ownerKey);
        dirty = true;
      };

      const worker = async () => {
        let processedInWorker = 0;
        while (cursor < candidates.length) {
          if (signal.aborted || this.epoch !== runEpoch) return;
          if (processedInWorker > 0 && yieldMs > 0) {
            await sleepFn(yieldMs, signal);
            if (signal.aborted || this.epoch !== runEpoch) return;
          }
          const target = candidates[cursor++];
          processedInWorker++;
          const key = getTrackedThreadKey(target.board, target.articleId);
          const stamp = opts.now ?? Date.now();
          try {
            const hadPollingSession =
              deps.isNative() &&
              deps.hasPollingSession(target.board, target.articleId, opts.over18Confirmed);
            let handledByPoll = false;
            let needsRefetch = false;
            if (hadPollingSession) {
              const latestSnapshot = this.getThread(ownerKey, target.board, target.articleId);
              if (!latestSnapshot || latestSnapshot.deleted) continue;
              const knownPushCount =
                latestSnapshot.latestKnownPushCount ?? latestSnapshot.latestKnownFloor;
              const pollRes = await deps.pollOnce({
                board: target.board,
                articleId: target.articleId,
                over18: opts.over18Confirmed,
                longPoll: false,
                sincePushCount: knownPushCount,
                signal,
              });
              if (signal.aborted || this.epoch !== runEpoch) return;
              if (pollRes && pollRes.status === 'refetch') {
                needsRefetch = true;
              } else if (pollRes && (pollRes.status === 'idle' || pollRes.status === 'timeout')) {
                checkedCount++;
                handledByPoll = true;
                updateOne(key, (cur) => ({ ...cur, lastCheckedAt: stamp }));
              } else if (pollRes && pollRes.status === 'updated') {
                checkedCount++;
                handledByPoll = true;
                const deltaPushes = pollRes.pushes ?? [];
                const totalPushes = pollRes.totalPushes ?? knownPushCount + deltaPushes.length;
                if (deltaPushes.length > 0 || totalPushes > knownPushCount) {
                  updatedCount++;
                }
                updateOne(key, (cur) =>
                  applyDeltaToTrackedThread(cur, deltaPushes, totalPushes, ownerUserLower, stamp),
                );
              }
            }
            if (handledByPoll) continue;

            const detail = await deps.fetchDetail({
              board: target.board,
              articleId: target.articleId,
              over18: opts.over18Confirmed,
              refresh: force || needsRefetch,
              signal,
            });
            if (signal.aborted || this.epoch !== runEpoch) return;
            checkedCount++;
            let itemUpdated = false;
            updateOne(key, (cur) => {
              const next = applyDetailToTrackedThread(cur, detail, ownerUserLower, {
                markRead: false,
                now: stamp,
              });
              if (next.latestKnownFloor > cur.latestKnownFloor) {
                itemUpdated = true;
              }
              return next;
            });

            // On native cold start (no prior polling session), `fetchDetail({ refresh: false })`
            // parses static HTML which can lag PTT's nchan `/poll` stream by up to ~15 minutes.
            // Follow up with a single non-blocking delta poll using the newly registered session.
            if (
              !force &&
              !needsRefetch &&
              !hadPollingSession &&
              !detail.requiresOver18 &&
              !signal.aborted &&
              this.epoch === runEpoch &&
              deps.isNative() &&
              deps.hasPollingSession(target.board, target.articleId, opts.over18Confirmed)
            ) {
              try {
                const tailRes = await deps.pollOnce({
                  board: target.board,
                  articleId: target.articleId,
                  over18: opts.over18Confirmed,
                  longPoll: false,
                  sincePushCount: detail.pushes.length,
                  signal,
                });
                if (signal.aborted || this.epoch !== runEpoch) return;
                if (tailRes && tailRes.status === 'updated') {
                  const deltaPushes = tailRes.pushes ?? [];
                  const totalPushes =
                    tailRes.totalPushes ?? detail.pushes.length + deltaPushes.length;
                  updateOne(key, (cur) => {
                    const next = applyDeltaToTrackedThread(
                      cur,
                      deltaPushes,
                      totalPushes,
                      ownerUserLower,
                      stamp,
                    );
                    if (next.latestKnownFloor > cur.latestKnownFloor) {
                      itemUpdated = true;
                    }
                    return next;
                  });
                }
              } catch (pollErr) {
                if (isAbortError(pollErr) || signal.aborted) return;
              }
            }

            if (itemUpdated) {
              updatedCount++;
            }
          } catch (err) {
            if (isAbortError(err) || signal.aborted) return;
            if (isArticleNotFoundError(err)) {
              checkedCount++;
              updateOne(key, (cur) => ({ ...cur, deleted: true, lastCheckedAt: stamp }));
            }
            // Leave `checkedCount` and `lastCheckedAt` untouched on transient network errors so a
            // brief offline resume does not stamp a bogus "just updated" / 10m global cooldown.
          }
        }
      };

      const maxConcurrency = force ? TRACKED_MANUAL_CONCURRENCY : TRACKED_AUTO_CONCURRENCY;
      const workerCount = Math.min(maxConcurrency, candidates.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));
      if (checkedCount > 0 && !signal.aborted && this.epoch === runEpoch) {
        this.lastGlobalCheckByOwner.set(ownerKey, opts.now ?? Date.now());
      }
      return { checkedCount, updatedCount, skippedByCooldown: false };
    })().finally(() => {
      if (opts.signal) {
        opts.signal.removeEventListener('abort', onExternalAbort);
      }
      if (this.epoch !== runEpoch) return;
      if (dirty) {
        this.persistIfAllowed(ownerKey, opts.now ?? Date.now());
      }
      const isCurrent = this.inFlightByOwner.get(ownerKey) === entry;
      if (isCurrent) {
        this.checkingOwners.delete(ownerKey);
        this.inFlightByOwner.delete(ownerKey);
      }
      if (dirty || isCurrent) {
        this.emit(ownerKey);
      }
    });

    entry.promise = run;
    return run;
  }

  resetForTests(): void {
    this.epoch++;
    for (const entry of this.inFlightByOwner.values()) {
      entry.controller.abort();
    }
    this.hydrated = false;
    this.seededDemoOwners.clear();
    this.byOwner = Object.create(null) as Record<string, TrackedThread[]>;
    this.checkingOwners.clear();
    this.lastGlobalCheckByOwner.clear();
    this.inFlightByOwner.clear();
    this.snapshotCache.clear();
    this.badgeCache.clear();
    this.emit();
  }
}

export const trackedThreadsStore = new TrackedThreadsStore();

export function useTrackedThreads(ownerKey: string): TrackedThreadsSnapshot {
  return useSyncExternalStore(
    trackedThreadsStore.subscribe,
    () => trackedThreadsStore.getSnapshot(ownerKey),
    () => trackedThreadsStore.getSnapshot(ownerKey),
  );
}

/** Subscribes only to the memoized badge summary for `ownerKey`. */
export function useTrackedBadge(ownerKey: string): TrackedThreadsBadgeSummary {
  return useSyncExternalStore(
    trackedThreadsStore.subscribe,
    () => trackedThreadsStore.getSnapshot(ownerKey).badge,
    () => trackedThreadsStore.getSnapshot(ownerKey).badge,
  );
}

/** Subscribes only to the unread tracked thread count for `ownerKey`. */
export function useTrackedUnreadCount(ownerKey: string): number {
  return useSyncExternalStore(
    trackedThreadsStore.subscribe,
    () => trackedThreadsStore.getSnapshot(ownerKey).badge.unreadThreadCount,
    () => trackedThreadsStore.getSnapshot(ownerKey).badge.unreadThreadCount,
  );
}

/** Subscribes only to a single tracked thread entry (or `undefined` when untracked). */
export function useTrackedThread(
  ownerKey: string,
  board: string | null | undefined,
  articleId: string | null | undefined,
): TrackedThread | undefined {
  return useSyncExternalStore(
    trackedThreadsStore.subscribe,
    () =>
      board && articleId ? trackedThreadsStore.getThread(ownerKey, board, articleId) : undefined,
    () =>
      board && articleId ? trackedThreadsStore.getThread(ownerKey, board, articleId) : undefined,
  );
}

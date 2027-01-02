import { useSyncExternalStore } from 'react';
import type { ArticleDetail } from '../../shared/types';
import { isValidArticleId, isValidBoardName } from '../../shared/aid';
import { pttHttpCircuit } from '../../shared/pttHttpCircuit';
import {
  fetchArticleDetail,
  fetchTrackedArticleHtml,
  getNativePollingHtmlStamp,
  hasNativePollingSession,
  pollArticlePushesOnce,
  probeArticleLongPollOnce,
  type PollArticlePushesResult,
  type ProbeArticleLongPollResult,
  type TrackedArticleHtmlCheckResult,
} from '../api/pttApi';
import { isAbortError } from '../api/http';
import { isRateLimitOrOverloadError } from './boardUnreadPrefetch';
import { isDemoMode } from './demoMode';
import { isNativeApp } from '../native/pttNative';
import { CAN_RUN_EXTENSION_BUILD, isExtensionApp } from '../native/extensionEnv';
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
export const TRACKED_MANUAL_THREAD_COOLDOWN_MS = 15 * 1000;
export const TRACKED_RATE_LIMIT_COOLDOWN_MS = 60 * 1000;
export const TRACKED_AUTO_CONCURRENCY = 1;
export const TRACKED_MANUAL_CONCURRENCY = 4;
/** Concurrency for Stage B `/v1/longpoll` tail probes (dormant nchan channels block until timeout). */
export const TRACKED_POLL_PROBE_CONCURRENCY = 6;
export const TRACKED_MAX_AUTO_CHECK = 10;
export const TRACKED_MAX_MANUAL_CHECK = 30;
export const TRACKED_MAX_AUTO_TAIL_PROBES = 5;
export const TRACKED_MAX_MANUAL_TAIL_PROBES = 12;
export const TRACKED_AUTO_ACTIVE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const TRACKED_TAIL_RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;
export const TRACKED_AUTO_YIELD_MS = 150;
export const TRACKED_RESUME_DELAY_MS = 2_500;
export const TRACKED_FETCH_TIMEOUT_MS = 5_000;
/** Matches native `httpGet` 1,000ms floor (>6x typical ~150ms buffered nchan hit, 2.5x less stall on dormant channels). */
export const TRACKED_POLL_TIMEOUT_MS = 1_000;
export const TRACKED_PROGRESS_EMIT_INTERVAL_MS = 250;

export type TrackedCheckScope = 'active' | 'inactive' | 'all';

export interface TrackedCheckProgress {
  done: number;
  total: number;
  phase?: 'checking' | 'tail';
}

export interface TrackedThreadsSnapshot {
  threads: readonly TrackedThread[];
  checking: boolean;
  checkingManual: boolean;
  progress: TrackedCheckProgress | null;
  lastCheckedAt: number;
  badge: TrackedThreadsBadgeSummary;
}

interface InFlightCheckEntry {
  promise: Promise<CheckTrackedResult>;
  force: boolean;
  scope: TrackedCheckScope;
  over18Confirmed: boolean;
  progress: TrackedCheckProgress;
  controller: AbortController;
  waiters: number;
  clearEmitTimer?: () => void;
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
  /**
   * Which tier of tracked threads to check:
   * - `'active'` (default): pinned (unless muted) and unmuted threads updated within 7 days.
   * - `'inactive'`: muted threads or non-pinned threads older than 7 days.
   * - `'all'`: both tiers (active prioritized ahead of inactive).
   */
  scope?: TrackedCheckScope;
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
    checkHtml?: (
      params: Parameters<typeof fetchTrackedArticleHtml>[0],
    ) => Promise<TrackedArticleHtmlCheckResult>;
    probeLongPoll?: (
      params: Parameters<typeof probeArticleLongPollOnce>[0],
    ) => Promise<ProbeArticleLongPollResult>;
    getHtmlStamp?: typeof getNativePollingHtmlStamp;
    isNative: () => boolean;
    isDemo: () => boolean;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  };
}

export interface CheckTrackedResult {
  checkedCount: number;
  updatedCount: number;
  skippedByCooldown: boolean;
  rateLimited?: boolean;
  skippedInactiveCount?: number;
}

/**
 * Returns true when a tracked thread belongs to the secondary cold/muted tier
 * skipped by default background & manual refresh passes.
 */
export function isTrackedThreadInactiveOrMuted(
  thread: Pick<TrackedThread, 'muted' | 'pinned' | 'updatedAt'>,
  now = Date.now(),
): boolean {
  if (thread.muted) return true;
  if (!thread.pinned && now - thread.updatedAt > TRACKED_AUTO_ACTIVE_WINDOW_MS) return true;
  return false;
}

/**
 * Formats an optional user-facing toast for a completed manual tracked-thread refresh.
 */
export function formatTrackedManualCheckNotice(
  result: CheckTrackedResult,
  scope: TrackedCheckScope = 'active',
): { kind: 'ok' | 'err'; message: string } | null {
  if (result.rateLimited) {
    return {
      kind: 'err',
      message: 'PTT 目前連線忙碌或限流，已暫停檢查剩餘文章，請稍後再試',
    };
  }
  if (
    result.checkedCount === 0 &&
    !result.skippedByCooldown &&
    scope === 'active' &&
    (result.skippedInactiveCount ?? 0) > 0
  ) {
    return {
      kind: 'ok',
      message: `無近期活躍追蹤，可點底部按鈕檢查 ${result.skippedInactiveCount} 篇較舊／已靜音文章`,
    };
  }
  if (result.skippedByCooldown) {
    return {
      kind: 'ok',
      message: '剛剛已檢查過，請稍後再試',
    };
  }
  return null;
}

const EMPTY_THREADS: readonly TrackedThread[] = Object.freeze([]);
const EMPTY_UNREAD_COUNTS: Readonly<Record<string, number>> = Object.freeze({});
const NOOP_SUBSCRIBE = (): (() => void) => () => {};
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

const TRACKED_MAX_CONSECUTIVE_ERRORS = 3;

function isRateLimitPollResult(
  res: PollArticlePushesResult | ProbeArticleLongPollResult | null | undefined,
): boolean {
  if (!res || res.status !== 'error') return false;
  const code = res.httpStatus;
  return (
    code === 403 ||
    code === 429 ||
    code === 503 ||
    (typeof code === 'number' && code >= 520 && code <= 526)
  );
}

function didSortKeyChange(prev: TrackedThread, next: TrackedThread): boolean {
  return (
    prev.unreadCount !== next.unreadCount ||
    prev.updatedAt !== next.updatedAt ||
    Boolean(prev.pinned) !== Boolean(next.pinned) ||
    Boolean(prev.muted) !== Boolean(next.muted) ||
    Boolean(prev.deleted) !== Boolean(next.deleted)
  );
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
  private pendingSortOwners = new Set<string>();
  private lastGlobalCheckByOwner = new Map<string, number>();
  // Shared across accounts because www.ptt.cc 403/429/503 blocks are IP-level.
  private rateLimitUntil = 0;
  private inFlightByOwner = new Map<string, InFlightCheckEntry>();
  private snapshotCache = new Map<string, TrackedThreadsSnapshot>();
  private badgeCache = new Map<string, TrackedThreadsBadgeSummary>();
  private unreadCountsCache = new Map<
    string,
    { threads: readonly TrackedThread[]; map: Readonly<Record<string, number>>; size: number }
  >();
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
    this.pendingSortOwners.delete(ownerKey);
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
      progress: inFlight ? inFlight.progress : null,
      lastCheckedAt: this.lastGlobalCheckByOwner.get(ownerKey) ?? 0,
      badge,
    };
    this.snapshotCache.set(ownerKey, snap);
    return snap;
  }

  getUnreadCounts(ownerKey: string): Readonly<Record<string, number>> {
    this.ensureHydrated();
    const threads = this.byOwner[ownerKey] ?? EMPTY_THREADS;
    const prev = this.unreadCountsCache.get(ownerKey);
    if (prev && prev.threads === threads) {
      return prev.map;
    }
    if (threads.length === 0) {
      if (prev) this.unreadCountsCache.delete(ownerKey);
      return EMPTY_UNREAD_COUNTS;
    }
    let next: Record<string, number> | null = null;
    let size = 0;
    for (let i = 0; i < threads.length; i++) {
      const t = threads[i];
      if (t.muted || t.deleted || t.unreadCount <= 0) continue;
      if (!next) next = Object.create(null) as Record<string, number>;
      next[getTrackedThreadKey(t.board, t.articleId)] = t.unreadCount;
      size++;
    }
    if (!next || size === 0) {
      if (prev) this.unreadCountsCache.delete(ownerKey);
      return EMPTY_UNREAD_COUNTS;
    }
    if (prev && prev.size === size) {
      let same = true;
      for (const k in next) {
        if (prev.map[k] !== next[k]) {
          same = false;
          break;
        }
      }
      if (same) {
        this.unreadCountsCache.set(ownerKey, { threads, map: prev.map, size });
        return prev.map;
      }
    }
    const frozen = Object.freeze(next);
    this.unreadCountsCache.set(ownerKey, { threads, map: frozen, size });
    return frozen;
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
      ...(prev?.lastHtmlOffset !== undefined && prev?.lastHtmlOffsetSig
        ? { lastHtmlOffset: prev.lastHtmlOffset, lastHtmlOffsetSig: prev.lastHtmlOffsetSig }
        : {}),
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
    const nextBase = applyDetailToTrackedThread(prev, detail, ownerKeyToUsernameLower(ownerKey), {
      markRead: true,
      now,
    });
    const htmlStamp =
      !detail.requiresOver18 && (isNativeApp() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp()))
        ? getNativePollingHtmlStamp(detail.board, detail.id)
        : null;
    const next: TrackedThread = htmlStamp
      ? { ...nextBase, lastHtmlOffset: htmlStamp.offset, lastHtmlOffsetSig: htmlStamp.offsetSig }
      : nextBase;
    if (
      prev.lastSeenFloor === next.lastSeenFloor &&
      prev.latestKnownFloor === next.latestKnownFloor &&
      prev.latestKnownPushCount === next.latestKnownPushCount &&
      prev.lastHtmlOffset === next.lastHtmlOffset &&
      prev.lastHtmlOffsetSig === next.lastHtmlOffsetSig &&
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
      checkHtml: fetchTrackedArticleHtml,
      probeLongPoll: probeArticleLongPollOnce,
      getHtmlStamp: getNativePollingHtmlStamp,
      isNative: () => isNativeApp() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp()),
      isDemo: isDemoMode,
    };
    if (!deps.isNative() && deps.isDemo()) {
      return { checkedCount: 0, updatedCount: 0, skippedByCooldown: false };
    }
    if (opts.signal?.aborted) {
      return { checkedCount: 0, updatedCount: 0, skippedByCooldown: false };
    }
    const attachWaiter = (
      target: InFlightCheckEntry,
      callerSignal?: AbortSignal,
    ): Promise<CheckTrackedResult> => {
      if (callerSignal?.aborted) {
        return Promise.resolve({ checkedCount: 0, updatedCount: 0, skippedByCooldown: false });
      }
      target.waiters += 1;
      return new Promise<CheckTrackedResult>((resolve, reject) => {
        let settled = false;
        const onAbort = () => {
          if (settled) return;
          settled = true;
          target.waiters = Math.max(0, target.waiters - 1);
          if (target.waiters === 0) {
            target.controller.abort();
          }
          resolve({ checkedCount: 0, updatedCount: 0, skippedByCooldown: false });
        };
        const finish = (cb: () => void) => {
          if (settled) return;
          settled = true;
          callerSignal?.removeEventListener('abort', onAbort);
          target.waiters = Math.max(0, target.waiters - 1);
          cb();
        };
        callerSignal?.addEventListener('abort', onAbort, { once: true });
        target.promise.then(
          (res) => finish(() => resolve(res)),
          (err) => finish(() => reject(err)),
        );
      });
    };

    const force = Boolean(opts.force);
    const scope: TrackedCheckScope = opts.scope ?? 'active';
    const existing = this.inFlightByOwner.get(ownerKey);
    if (
      existing &&
      !existing.controller.signal.aborted &&
      existing.over18Confirmed === opts.over18Confirmed &&
      ((!force && existing.force) ||
        ((!force || existing.force) && (existing.scope === scope || existing.scope === 'all')))
    ) {
      return attachWaiter(existing, opts.signal);
    }

    const list = this.byOwner[ownerKey];
    if (!list || list.length === 0) {
      return { checkedCount: 0, updatedCount: 0, skippedByCooldown: false };
    }

    const now = opts.now ?? Date.now();
    const rateLimitUntil = Math.max(this.rateLimitUntil, pttHttpCircuit.getOpenUntil());
    if (rateLimitUntil > 0 && now < rateLimitUntil) {
      return { checkedCount: 0, updatedCount: 0, skippedByCooldown: true, rateLimited: true };
    }
    const lastGlobal = this.lastGlobalCheckByOwner.get(ownerKey) ?? 0;
    if (!force && lastGlobal > 0 && now - lastGlobal < TRACKED_GLOBAL_COOLDOWN_MS) {
      return { checkedCount: 0, updatedCount: 0, skippedByCooldown: true };
    }

    const activeKey = normalizeActiveKey(opts.activeArticleKey);
    const limit = force ? TRACKED_MAX_MANUAL_CHECK : TRACKED_MAX_AUTO_CHECK;
    const ordered = sortTrackedThreads(list);
    const threadCooldownMs = force ? TRACKED_MANUAL_THREAD_COOLDOWN_MS : TRACKED_THREAD_COOLDOWN_MS;
    const activeCandidates: TrackedThread[] = [];
    const inactiveCandidates: TrackedThread[] = [];
    let skippedInactiveCount = 0;
    let skippedRecentCount = 0;
    for (const t of ordered) {
      if (t.deleted) continue;
      if (t.requiresOver18 && !opts.over18Confirmed) continue;
      const key = getTrackedThreadKey(t.board, t.articleId);
      if (activeKey && key === activeKey) continue;
      const inactive = isTrackedThreadInactiveOrMuted(t, now);
      if (scope === 'active' && inactive) {
        skippedInactiveCount++;
        continue;
      }
      if (scope === 'inactive' && !inactive) {
        continue;
      }
      if (t.lastCheckedAt > 0 && now - t.lastCheckedAt < threadCooldownMs) {
        skippedRecentCount++;
        continue;
      }
      if (inactive) {
        inactiveCandidates.push(t);
      } else {
        activeCandidates.push(t);
      }
    }
    const candidates =
      scope === 'all'
        ? [...activeCandidates, ...inactiveCandidates].slice(0, limit)
        : (scope === 'inactive' ? inactiveCandidates : activeCandidates).slice(0, limit);

    if (candidates.length === 0) {
      return {
        checkedCount: 0,
        updatedCount: 0,
        skippedByCooldown: skippedRecentCount > 0,
        ...(skippedInactiveCount > 0 ? { skippedInactiveCount } : {}),
      };
    }

    if (existing) {
      // Unconditionally retire any superseded entry (upgrade, over18 switch, scope change, or
      // already-aborted entry waiting on its `.finally()` cleanup) before replacing `inFlightByOwner`.
      existing.clearEmitTimer?.();
      existing.controller.abort();
    }

    const controller = new AbortController();
    const signal = controller.signal;

    const ownerUserLower = ownerKeyToUsernameLower(ownerKey);
    const runEpoch = this.epoch;
    const yieldMs = opts.yieldMs !== undefined ? opts.yieldMs : force ? 0 : TRACKED_AUTO_YIELD_MS;
    const sleepFn = deps.sleep ?? abortableSleep;
    let dirty = false;
    let rateLimited = false;
    let emitTimer: ReturnType<typeof setTimeout> | null = null;
    const clearEmitTimer = () => {
      if (emitTimer !== null) {
        clearTimeout(emitTimer);
        emitTimer = null;
      }
    };

    const entry: InFlightCheckEntry = {
      promise: Promise.resolve({ checkedCount: 0, updatedCount: 0, skippedByCooldown: false }),
      force,
      scope,
      over18Confirmed: opts.over18Confirmed,
      progress: { done: 0, total: candidates.length, phase: 'checking' },
      controller,
      waiters: 0,
      clearEmitTimer,
    };
    this.inFlightByOwner.set(ownerKey, entry);
    this.checkingOwners.add(ownerKey);
    let lastEmitAt = Date.now();

    interface TailProbeTask {
      key: string;
      board: string;
      articleId: string;
      hasFullSession: boolean;
      sincePushCount: number;
      longPollUrl?: string;
      pollOffset?: number;
      htmlChanged: boolean;
      updatedWithin24h: boolean;
      pinned: boolean;
      orderIndex: number;
    }

    const run = (async (): Promise<CheckTrackedResult> => {
      let cursor = 0;
      let checkedCount = 0;
      let updatedCount = 0;
      let completedCount = 0;
      let inTailPhase = false;
      const updatedKeys = new Set<string>();
      const tailQueue: TailProbeTask[] = [];

      const markKeyUpdated = (key: string): void => {
        if (!updatedKeys.has(key)) {
          updatedKeys.add(key);
          updatedCount++;
        }
      };

      const scheduleProgressEmit = (): void => {
        if (this.epoch !== runEpoch || signal.aborted) return;
        if (this.inFlightByOwner.get(ownerKey) !== entry) return;
        if (!inTailPhase && completedCount >= candidates.length) {
          // Stage B (or `finally` if no tail probes) emits immediately once Stage A settles.
          clearEmitTimer();
          return;
        }
        const elapsed = Date.now() - lastEmitAt;
        if (elapsed < 0 || elapsed >= TRACKED_PROGRESS_EMIT_INTERVAL_MS) {
          clearEmitTimer();
          lastEmitAt = Date.now();
          this.emit(ownerKey);
          return;
        }
        if (emitTimer === null) {
          emitTimer = setTimeout(() => {
            emitTimer = null;
            if (
              this.epoch !== runEpoch ||
              signal.aborted ||
              this.inFlightByOwner.get(ownerKey) !== entry
            ) {
              return;
            }
            lastEmitAt = Date.now();
            this.emit(ownerKey);
          }, TRACKED_PROGRESS_EMIT_INTERVAL_MS - elapsed);
        }
      };

      let consecutiveErrors = 0;
      const recordTransientError = (): void => {
        consecutiveErrors++;
        if (consecutiveErrors >= TRACKED_MAX_CONSECUTIVE_ERRORS) {
          clearEmitTimer();
          controller.abort();
        }
      };

      const tripRateLimit = (): void => {
        if (rateLimited) return;
        rateLimited = true;
        const stamp = opts.now ?? Date.now();
        this.rateLimitUntil = stamp + TRACKED_RATE_LIMIT_COOLDOWN_MS;
        pttHttpCircuit.trip(undefined, TRACKED_RATE_LIMIT_COOLDOWN_MS, stamp);
        clearEmitTimer();
        controller.abort();
      };

      // Update in place during the check so progressive emits never jump rows under the user's
      // finger; sorting & pruning run once in `finally` after the batch finishes.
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
        const nextList = curList.map((t, i) => (i === idx ? next : t));
        this.byOwner[ownerKey] = nextList;
        if (didSortKeyChange(cur, next)) {
          this.pendingSortOwners.add(ownerKey);
        }
        this.snapshotCache.delete(ownerKey);
        dirty = true;
        scheduleProgressEmit();
      };

      const enqueueTailProbe = (
        target: TrackedThread,
        orderIndex: number,
        info: {
          hasFullSession: boolean;
          sincePushCount: number;
          longPollUrl?: string;
          pollOffset?: number;
          htmlChanged: boolean;
        },
      ): void => {
        if (scope === 'inactive') return;
        if (!info.hasFullSession && (!info.longPollUrl || info.pollOffset === undefined || !deps.probeLongPoll)) {
          return;
        }
        tailQueue.push({
          key: getTrackedThreadKey(target.board, target.articleId),
          board: target.board,
          articleId: target.articleId,
          hasFullSession: info.hasFullSession,
          sincePushCount: info.sincePushCount,
          longPollUrl: info.longPollUrl,
          pollOffset: info.pollOffset,
          htmlChanged: info.htmlChanged,
          updatedWithin24h: info.htmlChanged || now - target.updatedAt <= TRACKED_TAIL_RECENT_WINDOW_MS,
          pinned: Boolean(target.pinned),
          orderIndex,
        });
      };

      const applyDetailResult = (
        key: string,
        detail: ArticleDetail,
        stamp: number,
        htmlOffset?: number,
        htmlOffsetSig?: string,
      ): boolean => {
        let itemUpdated = false;
        updateOne(key, (cur) => {
          const nextBase = applyDetailToTrackedThread(cur, detail, ownerUserLower, {
            markRead: false,
            now: stamp,
          });
          if (nextBase.latestKnownFloor > cur.latestKnownFloor) {
            itemUpdated = true;
          }
          return htmlOffset !== undefined && htmlOffsetSig && !detail.requiresOver18
            ? { ...nextBase, lastHtmlOffset: htmlOffset, lastHtmlOffsetSig: htmlOffsetSig }
            : nextBase;
        });
        if (itemUpdated) {
          markKeyUpdated(key);
        }
        return itemUpdated;
      };

      const worker = async () => {
        let processedInWorker = 0;
        while (cursor < candidates.length) {
          if (signal.aborted || this.epoch !== runEpoch) return;
          if (processedInWorker > 0 && yieldMs > 0) {
            await sleepFn(yieldMs, signal);
            if (signal.aborted || this.epoch !== runEpoch) return;
          }
          const orderIndex = cursor++;
          const target = candidates[orderIndex];
          processedInWorker++;
          const key = getTrackedThreadKey(target.board, target.articleId);
          const stamp = opts.now ?? Date.now();
          const isNative = deps.isNative();
          try {
            const latestBefore = this.getThread(ownerKey, target.board, target.articleId);
            if (!latestBefore || latestBefore.deleted) continue;

            // Fast-path native Stage A: fetch static HTML (~150-200ms) and compare
            // `#article-polling` `offset` + `offset-sig` before calling `DOMParser`.
            // This both skips DOM parsing when unchanged and catches pushes older than
            // nchan's ~3-minute buffer (where `/v1/longpoll` alone blocks until timeout).
            // Live 0-3 minute pushes are probed separately in Stage B so dormant channels
            // never stall the HTML worker pool.
            if (isNative && deps.checkHtml) {
              const checkRes = await deps.checkHtml({
                board: target.board,
                articleId: target.articleId,
                over18: opts.over18Confirmed,
                knownHtmlOffset: latestBefore.lastHtmlOffset,
                knownHtmlOffsetSig: latestBefore.lastHtmlOffsetSig,
                timeoutMs: TRACKED_FETCH_TIMEOUT_MS,
                signal,
              });
              if (signal.aborted || this.epoch !== runEpoch) return;
              if (checkRes.status === 'over18') {
                consecutiveErrors = 0;
                checkedCount++;
                updateOne(key, (cur) => ({ ...cur, requiresOver18: true, lastCheckedAt: stamp }));
                continue;
              }
              if (checkRes.status === 'unchanged') {
                consecutiveErrors = 0;
                checkedCount++;
                updateOne(key, (cur) => ({
                  ...cur,
                  lastCheckedAt: stamp,
                  lastHtmlOffset: checkRes.htmlOffset,
                  lastHtmlOffsetSig: checkRes.htmlOffsetSig,
                }));
                const hasFullSession = deps.hasPollingSession(
                  target.board,
                  target.articleId,
                  opts.over18Confirmed,
                );
                const knownPushCount =
                  latestBefore.latestKnownPushCount ?? latestBefore.latestKnownFloor;
                enqueueTailProbe(target, orderIndex, {
                  hasFullSession,
                  sincePushCount: knownPushCount,
                  longPollUrl: checkRes.longPollUrl,
                  pollOffset: checkRes.pollOffset,
                  htmlChanged: false,
                });
                continue;
              }
              consecutiveErrors = 0;
              checkedCount++;
              const itemUpdated = applyDetailResult(
                key,
                checkRes.detail,
                stamp,
                checkRes.htmlOffset,
                checkRes.htmlOffsetSig,
              );
              if (!checkRes.detail.requiresOver18) {
                const hasFullSession = deps.hasPollingSession(
                  target.board,
                  target.articleId,
                  opts.over18Confirmed,
                );
                enqueueTailProbe(target, orderIndex, {
                  hasFullSession,
                  sincePushCount: checkRes.detail.pushes.length,
                  longPollUrl: checkRes.longPollUrl,
                  pollOffset: checkRes.pollOffset,
                  htmlChanged: itemUpdated,
                });
              }
              continue;
            }

            // Fallback path (Web/PWA or custom test `deps` without `checkHtml`).
            const hadPollingSession =
              isNative &&
              deps.hasPollingSession(target.board, target.articleId, opts.over18Confirmed);
            let handledByPoll = false;
            let needsRefetch = false;
            if (hadPollingSession) {
              const knownPushCount =
                latestBefore.latestKnownPushCount ?? latestBefore.latestKnownFloor;
              const pollRes = await deps.pollOnce({
                board: target.board,
                articleId: target.articleId,
                over18: opts.over18Confirmed,
                longPoll: false,
                sincePushCount: knownPushCount,
                timeoutMs: TRACKED_POLL_TIMEOUT_MS,
                signal,
              });
              if (signal.aborted || this.epoch !== runEpoch) return;
              if (isRateLimitPollResult(pollRes)) {
                tripRateLimit();
                return;
              }
              if (pollRes && pollRes.status === 'refetch') {
                consecutiveErrors = 0;
                needsRefetch = true;
              } else if (pollRes && (pollRes.status === 'idle' || pollRes.status === 'timeout')) {
                consecutiveErrors = 0;
                checkedCount++;
                handledByPoll = true;
                updateOne(key, (cur) => ({ ...cur, lastCheckedAt: stamp }));
              } else if (pollRes && pollRes.status === 'updated') {
                consecutiveErrors = 0;
                checkedCount++;
                handledByPoll = true;
                const deltaPushes = pollRes.pushes ?? [];
                const totalPushes = pollRes.totalPushes ?? knownPushCount + deltaPushes.length;
                if (deltaPushes.length > 0 || totalPushes > knownPushCount) {
                  markKeyUpdated(key);
                }
                updateOne(key, (cur) =>
                  applyDeltaToTrackedThread(cur, deltaPushes, totalPushes, ownerUserLower, stamp),
                );
              }
            }
            if (handledByPoll) continue;

            // On native cold start (no polling session), reuse CDN-cached HTML (`refresh: false`)
            // and queue the non-blocking `pollOnce` tail catch-up into Stage B, falling back to
            // `refresh: true` only when `/poll` explicitly returns `refetch`.
            const shouldRefreshDetail = needsRefetch || (force && !isNative);
            const detail = await deps.fetchDetail({
              board: target.board,
              articleId: target.articleId,
              over18: opts.over18Confirmed,
              refresh: shouldRefreshDetail,
              timeoutMs: TRACKED_FETCH_TIMEOUT_MS,
              retryOnTransient5xx: false,
              signal,
            });
            if (signal.aborted || this.epoch !== runEpoch) return;
            consecutiveErrors = 0;
            checkedCount++;
            const itemUpdated = applyDetailResult(key, detail, stamp);

            if (
              !shouldRefreshDetail &&
              !hadPollingSession &&
              !detail.requiresOver18 &&
              !signal.aborted &&
              this.epoch === runEpoch &&
              isNative &&
              deps.hasPollingSession(target.board, target.articleId, opts.over18Confirmed)
            ) {
              enqueueTailProbe(target, orderIndex, {
                hasFullSession: true,
                sincePushCount: detail.pushes.length,
                htmlChanged: itemUpdated,
              });
            }
          } catch (err) {
            if (signal.aborted || this.epoch !== runEpoch) return;
            if (isRateLimitOrOverloadError(err)) {
              tripRateLimit();
              return;
            }
            if (isArticleNotFoundError(err)) {
              consecutiveErrors = 0;
              checkedCount++;
              updateOne(key, (cur) => ({ ...cur, deleted: true, lastCheckedAt: stamp }));
            } else if (!isAbortError(err)) {
              recordTransientError();
            }
            // Leave `checkedCount` and `lastCheckedAt` untouched on transient network errors so a
            // brief offline resume does not stamp a bogus "just updated" / 10m global cooldown.
          } finally {
            if (!signal.aborted && this.epoch === runEpoch) {
              completedCount++;
              entry.progress = { done: completedCount, total: candidates.length, phase: 'checking' };
              this.snapshotCache.delete(ownerKey);
              scheduleProgressEmit();
            }
          }
        }
      };

      const maxConcurrency = force ? TRACKED_MANUAL_CONCURRENCY : TRACKED_AUTO_CONCURRENCY;
      const workerCount = Math.min(maxConcurrency, candidates.length);
      await Promise.all(Array.from({ length: workerCount }, () => worker()));

      // Stage B: decoupled `/v1/longpoll` live-tail probe for prioritized active threads.
      // PTT's nchan buffer retains only ~2-3 minutes of pushes (responding in ~150ms on hit,
      // blocking until `timeoutMs` when dormant), so probing with tighter timeout and higher
      // HTTP/2 concurrency after Stage A keeps manual refresh fast while still catching fresh
      // pushes that haven't flushed to static HTML yet.
      if (
        !signal.aborted &&
        !rateLimited &&
        this.epoch === runEpoch &&
        tailQueue.length > 0 &&
        scope !== 'inactive'
      ) {
        tailQueue.sort((a, b) => {
          const changedDiff = Number(b.htmlChanged) - Number(a.htmlChanged);
          if (changedDiff !== 0) return changedDiff;
          const recentDiff = Number(b.updatedWithin24h) - Number(a.updatedWithin24h);
          if (recentDiff !== 0) return recentDiff;
          const pinDiff = Number(b.pinned) - Number(a.pinned);
          if (pinDiff !== 0) return pinDiff;
          return a.orderIndex - b.orderIndex;
        });
        const maxTail = force ? TRACKED_MAX_MANUAL_TAIL_PROBES : TRACKED_MAX_AUTO_TAIL_PROBES;
        const tailTargets = tailQueue.slice(0, maxTail);
        inTailPhase = true;
        entry.progress = { done: candidates.length, total: candidates.length, phase: 'tail' };
        if (this.inFlightByOwner.get(ownerKey) === entry) {
          clearEmitTimer();
          lastEmitAt = Date.now();
          this.emit(ownerKey);
        }

        let tailCursor = 0;
        const tailWorker = async () => {
          while (tailCursor < tailTargets.length) {
            if (signal.aborted || this.epoch !== runEpoch) return;
            const item = tailTargets[tailCursor++];
            const stamp = opts.now ?? Date.now();
            try {
              if (item.hasFullSession) {
                const tailRes = await deps.pollOnce({
                  board: item.board,
                  articleId: item.articleId,
                  over18: opts.over18Confirmed,
                  longPoll: false,
                  sincePushCount: item.sincePushCount,
                  timeoutMs: TRACKED_POLL_TIMEOUT_MS,
                  signal,
                });
                if (signal.aborted || this.epoch !== runEpoch) return;
                if (isRateLimitPollResult(tailRes)) {
                  tripRateLimit();
                  return;
                }
                if (tailRes && tailRes.status === 'updated') {
                  const deltaPushes = tailRes.pushes ?? [];
                  const totalPushes =
                    tailRes.totalPushes ?? item.sincePushCount + deltaPushes.length;
                  let grew = false;
                  updateOne(item.key, (cur) => {
                    const next = applyDeltaToTrackedThread(
                      cur,
                      deltaPushes,
                      totalPushes,
                      ownerUserLower,
                      stamp,
                    );
                    if (next.latestKnownFloor > cur.latestKnownFloor) {
                      grew = true;
                    }
                    return next;
                  });
                  if (grew) markKeyUpdated(item.key);
                } else if (tailRes && tailRes.status === 'refetch') {
                  const freshDetail = await deps.fetchDetail({
                    board: item.board,
                    articleId: item.articleId,
                    over18: opts.over18Confirmed,
                    refresh: true,
                    timeoutMs: TRACKED_FETCH_TIMEOUT_MS,
                    retryOnTransient5xx: false,
                    signal,
                  });
                  if (signal.aborted || this.epoch !== runEpoch) return;
                  const refreshedStamp =
                    deps.getHtmlStamp?.(item.board, item.articleId, opts.over18Confirmed) ?? null;
                  applyDetailResult(
                    item.key,
                    freshDetail,
                    stamp,
                    refreshedStamp?.offset,
                    refreshedStamp?.offsetSig,
                  );
                }
              } else if (item.longPollUrl && item.pollOffset !== undefined && deps.probeLongPoll) {
                const probeRes = await deps.probeLongPoll({
                  longPollUrl: item.longPollUrl,
                  offset: item.pollOffset,
                  over18: opts.over18Confirmed,
                  timeoutMs: TRACKED_POLL_TIMEOUT_MS,
                  signal,
                });
                if (signal.aborted || this.epoch !== runEpoch) return;
                if (isRateLimitPollResult(probeRes)) {
                  tripRateLimit();
                  return;
                }
                if (probeRes.status === 'changed') {
                  const freshDetail = await deps.fetchDetail({
                    board: item.board,
                    articleId: item.articleId,
                    over18: opts.over18Confirmed,
                    refresh: true,
                    timeoutMs: TRACKED_FETCH_TIMEOUT_MS,
                    retryOnTransient5xx: false,
                    signal,
                  });
                  if (signal.aborted || this.epoch !== runEpoch) return;
                  const refreshedStamp =
                    deps.getHtmlStamp?.(item.board, item.articleId, opts.over18Confirmed) ?? null;
                  applyDetailResult(
                    item.key,
                    freshDetail,
                    stamp,
                    refreshedStamp?.offset,
                    refreshedStamp?.offsetSig,
                  );
                }
              }
            } catch (pollErr) {
              if (signal.aborted || this.epoch !== runEpoch) return;
              if (isRateLimitOrOverloadError(pollErr)) {
                tripRateLimit();
                return;
              }
              if (isArticleNotFoundError(pollErr)) {
                updateOne(item.key, (cur) => ({ ...cur, deleted: true, lastCheckedAt: stamp }));
              }
            }
          }
        };

        const tailConcurrency = force
          ? Math.min(TRACKED_POLL_PROBE_CONCURRENCY, tailTargets.length)
          : 1;
        await Promise.all(Array.from({ length: tailConcurrency }, () => tailWorker()));
      }
      if (checkedCount > 0 && !signal.aborted && !rateLimited && scope !== 'inactive' && this.epoch === runEpoch) {
        this.lastGlobalCheckByOwner.set(ownerKey, opts.now ?? Date.now());
      }
      return {
        checkedCount,
        updatedCount,
        skippedByCooldown: false,
        ...(rateLimited ? { rateLimited: true } : {}),
        ...(checkedCount > 0 && !signal.aborted && skippedInactiveCount > 0
          ? { skippedInactiveCount }
          : {}),
      };
    })().finally(() => {
      clearEmitTimer();
      if (this.epoch !== runEpoch) return;
      const stamp = opts.now ?? Date.now();
      const isCurrent = this.inFlightByOwner.get(ownerKey) === entry;
      if (isCurrent) {
        this.checkingOwners.delete(ownerKey);
        this.inFlightByOwner.delete(ownerKey);
        if (this.pendingSortOwners.delete(ownerKey)) {
          const curList = this.byOwner[ownerKey];
          if (curList) {
            const sorted = sortTrackedThreads(pruneTrackedThreads(curList, stamp));
            if (sorted.length === 0) {
              delete this.byOwner[ownerKey];
            } else {
              this.byOwner[ownerKey] = sorted;
            }
          }
        }
      }
      if (dirty) {
        this.persistIfAllowed(ownerKey, stamp);
      }
      if (dirty || isCurrent) {
        this.emit(ownerKey);
      }
    });

    entry.promise = run;
    const waiter = attachWaiter(entry, opts.signal);
    if (entry.waiters === 0) {
      entry.controller.abort();
      void run.catch(() => {});
    }
    this.emit(ownerKey);
    return waiter;
  }

  resetForTests(): void {
    this.epoch++;
    for (const entry of this.inFlightByOwner.values()) {
      entry.clearEmitTimer?.();
      entry.controller.abort();
    }
    this.hydrated = false;
    this.seededDemoOwners.clear();
    this.byOwner = Object.create(null) as Record<string, TrackedThread[]>;
    this.checkingOwners.clear();
    this.pendingSortOwners.clear();
    this.lastGlobalCheckByOwner.clear();
    this.rateLimitUntil = 0;
    pttHttpCircuit.reset();
    this.inFlightByOwner.clear();
    this.snapshotCache.clear();
    this.badgeCache.clear();
    this.unreadCountsCache.clear();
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

/**
 * Subscribes to a structurally-stable map of `getTrackedThreadKey(board, id) -> unreadCount`
 * for unmuted, non-deleted tracked threads with unread pushes. Pass `null` to skip subscribing.
 */
export function useTrackedUnreadCounts(ownerKey: string | null): Readonly<Record<string, number>> {
  return useSyncExternalStore(
    ownerKey ? trackedThreadsStore.subscribe : NOOP_SUBSCRIBE,
    () => (ownerKey ? trackedThreadsStore.getUnreadCounts(ownerKey) : EMPTY_UNREAD_COUNTS),
    () => (ownerKey ? trackedThreadsStore.getUnreadCounts(ownerKey) : EMPTY_UNREAD_COUNTS),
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

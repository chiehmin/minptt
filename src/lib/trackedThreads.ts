import type { ArticleDetail, ArticleLine, PushItem, RichSegment } from '../../shared/types';
import { isValidArticleId, isValidBoardName } from '../../shared/aid';
import { isSameUserId } from '../../shared/pttParserCore';
import { resolveBbsAccountState, type BbsAccountStateInput } from './bbsAccountState';
import { safeStorageGet, safeStorageRemove, safeStorageSet } from './safeStorage';

export const TRACKED_THREADS_STORAGE_KEY = 'minptt_tracked_threads_v1';
export const TRACKED_GUEST_OWNER_KEY = '__guest__';
export const MAX_TRACKED_THREADS_PER_OWNER = 80;
export const MAX_TRACKED_OWNERS = 10;
export const MAX_TRACKED_MY_FLOORS = 500;
export const TRACKED_INACTIVE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type TrackedThreadSource = 'auto_post' | 'auto_push' | 'manual';

export interface TrackedThread {
  board: string;
  articleId: string;
  title: string;
  author: string;
  date: string;
  source: TrackedThreadSource;
  lastSeenFloor: number;
  latestKnownFloor: number;
  /** Actual `ArticleDetail.pushes.length` observed (may be `< latestKnownFloor` on Nest articles with deleted floors). */
  latestKnownPushCount?: number;
  /** `#article-polling[data-offset]` from the last fetched static HTML; paired with `lastHtmlOffsetSig` to skip `DOMParser` when unchanged. */
  lastHtmlOffset?: number;
  /** `offset-sig` token paired with `lastHtmlOffset` from `#article-polling[data-pollurl]`. */
  lastHtmlOffsetSig?: string;
  unreadCount: number;
  /** Sorted unique positive floor numbers authored by the current owner. */
  myFloors: number[];
  hasReplyToMe: boolean;
  /** First unread floor replying via `>>myFloor`, `@myId`, or OP inline reply on `myFloor`. */
  firstReplyFloor: number | null;
  hasOpReply: boolean;
  /** First unread floor authored by the OP (or carrying an OP inline reply). */
  firstOpReplyFloor: number | null;
  /** True when last check hit PTT's 18+ gate while `over18Confirmed` was false. */
  requiresOver18?: boolean;
  pinned?: boolean;
  muted?: boolean;
  deleted?: boolean;
  createdAt: number;
  updatedAt: number;
  lastCheckedAt: number;
}

export interface ArticleInitialJump {
  board: string;
  articleId: string;
  kind: 'unread' | 'floor';
  /** Target 1-based floor when `kind === 'floor'`. */
  floor?: number;
  /** Seen floor baseline for `minptt-new-pushes-divider` when `kind === 'unread'`. */
  baselineFloor?: number;
  nonce: number;
}

export interface TrackedThreadsBadgeSummary {
  totalUnreadPushes: number;
  unreadThreadCount: number;
  hasReplyToMe: boolean;
}

interface PersistedOwnerBucket {
  threads: TrackedThread[];
  touchedAt: number;
}

interface PersistedTrackedPayload {
  version: 1;
  byOwner: Record<string, PersistedOwnerBucket>;
}

const SOURCE_PRIORITY: Record<TrackedThreadSource, number> = {
  manual: 1,
  auto_push: 2,
  auto_post: 3,
};

// Matches `@pttId` bounded away from identifier chars and `@` (so emails like `a@user.com` do not match).
const AT_MENTION_RE = /(?:^|[^A-Za-z0-9_@])@([A-Za-z][A-Za-z0-9_]{1,15})(?![A-Za-z0-9_])/g;

export function getTrackedOwnerKey(username?: string | null): string {
  const normalized = username?.trim().toLowerCase() || '';
  return normalized || TRACKED_GUEST_OWNER_KEY;
}

/**
 * Resolves the canonical lowercase tracked-thread owner username (or `''` for guest)
 * from a `useBbsSession()` snapshot. Keeps `App`, `MailPanel`, `ArticleReader`, and
 * `ArticleList` aligned on the exact same bucket across connected, reconnecting,
 * offline-ready, and logged-out transitions.
 */
export function resolveTrackedOwnerUsername(
  bbs: BbsAccountStateInput & { effectiveUsername?: string | null },
): string {
  const state =
    bbs.isAuthenticated || bbs.status === 'logged_in'
      ? 'connected'
      : resolveBbsAccountState(bbs);
  if (state === 'logged_out') return '';
  const raw =
    state === 'connected'
      ? bbs.username || bbs.effectiveUsername || bbs.savedUsername
      : bbs.savedUsername || bbs.effectiveUsername || bbs.username;
  return (raw || '').trim().toLowerCase();
}

export function resolveTrackedOwnerKey(
  bbs: BbsAccountStateInput & { effectiveUsername?: string | null },
): string {
  return getTrackedOwnerKey(resolveTrackedOwnerUsername(bbs));
}

export function normalizeTrackedArticleId(articleId: string): string {
  return articleId.trim().replace(/\.html$/i, '');
}

export function getTrackedThreadKey(board: string, articleId: string): string {
  return `${board.trim().toLowerCase()}:${normalizeTrackedArticleId(articleId).toUpperCase()}`;
}

export function mergeTrackedSource(
  prev: TrackedThreadSource,
  next: TrackedThreadSource,
): TrackedThreadSource {
  return SOURCE_PRIORITY[next] >= SOURCE_PRIORITY[prev] ? next : prev;
}

export function normalizeMyFloors(floors: readonly number[]): number[] {
  const set = new Set<number>();
  for (const f of floors) {
    if (Number.isInteger(f) && f > 0) {
      set.add(f);
    }
  }
  const sorted = Array.from(set).sort((a, b) => a - b);
  return sorted.length > MAX_TRACKED_MY_FLOORS
    ? sorted.slice(sorted.length - MAX_TRACKED_MY_FLOORS)
    : sorted;
}

export function extractMaxPushFloor(pushes: readonly PushItem[]): number {
  let maxFloor = pushes.length;
  for (let i = 0; i < pushes.length; i++) {
    const f = pushes[i].floor;
    if (Number.isInteger(f) && f > maxFloor) {
      maxFloor = f;
    }
  }
  return maxFloor;
}

/**
 * Reconciles `myFloors` against a full, authoritative `ArticleDetail.pushes` array.
 * Keeps floors strictly beyond `maxFloor` (e.g. just-committed optimistic push not yet
 * echoed back by PTT) while replacing any stale optimistic guess within `1..maxFloor`
 * that belongs to a different user after a concurrent-push race.
 */
export function reconcileMyFloorsWithDetail(
  existingMyFloors: readonly number[],
  pushes: readonly PushItem[],
  ownerUsernameLower: string,
): number[] {
  if (!ownerUsernameLower) {
    return normalizeMyFloors(existingMyFloors);
  }
  const ownerByFloor = new Map<number, string>();
  const confirmed = new Set<number>();
  for (let i = 0; i < pushes.length; i++) {
    const p = pushes[i];
    if (!Number.isInteger(p.floor) || p.floor <= 0) continue;
    if (p.isDeleted || p.isRemoved) continue;
    const uid = p.userId.trim().toLowerCase();
    if (!uid) continue;
    ownerByFloor.set(p.floor, uid);
    if (uid === ownerUsernameLower) {
      confirmed.add(p.floor);
    }
  }
  for (const f of existingMyFloors) {
    if (!Number.isInteger(f) || f <= 0) continue;
    const observedOwner = ownerByFloor.get(f);
    if (observedOwner === undefined || observedOwner === ownerUsernameLower) {
      confirmed.add(f);
    }
  }
  return normalizeMyFloors(Array.from(confirmed));
}

function segmentsMentionTarget(
  segments: readonly RichSegment[] | undefined,
  myFloorSet: ReadonlySet<number>,
  myUsernameLower: string,
): boolean {
  if (!segments || segments.length === 0) return false;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.type === 'floorRef' && myFloorSet.size > 0 && myFloorSet.has(seg.floor)) {
      return true;
    }
    if (seg.type === 'text' && myUsernameLower && seg.text.includes('@')) {
      AT_MENTION_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = AT_MENTION_RE.exec(seg.text)) !== null) {
        if (match[1].toLowerCase() === myUsernameLower) {
          return true;
        }
      }
    }
  }
  return false;
}

function linesMentionTarget(
  lines: readonly ArticleLine[] | undefined,
  myFloorSet: ReadonlySet<number>,
  myUsernameLower: string,
): boolean {
  if (!lines || lines.length === 0) return false;
  for (let i = 0; i < lines.length; i++) {
    if (segmentsMentionTarget(lines[i].segments, myFloorSet, myUsernameLower)) {
      return true;
    }
  }
  return false;
}

export interface UnreadMentionResult {
  hasReplyToMe: boolean;
  firstReplyFloor: number | null;
  hasOpReply: boolean;
  firstOpReplyFloor: number | null;
}

/**
 * Pure local scan over `pushes` strictly newer than `afterFloor` to detect:
 * - `>>myFloor` or `@myId` references (in push segments, Nest `commentLines`, or OP `inlineReplies`)
 * - OP inline replies attached directly to one of `myFloors` (when the push itself is unread)
 * - OP pushes or OP inline replies (ignored when the signed-in user IS the OP)
 */
export function detectUnreadMentions(
  pushes: readonly PushItem[],
  opts: {
    afterFloor: number;
    myFloors: readonly number[];
    myUsernameLower: string;
    articleAuthorId: string;
  },
): UnreadMentionResult {
  const { afterFloor, myFloors, myUsernameLower, articleAuthorId } = opts;
  const myFloorSet = myFloors.length > 0 ? new Set(myFloors) : new Set<number>();
  const canDetectReplyToMe = myFloorSet.size > 0 || Boolean(myUsernameLower);
  const viewerIsOp = Boolean(myUsernameLower && isSameUserId(myUsernameLower, articleAuthorId));

  let firstReplyFloor: number | null = null;
  let firstOpReplyFloor: number | null = null;

  for (let i = 0; i < pushes.length; i++) {
    const p = pushes[i];
    if (!Number.isInteger(p.floor) || p.floor <= afterFloor) continue;
    if (p.isDeleted || p.isRemoved) continue;

    const isSelfPush = Boolean(myUsernameLower && isSameUserId(p.userId, myUsernameLower));
    const hasInlineReplies = Boolean(p.inlineReplies && p.inlineReplies.length > 0);
    const isOpPush = Boolean(p.isOp || isSameUserId(p.userId, articleAuthorId));

    if (!viewerIsOp && firstOpReplyFloor === null && (isOpPush || hasInlineReplies)) {
      firstOpReplyFloor = p.floor;
    }

    if (canDetectReplyToMe && firstReplyFloor === null) {
      const mentionedInBody =
        !isSelfPush &&
        (segmentsMentionTarget(p.segments, myFloorSet, myUsernameLower) ||
          linesMentionTarget(p.commentLines, myFloorSet, myUsernameLower));
      const mentionedInInline =
        !viewerIsOp &&
        hasInlineReplies &&
        (myFloorSet.has(p.floor) ||
          linesMentionTarget(p.inlineReplies, myFloorSet, myUsernameLower));
      if (mentionedInBody || mentionedInInline) {
        firstReplyFloor = p.floor;
      }
    }

    if (firstReplyFloor !== null && (viewerIsOp || firstOpReplyFloor !== null)) {
      break;
    }
  }

  return {
    hasReplyToMe: firstReplyFloor !== null,
    firstReplyFloor,
    hasOpReply: firstOpReplyFloor !== null,
    firstOpReplyFloor,
  };
}

export function isArticleNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return msg.includes('文章不存在') || /\b404\b/.test(msg);
}

export function pruneTrackedThreads(
  threads: readonly TrackedThread[],
  now = Date.now(),
): TrackedThread[] {
  const active = threads.filter(
    (t) => t.pinned || now - t.updatedAt <= TRACKED_INACTIVE_TTL_MS,
  );
  if (active.length <= MAX_TRACKED_THREADS_PER_OWNER) {
    return active;
  }
  const removable = [...active].sort((a, b) => {
    const pinDiff = Number(Boolean(a.pinned)) - Number(Boolean(b.pinned));
    if (pinDiff !== 0) return pinDiff;
    const unreadDiff = Number(a.unreadCount > 0) - Number(b.unreadCount > 0);
    if (unreadDiff !== 0) return unreadDiff;
    return a.updatedAt - b.updatedAt;
  });
  const dropCount = active.length - MAX_TRACKED_THREADS_PER_OWNER;
  const dropKeys = new Set(
    removable.slice(0, dropCount).map((t) => getTrackedThreadKey(t.board, t.articleId)),
  );
  return active.filter((t) => !dropKeys.has(getTrackedThreadKey(t.board, t.articleId)));
}

export function sortTrackedThreads(threads: readonly TrackedThread[]): TrackedThread[] {
  return [...threads].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;
    const activeUnreadA = a.unreadCount > 0 && !a.muted && !a.deleted ? 1 : 0;
    const activeUnreadB = b.unreadCount > 0 && !b.muted && !b.deleted ? 1 : 0;
    if (activeUnreadB !== activeUnreadA) return activeUnreadB - activeUnreadA;
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
    return getTrackedThreadKey(a.board, a.articleId).localeCompare(
      getTrackedThreadKey(b.board, b.articleId),
    );
  });
}

export function countBadgeUnreadThreads(
  threads: readonly TrackedThread[],
): TrackedThreadsBadgeSummary {
  let totalUnreadPushes = 0;
  let unreadThreadCount = 0;
  let hasReplyToMe = false;
  for (let i = 0; i < threads.length; i++) {
    const t = threads[i];
    if (t.muted || t.deleted || t.unreadCount <= 0) continue;
    unreadThreadCount++;
    totalUnreadPushes += t.unreadCount;
    if (t.hasReplyToMe) hasReplyToMe = true;
  }
  return { totalUnreadPushes, unreadThreadCount, hasReplyToMe };
}

export function getLastMyFloor(thread: TrackedThread): number | null {
  return thread.myFloors.length > 0 ? thread.myFloors[thread.myFloors.length - 1] : null;
}

export function applyDetailToTrackedThread(
  thread: TrackedThread,
  detail: ArticleDetail,
  ownerUsernameLower: string,
  opts: { markRead: boolean; now?: number },
): TrackedThread {
  const now = opts.now ?? Date.now();
  if (detail.requiresOver18) {
    return {
      ...thread,
      requiresOver18: true,
      lastCheckedAt: now,
    };
  }
  const realMaxFloor = extractMaxPushFloor(detail.pushes);
  const myFloors = reconcileMyFloorsWithDetail(thread.myFloors, detail.pushes, ownerUsernameLower);
  const title = detail.title.trim() || thread.title;
  const author = detail.authorId.trim() || detail.author.trim() || thread.author;
  const date = detail.date.trim() || thread.date;

  if (opts.markRead) {
    const seen = Math.max(thread.lastSeenFloor, realMaxFloor);
    const known = Math.max(thread.latestKnownFloor, seen);
    const unreadCount = Math.max(0, known - seen);
    const firstReplyFloor =
      unreadCount > 0 && thread.firstReplyFloor !== null && thread.firstReplyFloor > seen
        ? thread.firstReplyFloor
        : null;
    const firstOpReplyFloor =
      unreadCount > 0 && thread.firstOpReplyFloor !== null && thread.firstOpReplyFloor > seen
        ? thread.firstOpReplyFloor
        : null;
    const hasReplyToMe =
      unreadCount > 0 &&
      (firstReplyFloor !== null || (thread.hasReplyToMe && thread.firstReplyFloor === null));
    const hasOpReply =
      unreadCount > 0 &&
      (firstOpReplyFloor !== null || (thread.hasOpReply && thread.firstOpReplyFloor === null));
    return {
      ...thread,
      board: detail.board || thread.board,
      title,
      author,
      date,
      lastSeenFloor: seen,
      latestKnownFloor: known,
      latestKnownPushCount:
        realMaxFloor >= thread.latestKnownFloor
          ? detail.pushes.length
          : Math.max(thread.latestKnownPushCount ?? 0, detail.pushes.length),
      unreadCount,
      myFloors,
      hasReplyToMe,
      firstReplyFloor,
      hasOpReply,
      firstOpReplyFloor,
      requiresOver18: false,
      deleted: false,
      updatedAt: realMaxFloor > thread.latestKnownFloor ? now : thread.updatedAt,
      lastCheckedAt: now,
    };
  }

  const latestKnownFloor = Math.max(thread.latestKnownFloor, realMaxFloor);
  const unreadCount = Math.max(0, latestKnownFloor - thread.lastSeenFloor);
  const htmlIsStale = realMaxFloor < thread.latestKnownFloor;
  const mentions =
    unreadCount > 0
      ? detectUnreadMentions(detail.pushes, {
          afterFloor: thread.lastSeenFloor,
          myFloors,
          myUsernameLower: ownerUsernameLower,
          articleAuthorId: detail.authorId || author,
        })
      : { hasReplyToMe: false, firstReplyFloor: null, hasOpReply: false, firstOpReplyFloor: null };

  const prevReplyBeyondHtml =
    htmlIsStale &&
    unreadCount > 0 &&
    thread.hasReplyToMe &&
    (thread.firstReplyFloor === null || thread.firstReplyFloor > realMaxFloor);
  const firstReplyFloor =
    mentions.firstReplyFloor !== null
      ? mentions.firstReplyFloor
      : prevReplyBeyondHtml
        ? thread.firstReplyFloor
        : null;
  const hasReplyToMe = mentions.hasReplyToMe || prevReplyBeyondHtml;

  const prevOpBeyondHtml =
    htmlIsStale &&
    unreadCount > 0 &&
    thread.hasOpReply &&
    (thread.firstOpReplyFloor === null || thread.firstOpReplyFloor > realMaxFloor);
  const firstOpReplyFloor =
    mentions.firstOpReplyFloor !== null
      ? mentions.firstOpReplyFloor
      : prevOpBeyondHtml
        ? thread.firstOpReplyFloor
        : null;
  const hasOpReply = mentions.hasOpReply || prevOpBeyondHtml;

  return {
    ...thread,
    board: detail.board || thread.board,
    title,
    author,
    date,
    latestKnownFloor,
    latestKnownPushCount: htmlIsStale
      ? Math.max(thread.latestKnownPushCount ?? 0, detail.pushes.length)
      : detail.pushes.length,
    unreadCount,
    myFloors,
    hasReplyToMe,
    firstReplyFloor,
    hasOpReply,
    firstOpReplyFloor,
    requiresOver18: false,
    deleted: false,
    updatedAt: latestKnownFloor > thread.latestKnownFloor ? now : thread.updatedAt,
    lastCheckedAt: now,
  };
}

export function applyDeltaToTrackedThread(
  thread: TrackedThread,
  deltaPushes: readonly PushItem[],
  totalPushes: number,
  ownerUsernameLower: string,
  now = Date.now(),
): TrackedThread {
  const deltaMax = extractMaxPushFloor(deltaPushes);
  const latestKnownFloor = Math.max(thread.latestKnownFloor, totalPushes, deltaMax);
  const unreadCount = Math.max(0, latestKnownFloor - thread.lastSeenFloor);
  const mergedMyFloors = ownerUsernameLower
    ? normalizeMyFloors([
        ...thread.myFloors,
        ...deltaPushes
          .filter(
            (p) =>
              !p.isDeleted &&
              !p.isRemoved &&
              isSameUserId(p.userId, ownerUsernameLower),
          )
          .map((p) => p.floor),
      ])
    : thread.myFloors;

  if (unreadCount === 0) {
    return {
      ...thread,
      latestKnownFloor,
      latestKnownPushCount: totalPushes,
      unreadCount: 0,
      myFloors: mergedMyFloors,
      hasReplyToMe: false,
      firstReplyFloor: null,
      hasOpReply: false,
      firstOpReplyFloor: null,
      requiresOver18: false,
      deleted: false,
      lastCheckedAt: now,
    };
  }

  const mentions = detectUnreadMentions(deltaPushes, {
    afterFloor: thread.lastSeenFloor,
    myFloors: mergedMyFloors,
    myUsernameLower: ownerUsernameLower,
    articleAuthorId: thread.author,
  });

  const firstReplyFloor =
    thread.firstReplyFloor !== null && mentions.firstReplyFloor !== null
      ? Math.min(thread.firstReplyFloor, mentions.firstReplyFloor)
      : (thread.firstReplyFloor ?? mentions.firstReplyFloor);
  const firstOpReplyFloor =
    thread.firstOpReplyFloor !== null && mentions.firstOpReplyFloor !== null
      ? Math.min(thread.firstOpReplyFloor, mentions.firstOpReplyFloor)
      : (thread.firstOpReplyFloor ?? mentions.firstOpReplyFloor);

  return {
    ...thread,
    latestKnownFloor,
    latestKnownPushCount: totalPushes,
    unreadCount,
    myFloors: mergedMyFloors,
    hasReplyToMe: thread.hasReplyToMe || mentions.hasReplyToMe,
    firstReplyFloor,
    hasOpReply: thread.hasOpReply || mentions.hasOpReply,
    firstOpReplyFloor,
    requiresOver18: false,
    deleted: false,
    updatedAt: latestKnownFloor > thread.latestKnownFloor ? now : thread.updatedAt,
    lastCheckedAt: now,
  };
}

function sanitizeTrackedThread(raw: unknown, now: number): TrackedThread | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const board = typeof r.board === 'string' ? r.board.trim() : '';
  const articleId = typeof r.articleId === 'string' ? normalizeTrackedArticleId(r.articleId) : '';
  if (!board || !isValidBoardName(board) || !articleId || !isValidArticleId(articleId)) {
    return null;
  }
  const source: TrackedThreadSource =
    r.source === 'auto_post' || r.source === 'auto_push' || r.source === 'manual'
      ? r.source
      : 'manual';
  const lastSeenFloor =
    typeof r.lastSeenFloor === 'number' && Number.isFinite(r.lastSeenFloor) && r.lastSeenFloor >= 0
      ? Math.floor(r.lastSeenFloor)
      : 0;
  const rawLatest =
    typeof r.latestKnownFloor === 'number' &&
    Number.isFinite(r.latestKnownFloor) &&
    r.latestKnownFloor >= 0
      ? Math.floor(r.latestKnownFloor)
      : lastSeenFloor;
  const latestKnownFloor = Math.max(lastSeenFloor, rawLatest);
  const latestKnownPushCount =
    typeof r.latestKnownPushCount === 'number' &&
    Number.isFinite(r.latestKnownPushCount) &&
    r.latestKnownPushCount >= 0
      ? Math.floor(r.latestKnownPushCount)
      : undefined;
  const rawHtmlOffset =
    typeof r.lastHtmlOffset === 'number' &&
    Number.isInteger(r.lastHtmlOffset) &&
    r.lastHtmlOffset >= 0
      ? r.lastHtmlOffset
      : undefined;
  const rawHtmlOffsetSig =
    typeof r.lastHtmlOffsetSig === 'string' && /^[A-Za-z0-9_-]{3,128}$/.test(r.lastHtmlOffsetSig)
      ? r.lastHtmlOffsetSig
      : undefined;
  const hasHtmlStamp = rawHtmlOffset !== undefined && rawHtmlOffsetSig !== undefined;
  const unreadCount = Math.max(0, latestKnownFloor - lastSeenFloor);
  const myFloors = Array.isArray(r.myFloors)
    ? normalizeMyFloors(r.myFloors.filter((v): v is number => typeof v === 'number'))
    : [];
  const createdAt =
    typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) && r.createdAt > 0
      ? r.createdAt
      : now;
  const updatedAt =
    typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) && r.updatedAt > 0
      ? r.updatedAt
      : createdAt;
  const lastCheckedAt =
    typeof r.lastCheckedAt === 'number' && Number.isFinite(r.lastCheckedAt) && r.lastCheckedAt >= 0
      ? r.lastCheckedAt
      : 0;
  const firstReplyFloor =
    unreadCount > 0 &&
    typeof r.firstReplyFloor === 'number' &&
    Number.isInteger(r.firstReplyFloor) &&
    r.firstReplyFloor > 0
      ? r.firstReplyFloor
      : null;
  const firstOpReplyFloor =
    unreadCount > 0 &&
    typeof r.firstOpReplyFloor === 'number' &&
    Number.isInteger(r.firstOpReplyFloor) &&
    r.firstOpReplyFloor > 0
      ? r.firstOpReplyFloor
      : null;

  return {
    board,
    articleId,
    title: typeof r.title === 'string' && r.title.trim() ? r.title.trim() : '(無標題)',
    author: typeof r.author === 'string' ? r.author.trim() : '',
    date: typeof r.date === 'string' ? r.date.trim() : '',
    source,
    lastSeenFloor,
    latestKnownFloor,
    ...(latestKnownPushCount !== undefined ? { latestKnownPushCount } : {}),
    ...(hasHtmlStamp
      ? { lastHtmlOffset: rawHtmlOffset, lastHtmlOffsetSig: rawHtmlOffsetSig }
      : {}),
    unreadCount,
    myFloors,
    hasReplyToMe: unreadCount > 0 && Boolean(r.hasReplyToMe || firstReplyFloor !== null),
    firstReplyFloor,
    hasOpReply: unreadCount > 0 && Boolean(r.hasOpReply || firstOpReplyFloor !== null),
    firstOpReplyFloor,
    ...(r.requiresOver18 === true ? { requiresOver18: true } : {}),
    ...(r.pinned === true ? { pinned: true } : {}),
    ...(r.muted === true ? { muted: true } : {}),
    ...(r.deleted === true ? { deleted: true } : {}),
    createdAt,
    updatedAt,
    lastCheckedAt,
  };
}

function createEmptyTrackedMap(): Record<string, TrackedThread[]> {
  return Object.create(null) as Record<string, TrackedThread[]>;
}

export function loadPersistedTrackedMap(now = Date.now()): Record<string, TrackedThread[]> {
  const raw = safeStorageGet(TRACKED_THREADS_STORAGE_KEY);
  if (!raw) return createEmptyTrackedMap();
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedTrackedPayload> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.version !== 1 ||
      !parsed.byOwner ||
      typeof parsed.byOwner !== 'object' ||
      Array.isArray(parsed.byOwner)
    ) {
      return createEmptyTrackedMap();
    }
    const result = createEmptyTrackedMap();
    for (const [ownerKey, bucket] of Object.entries(parsed.byOwner)) {
      if (!ownerKey || !bucket || typeof bucket !== 'object' || !Array.isArray(bucket.threads)) {
        continue;
      }
      const dedup = new Map<string, TrackedThread>();
      for (const item of bucket.threads) {
        const clean = sanitizeTrackedThread(item, now);
        if (!clean) continue;
        dedup.set(getTrackedThreadKey(clean.board, clean.articleId), clean);
      }
      const pruned = pruneTrackedThreads(Array.from(dedup.values()), now);
      if (pruned.length > 0) {
        result[ownerKey] = sortTrackedThreads(pruned);
      }
    }
    return result;
  } catch {
    return createEmptyTrackedMap();
  }
}

export function savePersistedTrackedMap(
  byOwner: Record<string, TrackedThread[]>,
  now = Date.now(),
): void {
  const entries = Object.entries(byOwner)
    .map(([ownerKey, list]) => [ownerKey, pruneTrackedThreads(list, now)] as const)
    .filter(([, list]) => list.length > 0);
  if (entries.length === 0) {
    safeStorageRemove(TRACKED_THREADS_STORAGE_KEY);
    return;
  }
  entries.sort((a, b) => {
    const maxA = a[1].reduce((m, t) => Math.max(m, t.updatedAt), 0);
    const maxB = b[1].reduce((m, t) => Math.max(m, t.updatedAt), 0);
    return maxB - maxA;
  });
  const trimmed = entries.slice(0, MAX_TRACKED_OWNERS);
  const payload: PersistedTrackedPayload = {
    version: 1,
    byOwner: Object.fromEntries(
      trimmed.map(([ownerKey, threads]) => [
        ownerKey,
        {
          threads,
          touchedAt: threads.reduce((m, t) => Math.max(m, t.updatedAt), now),
        },
      ]),
    ),
  };
  safeStorageSet(TRACKED_THREADS_STORAGE_KEY, JSON.stringify(payload));
}

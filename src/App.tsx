import React, { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Compass,
  Flame,
  Loader2,
  Mail,
  Settings,
  User,
} from 'lucide-react';
import type {
  ArticleDetail,
  ArticleLine,
  ArticleSummary,
  BoardInfo,
  FavoriteTreeNode,
  HotArticlesMode,
  PushItem,
} from '../shared/types';
import { HOT_ARTICLES_BOARD } from '../shared/types';
import {
  aidToArticleId,
  articleIdToAid,
  extractTitleParts,
  isValidArticleId,
  isValidBoardName,
} from '../shared/aid';
import { App as CapApp } from '@capacitor/app';
import { isNativeApp } from './native/pttNative';
import { dispatchBackButton } from './lib/backButton';
import { clearCssAnimation, prefersReducedMotion, replayCssAnimation } from './lib/motion';
import { trackHeartbeat } from './lib/analytics';
import { pttBbsSession } from './bbs/session';
import {
  clearHotFeedSwrCache,
  fetchArticleDetail,
  fetchBoardPage,
  fetchHotArticles,
  fetchHotBoards,
  fetchMissingFavoriteHotBoards,
  getStaleHotArticles,
  getStaleHotBoards,
  invalidateArticleCache,
  invalidateBoardCache,
  pollArticlePushesOnce,
  syncCachedArticleDetail,
  type PollArticlePushesResult,
} from './api/pttApi';
import { isAbortError } from './api/http';
import {
  appendPushesToArticleDetail,
  dedupeNestPushesByFloor,
  formatUtc8ArticleDate,
  isNestCommentArticle,
} from '../shared/polling';
import {
  copyMissingInlineReplies,
  findMatchingRealPushIndex,
  mergeBbsTailPushes,
} from '../shared/bbsTailPushes';
import {
  AppStoreProvider,
  readLastVisitedBoard,
  useAppStore,
  writeLastVisitedBoard,
  type StartupPage,
} from './store/useAppStore';
import { useBbsSession } from './hooks/useBbsSession';
import { resolveBbsAccountState } from './lib/bbsAccountState';
import {
  SWIPE_BACK_SCRIM_MAX_OPACITY,
  type SwipeBackHost,
  type SwipeBackPhase,
} from './hooks/useMobileGestures';
import { BoardsPanel, type BoardTab } from './components/Boards/BoardsPanel';
import { ArticleList, type HotFeedMeta } from './components/Articles/ArticleList';
import {
  extractEditableBody,
  findOriginFooterStartIndex,
  getArticleLinePlainText,
} from './lib/articleEditUtils';
import type { MailComposePrefill, MailSubTab } from './components/Mail/MailPanel';
import type { OpenTrackedArticleHandler } from './components/Mail/TrackedThreadsView';
import {
  extractMaxPushFloor,
  resolveTrackedOwnerKey,
  type ArticleInitialJump,
} from './lib/trackedThreads';
import {
  TRACKED_RESUME_DELAY_MS,
  trackedThreadsStore,
  useTrackedThreads,
} from './lib/trackedThreadsStore';
import type {
  ArticlePreviewMeta,
  OptimisticPushEntry,
} from './components/Reader/ArticleReader';
import type {
  EditedArticleInfo,
  PostComposerTarget,
  PublishedArticleInfo,
} from './components/Composer/PostComposerModal';
import { PwaInstallPrompt } from './components/Layout/PwaInstallPrompt';
import { DemoBanner } from './components/Layout/DemoBanner';
import { ErrorBoundary } from './components/Layout/ErrorBoundary';
import { isDemoMode } from './lib/demoMode';
import {
  canUseTwoPaneLayout,
  resolveShellLayout,
  useIosLayoutTraits,
} from './lib/iosLayoutTraits';
import { useAppUpdate } from './lib/update';
import { UpdateBanner } from './components/Update/UpdateBanner';

const loadArticleReader = () =>
  import('./components/Reader/ArticleReader').then((m) => ({ default: m.ArticleReader }));
const ArticleReader = React.lazy(loadArticleReader);
const LoginModal = React.lazy(() =>
  import('./components/Terminal/LoginModal').then((m) => ({ default: m.LoginModal })),
);
const MailPanel = React.lazy(() =>
  import('./components/Mail/MailPanel').then((m) => ({ default: m.MailPanel })),
);
const SettingsPanel = React.lazy(() =>
  import('./components/Settings/SettingsPanel').then((m) => ({ default: m.SettingsPanel })),
);
const PostComposerModal = React.lazy(() =>
  import('./components/Composer/PostComposerModal').then((m) => ({
    default: m.PostComposerModal,
  })),
);

function LazyPanelFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-[var(--bg-app)] text-[var(--text-muted)]">
      <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-strong)]" />
    </div>
  );
}

function LazyModalFallback() {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-xl">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-strong)]" />
      </div>
    </div>
  );
}

type NavSection = 'hot' | 'boards' | 'mail' | 'settings';
type MobileView = 'list' | 'reader';

interface SelectedArticleRef {
  board: string;
  id: string;
}

interface ArticleMetaHint {
  title?: string;
  author?: string;
  date?: string;
}

export interface OptimisticPublishedArticle {
  summary: ArticleSummary;
  body?: string;
  createdAt: number;
  priorRealTombstoneCount?: number;
  deletedAuthor?: string;
}

const OPTIMISTIC_ARTICLE_TTL_MS = 120_000;
export const RECENTLY_DELETED_STORAGE_KEY = 'minptt_recently_deleted_v1';
const RECENTLY_DELETED_MAX_ENTRIES = 50;
export const RECENTLY_DELETED_TTL_MS = 15 * 60_000;
export const RECENTLY_EDITED_TTL_MS = 900_000;
export const RECENTLY_PUSHED_TTL_MS = 15 * 60_000;
const RECENTLY_RATED_TTL_MS = 30 * 60_000;
const RECENTLY_RATED_MAX_ENTRIES = 200;
const BBS_AUTO_TAIL_SYNC_COOLDOWN_MS = 10_000;
export const HOT_UPDATE_SCROLL_DEFER_THRESHOLD = 120;
export const EXIT_BACK_CONFIRM_WINDOW_MS = 2000;
export const EXIT_BACK_PROMPT_MESSAGE = '再返回一次即可退出';

export interface RecentlyDeletedEntry {
  deletedAt: number;
  author: string;
}

export interface RecentlyEditedArticleEntry {
  title?: string;
  body?: string;
  editedAt: number;
}

export interface RecentlyPushedRecord {
  entries: OptimisticPushEntry[];
  updatedAt: number;
}

interface RecentlyRatedRecord {
  myVote: 1 | -1 | 0;
  updatedAt: number;
}

/**
 * Overlays a user's just-sent optimistic pushes onto a fetched `ArticleDetail` within
 * the 15-minute `www.ptt.cc` CDN cache window (`RECENTLY_PUSHED_TTL_MS`), and deduplicates
 * each entry cleanly once real HTML / poll / BBS pushes include it.
 */
export function applyRecentlyPushedArticle(
  detail: ArticleDetail,
  record: RecentlyPushedRecord | undefined,
  nowMs = Date.now(),
): { detail: ArticleDetail; remainingEntries: OptimisticPushEntry[]; applied: boolean } {
  if (!record || record.entries.length === 0 || nowMs - record.updatedAt > RECENTLY_PUSHED_TTL_MS) {
    return { detail, remainingEntries: [], applied: false };
  }

  const realPushes = detail.pushes;
  const usedRealIndices = new Set<number>();
  const remainingEntries: OptimisticPushEntry[] = [];
  let minMatchIdx = 0;

  for (const opt of record.entries) {
    const matchedIdx = findMatchingRealPushIndex(realPushes, opt, usedRealIndices, minMatchIdx);
    if (matchedIdx >= 0) {
      usedRealIndices.add(matchedIdx);
      minMatchIdx = Math.max(minMatchIdx, matchedIdx + 1);
    } else {
      remainingEntries.push(opt);
    }
  }

  if (remainingEntries.length === 0) {
    return { detail, remainingEntries: [], applied: false };
  }

  let maxRealFloor = realPushes.length;
  for (const p of realPushes) {
    if (p.floor > maxRealFloor) maxRealFloor = p.floor;
  }

  let addPush = 0;
  let addBoo = 0;
  let addArrow = 0;
  const appended: PushItem[] = remainingEntries.map((opt, idx) => {
    if (opt.tag === '推') addPush++;
    else if (opt.tag === '噓') addBoo++;
    else addArrow++;
    return {
      floor: maxRealFloor + idx + 1,
      tag: opt.tag,
      userId: opt.userId,
      content: opt.content,
      segments: [{ type: 'text', text: opt.content }],
      ipDatetime: opt.ipDatetime,
      isOp: Boolean(detail.authorId && opt.userId.toLowerCase() === detail.authorId.toLowerCase()),
      media: [],
      isOptimistic: true,
      ...(opt.commentLines ? { commentLines: opt.commentLines } : {}),
      ...(opt.mode ? { mode: opt.mode } : {}),
    };
  });

  return {
    detail: {
      ...detail,
      pushes: [...realPushes, ...appended],
      stats: {
        total: detail.stats.total + appended.length,
        push: detail.stats.push + addPush,
        boo: detail.stats.boo + addBoo,
        arrow: detail.stats.arrow + addArrow,
        score: detail.stats.score + addPush - addBoo,
      },
    },
    remainingEntries,
    applied: true,
  };
}

/**
 * Strips all explicitly flagged `isOptimistic === true` pushes from `detail` regardless of
 * TTL or position, while NEVER stripping real confirmed pushes (even on no-IP boards).
 */
export function stripOptimisticTailPushes(
  detail: ArticleDetail,
  _record?: RecentlyPushedRecord | undefined,
  _nowMs = Date.now(),
): ArticleDetail {
  if (detail.pushes.length === 0 || !detail.pushes.some((p) => p.isOptimistic)) {
    return detail;
  }

  let remPush = 0;
  let remBoo = 0;
  let remArrow = 0;
  const remaining: PushItem[] = [];
  for (const p of detail.pushes) {
    if (p.isOptimistic) {
      if (p.tag === '推') remPush++;
      else if (p.tag === '噓') remBoo++;
      else remArrow++;
    } else {
      remaining.push(p);
    }
  }
  const removed = detail.pushes.length - remaining.length;

  return {
    ...detail,
    pushes: remaining,
    stats: {
      total: Math.max(0, detail.stats.total - removed),
      push: Math.max(0, detail.stats.push - remPush),
      boo: Math.max(0, detail.stats.boo - remBoo),
      arrow: Math.max(0, detail.stats.arrow - remArrow),
      score: detail.stats.score - remPush + remBoo,
    },
  };
}

export function isMeaningfulArticleTitle(title: string | null | undefined): title is string {
  const trimmed = title?.trim();
  return Boolean(trimmed && trimmed !== '(無標題)');
}

export function resolveAnchoredAccountUsername(snap: {
  isAuthenticated: boolean;
  accountState?: 'connected' | 'reconnecting' | 'offline_ready' | 'logged_out';
  hasSavedCredentials?: boolean;
  username: string | null;
  savedUsername?: string | null;
}): string | null {
  if (snap.isAuthenticated) return snap.username || null;
  const state = resolveBbsAccountState(snap);
  return state === 'logged_out' ? null : snap.savedUsername || null;
}

function normalizeRecentlyDeletedKey(rawKey: string): string | null {
  const sep = rawKey.indexOf(':');
  if (sep <= 0 || sep >= rawKey.length - 1) return null;
  const board = rawKey.slice(0, sep).trim().toLowerCase();
  const id = rawKey.slice(sep + 1).trim().toUpperCase();
  return board && id ? `${board}:${id}` : null;
}

export function buildDeletedTombstoneTitle(author: string): string {
  const trimmed = author.trim();
  const authorTag = trimmed && trimmed !== '-' ? trimmed : '';
  return authorTag ? `(本文已被刪除) [${authorTag}]` : '(本文已被刪除)';
}

export function loadRecentlyDeletedMap(
  now = Date.now(),
  ttlMs = RECENTLY_DELETED_TTL_MS,
): Map<string, RecentlyDeletedEntry> {
  const result = new Map<string, RecentlyDeletedEntry>();
  if (typeof window === 'undefined') return result;
  try {
    const raw = window.localStorage.getItem(RECENTLY_DELETED_STORAGE_KEY);
    if (!raw) return result;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result;
    const valid = new Map<string, RecentlyDeletedEntry>();
    for (const [rawKey, value] of Object.entries(parsed as Record<string, unknown>)) {
      const key = normalizeRecentlyDeletedKey(rawKey);
      if (!key || !value || typeof value !== 'object') continue;
      const entry = value as Partial<RecentlyDeletedEntry>;
      if (
        typeof entry.deletedAt !== 'number' ||
        !Number.isFinite(entry.deletedAt) ||
        entry.deletedAt < 0 ||
        now - entry.deletedAt > ttlMs
      ) {
        continue;
      }
      const author = typeof entry.author === 'string' ? entry.author : '';
      const existing = valid.get(key);
      if (!existing || entry.deletedAt >= existing.deletedAt) {
        valid.set(key, { deletedAt: entry.deletedAt, author });
      }
    }
    const trimmed = Array.from(valid.entries())
      .sort((a, b) => a[1].deletedAt - b[1].deletedAt)
      .slice(-RECENTLY_DELETED_MAX_ENTRIES);
    for (const [key, entry] of trimmed) {
      result.set(key, entry);
    }
  } catch {
    // ignore storage / malformed JSON errors
  }
  return result;
}

export function persistRecentlyDeletedMap(
  map: ReadonlyMap<string, RecentlyDeletedEntry>,
  now = Date.now(),
  ttlMs = RECENTLY_DELETED_TTL_MS,
): void {
  if (typeof window === 'undefined') return;
  try {
    const valid = new Map<string, RecentlyDeletedEntry>();
    for (const [rawKey, entry] of map.entries()) {
      const key = normalizeRecentlyDeletedKey(rawKey);
      if (
        !key ||
        !entry ||
        typeof entry.deletedAt !== 'number' ||
        !Number.isFinite(entry.deletedAt) ||
        entry.deletedAt < 0 ||
        now - entry.deletedAt > ttlMs
      ) {
        continue;
      }
      const author = typeof entry.author === 'string' ? entry.author : '';
      const existing = valid.get(key);
      if (!existing || entry.deletedAt >= existing.deletedAt) {
        valid.set(key, { deletedAt: entry.deletedAt, author });
      }
    }
    if (valid.size === 0) {
      window.localStorage.removeItem(RECENTLY_DELETED_STORAGE_KEY);
      return;
    }
    const trimmed = Array.from(valid.entries())
      .sort((a, b) => a[1].deletedAt - b[1].deletedAt)
      .slice(-RECENTLY_DELETED_MAX_ENTRIES);
    window.localStorage.setItem(
      RECENTLY_DELETED_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(trimmed)),
    );
  } catch {
    // ignore storage quota errors
  }
}

function deleteFromArticleMap<T>(map: Map<string, T>, boardLower: string, articleId: string): void {
  const rawKey = `${boardLower}:${articleId}`;
  const upperKey = `${boardLower}:${articleId.toUpperCase()}`;
  map.delete(rawKey);
  if (upperKey !== rawKey) {
    map.delete(upperKey);
  }
  const prefix = `${boardLower}:`;
  const idUpper = articleId.toUpperCase();
  for (const key of map.keys()) {
    if (key.startsWith(prefix) && key.slice(prefix.length).toUpperCase() === idUpper) {
      map.delete(key);
    }
  }
}

export function applyRecentlyDeletedSummaries(
  list: ArticleSummary[],
  deletedMap: ReadonlyMap<string, RecentlyDeletedEntry>,
  options: { isHotFeed: boolean; now?: number; ttlMs?: number },
): ArticleSummary[] {
  if (deletedMap.size === 0 || list.length === 0) return list;
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? RECENTLY_DELETED_TTL_MS;
  const lookup = (a: ArticleSummary): RecentlyDeletedEntry | undefined => {
    const boardLower = a.board.toLowerCase();
    return (
      deletedMap.get(`${boardLower}:${a.id}`) ??
      deletedMap.get(`${boardLower}:${a.id.toUpperCase()}`)
    );
  };

  if (options.isHotFeed) {
    let changed = false;
    const filtered: ArticleSummary[] = [];
    for (const a of list) {
      const entry = lookup(a);
      if (entry && now - entry.deletedAt <= ttlMs) {
        changed = true;
        continue;
      }
      filtered.push(a);
    }
    return changed ? filtered : list;
  }

  let changed = false;
  const next = list.map((a) => {
    const entry = lookup(a);
    if (!entry || now - entry.deletedAt > ttlMs) {
      return a;
    }
    if (a.isDeleted) {
      return a;
    }
    changed = true;
    const entryAuthor = entry.author.trim();
    const itemAuthor = a.author.trim();
    const authorTag =
      entryAuthor && entryAuthor !== '-'
        ? entryAuthor
        : itemAuthor && itemAuthor !== '-'
          ? itemAuthor
          : '';
    const tombstoneTitle = buildDeletedTombstoneTitle(authorTag);
    return {
      ...a,
      aid: null,
      title: tombstoneTitle,
      cleanTitle: tombstoneTitle,
      category: null,
      isReply: false,
      author: '-',
      pushRaw: '',
      pushScore: 0,
      isDeleted: true,
      url: '',
    };
  });
  return changed ? next : list;
}

export function shouldDeferHotFeedUpdate(
  hadExistingArticles: boolean,
  scrollTop: number,
  currentArticles: ArticleSummary[],
  nextArticles: ArticleSummary[],
): boolean {
  if (!hadExistingArticles || scrollTop < HOT_UPDATE_SCROLL_DEFER_THRESHOLD) {
    return false;
  }
  if (nextArticles.length === 0) return false;
  const sig = (list: ArticleSummary[]) =>
    list
      .slice(0, 40)
      .map((a) => `${a.board}:${a.id}:${a.pushRaw}`)
      .join('|');
  return sig(currentArticles) !== sig(nextArticles);
}

export function formatOptimisticArticleDate(now = new Date()): string {
  return formatUtc8ArticleDate(now);
}

export function createOptimisticArticle(
  info: PublishedArticleInfo,
  now = new Date(),
): ArticleSummary {
  const board = info.board.trim();
  const title = info.title.trim();
  const author = info.author.trim();
  const { category, cleanTitle, isReply } = extractTitleParts(title);

  const rawAid = info.aid?.trim();
  const normalizedAid = rawAid ? (rawAid.startsWith('#') ? rawAid : `#${rawAid}`) : null;
  const rawArticleId = info.articleId?.trim();
  const resolvedArticleId =
    (rawArticleId && isValidArticleId(rawArticleId) ? rawArticleId : null) ||
    (normalizedAid ? aidToArticleId(normalizedAid) : null) ||
    `optimistic-${now.getTime()}-${Math.random().toString(36).slice(2, 7)}`;
  const resolvedAid =
    normalizedAid ||
    (isValidArticleId(resolvedArticleId) ? articleIdToAid(resolvedArticleId) : null);
  const url = isValidArticleId(resolvedArticleId)
    ? `https://www.ptt.cc/bbs/${encodeURIComponent(board)}/${encodeURIComponent(resolvedArticleId)}.html`
    : '';

  return {
    id: resolvedArticleId,
    board,
    title,
    category,
    cleanTitle,
    isReply,
    author,
    date: formatOptimisticArticleDate(now),
    pushRaw: '',
    pushScore: 0,
    url,
    aid: resolvedAid,
    isPinned: false,
    isDeleted: false,
  };
}

function normalizeArticleTitleForMatch(title: string): string {
  return title.replace(/\s+/g, '').trim().toLowerCase();
}

function matchesDeletedTombstoneTitle(
  rowTitle: string,
  tombstoneTitle: string,
  deletedAuthor?: string,
): boolean {
  const normRow = normalizeArticleTitleForMatch(rowTitle);
  if (!normRow) return false;
  if (normRow === normalizeArticleTitleForMatch(tombstoneTitle)) return true;
  const authorTag = deletedAuthor?.trim();
  if (authorTag && authorTag !== '-' && normRow.includes(`[${authorTag.toLowerCase()}]`)) {
    return true;
  }
  return false;
}

/**
 * Converts a matching pending optimistic post into a deleted tombstone entry (recording how many
 * matching real tombstones already existed on that board) instead of dropping it, so stale board
 * refreshes before www.ptt.cc lists the post do not wipe the `(本文已被刪除)` placeholder.
 */
export function markOptimisticArticleDeleted(
  optimistic: readonly OptimisticPublishedArticle[],
  currentArticles: readonly ArticleSummary[],
  board: string,
  articleId: string,
  author: string,
  nowMs = Date.now(),
): OptimisticPublishedArticle[] {
  if (optimistic.length === 0) return [];
  const boardLower = board.toLowerCase();
  const articleIdUpper = articleId.toUpperCase();
  const hasMatch = optimistic.some(
    (entry) =>
      entry.summary.board.toLowerCase() === boardLower &&
      entry.summary.id.toUpperCase() === articleIdUpper,
  );
  if (!hasMatch) return [...optimistic];

  const tombstoneTitle = buildDeletedTombstoneTitle(author);
  const optIdsOnBoard = new Set<string>();
  for (const entry of optimistic) {
    if (entry.summary.board.toLowerCase() === boardLower) {
      optIdsOnBoard.add(entry.summary.id.toUpperCase());
    }
  }
  let priorRealTombstoneCount = 0;
  for (const row of currentArticles) {
    if (
      row.board.toLowerCase() === boardLower &&
      row.isDeleted &&
      !optIdsOnBoard.has(row.id.toUpperCase()) &&
      matchesDeletedTombstoneTitle(row.title, tombstoneTitle, author)
    ) {
      priorRealTombstoneCount++;
    }
  }

  return optimistic.map((entry) => {
    if (
      entry.summary.board.toLowerCase() !== boardLower ||
      entry.summary.id.toUpperCase() !== articleIdUpper
    ) {
      return entry;
    }
    return {
      summary: {
        ...entry.summary,
        aid: null,
        title: tombstoneTitle,
        cleanTitle: tombstoneTitle,
        category: null,
        isReply: false,
        author: '-',
        pushRaw: '',
        pushScore: 0,
        isDeleted: true,
        url: '',
      },
      createdAt: nowMs,
      priorRealTombstoneCount,
      deletedAuthor: author.trim(),
    };
  });
}

/**
 * Reconciles optimistically prepended published posts (and converted deleted tombstones) with
 * refreshed board articles from www.ptt.cc:
 * - Retains pending optimistic rows for the target board until www.ptt.cc returns the real article
 * - Retains deleted optimistic tombstones until www.ptt.cc returns the matching articleId (already
 *   masked by `applyRecentlyDeletedSummaries`) or a new matching `isDeleted` row beyond
 *   `priorRealTombstoneCount` (or until `OPTIMISTIC_ARTICLE_TTL_MS` expires)
 * - Deduplicates live optimistic rows once matched by exact articleId, #AID, or author + normalized title
 * - Preserves pending optimistic rows belonging to other boards untouched
 */
export function reconcileOptimisticArticles(
  realArticles: ArticleSummary[],
  optimistic: OptimisticPublishedArticle[],
  board: string,
  nowMs = Date.now(),
): {
  mergedArticles: ArticleSummary[];
  remainingOptimistic: OptimisticPublishedArticle[];
} {
  if (optimistic.length === 0) {
    return { mergedArticles: realArticles, remainingOptimistic: [] };
  }

  const boardLower = board.toLowerCase();
  const usedRealIndices = new Set<number>();
  const remainingOptimistic: OptimisticPublishedArticle[] = [];
  const prependForBoard: ArticleSummary[] = [];

  // Match deleted optimistic tombstones against exact real.id first so an already-masked stale row
  // cannot consume the count-based tombstone slot belonging to a different deleted optimistic post.
  const deletedIdMatchedIndices = new Set<number>();
  for (let eIdx = 0; eIdx < optimistic.length; eIdx++) {
    const entry = optimistic[eIdx];
    if (nowMs - entry.createdAt > OPTIMISTIC_ARTICLE_TTL_MS) continue;
    if (entry.summary.board.toLowerCase() !== boardLower) continue;
    if (!entry.summary.isDeleted) continue;
    if (!isValidArticleId(entry.summary.id)) continue;
    const optIdUpper = entry.summary.id.toUpperCase();
    const matchIdx = realArticles.findIndex(
      (real, i) =>
        !usedRealIndices.has(i) &&
        real.board.toLowerCase() === boardLower &&
        real.id.toUpperCase() === optIdUpper,
    );
    if (matchIdx >= 0) {
      usedRealIndices.add(matchIdx);
      deletedIdMatchedIndices.add(eIdx);
    }
  }

  for (let eIdx = 0; eIdx < optimistic.length; eIdx++) {
    const entry = optimistic[eIdx];
    if (nowMs - entry.createdAt > OPTIMISTIC_ARTICLE_TTL_MS) {
      continue;
    }
    if (entry.summary.board.toLowerCase() !== boardLower) {
      remainingOptimistic.push(entry);
      continue;
    }

    const opt = entry.summary;
    if (opt.isDeleted) {
      if (deletedIdMatchedIndices.has(eIdx)) {
        continue;
      }
      const matchingRealTombstoneIndices: number[] = [];
      for (let i = 0; i < realArticles.length; i++) {
        if (usedRealIndices.has(i)) continue;
        const real = realArticles[i];
        if (
          real.board.toLowerCase() === boardLower &&
          real.isDeleted &&
          matchesDeletedTombstoneTitle(real.title, opt.title, entry.deletedAuthor)
        ) {
          matchingRealTombstoneIndices.push(i);
        }
      }
      if (matchingRealTombstoneIndices.length > (entry.priorRealTombstoneCount ?? 0)) {
        usedRealIndices.add(matchingRealTombstoneIndices[0]);
      } else {
        remainingOptimistic.push(entry);
        prependForBoard.push(opt);
      }
      continue;
    }

    const optHasRealId = isValidArticleId(opt.id);
    const optIdUpper = opt.id.toUpperCase();
    const optAuthorLower = opt.author.trim().toLowerCase();
    const optTitleNorm = normalizeArticleTitleForMatch(opt.title);

    let matchedIdx = -1;
    for (let i = 0; i < realArticles.length; i++) {
      if (usedRealIndices.has(i)) continue;
      const real = realArticles[i];
      if (real.board.toLowerCase() !== boardLower) continue;

      if (optHasRealId && real.id.toUpperCase() === optIdUpper) {
        matchedIdx = i;
        break;
      }
      if (opt.aid && real.aid && real.aid === opt.aid) {
        matchedIdx = i;
        break;
      }
      if (
        !real.isDeleted &&
        optAuthorLower &&
        real.author.trim().toLowerCase() === optAuthorLower &&
        optTitleNorm &&
        normalizeArticleTitleForMatch(real.title) === optTitleNorm
      ) {
        matchedIdx = i;
        break;
      }
    }

    if (matchedIdx >= 0) {
      usedRealIndices.add(matchedIdx);
    } else {
      remainingOptimistic.push(entry);
      prependForBoard.push(opt);
    }
  }

  if (prependForBoard.length === 0) {
    return { mergedArticles: realArticles, remainingOptimistic };
  }

  const prependIds = new Set(
    prependForBoard.map((a) => `${a.board.toLowerCase()}:${a.id.toUpperCase()}`),
  );
  const dedupedReal = realArticles.filter(
    (a) => !prependIds.has(`${a.board.toLowerCase()}:${a.id.toUpperCase()}`),
  );

  return {
    mergedArticles: [...prependForBoard, ...dedupedReal],
    remainingOptimistic,
  };
}

function buildOptimisticEditedLines(body: string, prevLines?: ArticleLine[]): ArticleLine[] {
  const bodyLines: ArticleLine[] = body
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => ({
      segments: line.length > 0 ? [{ type: 'text', text: line }] : [],
      ...(line.startsWith('※ 引述') || line.startsWith(': ') || line.startsWith('> ')
        ? { isQuote: true }
        : {}),
    }));
  if (!prevLines || prevLines.length === 0) {
    return bodyLines;
  }
  const footerStart = findOriginFooterStartIndex(prevLines.map(getArticleLinePlainText));
  if (footerStart < 0) {
    return bodyLines;
  }
  return [...bodyLines, ...prevLines.slice(footerStart)];
}

/**
 * Builds an optimistic `ArticleDetail` from a freshly published post so the user can immediately
 * read and push it if `www.ptt.cc` briefly returns HTTP 404 before serving `M.*.html`.
 */
export function buildOptimisticPublishedDetail(entry: OptimisticPublishedArticle): ArticleDetail {
  const { summary, body } = entry;
  const lines = body !== undefined ? buildOptimisticEditedLines(body) : [];
  const url =
    summary.url ||
    (isValidArticleId(summary.id)
      ? `https://www.ptt.cc/bbs/${encodeURIComponent(summary.board)}/${encodeURIComponent(summary.id)}.html`
      : '');
  return {
    id: summary.id,
    board: summary.board,
    aid: summary.aid ?? (isValidArticleId(summary.id) ? articleIdToAid(summary.id) : null),
    author: summary.author,
    authorId: summary.author,
    title: summary.title,
    category: summary.category,
    cleanTitle: summary.cleanTitle,
    date: summary.date,
    url,
    lines,
    pushes: [],
    media: [],
    stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
  };
}

/**
 * Overlays a recently edited title/body onto a fetched `ArticleDetail` within the
 * 15-minute `www.ptt.cc` CDN cache window (`RECENTLY_EDITED_TTL_MS`):
 * - PTT `T` only updates `.DIR` (never `M.*.html`'s header), so `entry.title` always wins within TTL.
 * - While `M.*.html` is still serving pre-edit body lines, overlays `entry.body` while keeping
 *   fresh `detail.pushes` and trailing origin footer intact; once CDN catches up, keeps rich parsed lines.
 */
export function applyRecentlyEditedArticle(
  detail: ArticleDetail,
  entry: RecentlyEditedArticleEntry | undefined,
  nowMs = Date.now(),
): ArticleDetail {
  if (!entry || nowMs - entry.editedAt > RECENTLY_EDITED_TTL_MS) {
    return detail;
  }
  let next = detail;
  if (entry.title && entry.title.trim()) {
    const editedTitle = entry.title.trim();
    const { category, cleanTitle } = extractTitleParts(editedTitle);
    next = {
      ...next,
      title: editedTitle,
      category,
      cleanTitle,
    };
  }
  if (entry.body !== undefined) {
    const normalizedEditedBody = entry.body.replace(/\r\n?/g, '\n');
    const fetchedEditableBody = extractEditableBody(next.lines).replace(/\r\n?/g, '\n');
    if (fetchedEditableBody !== normalizedEditedBody) {
      next = {
        ...next,
        lines: buildOptimisticEditedLines(normalizedEditedBody, next.lines),
      };
    }
  }
  return next;
}

export function applyRecentlyEditedSummaries(
  list: ArticleSummary[],
  recentlyEdited: Map<string, RecentlyEditedArticleEntry>,
  nowMs = Date.now(),
): ArticleSummary[] {
  if (recentlyEdited.size === 0 || list.length === 0) return list;
  let changed = false;
  const next = list.map((item) => {
    const key = `${item.board.toLowerCase()}:${item.id}`;
    const entry = recentlyEdited.get(key);
    if (!entry) return item;
    if (nowMs - entry.editedAt > RECENTLY_EDITED_TTL_MS) {
      recentlyEdited.delete(key);
      return item;
    }
    const editedTitle = entry.title?.trim();
    if (!editedTitle || item.title === editedTitle) {
      return item;
    }
    changed = true;
    const { category, cleanTitle, isReply } = extractTitleParts(editedTitle);
    return {
      ...item,
      title: editedTitle,
      category,
      cleanTitle,
      isReply,
    };
  });
  return changed ? next : list;
}

/**
 * Preserves newer classic pushes / OP inline replies already present in `prev`
 * (e.g. obtained via BBS tail sync) when an HTTP refresh returns stale cached HTML.
 */
export function preserveSyncedPushesOnRefresh(
  prev: ArticleDetail | null | undefined,
  fetched: ArticleDetail,
): { detail: ArticleDetail; preserved: boolean } {
  if (
    !prev ||
    prev.board.toLowerCase() !== fetched.board.toLowerCase() ||
    prev.id !== fetched.id ||
    fetched.commentMode === 'nest'
  ) {
    return { detail: fetched, preserved: false };
  }

  // Never propagate optimistic pushes from `prev` into fetched/cached real article state
  const prevRealPushes = prev.pushes.some((p) => p.isOptimistic)
    ? prev.pushes.filter((p) => !p.isOptimistic)
    : prev.pushes;
  if (prevRealPushes.length === 0) {
    return { detail: fetched, preserved: false };
  }

  // When `prev` has no newer tail pushes, ONLY copy missing OP inlineReplies onto matching pushes
  // in `fetched` — NEVER append pushes from `prev` onto `fetched`.
  if (prevRealPushes.length <= fetched.pushes.length) {
    const copied = copyMissingInlineReplies(fetched, prevRealPushes);
    if (copied.updatedInlineReplies > 0) {
      return { detail: copied.detail, preserved: true };
    }
    return { detail: fetched, preserved: false };
  }

  // When `prev` has a newer tail than `fetched`, pass only the relevant tail slice into
  // `mergeBbsTailPushes` so earlier edits (e.g. 1F..20F) can never break tail overlap matching.
  const tailStart = Math.max(0, fetched.pushes.length - 25);
  const tailSlice = prevRealPushes.slice(tailStart);
  const merged = mergeBbsTailPushes(fetched, tailSlice);
  if (merged.addedCount > 0 || merged.updatedInlineReplies > 0) {
    return { detail: merged.detail, preserved: true };
  }
  return { detail: fetched, preserved: false };
}

export interface ResolvePolledPushDeltaResult {
  detail: ArticleDetail;
  needsRefetch: boolean;
}

/**
 * Resolves a polled Live push delta onto `cur` without ever appending across a missing gap:
 * - When `cur.pushes.length < baseCount`, returns `needsRefetch: true` and leaves `cur` untouched.
 * - For `CONFIG_NEST` articles, deduplicates incoming comments strictly by authoritative `floor`.
 * - When `cur.pushes.length > baseCount` (e.g. BBS tail sync ran ahead of nchan), merges via
 *   `mergeBbsTailPushes` so brand-new Live pushes are appended with zero duplicates.
 * - When `cur.pushes.length === baseCount`, strictly appends via `appendPushesToArticleDetail`
 *   so identical same-minute pushes are never dropped.
 */
export function resolvePolledPushDelta(
  cur: ArticleDetail,
  result: PollArticlePushesResult,
): ResolvePolledPushDeltaResult {
  if (result.status !== 'updated' || !result.pushes || result.pushes.length === 0) {
    return { detail: cur, needsRefetch: false };
  }
  const baseCount = result.basePushCount ?? 0;
  const incomingPushes = result.pushes;
  const incomingMedia = result.media ?? [];

  if (cur.pushes.length < baseCount) {
    return { detail: cur, needsRefetch: true };
  }

  if (isNestCommentArticle(cur, incomingPushes)) {
    const deduped = dedupeNestPushesByFloor(
      cur.pushes,
      incomingPushes,
      incomingMedia,
      cur.commentMode === 'nest',
    );
    if (deduped.pushes.length === 0) {
      return { detail: cur, needsRefetch: false };
    }
    return {
      detail: appendPushesToArticleDetail(cur, deduped.pushes, deduped.media),
      needsRefetch: false,
    };
  }

  if (cur.pushes.length > baseCount) {
    const merged = mergeBbsTailPushes(cur, incomingPushes);
    return {
      detail: merged.addedCount > 0 || merged.updatedInlineReplies > 0 ? merged.detail : cur,
      needsRefetch: false,
    };
  }

  return {
    detail: appendPushesToArticleDetail(cur, incomingPushes, incomingMedia),
    needsRefetch: false,
  };
}

/**
 * Merges a polled Live push delta onto `cur`. When `cur.pushes.length < baseCount`,
 * refuses to append across the gap (returning `cur` unchanged) and invokes `opts?.onGap`.
 */
export function mergePolledPushDelta(
  cur: ArticleDetail,
  result: PollArticlePushesResult,
  opts?: { onGap?: () => void },
): ArticleDetail {
  const resolved = resolvePolledPushDelta(cur, result);
  if (resolved.needsRefetch) {
    opts?.onGap?.();
  }
  return resolved.detail;
}

function safeDecodeURIComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function parseHashRoute(
  hashInput?: string,
): { board: string; article: SelectedArticleRef | null } {
  const rawHash =
    hashInput !== undefined
      ? hashInput
      : typeof window !== 'undefined'
        ? window.location.hash
        : '';
  const hash = rawHash.replace(/^#\/?/, '').trim();
  if (!hash) return { board: HOT_ARTICLES_BOARD, article: null };
  const parts = hash.split('/').filter(Boolean);
  const first = safeDecodeURIComponent(parts[0] || HOT_ARTICLES_BOARD).trim();
  if (first === '_hot' || first === HOT_ARTICLES_BOARD) {
    const artBoard = parts[1] ? safeDecodeURIComponent(parts[1]).trim() : null;
    const rawArtId = parts[2] ? safeDecodeURIComponent(parts[2]).trim() : null;
    const artId = rawArtId ? rawArtId.replace(/\.html$/i, '') : null;
    const validArticle =
      artBoard &&
      artId &&
      artBoard !== '.' &&
      artBoard !== '..' &&
      isValidBoardName(artBoard) &&
      isValidArticleId(artId)
        ? { board: artBoard, id: artId }
        : null;
    return {
      board: HOT_ARTICLES_BOARD,
      article: validArticle,
    };
  }
  if (first === '.' || first === '..' || !isValidBoardName(first)) {
    return { board: HOT_ARTICLES_BOARD, article: null };
  }
  const rawArticleId = parts[1] ? safeDecodeURIComponent(parts[1]).trim() : null;
  const articleId = rawArticleId ? rawArticleId.replace(/\.html$/i, '') : null;
  return {
    board: first,
    article: articleId && isValidArticleId(articleId) ? { board: first, id: articleId } : null,
  };
}

export function hasExplicitHashRoute(hashInput?: string): boolean {
  const rawHash =
    hashInput !== undefined
      ? hashInput
      : typeof window !== 'undefined'
        ? window.location.hash
        : '';
  return rawHash.replace(/^#\/?/, '').trim().length > 0;
}

const DESKTOP_MASTER_PANE_WIDTH_CLASS = 'w-[clamp(18.5rem,35vw,25rem)]';
const COMPACT_TWO_PANE_MASTER_WIDTH_CLASS = 'w-[clamp(16.75rem,40.5vw,19.5rem)]';

export interface InitialLaunchState {
  board: string;
  activeSection: NavSection;
  boardDrillOpen: boolean;
  boardTab: BoardTab;
  skipInitialBoardFetch: boolean;
  hasExplicitHash: boolean;
}

export function resolveInitialLaunch(params: {
  initialRoute: { board: string; article: SelectedArticleRef | null };
  hasExplicitHash: boolean;
  startupPage: StartupPage;
  lastVisitedBoard: string | null;
  favorites: readonly string[];
}): InitialLaunchState {
  const { initialRoute, hasExplicitHash, startupPage, lastVisitedBoard } = params;
  if (hasExplicitHash || startupPage === 'hot') {
    const isHot = initialRoute.board === HOT_ARTICLES_BOARD;
    return {
      board: initialRoute.board,
      activeSection: isHot ? 'hot' : 'boards',
      boardDrillOpen: !isHot,
      boardTab: 'favorites',
      skipInitialBoardFetch: false,
      hasExplicitHash,
    };
  }

  const cleanLast =
    lastVisitedBoard &&
    lastVisitedBoard !== HOT_ARTICLES_BOARD &&
    isValidBoardName(lastVisitedBoard)
      ? lastVisitedBoard
      : null;

  if (startupPage === 'last_board' && cleanLast) {
    return {
      board: cleanLast,
      activeSection: 'boards',
      boardDrillOpen: true,
      boardTab: 'favorites',
      skipInitialBoardFetch: false,
      hasExplicitHash: false,
    };
  }

  const boardTab: BoardTab = startupPage === 'hot_boards' ? 'hot' : 'favorites';
  return {
    board: HOT_ARTICLES_BOARD,
    activeSection: 'boards',
    boardDrillOpen: false,
    boardTab,
    skipInitialBoardFetch: true,
    hasExplicitHash: false,
  };
}

function MinPttAppShell() {
  const initialRoute = useMemo(() => parseHashRoute(), []);
  const {
    settings,
    favorites,
    pttFavoritesOwner,
    bookmarks,
    history,
    updateSettings,
    recordArticleVisit,
    syncPttFavorites,
    clearPttFavorites,
    setFavoriteSyncDelegate,
  } = useAppStore();
  const initialLaunch = useMemo(
    () =>
      resolveInitialLaunch({
        initialRoute,
        hasExplicitHash: hasExplicitHashRoute(),
        startupPage: settings.startupPage,
        lastVisitedBoard: readLastVisitedBoard(),
        favorites,
      }),
    // Evaluate startup destination once on initial mount so changing settings doesn't jump away.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const deferInitialHotFetchRef = useRef<boolean>(initialLaunch.skipInitialBoardFetch);
  const bbs = useBbsSession();
  const appUpdate = useAppUpdate();
  const demoMode = isDemoMode();
  const settingsAppUpdate = useMemo(
    () => ({
      enabled: appUpdate.enabled,
      status: appUpdate.status,
      update: appUpdate.update,
      currentVersion: appUpdate.currentVersion,
      checkNow: appUpdate.checkNow,
      openDownload: appUpdate.openDownload,
    }),
    [
      appUpdate.enabled,
      appUpdate.status,
      appUpdate.update,
      appUpdate.currentVersion,
      appUpdate.checkNow,
      appUpdate.openDownload,
    ],
  );

  // Hot boards (SWR instant hydrate from last session)
  const [hotBoards, setHotBoards] = useState<BoardInfo[]>(() => getStaleHotBoards());
  const [loadingHot, setLoadingHot] = useState(false);
  const [hotError, setHotError] = useState<string | null>(null);
  const [syncingFavorites, setSyncingFavorites] = useState(false);
  const [boardTab, setBoardTab] = useState<BoardTab>(initialLaunch.boardTab);

  // Active board & articles (SWR instant hydrate when launching into Hot Articles)
  const initialStaleHot = useMemo(
    () =>
      !initialLaunch.skipInitialBoardFetch && initialLaunch.board === HOT_ARTICLES_BOARD
        ? getStaleHotArticles('all', settings.over18Confirmed)
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [selectedBoard, setSelectedBoard] = useState<string>(initialLaunch.board);
  const [hotMode, setHotMode] = useState<HotArticlesMode>(() =>
    favorites.length > 0 ? 'favorites' : 'all',
  );
  const [hotMeta, setHotMeta] = useState<HotFeedMeta | null>(() =>
    initialStaleHot
      ? {
          scannedCount: initialStaleHot.scannedBoards.length,
          scannedBoards: initialStaleHot.scannedBoards,
          skippedOver18Boards: initialStaleHot.skippedOver18Boards,
          updatedAt: initialStaleHot.updatedAt,
        }
      : null,
  );
  const hotMetaRef = useRef(hotMeta);
  hotMetaRef.current = hotMeta;
  const [hotFeedResetEpoch, setHotFeedResetEpoch] = useState(0);
  const [activeQuery, setActiveQuery] = useState<string>('');
  const [articles, setArticles] = useState<ArticleSummary[]>(() => initialStaleHot?.articles ?? []);
  const [pinnedArticles, setPinnedArticles] = useState<ArticleSummary[]>([]);
  const [prevPage, setPrevPage] = useState<number | null>(null);
  const [loadingBoard, setLoadingBoard] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [requiresOver18, setRequiresOver18] = useState(false);
  const [pendingHotUpdate, setPendingHotUpdate] = useState<{
    articles: ArticleSummary[];
    meta: HotFeedMeta;
  } | null>(null);
  const pendingHotUpdateRef = useRef(pendingHotUpdate);
  pendingHotUpdateRef.current = pendingHotUpdate;

  // Active article reader
  const [selectedArticle, setSelectedArticle] = useState<SelectedArticleRef | null>(
    initialRoute.article,
  );
  const [articleDetail, setArticleDetail] = useState<ArticleDetail | null>(null);
  const [loadingArticle, setLoadingArticle] = useState(false);
  const [articleError, setArticleError] = useState<string | null>(null);
  const [articleRequiresOver18, setArticleRequiresOver18] = useState(false);
  const [liveModeActive, setLiveModeActive] = useState(false);

  // Unified responsive 4-tab navigation & overlays
  const [activeSection, setActiveSection] = useState<NavSection>(initialLaunch.activeSection);
  const [mobileView, setMobileView] = useState<MobileView>(() =>
    initialRoute.article ? 'reader' : 'list',
  );
  const [boardDrillOpen, setBoardDrillOpen] = useState<boolean>(initialLaunch.boardDrillOpen);
  const [masterPaneCollapsed, setMasterPaneCollapsed] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [loginModalMode, setLoginModalMode] = useState<'default' | 'add_account'>('default');
  const [mailPrefill, setMailPrefill] = useState<MailComposePrefill | null>(null);
  const [unreadMailCount, setUnreadMailCount] = useState(0);
  const [composerTarget, setComposerTarget] = useState<PostComposerTarget | null>(null);
  const bbsAccountState = resolveBbsAccountState(bbs);
  const anchoredAccountUser = resolveAnchoredAccountUsername({
    isAuthenticated: bbs.isAuthenticated,
    accountState: bbsAccountState,
    username: bbs.username,
    savedUsername: bbs.savedUsername,
  });
  const activeAccountKey =
    bbsAccountState === 'logged_out'
      ? 'logged_out'
      : (anchoredAccountUser || '').trim().toLowerCase() || 'guest';
  const trackedOwnerKey = resolveTrackedOwnerKey(bbs);
  const trackedSnap = useTrackedThreads(trackedOwnerKey);
  const [mailInitialTab, setMailInitialTab] = useState<MailSubTab>('inbox');
  const lastMailTabRef = useRef<MailSubTab>('inbox');
  const [pendingArticleJump, setPendingArticleJump] = useState<ArticleInitialJump | null>(null);
  const articleJumpNonceRef = useRef(0);
  const trackedOwnerKeyRef = useRef(trackedOwnerKey);
  trackedOwnerKeyRef.current = trackedOwnerKey;
  const over18ConfirmedRef = useRef(settings.over18Confirmed);
  over18ConfirmedRef.current = settings.over18Confirmed;
  const autoTrackPostsRef = useRef(settings.autoTrackPosts);
  autoTrackPostsRef.current = settings.autoTrackPosts;
  const autoTrackPushesRef = useRef(settings.autoTrackPushes);
  autoTrackPushesRef.current = settings.autoTrackPushes;
  const notifyTrackedUpdatesRef = useRef(settings.notifyTrackedUpdates);
  notifyTrackedUpdatesRef.current = settings.notifyTrackedUpdates;
  const [globalToast, setGlobalToast] = useState<{
    kind: 'ok' | 'err' | 'info';
    text: string;
  } | null>(null);
  const [listScrollTopTick, setListScrollTopTick] = useState(0);
  const [isMdViewport, setIsMdViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 768px)').matches
      : false,
  );
  const iosLayoutTraits = useIosLayoutTraits();
  const canUseTwoPane = useMemo(
    () => canUseTwoPaneLayout({ isMdViewport, iosTraits: iosLayoutTraits }),
    [isMdViewport, iosLayoutTraits],
  );
  const shellLayout = useMemo(
    () =>
      resolveShellLayout({
        isMdViewport,
        iosTraits: iosLayoutTraits,
        layoutMode: settings.layoutMode,
      }),
    [isMdViewport, iosLayoutTraits, settings.layoutMode],
  );
  const isDesktopViewport = shellLayout.isTwoPane;
  const isDesktopViewportRef = useRef(isDesktopViewport);
  isDesktopViewportRef.current = isDesktopViewport;

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mdMq = window.matchMedia('(min-width: 768px)');
    const onMdChange = (e: MediaQueryListEvent) => setIsMdViewport(e.matches);
    setIsMdViewport(mdMq.matches);
    mdMq.addEventListener('change', onMdChange);
    return () => {
      mdMq.removeEventListener('change', onMdChange);
    };
  }, []);

  // Polite idle prefetch of the lazy ArticleReader chunk after initial mount
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let idleId: number | null = null;
    const prefetch = () => {
      if (cancelled) return;
      void loadArticleReader().catch(() => {});
    };
    const win = window as Window & {
      requestIdleCallback?: (cb: IdleRequestCallback, opts?: IdleRequestOptions) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof win.requestIdleCallback === 'function') {
      idleId = win.requestIdleCallback(prefetch, { timeout: 1500 });
    } else {
      timerId = setTimeout(prefetch, 1500);
    }
    return () => {
      cancelled = true;
      if (idleId !== null && typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(idleId);
      }
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    };
  }, []);

  const globalToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastExitBackAtRef = useRef<number | null>(null);
  const publishReloadTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const editReloadTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const deleteReloadTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const publishArticleRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const optimisticArticlesRef = useRef<OptimisticPublishedArticle[]>([]);
  const recentlyPublishedDetailsRef = useRef<Map<string, OptimisticPublishedArticle>>(new Map());
  const [initialRecentlyDeleted] = useState<Map<string, RecentlyDeletedEntry>>(() =>
    loadRecentlyDeletedMap(),
  );
  const recentlyDeletedRef = useRef<Map<string, RecentlyDeletedEntry>>(initialRecentlyDeleted);
  const recentlyEditedRef = useRef<Map<string, RecentlyEditedArticleEntry>>(new Map());
  const recentlyPushedRef = useRef<Map<string, RecentlyPushedRecord>>(new Map());
  const recentlyRatedRef = useRef<Map<string, RecentlyRatedRecord>>(new Map());
  const bbsAutoTailSyncAtRef = useRef<Map<string, number>>(new Map());
  const loadBoardRef = useRef<
    | ((
        board: string,
        opts?: {
          query?: string;
          refresh?: boolean;
          silent?: boolean;
          over18Override?: boolean;
          signal?: AbortSignal;
        },
      ) => Promise<void>)
    | null
  >(null);
  const loadArticleRef = useRef<
    | ((
        board: string,
        articleId: string,
        opts?: {
          refresh?: boolean;
          silent?: boolean;
          allowShrink?: boolean;
          fromRefetch?: boolean;
          over18Override?: boolean;
          signal?: AbortSignal;
          publishRetryAttempt?: number;
        },
      ) => Promise<void>)
    | null
  >(null);
  const skipNextBoardEffectRef = useRef(false);
  const feedScrollTopRef = useRef(0);
  const mailContainerRef = useRef<HTMLDivElement | null>(null);
  const boardsContainerRef = useRef<HTMLElement | null>(null);
  const articleListPaneRef = useRef<HTMLElement | null>(null);
  const articleReaderPaneRef = useRef<HTMLElement | null>(null);
  const boardsScrimRef = useRef<HTMLDivElement | null>(null);
  const readerScrimRef = useRef<HTMLDivElement | null>(null);
  const [boardSwipePhase, setBoardSwipePhase] = useState<SwipeBackPhase>('idle');
  const [readerSwipePhase, setReaderSwipePhase] = useState<SwipeBackPhase>('idle');
  const [navTransition, setNavTransition] = useState<'idle' | 'board-push' | 'board-pop' | 'reader-push'>('idle');
  const navTransitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearNavTransition = useCallback(() => {
    if (navTransitionTimerRef.current !== null) {
      clearTimeout(navTransitionTimerRef.current);
      navTransitionTimerRef.current = null;
    }
    setNavTransition('idle');
  }, []);
  const startNavTransition = useCallback(
    (next: 'board-push' | 'board-pop' | 'reader-push', durationMs: number) => {
      if (navTransitionTimerRef.current !== null) {
        clearTimeout(navTransitionTimerRef.current);
      }
      setNavTransition(next);
      navTransitionTimerRef.current = setTimeout(() => {
        navTransitionTimerRef.current = null;
        setNavTransition('idle');
      }, durationMs);
    },
    [],
  );
  useEffect(() => clearNavTransition, [clearNavTransition]);
  const boardSwipeBackHost = useMemo<SwipeBackHost>(
    () => ({
      getSurface: () => articleListPaneRef.current,
      getUnderlay: () => boardsContainerRef.current,
      getScrim: () => boardsScrimRef.current,
      onPhaseChange: setBoardSwipePhase,
    }),
    [],
  );
  const readerSwipeBackHost = useMemo<SwipeBackHost>(
    () => ({
      getSurface: () => articleReaderPaneRef.current,
      getUnderlay: () =>
        activeSectionRef.current === 'mail'
          ? mailContainerRef.current
          : activeSectionRef.current === 'boards' && !boardDrillOpenRef.current
            ? boardsContainerRef.current
            : articleListPaneRef.current,
      getScrim: () => readerScrimRef.current,
      onPhaseChange: setReaderSwipePhase,
    }),
    [],
  );

  const handleFeedScrollTopChange = useCallback((scrollTop: number) => {
    feedScrollTopRef.current = scrollTop;
  }, []);

  const clearPublishReloadTimers = useCallback(() => {
    for (const timer of publishReloadTimersRef.current) {
      clearTimeout(timer);
    }
    publishReloadTimersRef.current = [];
  }, []);

  const clearPublishArticleRetryTimer = useCallback(() => {
    if (publishArticleRetryTimerRef.current) {
      clearTimeout(publishArticleRetryTimerRef.current);
      publishArticleRetryTimerRef.current = null;
    }
  }, []);

  const clearEditReloadTimers = useCallback(() => {
    for (const timer of editReloadTimersRef.current) {
      clearTimeout(timer);
    }
    editReloadTimersRef.current = [];
  }, []);

  const clearDeleteReloadTimers = useCallback(() => {
    for (const timer of deleteReloadTimersRef.current) {
      clearTimeout(timer);
    }
    deleteReloadTimersRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      if (globalToastTimerRef.current) clearTimeout(globalToastTimerRef.current);
      clearPublishReloadTimers();
      clearPublishArticleRetryTimer();
      clearEditReloadTimers();
      clearDeleteReloadTimers();
    };
  }, [
    clearPublishReloadTimers,
    clearPublishArticleRetryTimer,
    clearEditReloadTimers,
    clearDeleteReloadTimers,
  ]);

  const showGlobalToast = useCallback(
    (msg: string, kind: 'ok' | 'err' | 'info' = 'ok', durationMs?: number) => {
      setGlobalToast({ kind, text: msg });
      if (globalToastTimerRef.current) clearTimeout(globalToastTimerRef.current);
      const timeoutMs = durationMs ?? (kind === 'err' ? 4200 : 3000);
      globalToastTimerRef.current = setTimeout(
        () => setGlobalToast((cur) => (cur?.text === msg ? null : cur)),
        timeoutMs,
      );
    },
    [],
  );

  const clearExitBackArm = useCallback(() => {
    if (lastExitBackAtRef.current === null) return;
    lastExitBackAtRef.current = null;
    setGlobalToast((cur) => (cur?.text === EXIT_BACK_PROMPT_MESSAGE ? null : cur));
  }, []);

  const handleNotify = useCallback(
    (kind: 'ok' | 'err', msg: string) => {
      showGlobalToast(msg, kind);
    },
    [showGlobalToast],
  );

  const openLoginModal = useCallback((mode: 'default' | 'add_account' = 'default') => {
    setLoginModalMode(mode);
    setLoginOpen(true);
  }, []);

  const closeLoginModal = useCallback(() => {
    setLoginOpen(false);
    setLoginModalMode('default');
  }, []);

  const isHotFeed = selectedBoard === HOT_ARTICLES_BOARD;
  const selectedArticleKey = selectedArticle
    ? `${selectedArticle.board}:${selectedArticle.id}`
    : null;

  const hotBoardsRef = useRef<BoardInfo[]>(hotBoards);
  hotBoardsRef.current = hotBoards;
  const favoritesRef = useRef<string[]>(favorites);
  favoritesRef.current = favorites;
  const bookmarksRef = useRef(bookmarks);
  bookmarksRef.current = bookmarks;
  const historyRef = useRef(history);
  historyRef.current = history;
  const articlesRef = useRef<ArticleSummary[]>(articles);
  articlesRef.current = articles;
  const pinnedArticlesRef = useRef<ArticleSummary[]>(pinnedArticles);
  pinnedArticlesRef.current = pinnedArticles;
  const articleDetailRef = useRef<ArticleDetail | null>(articleDetail);
  articleDetailRef.current = articleDetail;
  const selectedBoardRef = useRef(selectedBoard);
  selectedBoardRef.current = selectedBoard;
  const activeSectionRef = useRef(activeSection);
  activeSectionRef.current = activeSection;
  const boardDrillOpenRef = useRef(boardDrillOpen);
  boardDrillOpenRef.current = boardDrillOpen;
  const activeQueryRef = useRef(activeQuery);
  activeQueryRef.current = activeQuery;
  const selectedArticleRef = useRef(selectedArticle);
  selectedArticleRef.current = selectedArticle;
  const mobileViewRef = useRef(mobileView);
  mobileViewRef.current = mobileView;
  const articleMetaMapRef = useRef<Map<string, ArticleMetaHint>>(new Map());
  const favoritesKey = useMemo(() => favorites.join(','), [favorites]);

  const rememberArticleMeta = useCallback(
    (board: string, id: string, hint: ArticleMetaHint) => {
      const key = `${board.toLowerCase()}:${id}`;
      const existing = articleMetaMapRef.current.get(key);
      const cleanHintTitle = isMeaningfulArticleTitle(hint.title) ? hint.title!.trim() : undefined;
      const merged: ArticleMetaHint = {
        title: cleanHintTitle || existing?.title,
        author: hint.author?.trim() || existing?.author,
        date: hint.date?.trim() || existing?.date,
      };
      if (!merged.title && !merged.author && !merged.date) return;
      if (articleMetaMapRef.current.size >= 100 && !articleMetaMapRef.current.has(key)) {
        const oldest = articleMetaMapRef.current.keys().next().value;
        if (oldest) articleMetaMapRef.current.delete(oldest);
      }
      articleMetaMapRef.current.set(key, merged);
    },
    [],
  );

  const mergeArticleMetadata = useCallback(
    (detail: ArticleDetail): ArticleDetail => {
      const boardLower = detail.board.toLowerCase();
      const key = `${boardLower}:${detail.id}`;
      const remembered = articleMetaMapRef.current.get(key);
      const currentPrev =
        articleDetailRef.current &&
        articleDetailRef.current.board.toLowerCase() === boardLower &&
        articleDetailRef.current.id === detail.id
          ? articleDetailRef.current
          : null;
      const fromList =
        articlesRef.current.find(
          (a) => a.board.toLowerCase() === boardLower && a.id === detail.id,
        ) ??
        pinnedArticlesRef.current.find(
          (a) => a.board.toLowerCase() === boardLower && a.id === detail.id,
        );
      const fromBookmark = bookmarksRef.current.find(
        (b) => b.board.toLowerCase() === boardLower && b.id === detail.id,
      );
      const fromHistory = historyRef.current.find(
        (h) => h.board.toLowerCase() === boardLower && h.id === detail.id,
      );

      const pick = (...vals: Array<string | null | undefined>): string => {
        for (const v of vals) {
          if (v && v.trim()) return v.trim();
        }
        return '';
      };

      const pickTitle = (...vals: Array<string | null | undefined>): string => {
        for (const v of vals) {
          if (isMeaningfulArticleTitle(v)) return v!.trim();
        }
        return '';
      };

      const title = pickTitle(
        detail.title,
        remembered?.title,
        fromList?.title,
        fromBookmark?.title,
        fromHistory?.title,
        currentPrev?.title,
      );
      const author = pick(
        detail.author,
        remembered?.author,
        fromList?.author,
        fromBookmark?.author,
        fromHistory?.author,
        currentPrev?.author,
      );
      const authorId = pick(
        detail.authorId,
        author ? author.split(/\s+/)[0] : '',
        currentPrev?.authorId,
      );
      const date = pick(
        detail.date,
        remembered?.date,
        fromList?.date,
        fromBookmark?.date,
        fromHistory?.date,
        currentPrev?.date,
      );

      const catMatch = title.match(/^(?:(?:Re|Fw|R):\s*)?\[([^\]]+)\]\s*(.*)$/i);
      const category =
        detail.category ?? fromList?.category ?? (catMatch ? catMatch[1].trim() : null);
      const cleanTitle = pick(
        detail.cleanTitle,
        fromList?.cleanTitle,
        catMatch ? catMatch[2].trim() : title,
        title,
      );

      if (title || author || date) {
        rememberArticleMeta(detail.board, detail.id, { title, author, date });
      }

      return {
        ...detail,
        title,
        cleanTitle,
        category,
        author,
        authorId,
        date,
      };
    },
    [rememberArticleMeta],
  );

  // Sync URL hash (keep hash clean while launching straight into Boards without forcing #/_hot)
  useEffect(() => {
    if (selectedBoard !== HOT_ARTICLES_BOARD) {
      writeLastVisitedBoard(selectedBoard);
    }
    if (
      deferInitialHotFetchRef.current &&
      selectedBoard === HOT_ARTICLES_BOARD &&
      activeSection === 'boards' &&
      !boardDrillOpen &&
      !selectedArticle
    ) {
      return;
    }
    let nextHash: string;
    if (selectedBoard === HOT_ARTICLES_BOARD) {
      nextHash = selectedArticle
        ? `#/_hot/${encodeURIComponent(selectedArticle.board)}/${encodeURIComponent(selectedArticle.id)}`
        : '#/_hot';
    } else {
      nextHash = selectedArticle
        ? `#/${encodeURIComponent(selectedArticle.board)}/${encodeURIComponent(selectedArticle.id)}`
        : `#/${encodeURIComponent(selectedBoard)}`;
    }
    if (window.location.hash !== nextHash) {
      window.history.replaceState(null, '', nextHash);
    }
  }, [selectedBoard, selectedArticle, activeSection, boardDrillOpen]);

  const hotBoardsReqSeqRef = useRef(0);
  const hotBoardsAbortRef = useRef<AbortController | null>(null);
  const boardReqSeqRef = useRef(0);
  const boardAbortRef = useRef<AbortController | null>(null);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const loadingMoreRef = useRef(false);
  const articleReqSeqRef = useRef(0);
  const activeNonSilentArticleSeqRef = useRef<number | null>(null);
  const articleAbortRef = useRef<AbortController | null>(null);
  const articleBgPollAbortRef = useRef<AbortController | null>(null);
  const pendingOver18BoardRefreshRef = useRef(false);
  const pendingOver18ArticleRefreshRef = useRef(false);
  const pendingTrackedArticleRefreshRef = useRef(false);

  useEffect(() => {
    return () => {
      hotBoardsAbortRef.current?.abort();
      boardAbortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
      articleAbortRef.current?.abort();
      articleBgPollAbortRef.current?.abort();
    };
  }, []);

  const loadHot = useCallback(async (refresh = false, signal?: AbortSignal) => {
    if (signal?.aborted) {
      return;
    }
    const seq = ++hotBoardsReqSeqRef.current;
    hotBoardsAbortRef.current?.abort();
    const controller = new AbortController();
    hotBoardsAbortRef.current = controller;
    const onExternalAbort = () => controller.abort();
    if (signal) {
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    setLoadingHot(true);
    setHotError(null);
    try {
      const list = await fetchHotBoards(refresh, controller.signal);
      if (seq !== hotBoardsReqSeqRef.current || controller.signal.aborted) return;
      setHotBoards(list);
    } catch (err) {
      if (seq !== hotBoardsReqSeqRef.current || controller.signal.aborted || isAbortError(err)) {
        return;
      }
      setHotError(err instanceof Error ? err.message : '無法載入熱門看板');
    } finally {
      signal?.removeEventListener('abort', onExternalAbort);
      if (hotBoardsAbortRef.current === controller) {
        hotBoardsAbortRef.current = null;
      }
      if (seq === hotBoardsReqSeqRef.current) {
        setLoadingHot(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadHot(false, controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadHot]);

  const getFreshRecentlyEdited = useCallback(
    (board: string, articleId: string): RecentlyEditedArticleEntry | undefined => {
      const key = `${board.toLowerCase()}:${articleId}`;
      const entry = recentlyEditedRef.current.get(key);
      if (!entry) return undefined;
      if (Date.now() - entry.editedAt > RECENTLY_EDITED_TTL_MS) {
        recentlyEditedRef.current.delete(key);
        return undefined;
      }
      return entry;
    },
    [],
  );

  const applyRecentArticleOverrides = useCallback(
    (items: ArticleSummary[], isHotFeedList: boolean): ArticleSummary[] => {
      const map = recentlyDeletedRef.current;
      if (map.size > 0) {
        const now = Date.now();
        let pruned = false;
        for (const [k, entry] of map.entries()) {
          if (now - entry.deletedAt > RECENTLY_DELETED_TTL_MS) {
            map.delete(k);
            pruned = true;
          }
        }
        if (pruned) {
          persistRecentlyDeletedMap(map, now);
        }
      }
      const edited = applyRecentlyEditedSummaries(items, recentlyEditedRef.current);
      return applyRecentlyDeletedSummaries(edited, map, { isHotFeed: isHotFeedList });
    },
    [],
  );

  const clearArticleSelection = useCallback(() => {
    clearPublishArticleRetryTimer();
    articleAbortRef.current?.abort();
    articleAbortRef.current = null;
    articleBgPollAbortRef.current?.abort();
    articleBgPollAbortRef.current = null;
    articleReqSeqRef.current++;
    activeNonSilentArticleSeqRef.current = null;
    setLiveModeActive(false);
    setSelectedArticle(null);
    setArticleDetail(null);
    setArticleError(null);
    setArticleRequiresOver18(false);
    setLoadingArticle(false);
    setMasterPaneCollapsed(false);
  }, [clearPublishArticleRetryTimer]);

  const resetBoardFeedState = useCallback(
    (nextBoard: string) => {
      loadMoreAbortRef.current?.abort();
      loadMoreAbortRef.current = null;
      loadingMoreRef.current = false;
      setLoadingMore(false);
      setLoadMoreError(null);
      setPendingHotUpdate(null);
      feedScrollTopRef.current = 0;
      if (nextBoard === HOT_ARTICLES_BOARD) {
        const staleHot = getStaleHotArticles('all', settings.over18Confirmed);
        setArticles(staleHot ? applyRecentArticleOverrides(staleHot.articles, true) : []);
        setHotMeta(
          staleHot
            ? {
                scannedCount: staleHot.scannedBoards.length,
                scannedBoards: staleHot.scannedBoards,
                skippedOver18Boards: staleHot.skippedOver18Boards,
                updatedAt: staleHot.updatedAt,
              }
            : null,
        );
      } else {
        setArticles([]);
        setHotMeta(null);
      }
      setPinnedArticles([]);
      setPrevPage(null);
      setRequiresOver18(false);
      setBoardError(null);
    },
    [settings.over18Confirmed, applyRecentArticleOverrides],
  );

  // React to browser Back/Forward or manual hash edits
  useEffect(() => {
    const onHashChange = () => {
      const next = parseHashRoute();
      const explicit = hasExplicitHashRoute();
      const boardChanged = next.board.toLowerCase() !== selectedBoardRef.current.toLowerCase();
      if (boardChanged) {
        deferInitialHotFetchRef.current = false;
        resetBoardFeedState(next.board);
        setSelectedBoard(next.board);
        setActiveQuery('');
        if (next.board === HOT_ARTICLES_BOARD) {
          setActiveSection('hot');
          setBoardDrillOpen(false);
        } else {
          setActiveSection('boards');
          setBoardDrillOpen(true);
        }
      } else if (explicit && next.board === HOT_ARTICLES_BOARD && deferInitialHotFetchRef.current) {
        deferInitialHotFetchRef.current = false;
        resetBoardFeedState(HOT_ARTICLES_BOARD);
        setActiveSection('hot');
        setBoardDrillOpen(false);
        void loadBoardRef.current?.(HOT_ARTICLES_BOARD, { query: '', refresh: false });
      }
      const curArt = selectedArticleRef.current;
      const artChanged =
        (curArt?.board.toLowerCase() ?? null) !== (next.article?.board.toLowerCase() ?? null) ||
        (curArt?.id ?? null) !== (next.article?.id ?? null);
      if (artChanged) {
        if (next.article) {
          const target = next.article;
          setArticleDetail((prev) =>
            prev &&
            prev.board.toLowerCase() === target.board.toLowerCase() &&
            prev.id === target.id
              ? prev
              : null,
          );
          setArticleError(null);
          setArticleRequiresOver18(false);
          setSelectedArticle(target);
          setMobileView('reader');
        } else {
          clearArticleSelection();
          if (mobileViewRef.current === 'reader') {
            setMobileView('list');
          }
        }
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [resetBoardFeedState, clearArticleSelection]);

  const loadBoard = useCallback(
    async (
      board: string,
      opts: {
        query?: string;
        refresh?: boolean;
        silent?: boolean;
        over18Override?: boolean;
        signal?: AbortSignal;
      } = {},
    ) => {
      if (opts.signal?.aborted) {
        return;
      }
      const seq = ++boardReqSeqRef.current;
      boardAbortRef.current?.abort();
      loadMoreAbortRef.current?.abort();
      loadMoreAbortRef.current = null;
      loadingMoreRef.current = false;
      const controller = new AbortController();
      boardAbortRef.current = controller;
      const onExternalAbort = () => controller.abort();
      if (opts.signal) {
        opts.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
      const query = opts.query ?? '';
      const over18 = opts.over18Override ?? settings.over18Confirmed;
      if (!opts.silent) {
        setLoadingBoard(true);
        setLoadingMore(false);
        setLoadMoreError(null);
        setBoardError(null);
        setRequiresOver18(false);
      }
      try {
        if (board === HOT_ARTICLES_BOARD) {
          const hadExistingHot =
            articlesRef.current.length > 0 && selectedBoardRef.current === HOT_ARTICLES_BOARD;
          const res = await fetchHotArticles({
            hotBoards: hotBoardsRef.current,
            favorites: favoritesRef.current,
            over18,
            refresh: Boolean(opts.refresh),
            signal: controller.signal,
            onProgress: (partial) => {
              if (seq !== boardReqSeqRef.current || controller.signal.aborted) return;
              // Only progressively populate rows & metadata on a true empty cold start so existing
              // Hot Articles never reshuffle or drift out of sync with deferred pendingHotUpdate.
              if (!hadExistingHot) {
                setArticles(applyRecentArticleOverrides(partial.articles, true));
                setPinnedArticles([]);
                setPrevPage(null);
                setHotMeta({
                  scannedCount: partial.scannedBoards.length,
                  scannedBoards: partial.scannedBoards,
                  skippedOver18Boards: partial.skippedOver18Boards,
                  updatedAt: partial.updatedAt,
                });
              }
            },
          });
          if (seq !== boardReqSeqRef.current || controller.signal.aborted) return;
          const nextArticles = applyRecentArticleOverrides(res.articles, true);
          const nextMeta: HotFeedMeta = {
            scannedCount: res.scannedBoards.length,
            scannedBoards: res.scannedBoards,
            skippedOver18Boards: res.skippedOver18Boards,
            updatedAt: res.updatedAt,
          };
          if (
            shouldDeferHotFeedUpdate(
              hadExistingHot,
              feedScrollTopRef.current,
              articlesRef.current,
              nextArticles,
            )
          ) {
            setPendingHotUpdate({ articles: nextArticles, meta: nextMeta });
          } else {
            setPendingHotUpdate(null);
            setArticles(nextArticles);
            setPinnedArticles([]);
            setPrevPage(null);
            setHotMeta(nextMeta);
          }
          return;
        }

        setPendingHotUpdate(null);
        setHotMeta(null);
        const res = await fetchBoardPage({
          board,
          query: query || null,
          over18,
          refresh: Boolean(opts.refresh),
          signal: controller.signal,
        });
        if (seq !== boardReqSeqRef.current || controller.signal.aborted) return;
        if (
          opts.silent &&
          (selectedBoardRef.current.toLowerCase() !== board.toLowerCase() ||
            activeQueryRef.current !== query)
        ) {
          return;
        }
        if (activeQueryRef.current !== query) return;
        if (res.requiresOver18) {
          setRequiresOver18(true);
          setArticles([]);
          setPinnedArticles([]);
          setPrevPage(null);
          return;
        }
        const nextArticles = applyRecentArticleOverrides(res.articles, false);
        const nextPinned = applyRecentArticleOverrides(res.pinnedArticles, false);
        if (!query) {
          const { mergedArticles, remainingOptimistic } = reconcileOptimisticArticles(
            nextArticles,
            optimisticArticlesRef.current,
            board,
          );
          optimisticArticlesRef.current = remainingOptimistic;
          setArticles(mergedArticles);
        } else {
          setArticles(nextArticles);
        }
        setPinnedArticles(nextPinned);
        setPrevPage(res.prevPage);
        setLoadMoreError(null);
      } catch (err) {
        if (seq !== boardReqSeqRef.current || controller.signal.aborted || isAbortError(err)) {
          return;
        }
        if (!opts.silent) {
          setBoardError(err instanceof Error ? err.message : '無法載入文章列表');
        }
      } finally {
        opts.signal?.removeEventListener('abort', onExternalAbort);
        if (boardAbortRef.current === controller) {
          boardAbortRef.current = null;
        }
        if (seq === boardReqSeqRef.current) {
          setLoadingBoard(false);
          setLoadingMore(false);
        }
      }
    },
    [settings.over18Confirmed, applyRecentArticleOverrides],
  );
  loadBoardRef.current = loadBoard;

  useEffect(() => {
    if (skipNextBoardEffectRef.current) {
      skipNextBoardEffectRef.current = false;
      return;
    }
    if (deferInitialHotFetchRef.current && selectedBoard === HOT_ARTICLES_BOARD && !activeQuery) {
      return;
    }
    deferInitialHotFetchRef.current = false;
    const refresh = pendingOver18BoardRefreshRef.current;
    pendingOver18BoardRefreshRef.current = false;
    const controller = new AbortController();
    void loadBoard(selectedBoard, {
      query: activeQuery,
      refresh,
      signal: controller.signal,
    });
    return () => {
      controller.abort();
    };
  }, [selectedBoard, activeQuery, loadBoard, hotFeedResetEpoch]);

  // Fall back to 全站 cleanly if the user's favorites list becomes empty
  useEffect(() => {
    if (favorites.length === 0 && hotMode === 'favorites') {
      setHotMode('all');
    }
  }, [favorites.length, hotMode]);

  // Silently scan newly-synced active favorite boards not yet covered in the unified hot pool
  const prevFavKeyRef = useRef(favoritesKey);
  const pendingFavCoverageCheckRef = useRef(false);
  const favSupplementSeqRef = useRef(0);
  useEffect(() => {
    if (prevFavKeyRef.current !== favoritesKey) {
      prevFavKeyRef.current = favoritesKey;
      pendingFavCoverageCheckRef.current = true;
    }
    if (
      !pendingFavCoverageCheckRef.current ||
      selectedBoard !== HOT_ARTICLES_BOARD ||
      deferInitialHotFetchRef.current ||
      loadingBoard
    ) {
      return;
    }
    pendingFavCoverageCheckRef.current = false;

    const controller = new AbortController();
    let settled = false;
    const baseReqSeq = boardReqSeqRef.current;
    const suppSeq = ++favSupplementSeqRef.current;
    const baseArticles = pendingHotUpdateRef.current?.articles ?? articlesRef.current;
    const baseMeta = pendingHotUpdateRef.current?.meta ?? hotMetaRef.current;

    void fetchMissingFavoriteHotBoards({
      existingArticles: baseArticles,
      scannedBoards: baseMeta?.scannedBoards ?? [],
      skippedOver18Boards: baseMeta?.skippedOver18Boards ?? [],
      hotBoards: hotBoardsRef.current,
      favorites: favoritesRef.current,
      over18: settings.over18Confirmed,
      signal: controller.signal,
    })
      .then((merged) => {
        settled = true;
        if (
          !merged ||
          controller.signal.aborted ||
          suppSeq !== favSupplementSeqRef.current ||
          baseReqSeq !== boardReqSeqRef.current ||
          selectedBoardRef.current !== HOT_ARTICLES_BOARD
        ) {
          return;
        }
        const nextArticles = applyRecentArticleOverrides(merged.articles, true);
        const nextMeta: HotFeedMeta = {
          scannedCount: merged.scannedBoards.length,
          scannedBoards: merged.scannedBoards,
          skippedOver18Boards: merged.skippedOver18Boards,
          updatedAt: merged.updatedAt,
        };
        const hadExistingHot = articlesRef.current.length > 0;
        if (
          shouldDeferHotFeedUpdate(
            hadExistingHot,
            feedScrollTopRef.current,
            articlesRef.current,
            nextArticles,
          )
        ) {
          setPendingHotUpdate({ articles: nextArticles, meta: nextMeta });
        } else {
          setPendingHotUpdate(null);
          setArticles(nextArticles);
          setHotMeta(nextMeta);
        }
      })
      .catch(() => {
        settled = true;
        // Non-fatal: keep existing unified pool intact on background supplemental sync failure
      });

    return () => {
      controller.abort();
      if (!settled) {
        pendingFavCoverageCheckRef.current = true;
      }
    };
  }, [
    favoritesKey,
    selectedBoard,
    loadingBoard,
    settings.over18Confirmed,
    applyRecentArticleOverrides,
  ]);

  const loadMoreArticles = useCallback(async () => {
    if (selectedBoard === HOT_ARTICLES_BOARD || !prevPage || loadingMoreRef.current) return;
    const seq = boardReqSeqRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setLoadMoreError(null);
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    try {
      const res = await fetchBoardPage({
        board: selectedBoard,
        page: prevPage,
        query: activeQuery || null,
        over18: settings.over18Confirmed,
        signal: controller.signal,
      });
      if (seq !== boardReqSeqRef.current || controller.signal.aborted) return;
      setArticles((prev) => {
        const seen = new Set(prev.map((a) => `${a.board.toLowerCase()}:${a.id}`));
        const next = applyRecentArticleOverrides(
          res.articles,
          selectedBoardRef.current === HOT_ARTICLES_BOARD,
        ).filter((a) => !seen.has(`${a.board.toLowerCase()}:${a.id}`));
        return [...prev, ...next];
      });
      setPrevPage(res.prevPage);
    } catch (err) {
      if (isAbortError(err)) return;
      if (seq === boardReqSeqRef.current) {
        setLoadMoreError(
          err instanceof Error && err.message.trim()
            ? err.message.trim()
            : '載入更舊文章失敗，請重試',
        );
      }
    } finally {
      if (loadMoreAbortRef.current === controller) {
        loadMoreAbortRef.current = null;
        loadingMoreRef.current = false;
      }
      if (seq === boardReqSeqRef.current) {
        setLoadingMore(false);
      }
    }
  }, [prevPage, selectedBoard, activeQuery, settings.over18Confirmed, applyRecentArticleOverrides]);

  const getFreshRecentlyPushed = useCallback(
    (board: string, articleId: string): RecentlyPushedRecord | undefined => {
      const key = `${board.toLowerCase()}:${articleId}`;
      const record = recentlyPushedRef.current.get(key);
      if (!record) return undefined;
      if (Date.now() - record.updatedAt > RECENTLY_PUSHED_TTL_MS) {
        recentlyPushedRef.current.delete(key);
        return undefined;
      }
      return record;
    },
    [],
  );

  const commitRemainingRecentlyPushed = useCallback(
    (
      board: string,
      articleId: string,
      record: RecentlyPushedRecord | undefined,
      remainingEntries: OptimisticPushEntry[],
    ) => {
      if (!record) return;
      const key = `${board.toLowerCase()}:${articleId}`;
      const current = recentlyPushedRef.current.get(key);
      if (!current || current !== record) return;
      if (remainingEntries.length === 0) {
        recentlyPushedRef.current.delete(key);
      } else if (remainingEntries.length !== record.entries.length) {
        recentlyPushedRef.current.set(key, {
          entries: remainingEntries,
          updatedAt: record.updatedAt,
        });
      }
    },
    [],
  );

  const handleArticlePushCommitted = useCallback(
    (board: string, articleId: string, entries: OptimisticPushEntry[]) => {
      if (entries.length === 0) return;
      invalidateArticleCache?.(board, articleId);
      const boardLower = board.toLowerCase();
      const key = `${boardLower}:${articleId}`;
      const now = Date.now();
      const existing = getFreshRecentlyPushed(board, articleId);
      const curSnap = articleDetailRef.current;
      const curMatches = Boolean(
        curSnap && curSnap.board.toLowerCase() === boardLower && curSnap.id === articleId,
      );
      const cleanSnap =
        curMatches && curSnap ? stripOptimisticTailPushes(curSnap, existing, now) : null;
      const maxBaseCount = cleanSnap ? cleanSnap.pushes.length : null;
      const normalizedEntries =
        maxBaseCount !== null
          ? entries.map((e) => ({ ...e, baseCount: Math.min(e.baseCount, maxBaseCount) }))
          : entries;
      const nextRecord: RecentlyPushedRecord = {
        entries: existing ? [...existing.entries, ...normalizedEntries] : [...normalizedEntries],
        updatedAt: now,
      };
      for (const [k, rec] of recentlyPushedRef.current) {
        if (now - rec.updatedAt > RECENTLY_PUSHED_TTL_MS) {
          recentlyPushedRef.current.delete(k);
        }
      }
      recentlyPushedRef.current.delete(key);
      recentlyPushedRef.current.set(key, nextRecord);
      while (recentlyPushedRef.current.size > 100) {
        const oldest = recentlyPushedRef.current.keys().next().value;
        if (oldest === undefined) break;
        recentlyPushedRef.current.delete(oldest);
      }

      const reconciledSnap = cleanSnap
        ? applyRecentlyPushedArticle(cleanSnap, nextRecord, now)
        : null;
      if (reconciledSnap) {
        commitRemainingRecentlyPushed(board, articleId, nextRecord, reconciledSnap.remainingEntries);
      }

      setArticleDetail((cur) => {
        if (!cur || cur.board.toLowerCase() !== boardLower || cur.id !== articleId) {
          return cur;
        }
        if (cur === curSnap && reconciledSnap) {
          return reconciledSnap.applied ? reconciledSnap.detail : cur;
        }
        const cleanCur = stripOptimisticTailPushes(cur, existing, now);
        const reconciled = applyRecentlyPushedArticle(cleanCur, nextRecord, now);
        return reconciled.applied ? reconciled.detail : cur;
      });

      if (!demoMode && autoTrackPushesRef.current && isValidArticleId(articleId)) {
        const meta =
          (curMatches && curSnap
            ? {
                title: curSnap.title,
                author: curSnap.authorId || curSnap.author,
                date: curSnap.date,
              }
            : null) ??
          articleMetaMapRef.current.get(key) ??
          articlesRef.current.find(
            (a) => a.board.toLowerCase() === boardLower && a.id === articleId,
          );
        const prevFloor = curMatches && curSnap ? extractMaxPushFloor(curSnap.pushes) : null;
        const nextFloor = reconciledSnap
          ? extractMaxPushFloor(reconciledSnap.detail.pushes)
          : null;
        const rawBase =
          normalizedEntries.length > 0
            ? normalizedEntries[0].baseCount
            : (maxBaseCount ?? 0);
        const priorPendingAtBase =
          !curMatches && existing
            ? existing.entries.filter((e) => e.baseCount === rawBase).length
            : 0;
        const committedBase =
          prevFloor !== null && nextFloor !== null && nextFloor > prevFloor
            ? Math.max(0, nextFloor - normalizedEntries.length)
            : rawBase + priorPendingAtBase;
        const committedFloors = normalizedEntries.map((_, idx) => committedBase + idx + 1);
        const currentMaxFloor = Math.max(
          nextFloor ?? 0,
          maxBaseCount ?? 0,
          committedBase + normalizedEntries.length,
        );
        trackedThreadsStore.recordOwnPush(
          trackedOwnerKeyRef.current,
          {
            board,
            articleId,
            title: meta?.title || '(無標題)',
            author: meta?.author || '',
            date: meta?.date || '',
            committedFloors,
            currentMaxFloor,
          },
          now,
        );
      }
    },
    [commitRemainingRecentlyPushed, getFreshRecentlyPushed],
  );

  const handleArticleRatingChanged = useCallback(
    (board: string, articleId: string, myVote: 1 | -1 | 0) => {
      const snap = pttBbsSession.getSnapshot();
      const userLower = (snap.effectiveUsername || snap.username || '').trim().toLowerCase();
      if (!userLower) return;
      const key = `${userLower}:${board.toLowerCase()}:${articleId}`;
      const map = recentlyRatedRef.current;
      const now = Date.now();
      map.delete(key);
      map.set(key, { myVote, updatedAt: now });
      for (const [k, entry] of map.entries()) {
        if (now - entry.updatedAt > RECENTLY_RATED_TTL_MS || map.size > RECENTLY_RATED_MAX_ENTRIES) {
          map.delete(k);
        } else {
          break;
        }
      }
    },
    [],
  );

  const applyPolledPushDelta = useCallback(
    (
      board: string,
      articleId: string,
      result: PollArticlePushesResult,
      fallbackBaseDetail?: ArticleDetail,
    ): { needsRefetch: boolean } => {
      if (result.status !== 'updated' || !result.pushes || result.pushes.length === 0) {
        return { needsRefetch: false };
      }
      const boardLower = board.toLowerCase();
      const curSnap =
        articleDetailRef.current &&
        articleDetailRef.current.board.toLowerCase() === boardLower &&
        articleDetailRef.current.id === articleId
          ? articleDetailRef.current
          : fallbackBaseDetail &&
              fallbackBaseDetail.board.toLowerCase() === boardLower &&
              fallbackBaseDetail.id === articleId
            ? fallbackBaseDetail
            : null;
      if (!curSnap) {
        return { needsRefetch: false };
      }
      const freshPushed = getFreshRecentlyPushed(board, articleId);
      const baseSnap = stripOptimisticTailPushes(curSnap, freshPushed);
      const resolvedSnap = resolvePolledPushDelta(baseSnap, result);
      if (resolvedSnap.needsRefetch) {
        return { needsRefetch: true };
      }
      if (resolvedSnap.detail !== baseSnap) {
        syncCachedArticleDetail?.(resolvedSnap.detail, settings.over18Confirmed, {
          fromBbsTail: false,
        });
      }
      const reconciledSnap = applyRecentlyPushedArticle(resolvedSnap.detail, freshPushed);
      commitRemainingRecentlyPushed(board, articleId, freshPushed, reconciledSnap.remainingEntries);

      setArticleDetail((cur) => {
        if (!cur || cur.board.toLowerCase() !== boardLower || cur.id !== articleId) {
          return cur;
        }
        if (cur === curSnap) {
          return reconciledSnap.detail;
        }
        const baseCur = stripOptimisticTailPushes(cur, freshPushed);
        const resolved = resolvePolledPushDelta(baseCur, result);
        if (resolved.needsRefetch) {
          return cur;
        }
        return applyRecentlyPushedArticle(resolved.detail, freshPushed).detail;
      });
      return { needsRefetch: false };
    },
    [commitRemainingRecentlyPushed, getFreshRecentlyPushed, settings.over18Confirmed],
  );

  const handleBbsTailSync = useCallback(
    async (
      board: string,
      articleId: string,
      fallbackDetail?: ArticleDetail,
    ): Promise<{ addedCount: number; updatedInlineReplies: number }> => {
      if (isDemoMode()) {
        return { addedCount: 0, updatedInlineReplies: 0 };
      }
      const boardLower = board.toLowerCase();
      const matchingFallback =
        fallbackDetail &&
        fallbackDetail.board.toLowerCase() === boardLower &&
        fallbackDetail.id === articleId
          ? fallbackDetail
          : null;
      const currentDetail =
        articleDetailRef.current &&
        articleDetailRef.current.board.toLowerCase() === boardLower &&
        articleDetailRef.current.id === articleId
          ? articleDetailRef.current
          : matchingFallback;
      if (currentDetail?.commentMode === 'nest') {
        return { addedCount: 0, updatedInlineReplies: 0 };
      }
      const aid = currentDetail?.aid?.trim() || articleIdToAid(articleId);
      if (!aid) {
        throw new Error('無法取得文章代碼');
      }

      const { pushes } = await pttBbsSession.fetchArticleTailPushes(
        board,
        aid,
        currentDetail?.authorId || undefined,
      );

      const selectedCur = selectedArticleRef.current;
      const stillSelected =
        selectedCur !== null &&
        selectedCur.board.toLowerCase() === boardLower &&
        selectedCur.id === articleId;
      const latest =
        articleDetailRef.current &&
        articleDetailRef.current.board.toLowerCase() === boardLower &&
        articleDetailRef.current.id === articleId
          ? articleDetailRef.current
          : stillSelected
            ? matchingFallback
            : null;
      if (!latest || latest.commentMode === 'nest') {
        return { addedCount: 0, updatedInlineReplies: 0 };
      }

      const freshPushed = getFreshRecentlyPushed(board, articleId);
      const cleanLatest = stripOptimisticTailPushes(latest, freshPushed);
      const preview = mergeBbsTailPushes(cleanLatest, pushes);
      const reconciledPreview = applyRecentlyPushedArticle(preview.detail, freshPushed);
      if (preview.addedCount > 0 || preview.updatedInlineReplies > 0) {
        syncCachedArticleDetail?.(preview.detail, settings.over18Confirmed, {
          fromBbsTail: true,
        });
        commitRemainingRecentlyPushed(
          board,
          articleId,
          freshPushed,
          reconciledPreview.remainingEntries,
        );
        setArticleDetail((cur) => {
          if (!cur || cur.board.toLowerCase() !== boardLower || cur.id !== articleId) {
            return cur;
          }
          if (cur === latest) {
            return reconciledPreview.detail;
          }
          const cleanCur = stripOptimisticTailPushes(cur, freshPushed);
          const merged = mergeBbsTailPushes(cleanCur, pushes);
          if (merged.addedCount === 0 && merged.updatedInlineReplies === 0) {
            return cur;
          }
          return applyRecentlyPushedArticle(merged.detail, freshPushed).detail;
        });
      }

      const netAdded = Math.max(0, reconciledPreview.detail.pushes.length - latest.pushes.length);
      return {
        addedCount: netAdded,
        updatedInlineReplies: preview.updatedInlineReplies,
      };
    },
    [commitRemainingRecentlyPushed, getFreshRecentlyPushed, settings.over18Confirmed],
  );

  const selectedArticlePreview = useMemo<ArticlePreviewMeta | null>(() => {
    if (!selectedArticle) return null;
    const boardLower = selectedArticle.board.toLowerCase();
    const key = `${boardLower}:${selectedArticle.id}`;
    const remembered = articleMetaMapRef.current.get(key);
    const fromList =
      articles.find(
        (a) => a.board.toLowerCase() === boardLower && a.id === selectedArticle.id,
      ) ??
      pinnedArticles.find(
        (a) => a.board.toLowerCase() === boardLower && a.id === selectedArticle.id,
      );
    const fromBookmark = bookmarks.find(
      (b) => b.board.toLowerCase() === boardLower && b.id === selectedArticle.id,
    );
    const fromHistory = history.find(
      (h) => h.board.toLowerCase() === boardLower && h.id === selectedArticle.id,
    );
    const rawTitle =
      [remembered?.title, fromList?.title, fromBookmark?.title, fromHistory?.title]
        .find((t) => isMeaningfulArticleTitle(t))
        ?.trim() || undefined;
    const catMatch = rawTitle?.match(/^(?:(?:Re|Fw|R):\s*)?\[([^\]]+)\]\s*(.*)$/i);
    const category = fromList?.category?.trim() || catMatch?.[1]?.trim() || undefined;
    const author =
      [remembered?.author, fromList?.author, fromBookmark?.author, fromHistory?.author]
        .find((a) => a && a.trim() && a.trim() !== '-')
        ?.trim() || undefined;
    const date =
      [remembered?.date, fromList?.date, fromBookmark?.date, fromHistory?.date]
        .find((d) => d && d.trim())
        ?.trim() || undefined;
    return {
      board: fromList?.board || selectedArticle.board,
      id: selectedArticle.id,
      ...(rawTitle ? { title: rawTitle } : {}),
      ...(category ? { category } : {}),
      ...(author ? { author } : {}),
      ...(date ? { date } : {}),
    };
  }, [selectedArticle, articles, pinnedArticles, bookmarks, history]);

  const isSelectedArticleNest = Boolean(
    selectedArticle &&
      articleDetail &&
      articleDetail.board.toLowerCase() === selectedArticle.board.toLowerCase() &&
      articleDetail.id === selectedArticle.id &&
      articleDetail.commentMode === 'nest',
  );
  const handleOpenDefaultLogin = useCallback(() => {
    openLoginModal('default');
  }, [openLoginModal]);

  const handleRefreshSelectedArticle = useCallback(() => {
    const cur = selectedArticleRef.current;
    if (cur) {
      void loadArticleRef.current?.(cur.board, cur.id, { refresh: true });
    }
  }, []);

  const handleCurrentArticleBbsTailSync = useMemo(() => {
    if (demoMode || !selectedArticle || isSelectedArticleNest) return undefined;
    const { board, id } = selectedArticle;
    return () => handleBbsTailSync(board, id);
  }, [demoMode, selectedArticle, isSelectedArticleNest, handleBbsTailSync]);

  const loadArticle = useCallback(
    async (
      board: string,
      articleId: string,
      opts: {
        refresh?: boolean;
        silent?: boolean;
        allowShrink?: boolean;
        fromRefetch?: boolean;
        over18Override?: boolean;
        signal?: AbortSignal;
        publishRetryAttempt?: number;
      } = {},
    ) => {
      const seq = ++articleReqSeqRef.current;
      const isSilent = Boolean(opts.silent);
      clearPublishArticleRetryTimer();
      articleAbortRef.current?.abort();
      articleBgPollAbortRef.current?.abort();
      articleBgPollAbortRef.current = null;
      const controller = new AbortController();
      articleAbortRef.current = controller;
      const onExternalAbort = () => controller.abort();
      if (opts.signal) {
        if (opts.signal.aborted) {
          controller.abort();
          if (
            activeNonSilentArticleSeqRef.current !== null &&
            activeNonSilentArticleSeqRef.current < seq
          ) {
            activeNonSilentArticleSeqRef.current = null;
            setLoadingArticle(false);
          }
          return;
        }
        opts.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
      if (!opts.refresh) {
        setArticleDetail((prev) =>
          prev &&
          prev.board.toLowerCase() === board.toLowerCase() &&
          prev.id === articleId
            ? prev
            : null,
        );
      }
      if (!isSilent) {
        activeNonSilentArticleSeqRef.current = seq;
        setLoadingArticle(true);
      }
      setArticleError(null);
      setArticleRequiresOver18(false);
      try {
        const effectiveOver18 = opts.over18Override ?? settings.over18Confirmed;
        const boardLower = board.toLowerCase();
        const summaryHint =
          articlesRef.current.find(
            (a) => a.board.toLowerCase() === boardLower && a.id === articleId,
          ) ??
          pinnedArticlesRef.current.find(
            (a) => a.board.toLowerCase() === boardLower && a.id === articleId,
          );
        const expectedPushScore =
          summaryHint && summaryHint.pushScore !== 0 ? summaryHint.pushScore : undefined;

        const detail = await fetchArticleDetail({
          board,
          articleId,
          over18: effectiveOver18,
          refresh: Boolean(opts.refresh),
          expectedPushScore,
          signal: controller.signal,
        });
        if (seq !== articleReqSeqRef.current || controller.signal.aborted) return;
        recentlyPublishedDetailsRef.current.delete(`${boardLower}:${articleId}`);
        if (detail.requiresOver18) {
          setArticleRequiresOver18(true);
          setArticleDetail(null);
          return;
        }
        const merged = applyRecentlyEditedArticle(
          mergeArticleMetadata(detail),
          getFreshRecentlyEdited(detail.board, detail.id),
        );
        const freshPushed = getFreshRecentlyPushed(merged.board, merged.id);
        const snapshotPrev = articleDetailRef.current;
        const cleanSnapshot = snapshotPrev
          ? stripOptimisticTailPushes(snapshotPrev, freshPushed)
          : null;
        const preservedSnapshot = opts.allowShrink
          ? { detail: merged, preserved: false }
          : preserveSyncedPushesOnRefresh(cleanSnapshot, merged);
        if (preservedSnapshot.preserved) {
          syncCachedArticleDetail?.(preservedSnapshot.detail, effectiveOver18, {
            fromBbsTail: true,
          });
        }
        const reconciledSnapshot = applyRecentlyPushedArticle(preservedSnapshot.detail, freshPushed);
        commitRemainingRecentlyPushed(
          merged.board,
          merged.id,
          freshPushed,
          reconciledSnapshot.remainingEntries,
        );
        setArticleDetail((prev) => {
          if (prev === snapshotPrev) {
            return reconciledSnapshot.detail;
          }
          const cleanPrev = prev ? stripOptimisticTailPushes(prev, freshPushed) : prev;
          const preserved = opts.allowShrink
            ? { detail: merged, preserved: false }
            : preserveSyncedPushesOnRefresh(cleanPrev, merged);
          return applyRecentlyPushedArticle(preserved.detail, freshPushed).detail;
        });
        recordArticleVisit({
          id: merged.id,
          board: merged.board,
          title: merged.title || '(無標題)',
          author: merged.authorId || merged.author,
          date: merged.date,
        });

        // On initial open (`refresh: false`), immediately run a non-blocking delta poll
        // in the background so trailing pushes (e.g. `→` arrows or direct-link opens where
        // `expectedPushScore` wasn't stale) appear within ~300ms without delaying render.
        // If HTTP delta poll returns no update and the BBS socket is ALREADY authenticated
        // & idle (`status === 'logged_in'`), politely run a non-blocking BBS tail sync (10s
        // per-article cooldown) to cover www.ptt.cc's 1–15m static HTML blind window with 0 logins.
        if (!opts.refresh && !isDemoMode()) {
          const bgCtrl = new AbortController();
          articleBgPollAbortRef.current = bgCtrl;
          const artKey = `${merged.board.toLowerCase()}:${merged.id}`;
          void pollArticlePushesOnce?.({
            board: merged.board,
            articleId: merged.id,
            over18: effectiveOver18,
            longPoll: false,
            timeoutMs: 2_500,
            sincePushCount: preservedSnapshot.detail.pushes.length,
            signal: bgCtrl.signal,
          })
            ?.then((pollRes) => {
              if (!pollRes || seq !== articleReqSeqRef.current || bgCtrl.signal.aborted) return;
              if (pollRes.status === 'refetch') {
                if (!opts.fromRefetch) {
                  void loadArticleRef.current?.(merged.board, merged.id, {
                    refresh: true,
                    silent: true,
                    allowShrink: true,
                    fromRefetch: true,
                    over18Override: opts.over18Override,
                  });
                }
                return;
              }
              if (pollRes.status === 'updated') {
                const { needsRefetch } = applyPolledPushDelta(
                  merged.board,
                  merged.id,
                  pollRes,
                  reconciledSnapshot.detail,
                );
                if (needsRefetch && !opts.fromRefetch) {
                  void loadArticleRef.current?.(merged.board, merged.id, {
                    refresh: true,
                    silent: true,
                    fromRefetch: true,
                    over18Override: opts.over18Override,
                  });
                }
                return;
              }
              const bbsSnap = pttBbsSession.getSnapshot();
              const lastAutoSync = bbsAutoTailSyncAtRef.current.get(artKey) ?? 0;
              if (
                bbsSnap.isAuthenticated &&
                bbsSnap.status === 'logged_in' &&
                merged.commentMode !== 'nest' &&
                typeof pttBbsSession.fetchArticleTailPushes === 'function' &&
                Date.now() - lastAutoSync >= BBS_AUTO_TAIL_SYNC_COOLDOWN_MS
              ) {
                bbsAutoTailSyncAtRef.current.delete(artKey);
                bbsAutoTailSyncAtRef.current.set(artKey, Date.now());
                while (bbsAutoTailSyncAtRef.current.size > 200) {
                  const oldest = bbsAutoTailSyncAtRef.current.keys().next().value;
                  if (oldest === undefined) break;
                  bbsAutoTailSyncAtRef.current.delete(oldest);
                }
                void handleBbsTailSync(merged.board, merged.id, merged).catch(() => {});
              }
            })
            .catch(() => {
              // Non-fatal: keep rendered article intact
            })
            .finally(() => {
              if (articleBgPollAbortRef.current === bgCtrl) {
                articleBgPollAbortRef.current = null;
              }
            });
        }

        // Direct link / off-page-1 metaline-stripped post (e.g. NBA boxscore): recover real
        // title via a single lightweight author search on the board.
        if (!merged.title && merged.authorId) {
          void fetchBoardPage({
            board: merged.board,
            query: `author:${merged.authorId}`,
            over18: effectiveOver18,
            signal: controller.signal,
          })
            .then((searchRes) => {
              if (seq !== articleReqSeqRef.current || controller.signal.aborted) return;
              const match =
                searchRes.articles.find((a) => a.id === merged.id) ??
                searchRes.pinnedArticles.find((a) => a.id === merged.id);
              const recoveredTitle = match?.title?.trim();
              if (!match || !isMeaningfulArticleTitle(recoveredTitle)) return;
              rememberArticleMeta(merged.board, merged.id, {
                title: recoveredTitle,
                author: match.author,
                date: match.date,
              });
              const patched = mergeArticleMetadata({
                ...merged,
                title: recoveredTitle,
                cleanTitle: match.cleanTitle || merged.cleanTitle,
                category: match.category ?? merged.category,
                author: merged.author || match.author,
                date: merged.date || match.date,
              });
              if (!isMeaningfulArticleTitle(patched.title) || patched.title === merged.title) {
                return;
              }
              setArticleDetail((cur) => {
                if (
                  !cur ||
                  cur.board.toLowerCase() !== patched.board.toLowerCase() ||
                  cur.id !== patched.id ||
                  cur.title
                ) {
                  return cur;
                }
                return {
                  ...cur,
                  title: patched.title,
                  cleanTitle: patched.cleanTitle,
                  category: patched.category,
                  author: cur.author || patched.author,
                  authorId: cur.authorId || patched.authorId,
                  date: cur.date || patched.date,
                };
              });
              recordArticleVisit({
                id: patched.id,
                board: patched.board,
                title: patched.title,
                author: patched.authorId || patched.author,
                date: patched.date,
              });
            })
            .catch(() => {
              // Non-fatal: keep rendered article intact if author lookup fails
            });
        }
      } catch (err) {
        if (seq !== articleReqSeqRef.current || controller.signal.aborted || isAbortError(err)) {
          return;
        }
        const msg = err instanceof Error ? err.message : '無法載入文章';
        const boardLower = board.toLowerCase();
        const recentKey = `${boardLower}:${articleId}`;
        const recentEntry = recentlyPublishedDetailsRef.current.get(recentKey);
        const isFreshPublished =
          Boolean(recentEntry) && Date.now() - recentEntry!.createdAt <= OPTIMISTIC_ARTICLE_TTL_MS;
        if (recentEntry && !isFreshPublished) {
          recentlyPublishedDetailsRef.current.delete(recentKey);
        }
        const isNotFound = msg.includes('文章不存在') || msg.includes('404');
        if (isNotFound && isFreshPublished && recentEntry) {
          const attempt = opts.publishRetryAttempt ?? 0;
          if (recentEntry.body !== undefined) {
            const seeded = applyRecentlyEditedArticle(
              buildOptimisticPublishedDetail(recentEntry),
              getFreshRecentlyEdited(board, articleId),
            );
            const freshPushed = getFreshRecentlyPushed(board, articleId);
            const reconciledSeeded = applyRecentlyPushedArticle(seeded, freshPushed);
            commitRemainingRecentlyPushed(
              board,
              articleId,
              freshPushed,
              reconciledSeeded.remainingEntries,
            );
            setArticleDetail((prev) =>
              prev && prev.board.toLowerCase() === boardLower && prev.id === articleId
                ? prev
                : reconciledSeeded.detail,
            );
            setArticleError(null);
            const retryDelays = [1_000, 2_500, 5_000];
            if (attempt < retryDelays.length) {
              publishArticleRetryTimerRef.current = setTimeout(() => {
                publishArticleRetryTimerRef.current = null;
                if (
                  articleReqSeqRef.current !== seq ||
                  selectedArticleRef.current?.board.toLowerCase() !== boardLower ||
                  selectedArticleRef.current?.id !== articleId
                ) {
                  return;
                }
                void loadArticleRef.current?.(board, articleId, {
                  refresh: true,
                  silent: true,
                  over18Override: opts.over18Override,
                  publishRetryAttempt: attempt + 1,
                });
              }, retryDelays[attempt]);
            }
            return;
          }
          if (attempt < 2) {
            setArticleError('文章剛發表，正在等待 PTT 網頁版同步…');
            publishArticleRetryTimerRef.current = setTimeout(() => {
              publishArticleRetryTimerRef.current = null;
              if (
                articleReqSeqRef.current !== seq ||
                selectedArticleRef.current?.board.toLowerCase() !== boardLower ||
                selectedArticleRef.current?.id !== articleId
              ) {
                return;
              }
              void loadArticleRef.current?.(board, articleId, {
                refresh: true,
                silent: false,
                over18Override: opts.over18Override,
                publishRetryAttempt: attempt + 1,
              });
            }, attempt === 0 ? 800 : 2_000);
            return;
          }
          setArticleError('文章剛發表，正在等待 PTT 網頁版同步，請稍後重試');
          return;
        }
        if (isNotFound) {
          invalidateArticleCache?.(board, articleId, { evictHotFeed: true });
        }
        setArticleError(msg);
      } finally {
        opts.signal?.removeEventListener('abort', onExternalAbort);
        if (articleAbortRef.current === controller) {
          articleAbortRef.current = null;
        }
        if (
          (!isSilent && activeNonSilentArticleSeqRef.current === seq) ||
          (seq === articleReqSeqRef.current &&
            activeNonSilentArticleSeqRef.current !== null &&
            activeNonSilentArticleSeqRef.current <= seq)
        ) {
          activeNonSilentArticleSeqRef.current = null;
          setLoadingArticle(false);
        }
      }
    },
    [
      clearPublishArticleRetryTimer,
      settings.over18Confirmed,
      mergeArticleMetadata,
      getFreshRecentlyEdited,
      getFreshRecentlyPushed,
      commitRemainingRecentlyPushed,
      rememberArticleMeta,
      recordArticleVisit,
      applyPolledPushDelta,
      handleBbsTailSync,
    ],
  );
  loadArticleRef.current = loadArticle;

  // Re-merge title/metadata when the board page finishes loading right after a direct-link article
  useEffect(() => {
    if (!articleDetail || articleDetail.title) return;
    const boardLower = articleDetail.board.toLowerCase();
    const match =
      articles.find((a) => a.board.toLowerCase() === boardLower && a.id === articleDetail.id) ??
      pinnedArticles.find(
        (a) => a.board.toLowerCase() === boardLower && a.id === articleDetail.id,
      );
    const recoveredTitle = match?.title?.trim();
    if (!match || !isMeaningfulArticleTitle(recoveredTitle)) return;
    rememberArticleMeta(articleDetail.board, articleDetail.id, {
      title: recoveredTitle,
      author: match.author,
      date: match.date,
    });
    const patched = mergeArticleMetadata({
      ...articleDetail,
      title: recoveredTitle,
      cleanTitle: match.cleanTitle || articleDetail.cleanTitle,
      category: match.category ?? articleDetail.category,
      author: articleDetail.author || match.author,
      date: articleDetail.date || match.date,
    });
    if (!isMeaningfulArticleTitle(patched.title) || patched.title === articleDetail.title) {
      return;
    }
    setArticleDetail(patched);
    recordArticleVisit({
      id: patched.id,
      board: patched.board,
      title: patched.title,
      author: patched.authorId || patched.author,
      date: patched.date,
    });
  }, [
    articles,
    pinnedArticles,
    articleDetail,
    rememberArticleMeta,
    mergeArticleMetadata,
    recordArticleVisit,
  ]);

  useEffect(() => {
    if (!selectedArticle) return;
    const refresh =
      pendingOver18ArticleRefreshRef.current || pendingTrackedArticleRefreshRef.current;
    pendingOver18ArticleRefreshRef.current = false;
    pendingTrackedArticleRefreshRef.current = false;
    const controller = new AbortController();
    void loadArticle(selectedArticle.board, selectedArticle.id, {
      refresh,
      signal: controller.signal,
    });
    return () => {
      controller.abort();
    };
  }, [selectedArticle, loadArticle]);

  const handleSelectBoard = useCallback(
    (board: string) => {
      deferInitialHotFetchRef.current = false;
      if (board.toLowerCase() !== selectedBoardRef.current.toLowerCase()) {
        resetBoardFeedState(board);
      }
      clearArticleSelection();
      setSelectedBoard(board);
      setActiveQuery('');
      if (board === HOT_ARTICLES_BOARD) {
        setActiveSection('hot');
        setBoardDrillOpen(false);
      } else {
        setActiveSection('boards');
        setBoardDrillOpen(true);
      }
      setMobileView('list');
    },
    [resetBoardFeedState, clearArticleSelection],
  );

  const handleHotModeChange = (nextMode: HotArticlesMode) => {
    if (nextMode === hotMode) return;
    setHotMode(nextMode);
  };

  const handleApplyPendingHotUpdate = useCallback(() => {
    const pending = pendingHotUpdateRef.current;
    if (!pending) return;
    setArticles(applyRecentArticleOverrides(pending.articles, true));
    setHotMeta(pending.meta);
    setPendingHotUpdate(null);
    setListScrollTopTick((n) => n + 1);
  }, [applyRecentArticleOverrides]);

  const handleSelectArticle = useCallback(
    (article: ArticleSummary) => {
      if (article.id.startsWith('optimistic-') && !isValidArticleId(article.id)) {
        showGlobalToast('文章剛發表，正在同步文章編號，請稍候再開啟', 'ok');
        if (!activeQueryRef.current) {
          void loadBoard(article.board, { query: '', refresh: true, silent: true });
        }
        return;
      }
      rememberArticleMeta(article.board, article.id, {
        title: article.title,
        author: article.author,
        date: article.date,
      });
      if (
        !selectedArticleRef.current ||
        selectedArticleRef.current.board.toLowerCase() !== article.board.toLowerCase() ||
        selectedArticleRef.current.id !== article.id
      ) {
        setLiveModeActive(false);
      }
      setArticleDetail((prev) =>
        prev &&
        prev.board.toLowerCase() === article.board.toLowerCase() &&
        prev.id === article.id
          ? prev
          : null,
      );
      setArticleError(null);
      setArticleRequiresOver18(false);
      setPendingArticleJump(null);
      setSelectedArticle({ board: article.board, id: article.id });
      setMobileView('reader');
    },
    [showGlobalToast, loadBoard, rememberArticleMeta],
  );

  const handleArticleDeleted = useCallback(
    (board: string, articleId: string) => {
      const boardLower = board.toLowerCase();
      const articleIdUpper = articleId.toUpperCase();
      const rawKey = `${boardLower}:${articleId}`;
      const deleteKey = `${boardLower}:${articleIdUpper}`;
      const matchingSummary =
        articlesRef.current.find(
          (a) => a.board.toLowerCase() === boardLower && a.id.toUpperCase() === articleIdUpper,
        ) ??
        pinnedArticlesRef.current.find(
          (a) => a.board.toLowerCase() === boardLower && a.id.toUpperCase() === articleIdUpper,
        );
      const matchingDetail =
        articleDetailRef.current &&
        articleDetailRef.current.board.toLowerCase() === boardLower &&
        articleDetailRef.current.id.toUpperCase() === articleIdUpper
          ? articleDetailRef.current
          : null;
      const rememberedMeta =
        articleMetaMapRef.current.get(rawKey) ?? articleMetaMapRef.current.get(deleteKey);
      const pickAuthor = (...vals: Array<string | null | undefined>): string => {
        for (const v of vals) {
          const trimmed = v?.trim();
          if (trimmed && trimmed !== '-') return trimmed;
        }
        return '';
      };
      const author = pickAuthor(
        matchingSummary?.author,
        matchingDetail?.authorId,
        rememberedMeta?.author,
        bbs.username,
      );

      const nowMs = Date.now();
      recentlyDeletedRef.current.set(deleteKey, {
        deletedAt: nowMs,
        author,
      });
      persistRecentlyDeletedMap(recentlyDeletedRef.current, nowMs);
      deleteFromArticleMap(recentlyEditedRef.current, boardLower, articleId);
      deleteFromArticleMap(recentlyPublishedDetailsRef.current, boardLower, articleId);
      deleteFromArticleMap(recentlyPushedRef.current, boardLower, articleId);
      invalidateArticleCache?.(board, articleId, { evictHotFeed: true });
      optimisticArticlesRef.current = markOptimisticArticleDeleted(
        optimisticArticlesRef.current,
        articlesRef.current,
        board,
        articleId,
        author,
        nowMs,
      );
      const isViewingHotFeed = selectedBoardRef.current === HOT_ARTICLES_BOARD;
      setArticles((prev) =>
        applyRecentlyDeletedSummaries(prev, recentlyDeletedRef.current, {
          isHotFeed: isViewingHotFeed,
        }),
      );
      setPinnedArticles((prev) =>
        applyRecentlyDeletedSummaries(prev, recentlyDeletedRef.current, {
          isHotFeed: isViewingHotFeed,
        }),
      );
      setPendingHotUpdate((prev) =>
        prev
          ? {
              ...prev,
              articles: applyRecentlyDeletedSummaries(
                prev.articles,
                recentlyDeletedRef.current,
                { isHotFeed: true },
              ),
            }
          : null,
      );

      const curSelected = selectedArticleRef.current;
      if (
        curSelected &&
        curSelected.board.toLowerCase() === boardLower &&
        curSelected.id.toUpperCase() === articleIdUpper
      ) {
        clearArticleSelection();
        if (mobileViewRef.current === 'reader' || !isDesktopViewportRef.current) {
          setMobileView('list');
        }
      }

      if (selectedBoardRef.current.toLowerCase() === boardLower) {
        clearDeleteReloadTimers();
        const timer = setTimeout(() => {
          deleteReloadTimersRef.current = deleteReloadTimersRef.current.filter((t) => t !== timer);
          if (selectedBoardRef.current.toLowerCase() === boardLower) {
            void loadBoard(board, {
              query: activeQueryRef.current,
              refresh: true,
              silent: true,
            });
          }
        }, 1_500);
        deleteReloadTimersRef.current.push(timer);
      }

      trackedThreadsStore.markDeleted(trackedOwnerKeyRef.current, board, articleId);
      showGlobalToast('已刪除文章', 'ok');
    },
    [bbs.username, clearArticleSelection, clearDeleteReloadTimers, loadBoard, showGlobalToast],
  );

  const handleArticlePublished = useCallback(
    (info: PublishedArticleInfo) => {
      invalidateBoardCache?.(info.board);
      const optimisticSummary = createOptimisticArticle(info);
      if (isValidArticleId(optimisticSummary.id)) {
        rememberArticleMeta(optimisticSummary.board, optimisticSummary.id, {
          title: optimisticSummary.title,
          author: optimisticSummary.author,
          date: optimisticSummary.date,
        });
        if (!demoMode && autoTrackPostsRef.current) {
          trackedThreadsStore.recordOwnPost(trackedOwnerKeyRef.current, {
            board: optimisticSummary.board,
            articleId: optimisticSummary.id,
            title: optimisticSummary.title,
            author: optimisticSummary.author,
            date: optimisticSummary.date,
          });
        }
      }

      const nowMs = Date.now();
      const optimisticEntry: OptimisticPublishedArticle = {
        summary: optimisticSummary,
        ...(info.body !== undefined ? { body: info.body } : {}),
        createdAt: nowMs,
      };
      optimisticArticlesRef.current = [
        optimisticEntry,
        ...optimisticArticlesRef.current.filter(
          (entry) =>
            !(
              entry.summary.board.toLowerCase() === optimisticSummary.board.toLowerCase() &&
              entry.summary.id === optimisticSummary.id
            ),
        ),
      ].slice(0, 20);

      const optBoardLower = optimisticSummary.board.toLowerCase();
      const optId = optimisticSummary.id;
      if (isValidArticleId(optId)) {
        const recentMap = recentlyPublishedDetailsRef.current;
        for (const [key, entry] of recentMap) {
          if (nowMs - entry.createdAt > OPTIMISTIC_ARTICLE_TTL_MS) {
            recentMap.delete(key);
          }
        }
        const recentKey = `${optBoardLower}:${optId}`;
        recentMap.delete(recentKey);
        recentMap.set(recentKey, optimisticEntry);
        while (recentMap.size > 20) {
          const oldestKey = recentMap.keys().next().value;
          if (oldestKey === undefined) break;
          recentMap.delete(oldestKey);
        }
      }

      const isViewingBoard =
        selectedBoardRef.current.toLowerCase() === info.board.toLowerCase();

      if (isViewingBoard) {
        if (activeQueryRef.current) {
          skipNextBoardEffectRef.current = true;
          setActiveQuery('');
          setArticles([optimisticSummary]);
          setPinnedArticles([]);
          setPrevPage(null);
          void loadBoard(info.board, { query: '', refresh: true, silent: false });
        } else {
          setArticles((prev) => {
            const { mergedArticles } = reconcileOptimisticArticles(
              prev,
              optimisticArticlesRef.current,
              selectedBoardRef.current,
            );
            return mergedArticles;
          });
        }
        setListScrollTopTick((n) => n + 1);
      }

      showGlobalToast('文章已發表', 'ok');

      clearPublishReloadTimers();
      for (const delayMs of [500, 2000, 4500]) {
        const timer = setTimeout(() => {
          const stillPending = optimisticArticlesRef.current.some(
            (entry) =>
              !entry.summary.isDeleted &&
              entry.summary.board.toLowerCase() === optBoardLower &&
              entry.summary.id === optId,
          );
          if (!stillPending) return;
          if (
            selectedBoardRef.current.toLowerCase() === info.board.toLowerCase() &&
            !activeQueryRef.current
          ) {
            void loadBoard(info.board, {
              query: '',
              refresh: true,
              silent: true,
            });
          }
        }, delayMs);
        publishReloadTimersRef.current.push(timer);
      }
    },
    [rememberArticleMeta, showGlobalToast, clearPublishReloadTimers, loadBoard],
  );

  const handleArticleEdited = useCallback(
    (info: EditedArticleInfo) => {
      invalidateArticleCache?.(info.board, info.articleId);
      const boardLower = info.board.toLowerCase();
      const { category, cleanTitle, isReply } = extractTitleParts(info.title);

      const editKey = `${boardLower}:${info.articleId}`;
      const editNow = Date.now();
      const prevEntry = getFreshRecentlyEdited(info.board, info.articleId);
      for (const [k, entry] of recentlyEditedRef.current) {
        if (editNow - entry.editedAt > RECENTLY_EDITED_TTL_MS) {
          recentlyEditedRef.current.delete(k);
        }
      }
      recentlyEditedRef.current.delete(editKey);
      recentlyEditedRef.current.set(editKey, {
        ...(prevEntry?.title !== undefined ? { title: prevEntry.title } : {}),
        ...(prevEntry?.body !== undefined ? { body: prevEntry.body } : {}),
        ...(info.titleChanged ? { title: info.title } : {}),
        ...(info.bodyChanged && info.body !== undefined ? { body: info.body } : {}),
        editedAt: editNow,
      });
      while (recentlyEditedRef.current.size > 100) {
        const oldest = recentlyEditedRef.current.keys().next().value;
        if (oldest === undefined) break;
        recentlyEditedRef.current.delete(oldest);
      }

      if (info.titleChanged) {
        rememberArticleMeta(info.board, info.articleId, { title: info.title });
        const patchSummary = (list: ArticleSummary[]) =>
          list.map((item) =>
            item.board.toLowerCase() === boardLower && item.id === info.articleId
              ? { ...item, title: info.title, category, cleanTitle, isReply }
              : item,
          );
        setArticles(patchSummary);
        setPinnedArticles(patchSummary);
        setPendingHotUpdate((prev) =>
          prev
            ? {
                ...prev,
                articles: patchSummary(prev.articles),
              }
            : null,
        );
      }

      if (info.titleChanged || (info.bodyChanged && info.body !== undefined)) {
        setArticleDetail((prev) => {
          if (
            !prev ||
            prev.board.toLowerCase() !== boardLower ||
            prev.id !== info.articleId
          ) {
            return prev;
          }
          return {
            ...prev,
            ...(info.titleChanged ? { title: info.title, category, cleanTitle } : {}),
            ...(info.bodyChanged && info.body !== undefined
              ? { lines: buildOptimisticEditedLines(info.body, prev.lines) }
              : {}),
          };
        });
      }

      const toastText =
        info.titleChanged && info.bodyChanged
          ? '已更新文章'
          : info.titleChanged
            ? '已更新標題'
            : info.bodyChanged
              ? '已更新內文'
              : '已更新文章';
      showGlobalToast(toastText, 'ok');

      clearEditReloadTimers();
      const timer = setTimeout(() => {
        const curArticle = selectedArticleRef.current;
        if (
          curArticle &&
          curArticle.board.toLowerCase() === boardLower &&
          curArticle.id === info.articleId
        ) {
          void loadArticle(info.board, info.articleId, { refresh: true });
        }
        if (selectedBoardRef.current.toLowerCase() === boardLower) {
          void loadBoard(info.board, {
            query: activeQueryRef.current,
            refresh: true,
            silent: true,
          });
        }
      }, 900);
      editReloadTimersRef.current.push(timer);
    },
    [
      getFreshRecentlyEdited,
      rememberArticleMeta,
      showGlobalToast,
      clearEditReloadTimers,
      loadArticle,
      loadBoard,
    ],
  );

  const handleSelectBookmark = useCallback(
    (board: string, articleId: string) => {
      if (board.toLowerCase() !== selectedBoardRef.current.toLowerCase()) {
        resetBoardFeedState(board);
      }
      if (
        !selectedArticleRef.current ||
        selectedArticleRef.current.board.toLowerCase() !== board.toLowerCase() ||
        selectedArticleRef.current.id !== articleId
      ) {
        setLiveModeActive(false);
      }
      setArticleDetail((prev) =>
        prev &&
        prev.board.toLowerCase() === board.toLowerCase() &&
        prev.id === articleId
          ? prev
          : null,
      );
      setArticleError(null);
      setArticleRequiresOver18(false);
      setSelectedBoard(board);
      setActiveQuery('');
      setSelectedArticle({ board, id: articleId });
      if (board === HOT_ARTICLES_BOARD) {
        setActiveSection('hot');
        setBoardDrillOpen(false);
      } else {
        setActiveSection('boards');
        // On 2-pane tablet/desktop, keep BoardsPanel open while picking from Bookmarks/History
        // so users can read saved entries sequentially without getting kicked into the board list.
        const stayInBoardsList =
          isDesktopViewportRef.current &&
          activeSectionRef.current === 'boards' &&
          !boardDrillOpenRef.current;
        if (!stayInBoardsList) {
          setBoardDrillOpen(true);
        }
      }
      setMobileView('reader');
    },
    [resetBoardFeedState],
  );

  const handleOpenTrackedArticle = useCallback<OpenTrackedArticleHandler>(
    (board, articleId, meta, jump) => {
      rememberArticleMeta(board, articleId, meta);
      const thread = trackedThreadsStore.getThread(trackedOwnerKeyRef.current, board, articleId);
      const expectedMinFloor =
        jump?.kind === 'unread'
          ? (jump.baselineFloor ?? 0) + 1
          : jump?.kind === 'floor'
            ? (jump.floor ?? 0)
            : 0;
      const curDetail = articleDetailRef.current;
      const sameLoadedDetail = Boolean(
        curDetail &&
          curDetail.board.toLowerCase() === board.toLowerCase() &&
          curDetail.id === articleId,
      );
      const curMaxFloor = sameLoadedDetail && curDetail ? extractMaxPushFloor(curDetail.pushes) : 0;
      const detailLacksTarget =
        expectedMinFloor > 0 && sameLoadedDetail && curMaxFloor < expectedMinFloor;
      const hasUnreadBeyondLoaded = Boolean(
        thread && thread.unreadCount > 0 && (!sameLoadedDetail || curMaxFloor < thread.latestKnownFloor),
      );
      if (detailLacksTarget || hasUnreadBeyondLoaded) {
        pendingTrackedArticleRefreshRef.current = true;
      }
      if (jump) {
        const nonce = ++articleJumpNonceRef.current;
        setPendingArticleJump({ board, articleId, ...jump, nonce });
      } else {
        setPendingArticleJump(null);
      }
      if (!isDesktopViewportRef.current) {
        // Stay inside `activeSection === 'mail'` on mobile so MailPanel (追蹤 tab) remains mounted
        // directly underneath as the live push/swipe-back underlay with zero board fetch or flash.
        if (
          !selectedArticleRef.current ||
          selectedArticleRef.current.board.toLowerCase() !== board.toLowerCase() ||
          selectedArticleRef.current.id !== articleId
        ) {
          setLiveModeActive(false);
        }
        setArticleDetail((prev) =>
          !detailLacksTarget &&
          !(sameLoadedDetail && hasUnreadBeyondLoaded) &&
          prev &&
          prev.board.toLowerCase() === board.toLowerCase() &&
          prev.id === articleId
            ? prev
            : null,
        );
        setArticleError(null);
        setArticleRequiresOver18(false);
        setMailInitialTab('tracked');
        lastMailTabRef.current = 'tracked';
        setSelectedArticle({ board, id: articleId });
        setActiveSection('mail');
        setMobileView('reader');
        return;
      }
      handleSelectBookmark(board, articleId);
      if (detailLacksTarget || (sameLoadedDetail && hasUnreadBeyondLoaded)) {
        // Clear stale in-memory snapshot (e.g. desktop pane still holding pre-unread detail)
        // so `ArticleReader` waits for the refreshed article before consuming `initialJump`.
        setArticleDetail(null);
      }
    },
    [rememberArticleMeta, handleSelectBookmark],
  );

  const handleMailTabChange = useCallback((tab: MailSubTab) => {
    lastMailTabRef.current = tab;
  }, []);

  const handleConsumeInitialJump = useCallback((nonce: number) => {
    setPendingArticleJump((cur) => (cur && cur.nonce === nonce ? null : cur));
  }, []);

  const handleReaderBack = useCallback(() => {
    setMobileView('list');
    if (!isDesktopViewportRef.current) {
      clearArticleSelection();
    }
  }, [clearArticleSelection]);

  const handleConfirmOver18 = useCallback(() => {
    setRequiresOver18(false);
    setArticleRequiresOver18(false);
    if (!settings.over18Confirmed) {
      // Flipping over18Confirmed -> true updates loadBoard/loadArticle callbacks and
      // triggers their effects once; flag refresh: true so we don't fire duplicate fetches.
      pendingOver18BoardRefreshRef.current = true;
      if (selectedArticleRef.current) {
        pendingOver18ArticleRefreshRef.current = true;
      }
      updateSettings({ over18Confirmed: true });
      return;
    }
    void loadBoard(selectedBoardRef.current, {
      query: activeQueryRef.current,
      over18Override: true,
      refresh: true,
    });
    if (selectedArticleRef.current) {
      void loadArticle(selectedArticleRef.current.board, selectedArticleRef.current.id, {
        over18Override: true,
        refresh: true,
      });
    }
  }, [settings.over18Confirmed, updateSettings, loadBoard, loadArticle]);

  const handleSearchInBoard = useCallback(
    (query: string, targetBoard?: string) => {
      setMasterPaneCollapsed(false);
      if (targetBoard) {
        if (targetBoard.toLowerCase() !== selectedBoardRef.current.toLowerCase()) {
          resetBoardFeedState(targetBoard);
          setSelectedBoard(targetBoard);
        }
        if (targetBoard === HOT_ARTICLES_BOARD) {
          setActiveSection('hot');
          setBoardDrillOpen(false);
        } else {
          setActiveSection('boards');
          setBoardDrillOpen(true);
        }
      }
      setActiveQuery(query);
      setMobileView('list');
    },
    [resetBoardFeedState],
  );

  const handleSendMailToUser = useCallback(
    (userId: string, subjectHint?: string) => {
      if (demoMode) {
        openLoginModal('default');
        return;
      }
      if (!isDesktopViewportRef.current) {
        setMobileView('list');
        clearArticleSelection();
      }
      setMailPrefill({ to: userId, subject: subjectHint, nonce: Date.now() });
      setActiveSection('mail');
    },
    [demoMode, openLoginModal, clearArticleSelection],
  );

  const handleConsumeMailPrefill = useCallback(() => {
    setMailPrefill(null);
  }, []);

  const syncedFavUserRef = useRef<string | null>(null);
  const wasSignedInRef = useRef(false);
  const favSyncInFlightRef = useRef(0);
  const pttFavoritesOwnerRef = useRef(pttFavoritesOwner);
  pttFavoritesOwnerRef.current = pttFavoritesOwner;

  // Wire two-way optimistic PTT favorites sync (add/remove/move) into the app store
  useEffect(() => {
    setFavoriteSyncDelegate({
      getSignedInUser: () => resolveAnchoredAccountUsername(pttBbsSession.getSnapshot()),
      getAuthenticatedUser: () => {
        const snap = pttBbsSession.getSnapshot();
        return snap.isAuthenticated && snap.username ? snap.username : null;
      },
      isConnected: () => pttBbsSession.getSnapshot().isAuthenticated,
      subscribeConnection: (listener) => pttBbsSession.subscribe(() => listener()),
      addFavoriteBoard: async (board: string) => {
        await pttBbsSession.addFavoriteBoard(board);
        const cached = pttBbsSession.getCachedFavorites();
        const cachedTree = pttBbsSession.getCachedFavoriteTree();
        const snap = pttBbsSession.getSnapshot();
        if (cached && snap.isAuthenticated && snap.username) {
          syncPttFavorites(snap.username, cached, cachedTree ?? undefined);
        }
      },
      removeFavoriteBoard: async (board: string) => {
        await pttBbsSession.removeFavoriteBoard(board);
        const cached = pttBbsSession.getCachedFavorites();
        const cachedTree = pttBbsSession.getCachedFavoriteTree();
        const snap = pttBbsSession.getSnapshot();
        if (cached && snap.isAuthenticated && snap.username) {
          syncPttFavorites(snap.username, cached, cachedTree ?? undefined);
        }
      },
      moveBoard: (board: string, toIndex: number) =>
        pttBbsSession.moveFavoriteBoard(board, toIndex),
      addFavoriteSeparator: (anchorBoard: string | null, position: 'before' | 'after') =>
        pttBbsSession.addFavoriteSeparator(anchorBoard, position),
      removeFavoriteSeparator: (
        separatorOrdinal: number,
        expected?: { prevBoard?: string | null; nextBoard?: string | null },
      ) => pttBbsSession.removeFavoriteSeparator(separatorOrdinal, expected),
      getCachedFavoriteTree: () => pttBbsSession.getCachedFavoriteTree(),
      onError: (message: string) => {
        showGlobalToast(message, 'err');
      },
    });
    return () => {
      setFavoriteSyncDelegate(null);
    };
  }, [setFavoriteSyncDelegate, syncPttFavorites, showGlobalToast]);

  const refreshFavorites = useCallback(
    async (opts: { force?: boolean; userInitiated?: boolean } = {}): Promise<boolean> => {
      const snap = pttBbsSession.getSnapshot();
      const snapState = resolveBbsAccountState(snap);
      if (snapState === 'logged_out') return false;
      const expectedLower = (snap.effectiveUsername || snap.username || '').trim().toLowerCase();
      const notify = Boolean(opts.userInitiated);

      favSyncInFlightRef.current++;
      setSyncingFavorites(true);
      try {
        if (snapState === 'reconnecting') {
          const settled = await new Promise<ReturnType<typeof pttBbsSession.getSnapshot>>((resolve) => {
            const current = pttBbsSession.getSnapshot();
            if (resolveBbsAccountState(current) !== 'reconnecting') {
              resolve(current);
              return;
            }
            const timer = setTimeout(() => {
              unsub();
              resolve(pttBbsSession.getSnapshot());
            }, 15_000);
            const unsub = pttBbsSession.subscribe((next) => {
              if (resolveBbsAccountState(next) !== 'reconnecting') {
                clearTimeout(timer);
                unsub();
                resolve(next);
              }
            });
          });
          const settledState = resolveBbsAccountState(settled);
          if (settledState === 'logged_out') return false;
          if (settledState !== 'connected') {
            if (notify) {
              showGlobalToast(settled.lastError || '連線尚未完成，無法同步我的最愛', 'err');
            }
            return false;
          }
        } else if (snapState === 'offline_ready') {
          const ok = await pttBbsSession.reconnectNow();
          if (!ok) {
            if (notify) {
              showGlobalToast(
                pttBbsSession.getSnapshot().lastError || '重新連線失敗，無法同步我的最愛',
                'err',
              );
            }
            return false;
          }
        }
        const result = await pttBbsSession.fetchFavoriteTree({ force: Boolean(opts.force) });
        const afterSnap = pttBbsSession.getSnapshot();
        if (!afterSnap.isAuthenticated || !afterSnap.username) {
          return false;
        }
        if (expectedLower && afterSnap.username.trim().toLowerCase() !== expectedLower) {
          return false;
        }
        syncPttFavorites(afterSnap.username, result.boards, result.tree);
        if (notify) {
          const countFolders = (nodes: readonly FavoriteTreeNode[]): number => {
            let total = 0;
            for (const node of nodes) {
              if (node.kind === 'folder') {
                total += 1 + countFolders(node.items);
              }
            }
            return total;
          };
          const folderCount = countFolders(result.tree);
          showGlobalToast(
            folderCount > 0
              ? `已同步 ${result.boards.length} 個看板與 ${folderCount} 個目錄`
              : `已同步 ${result.boards.length} 個最愛看板`,
            'ok',
          );
        }
        return true;
      } catch (err) {
        if (notify) {
          const reason = err instanceof Error && err.message ? err.message : '請稍後再試';
          showGlobalToast(`同步我的最愛失敗：${reason}`, 'err');
        }
        // Keep previous/cached favorites intact; never flash a jarring red banner on background sync
        return false;
      } finally {
        favSyncInFlightRef.current = Math.max(0, favSyncInFlightRef.current - 1);
        if (favSyncInFlightRef.current === 0) {
          setSyncingFavorites(false);
        }
      }
    },
    [syncPttFavorites, showGlobalToast],
  );

  const resetAccountFeedState = useCallback((opts?: { reloadHot?: boolean }) => {
    clearHotFeedSwrCache();
    boardsScrollTopByTabRef.current = {};
    favSupplementSeqRef.current += 1;
    pendingFavCoverageCheckRef.current = false;
    if (selectedBoardRef.current === HOT_ARTICLES_BOARD) {
      boardAbortRef.current?.abort();
      boardAbortRef.current = null;
      boardReqSeqRef.current += 1;
      articlesRef.current = [];
      hotMetaRef.current = null;
      pendingHotUpdateRef.current = null;
      setPendingHotUpdate(null);
      setHotMeta(null);
      setArticles([]);
      setLoadingBoard(false);
      if (opts?.reloadHot && !activeQueryRef.current && !deferInitialHotFetchRef.current) {
        pendingOver18BoardRefreshRef.current = true;
        setHotFeedResetEpoch((n) => n + 1);
      }
    }
  }, []);

  // Auto-sync PTT favorites once per authenticated session (both manual login & silent auto-login),
  // and cleanly reset/fallback strictly on explicit logged_out (NEVER during reconnecting/offline_ready).
  useEffect(() => {
    if (bbs.accountState !== 'logged_out') {
      wasSignedInRef.current = true;
    }

    if (bbs.isAuthenticated && bbs.username) {
      const userLower = bbs.username.trim().toLowerCase();
      const cachedOwner = pttFavoritesOwnerRef.current;
      const switchedAccount = Boolean(
        cachedOwner && cachedOwner.trim().toLowerCase() !== userLower,
      );
      if (switchedAccount) {
        clearPttFavorites();
        resetAccountFeedState({ reloadHot: true });
      }

      const memCached = pttBbsSession.getCachedFavorites();
      const memCachedTree = pttBbsSession.getCachedFavoriteTree();
      if (memCached) {
        syncPttFavorites(
          bbs.username,
          memCached,
          memCachedTree ?? (switchedAccount ? null : undefined),
        );
      }

      if (syncedFavUserRef.current === userLower) {
        return;
      }
      // Mark synchronously before async fetch so React StrictMode double-effects never fire twice
      syncedFavUserRef.current = userLower;
      void refreshFavorites({ force: switchedAccount }).then((ok) => {
        if (!ok && syncedFavUserRef.current === userLower) {
          syncedFavUserRef.current = null;
        }
      });
      return;
    }

    syncedFavUserRef.current = null;
    if (bbs.accountState === 'logged_out' && wasSignedInRef.current) {
      wasSignedInRef.current = false;
      clearPttFavorites();
      resetAccountFeedState({ reloadHot: true });
    }
  }, [
    bbs.isAuthenticated,
    bbs.username,
    bbs.accountState,
    clearPttFavorites,
    resetAccountFeedState,
    syncPttFavorites,
    refreshFavorites,
  ]);

  // Reset transient cross-account UI state on account switch or logout (skip initial mount).
  // Keep composerTarget open across guest/logged_out <-> user transitions (inline login & passive
  // disconnects), closing it only when switching between two different signed-in accounts.
  const prevAccountKeyRef = useRef<string | null>(null);
  const composerOwnerKeyRef = useRef<string | null>(null);
  const isComposerOpen = composerTarget !== null;
  useEffect(() => {
    const isSignedInKey = (key: string) => key !== 'logged_out' && key !== 'guest';
    if (!isComposerOpen) {
      composerOwnerKeyRef.current = null;
    }
    const prevKey = prevAccountKeyRef.current;
    prevAccountKeyRef.current = activeAccountKey;
    if (prevKey === null) {
      if (isComposerOpen && isSignedInKey(activeAccountKey)) {
        composerOwnerKeyRef.current = activeAccountKey;
      }
      return;
    }
    const switchedSignedInAccount =
      isSignedInKey(activeAccountKey) &&
      ((isSignedInKey(prevKey) && prevKey !== activeAccountKey) ||
        (composerOwnerKeyRef.current !== null && composerOwnerKeyRef.current !== activeAccountKey));
    if (prevKey !== activeAccountKey) {
      setMailPrefill(null);
      setUnreadMailCount(0);
      lastMailTabRef.current = 'inbox';
      setMailInitialTab('inbox');
    }
    if (switchedSignedInAccount) {
      composerOwnerKeyRef.current = null;
      setComposerTarget(null);
      return;
    }
    if (isComposerOpen && isSignedInKey(activeAccountKey)) {
      composerOwnerKeyRef.current = activeAccountKey;
    }
  }, [activeAccountKey, isComposerOpen]);

  // Keep unread mail count synced with session cache even when MailPanel is unmounted (zero network calls)
  useEffect(() => {
    if (bbsAccountState === 'logged_out') {
      setUnreadMailCount(0);
      return;
    }
    const cached = pttBbsSession.getCachedMailList();
    if (cached.updatedAt > 0 || cached.mails.length > 0) {
      setUnreadMailCount(cached.mails.filter((m) => m.isUnread).length);
    }
  }, [bbs, bbsAccountState, activeAccountKey]);

  // Keep BBS enterBoard over-18 gate aligned with user setting
  useEffect(() => {
    pttBbsSession.setAllowOver18(settings.over18Confirmed);
  }, [settings.over18Confirmed]);

  // Hydrate saved OS Keychain / Keystore account metadata on cold boot WITHOUT eagerly
  // opening a BBS WebSocket (true lazy on-demand auth). Foreground resume is keepalive-only.
  // Also send coarse anonymous heartbeat telemetry on mount & foreground resume.
  useEffect(() => {
    void trackHeartbeat();
    if (!isNativeApp()) {
      if (pttBbsSession.getSnapshot().accountState === 'logged_out') {
        const hadOwner = Boolean(pttFavoritesOwnerRef.current);
        clearPttFavorites();
        if (hadOwner) {
          resetAccountFeedState({ reloadHot: true });
        }
      }
      return;
    }

    let active = true;
    void pttBbsSession
      .refreshSavedAccounts()
      .then(() => {
        if (!active) return;
        const snap = pttBbsSession.getSnapshot();
        if (snap.accountState === 'logged_out') {
          const hadOwner = Boolean(pttFavoritesOwnerRef.current);
          clearPttFavorites();
          if (hadOwner) {
            resetAccountFeedState({ reloadHot: true });
          }
        }
      })
      .catch(() => {});

    let stateHandle: { remove: () => Promise<void> } | null = null;
    let resumeTrackedTimer: ReturnType<typeof setTimeout> | null = null;
    let resumeTrackedAbort: AbortController | null = null;
    const cancelResumeTrackedCheck = () => {
      if (resumeTrackedTimer !== null) {
        clearTimeout(resumeTrackedTimer);
        resumeTrackedTimer = null;
      }
      if (resumeTrackedAbort) {
        resumeTrackedAbort.abort();
        resumeTrackedAbort = null;
      }
    };
    CapApp.addListener('appStateChange', ({ isActive }) => {
      clearExitBackArm();
      if (isActive) {
        void pttBbsSession.handleAppResume();
        void trackHeartbeat();
        cancelResumeTrackedCheck();
        if (!demoMode && notifyTrackedUpdatesRef.current) {
          resumeTrackedTimer = setTimeout(() => {
            resumeTrackedTimer = null;
            if (!active || !notifyTrackedUpdatesRef.current) return;
            const ac = new AbortController();
            resumeTrackedAbort = ac;
            const curSel = selectedArticleRef.current;
            void trackedThreadsStore
              .checkForUpdates(trackedOwnerKeyRef.current, {
                over18Confirmed: over18ConfirmedRef.current,
                activeArticleKey: curSel ? `${curSel.board}:${curSel.id}` : null,
                signal: ac.signal,
              })
              .finally(() => {
                if (resumeTrackedAbort === ac) {
                  resumeTrackedAbort = null;
                }
              });
          }, TRACKED_RESUME_DELAY_MS);
        }
      } else {
        cancelResumeTrackedCheck();
      }
    })
      .then((h) => {
        if (!active) {
          void h.remove().catch(() => {});
        } else {
          stateHandle = h;
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      cancelResumeTrackedCheck();
      stateHandle?.remove().catch(() => {});
    };
  }, [clearPttFavorites, clearExitBackArm]);

  // Unified workspace visibility flags across Phone (< md) and Foldable/Tablet/Desktop (>= md 2-pane)
  const isBrowsing = activeSection === 'hot' || activeSection === 'boards';
  const isMailMobileReader =
    !isDesktopViewport &&
    activeSection === 'mail' &&
    mobileView === 'reader' &&
    selectedArticle !== null;
  const isMobileReader = !isDesktopViewport && mobileView === 'reader' && (isBrowsing || isMailMobileReader);
  const showMailPane = activeSection === 'mail' && !isMailMobileReader;
  const isMasterPaneCollapsed =
    isDesktopViewport &&
    masterPaneCollapsed &&
    isBrowsing &&
    (selectedArticle !== null || articleDetail !== null);
  const isMasterPaneCollapsedRef = useRef(false);
  isMasterPaneCollapsedRef.current = isMasterPaneCollapsed;
  const showBoardsPane =
    isBrowsing &&
    !isMasterPaneCollapsed &&
    activeSection === 'boards' &&
    !boardDrillOpen &&
    (isDesktopViewport || mobileView === 'list');
  const showArticleList =
    isBrowsing &&
    !isMasterPaneCollapsed &&
    (activeSection === 'hot' || boardDrillOpen) &&
    (isDesktopViewport || mobileView === 'list');
  const showArticleReader = (isBrowsing && isDesktopViewport) || isMobileReader;
  const isReaderPushing =
    !isDesktopViewport &&
    readerSwipePhase === 'idle' &&
    navTransition === 'reader-push' &&
    isMobileReader;
  const isBoardPushing =
    !isDesktopViewport &&
    boardSwipePhase === 'idle' &&
    navTransition === 'board-push' &&
    activeSection === 'boards' &&
    boardDrillOpen &&
    mobileView === 'list';
  const isBoardPopping =
    !isDesktopViewport &&
    boardSwipePhase === 'idle' &&
    navTransition === 'board-pop' &&
    activeSection === 'boards' &&
    !boardDrillOpen &&
    mobileView === 'list';
  const isReaderPeeking =
    !isDesktopViewport && (readerSwipePhase !== 'idle' || isReaderPushing) && isMobileReader;
  const isPeekingMailFromReader = isReaderPeeking && isMailMobileReader;
  const isPeekingBoardsFromReader =
    isReaderPeeking && activeSection === 'boards' && !boardDrillOpen;
  const isPeekingBoards =
    (!isDesktopViewport &&
      (boardSwipePhase !== 'idle' || isBoardPushing) &&
      activeSection === 'boards' &&
      boardDrillOpen &&
      mobileView === 'list') ||
    isPeekingBoardsFromReader;
  const isPeekingArticleList =
    isReaderPeeking && !isPeekingBoardsFromReader && !isPeekingMailFromReader;
  // Keep BoardsPanel mounted (hidden) on mobile across the entire Boards section (including while
  // drilled into a board or reading an article inside it) so interactive swipe-back reveals it on
  // frame 0 and scroll position, open favorite folder, and search filter are never lost.
  const mountBoardsPane =
    showBoardsPane ||
    isPeekingBoards ||
    (!isDesktopViewport && activeSection === 'boards');
  const showMobileBottomNav =
    shellLayout.navPlacement === 'bottom' && (!isMobileReader || isReaderPeeking);

  // If the user unfolds a foldable into 2-pane mode while reading a tracked article inside 信箱,
  // hand the open article off to the 2-pane board+reader workspace so it stays visible.
  useEffect(() => {
    if (isDesktopViewport && activeSection === 'mail' && mobileView === 'reader' && selectedArticle) {
      handleSelectBookmark(selectedArticle.board, selectedArticle.id);
    }
  }, [isDesktopViewport, activeSection, mobileView, selectedArticle, handleSelectBookmark]);
  const prevNavRef = useRef<{
    isDesktopViewport: boolean;
    activeSection: typeof activeSection;
    boardDrillOpen: boolean;
    mobileView: typeof mobileView;
    isMasterPaneCollapsed: boolean;
    boardSwipePhase: SwipeBackPhase;
    readerSwipePhase: SwipeBackPhase;
  } | null>(null);

  useLayoutEffect(() => {
    const prev = prevNavRef.current;
    prevNavRef.current = {
      isDesktopViewport,
      activeSection,
      boardDrillOpen,
      mobileView,
      isMasterPaneCollapsed,
      boardSwipePhase,
      readerSwipePhase,
    };
    if (!prev) return;

    const swipeActive = boardSwipePhase !== 'idle' || readerSwipePhase !== 'idle';
    if (isDesktopViewport || swipeActive) {
      clearNavTransition();
      if (swipeActive) {
        clearCssAnimation(mailContainerRef.current, 'minptt-page-pop-reveal');
        clearCssAnimation(boardsContainerRef.current, 'minptt-page-pop-reveal');
        clearCssAnimation(articleListPaneRef.current, 'minptt-page-pop-reveal');
        clearCssAnimation(mailContainerRef.current, 'minptt-section-in');
        clearCssAnimation(boardsContainerRef.current, 'minptt-section-in');
        clearCssAnimation(articleListPaneRef.current, 'minptt-section-in');
      }
    }

    if (
      prev.isDesktopViewport &&
      isDesktopViewport &&
      prev.isMasterPaneCollapsed &&
      !isMasterPaneCollapsed &&
      prev.activeSection === activeSection
    ) {
      replayCssAnimation(
        showBoardsPane ? boardsContainerRef.current : articleListPaneRef.current,
        'minptt-sidebar-in',
      );
    }

    const wasBrowsing = prev.activeSection === 'hot' || prev.activeSection === 'boards';
    const isNowBrowsing = activeSection === 'hot' || activeSection === 'boards';
    const wasReaderSection = wasBrowsing || prev.activeSection === 'mail';
    const isNowReaderSection = isNowBrowsing || activeSection === 'mail';

    if (prev.activeSection !== activeSection) {
      clearNavTransition();
      if (isNowBrowsing && !swipeActive && (isDesktopViewport || mobileView === 'list')) {
        replayCssAnimation(
          showBoardsPane ? boardsContainerRef.current : articleListPaneRef.current,
          'minptt-section-in',
        );
      } else if (activeSection === 'mail' && !swipeActive && showMailPane) {
        replayCssAnimation(mailContainerRef.current, 'minptt-section-in');
      }
      return;
    }

    if (
      !isDesktopViewport &&
      !prev.isDesktopViewport &&
      wasReaderSection &&
      isNowReaderSection &&
      !swipeActive
    ) {
      if (prev.mobileView === 'list' && mobileView === 'reader') {
        if (!prefersReducedMotion()) {
          startNavTransition('reader-push', 230);
        }
        return;
      }
      if (prev.mobileView === 'reader' && mobileView === 'list') {
        clearNavTransition();
        if (prev.readerSwipePhase === 'idle') {
          replayCssAnimation(
            activeSection === 'mail'
              ? mailContainerRef.current
              : activeSection === 'boards' && !boardDrillOpen
                ? boardsContainerRef.current
                : articleListPaneRef.current,
            'minptt-page-pop-reveal',
          );
        }
        return;
      }
      if (
        activeSection === 'boards' &&
        prev.mobileView === 'list' &&
        mobileView === 'list' &&
        prev.boardDrillOpen !== boardDrillOpen
      ) {
        if (boardDrillOpen) {
          if (!prefersReducedMotion()) {
            startNavTransition('board-push', 230);
          }
        } else if (prev.boardSwipePhase === 'idle') {
          if (!prefersReducedMotion()) {
            startNavTransition('board-pop', 200);
          }
        } else {
          clearNavTransition();
        }
      }
    }
  }, [
    isDesktopViewport,
    activeSection,
    boardDrillOpen,
    mobileView,
    isMasterPaneCollapsed,
    boardSwipePhase,
    readerSwipePhase,
    showBoardsPane,
    showMailPane,
    clearNavTransition,
    startNavTransition,
  ]);
  const isSelectedArticleLoaded = Boolean(
    selectedArticle &&
      articleDetail &&
      articleDetail.board.toLowerCase() === selectedArticle.board.toLowerCase() &&
      articleDetail.id === selectedArticle.id,
  );

  // True PTT `bbs.js` real-time long-polling loop when Live mode is active:
  // holds `/v1/longpoll` open (with If-Modified-Since + If-None-Match) so new pushes
  // stream in within ~300-600ms without re-downloading full article HTML.
  useEffect(() => {
    if (
      !liveModeActive ||
      !selectedArticle ||
      !isSelectedArticleLoaded ||
      !showArticleReader ||
      isDemoMode()
    ) {
      return;
    }

    // Cancel any in-flight initial-open background delta poll before starting Live stream
    articleBgPollAbortRef.current?.abort();
    articleBgPollAbortRef.current = null;

    const targetBoard = selectedArticle.board;
    const targetId = selectedArticle.id;
    let cancelled = false;
    let loopGen = 0;
    let activeCtrl: AbortController | null = null;
    let waitTimer: ReturnType<typeof setTimeout> | null = null;
    let waitResolve: (() => void) | null = null;

    const clearWait = () => {
      if (waitTimer !== null) {
        clearTimeout(waitTimer);
        waitTimer = null;
      }
      if (waitResolve !== null) {
        const resolve = waitResolve;
        waitResolve = null;
        resolve();
      }
    };

    const sleep = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        clearWait();
        waitResolve = resolve;
        waitTimer = setTimeout(() => {
          waitTimer = null;
          waitResolve = null;
          resolve();
        }, ms);
      });

    const stopLoop = () => {
      cancelled = true;
      loopGen++;
      clearWait();
      activeCtrl?.abort();
      activeCtrl = null;
    };

    const runLoop = async (myGen: number) => {
      let consecutiveErrors = 0;
      let consecutiveTimeouts = 0;
      let consecutiveIdles = 0;

      const isStale = () =>
        cancelled ||
        myGen !== loopGen ||
        (typeof document !== 'undefined' && document.hidden);

      while (!isStale()) {
        const ctrl = new AbortController();
        activeCtrl = ctrl;
        try {
          const curDetail = articleDetailRef.current;
          const sincePushCount =
            curDetail &&
            curDetail.board.toLowerCase() === targetBoard.toLowerCase() &&
            curDetail.id === targetId
              ? stripOptimisticTailPushes(curDetail).pushes.length
              : undefined;
          const res = await pollArticlePushesOnce?.({
            board: targetBoard,
            articleId: targetId,
            over18: settings.over18Confirmed,
            longPoll: true,
            timeoutMs: 22_000,
            sincePushCount,
            signal: ctrl.signal,
          });
          if (isStale() || ctrl.signal.aborted) return;

          if (res?.status === 'updated') {
            consecutiveErrors = 0;
            consecutiveTimeouts = 0;
            consecutiveIdles = 0;
            const { needsRefetch } = applyPolledPushDelta(targetBoard, targetId, res);
            if (needsRefetch) {
              await loadArticle(targetBoard, targetId, {
                refresh: true,
                silent: true,
                fromRefetch: true,
                signal: ctrl.signal,
              });
              if (isStale() || ctrl.signal.aborted) return;
            }
            await sleep(1_000);
          } else if (res?.status === 'refetch') {
            consecutiveErrors = 0;
            consecutiveTimeouts = 0;
            consecutiveIdles = 0;
            await loadArticle(targetBoard, targetId, {
              refresh: true,
              silent: true,
              allowShrink: true,
              fromRefetch: true,
              signal: ctrl.signal,
            });
            if (isStale() || ctrl.signal.aborted) return;
            await sleep(1_000);
          } else if (res?.status === 'timeout') {
            consecutiveErrors = 0;
            consecutiveIdles = 0;
            consecutiveTimeouts++;
            if (consecutiveTimeouts >= 2) {
              consecutiveTimeouts = 0;
              await loadArticle(targetBoard, targetId, {
                refresh: true,
                silent: true,
                signal: ctrl.signal,
              });
              if (isStale() || ctrl.signal.aborted) return;
            }
            await sleep(300);
          } else if (res?.status === 'error') {
            consecutiveErrors++;
            const backoffMs = Math.min(15_000, 2_500 * 2 ** Math.min(consecutiveErrors - 1, 3));
            await sleep(backoffMs);
          } else {
            // 'idle': e.g. 400 cursor reset or missing polling meta
            consecutiveIdles++;
            if (consecutiveIdles >= 3) {
              consecutiveIdles = 0;
              await loadArticle(targetBoard, targetId, {
                refresh: true,
                silent: true,
                signal: ctrl.signal,
              });
              if (isStale() || ctrl.signal.aborted) return;
              await sleep(10_000);
            } else {
              await sleep(1_200);
            }
          }
        } catch (err) {
          if (isStale() || ctrl.signal.aborted || isAbortError(err)) return;
          consecutiveErrors++;
          const backoffMs = Math.min(15_000, 2_500 * 2 ** Math.min(consecutiveErrors - 1, 3));
          await sleep(backoffMs);
        } finally {
          if (activeCtrl === ctrl) {
            activeCtrl = null;
          }
        }
      }
    };

    let running = false;
    const startIfVisible = () => {
      if (cancelled || running) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      running = true;
      const myGen = ++loopGen;
      void runLoop(myGen).finally(() => {
        running = false;
        if (!cancelled && (typeof document === 'undefined' || !document.hidden)) {
          startIfVisible();
        }
      });
    };

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        loopGen++;
        clearWait();
        activeCtrl?.abort();
        activeCtrl = null;
      } else {
        startIfVisible();
      }
    };

    startIfVisible();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      stopLoop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [
    liveModeActive,
    selectedArticle,
    isSelectedArticleLoaded,
    showArticleReader,
    settings.over18Confirmed,
    applyPolledPushDelta,
    loadArticle,
  ]);

  // Reset pending double-back exit confirmation whenever the user navigates or changes view state.
  useEffect(() => {
    clearExitBackArm();
  }, [
    activeSection,
    selectedBoard,
    boardDrillOpen,
    boardTab,
    hotMode,
    mobileView,
    activeQuery,
    masterPaneCollapsed,
    loginOpen,
    composerTarget,
    clearExitBackArm,
  ]);

  // Android hardware / gesture back button handling in Capacitor native shell.
  // Registered ONCE on mount via a ref so rapid back presses never hit an
  // unregister/re-register gap; at the root screen requires a second back press
  // within EXIT_BACK_CONFIRM_WINDOW_MS before calling CapApp.exitApp().
  const backHandlerRef = useRef<() => void>(() => {});
  backHandlerRef.current = () => {
    if (dispatchBackButton()) {
      clearExitBackArm();
      return;
    }

    const handleRootBackExit = () => {
      const now = Date.now();
      const last = lastExitBackAtRef.current;
      if (last !== null && now - last >= 0 && now - last < EXIT_BACK_CONFIRM_WINDOW_MS) {
        lastExitBackAtRef.current = null;
        setGlobalToast((cur) => (cur?.text === EXIT_BACK_PROMPT_MESSAGE ? null : cur));
        void CapApp.exitApp().catch(() => {});
        return;
      }
      lastExitBackAtRef.current = now;
      showGlobalToast(EXIT_BACK_PROMPT_MESSAGE, 'info', EXIT_BACK_CONFIRM_WINDOW_MS);
    };

    const isBoardsRoot = settings.startupPage !== 'hot';
    if (activeSection === 'mail' && !isDesktopViewportRef.current && mobileView === 'reader') {
      clearExitBackArm();
      handleReaderBack();
      return;
    }
    if (activeSection === 'mail' || activeSection === 'settings') {
      clearExitBackArm();
      if (selectedBoard === HOT_ARTICLES_BOARD) {
        if (isBoardsRoot && deferInitialHotFetchRef.current) {
          setActiveSection('boards');
          setBoardDrillOpen(false);
        } else {
          setActiveSection('hot');
          setBoardDrillOpen(false);
        }
      } else {
        setActiveSection('boards');
      }
      return;
    }
    if (isDesktopViewportRef.current) {
      if (isMasterPaneCollapsedRef.current) {
        clearExitBackArm();
        setMasterPaneCollapsed(false);
        return;
      }
      if (activeSection === 'boards') {
        if (boardDrillOpen) {
          clearExitBackArm();
          if (activeQuery) {
            setActiveQuery('');
          } else {
            setBoardDrillOpen(false);
          }
          return;
        }
        if (!isBoardsRoot) {
          clearExitBackArm();
          if (selectedBoard !== HOT_ARTICLES_BOARD || deferInitialHotFetchRef.current) {
            handleSelectBoard(HOT_ARTICLES_BOARD);
          } else {
            setActiveQuery('');
            setActiveSection('hot');
          }
          return;
        }
      } else if (activeQuery) {
        clearExitBackArm();
        setActiveQuery('');
        return;
      }
      handleRootBackExit();
      return;
    }
    if (mobileView === 'reader') {
      clearExitBackArm();
      handleReaderBack();
    } else if (activeSection === 'boards') {
      if (boardDrillOpen) {
        clearExitBackArm();
        if (activeQuery) {
          setActiveQuery('');
        } else {
          setBoardDrillOpen(false);
        }
      } else if (isBoardsRoot) {
        handleRootBackExit();
      } else if (selectedBoard !== HOT_ARTICLES_BOARD || deferInitialHotFetchRef.current) {
        clearExitBackArm();
        handleSelectBoard(HOT_ARTICLES_BOARD);
      } else {
        clearExitBackArm();
        setActiveQuery('');
        setActiveSection('hot');
      }
    } else if (activeQuery) {
      clearExitBackArm();
      setActiveQuery('');
    } else {
      handleRootBackExit();
    }
  };

  useEffect(() => {
    if (!isNativeApp()) return;
    let active = true;
    let handle: { remove: () => Promise<void> } | null = null;
    CapApp.addListener('backButton', () => {
      backHandlerRef.current();
    })
      .then((h) => {
        if (!active) {
          void h.remove().catch(() => {});
        } else {
          handle = h;
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      handle?.remove().catch(() => {});
    };
  }, []);

  // Global desktop keyboard shortcuts (strictly guarded to browsing sections)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        loginOpen ||
        composerTarget ||
        (activeSection !== 'hot' && activeSection !== 'boards')
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const targetEl = e.target instanceof Element ? e.target : null;
      if (
        targetEl &&
        (targetEl.tagName === 'INPUT' ||
          targetEl.tagName === 'TEXTAREA' ||
          targetEl.tagName === 'SELECT' ||
          (targetEl as HTMLElement).isContentEditable ||
          targetEl.closest('[contenteditable="true"], [contenteditable=""]'))
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"]')) return;

      if (e.key === 'j' || e.key === 'k') {
        const canCycleArticles =
          showArticleList ||
          (isMasterPaneCollapsed && (activeSection === 'hot' || boardDrillOpen));
        if (!canCycleArticles) return;
        const readableRaw = articles.filter((a) => !a.isDeleted);
        if (readableRaw.length === 0) return;
        const byLowerKey = new Map<string, ArticleSummary>();
        for (const a of readableRaw) {
          byLowerKey.set(`${a.board.toLowerCase()}:${a.id}`, a);
        }
        const domNodes = articleListPaneRef.current?.querySelectorAll<HTMLElement>(
          '[data-article-key]:not(:disabled)',
        );
        const readable =
          domNodes && domNodes.length > 0
            ? Array.from(domNodes)
                .map((el) => {
                  const rawKey = el.getAttribute('data-article-key') ?? '';
                  const sep = rawKey.indexOf(':');
                  const norm =
                    sep > 0 ? `${rawKey.slice(0, sep).toLowerCase()}:${rawKey.slice(sep + 1)}` : rawKey;
                  return byLowerKey.get(norm);
                })
                .filter((a): a is ArticleSummary => Boolean(a))
            : articleListPaneRef.current
              ? []
              : readableRaw;
        if (readable.length === 0) return;
        const selectedLower = selectedArticleKey
          ? (() => {
              const sep = selectedArticleKey.indexOf(':');
              return sep > 0
                ? `${selectedArticleKey.slice(0, sep).toLowerCase()}:${selectedArticleKey.slice(sep + 1)}`
                : selectedArticleKey;
            })()
          : '';
        const curIdx = readable.findIndex(
          (a) => `${a.board.toLowerCase()}:${a.id}` === selectedLower,
        );
        const nextIdx =
          e.key === 'j'
            ? curIdx < 0
              ? 0
              : Math.min(readable.length - 1, curIdx + 1)
            : curIdx <= 0
              ? 0
              : curIdx - 1;
        const next = readable[nextIdx];
        if (next) {
          handleSelectArticle(next);
        }
      } else if (e.key === 'r') {
        if (selectedArticle && showArticleReader) {
          void loadArticle(selectedArticle.board, selectedArticle.id, { refresh: true });
        } else if (showArticleList) {
          void loadBoard(selectedBoard, { query: activeQuery, refresh: true });
        }
      } else if (e.key === 'g') {
        if (showArticleReader) {
          document.getElementById('minptt-pushes')?.scrollIntoView({ behavior: 'smooth' });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    articles,
    selectedArticle,
    selectedArticleKey,
    selectedBoard,
    activeQuery,
    activeSection,
    boardDrillOpen,
    isMasterPaneCollapsed,
    showArticleList,
    showArticleReader,
    loginOpen,
    composerTarget,
    handleSelectArticle,
    loadArticle,
    loadBoard,
  ]);

  const activeBoardInfo = useMemo(
    () => hotBoards.find((b) => b.name.toLowerCase() === selectedBoard.toLowerCase()),
    [hotBoards, selectedBoard],
  );

  const handleRefreshHotBoards = useCallback(() => loadHot(true), [loadHot]);
  const handleRefreshFavoritesForPanel = useCallback(
    async (opts?: { force?: boolean }) => {
      await refreshFavorites({ ...opts, userInitiated: true });
    },
    [refreshFavorites],
  );

  const boardsScrollTopByTabRef = useRef<Partial<Record<BoardTab, number>>>({});

  const boardsPanelProps = useMemo(
    () => ({
      hotBoards,
      loadingHot,
      hotError,
      syncingFavorites,
      selectedBoard,
      activeTab: boardTab,
      onTabChange: setBoardTab,
      scrollTopByTabRef: boardsScrollTopByTabRef,
      onSelectBoard: handleSelectBoard,
      onSelectBookmark: handleSelectBookmark,
      onRefreshHot: handleRefreshHotBoards,
      onRefreshFavorites: handleRefreshFavoritesForPanel,
    }),
    [
      hotBoards,
      loadingHot,
      hotError,
      syncingFavorites,
      selectedBoard,
      boardTab,
      handleSelectBoard,
      handleSelectBookmark,
      handleRefreshHotBoards,
      handleRefreshFavoritesForPanel,
    ],
  );

  const handleSelectHotNav = useCallback(() => {
    const wasCollapsed = isMasterPaneCollapsedRef.current;
    setMasterPaneCollapsed(false);
    const needsDeferredLoad =
      selectedBoard === HOT_ARTICLES_BOARD && deferInitialHotFetchRef.current;
    if (needsDeferredLoad) {
      deferInitialHotFetchRef.current = false;
      resetBoardFeedState(HOT_ARTICLES_BOARD);
      void loadBoard(HOT_ARTICLES_BOARD, { query: activeQueryRef.current, refresh: false });
    }
    if (activeSection === 'hot' && selectedBoard === HOT_ARTICLES_BOARD) {
      if (!isDesktopViewportRef.current && mobileViewRef.current === 'reader') {
        setMobileView('list');
      } else if (!needsDeferredLoad && !wasCollapsed) {
        setListScrollTopTick((n) => n + 1);
      }
    } else if (selectedBoard !== HOT_ARTICLES_BOARD) {
      handleSelectBoard(HOT_ARTICLES_BOARD);
    } else {
      setActiveSection('hot');
      setBoardDrillOpen(false);
      setMobileView('list');
    }
  }, [activeSection, selectedBoard, handleSelectBoard, resetBoardFeedState, loadBoard]);

  const handleBrandClick = useCallback(() => {
    setMasterPaneCollapsed(false);
    if (selectedBoard === HOT_ARTICLES_BOARD && deferInitialHotFetchRef.current) {
      deferInitialHotFetchRef.current = false;
      resetBoardFeedState(HOT_ARTICLES_BOARD);
      void loadBoard(HOT_ARTICLES_BOARD, { query: activeQueryRef.current, refresh: false });
    }
    if (selectedBoard !== HOT_ARTICLES_BOARD) {
      handleSelectBoard(HOT_ARTICLES_BOARD);
    } else {
      setActiveSection('hot');
      setBoardDrillOpen(false);
      setMobileView('list');
      setListScrollTopTick((n) => n + 1);
    }
  }, [selectedBoard, handleSelectBoard, resetBoardFeedState, loadBoard]);

  const hasSettingsUpdateBadge =
    !demoMode && appUpdate.enabled && Boolean(appUpdate.hasUpdate ?? appUpdate.update);

  // ONE shared 4-tab navigation model driving Mobile Bottom Nav & Tablet/Desktop Left Rail
  const navItems = useMemo(
    () => [
      {
        id: 'hot' as const,
        label: '熱門',
        icon: Flame,
        active: activeSection === 'hot',
        dotClassName: undefined as string | undefined,
        dotLabel: undefined as string | undefined,
        onClick: handleSelectHotNav,
      },
      {
        id: 'boards' as const,
        label: '看板',
        icon: Compass,
        active: activeSection === 'boards',
        dotClassName: undefined as string | undefined,
        dotLabel: undefined as string | undefined,
        onClick: () => {
          const wasCollapsed = isMasterPaneCollapsedRef.current;
          setMasterPaneCollapsed(false);
          if (activeSection === 'boards' && !boardDrillOpen) {
            if (!isDesktopViewportRef.current && mobileViewRef.current === 'reader') {
              setMobileView('list');
            } else if (!wasCollapsed) {
              boardsScrollTopByTabRef.current[boardTab] = 0;
              boardsContainerRef.current
                ?.querySelector('.overflow-y-auto')
                ?.scrollTo({ top: 0, behavior: 'smooth' });
            }
          } else if (activeSection === 'boards' && wasCollapsed) {
            // Un-collapse back to the active drilled board instead of throwing away board context
          } else {
            setActiveSection('boards');
            setBoardDrillOpen(false);
            setMobileView('list');
          }
        },
      },
      {
        id: 'mail' as const,
        label: '信箱',
        icon: Mail,
        active: activeSection === 'mail',
        dotClassName: (() => {
          const trackedBadge =
            settings.notifyTrackedUpdates && !demoMode ? trackedSnap.badge : null;
          const hasTracked = Boolean(trackedBadge && trackedBadge.unreadThreadCount > 0);
          if (unreadMailCount > 0 || (hasTracked && trackedBadge?.hasReplyToMe)) {
            return 'bg-rose-400';
          }
          if (hasTracked) return 'bg-[var(--accent-strong)]';
          return undefined;
        })(),
        dotLabel: (() => {
          const hasTracked = Boolean(
            settings.notifyTrackedUpdates &&
              !demoMode &&
              trackedSnap.badge.unreadThreadCount > 0,
          );
          if (unreadMailCount > 0 && hasTracked) return '有未讀站內信與追蹤新推文';
          if (unreadMailCount > 0) return '有未讀站內信';
          if (hasTracked) return '追蹤的文章有新推文';
          return undefined;
        })(),
        onClick: () => {
          setMasterPaneCollapsed(false);
          if (!isDesktopViewportRef.current && mobileViewRef.current === 'reader') {
            setMobileView('list');
            clearArticleSelection();
          } else {
            setMobileView('list');
          }
          if (activeSection !== 'mail') {
            const hasTrackedUnread = Boolean(
              settings.notifyTrackedUpdates &&
                !demoMode &&
                trackedSnap.badge.unreadThreadCount > 0,
            );
            const nextTab: MailSubTab =
              unreadMailCount > 0 ? 'inbox' : hasTrackedUnread ? 'tracked' : lastMailTabRef.current;
            setMailInitialTab(nextTab);
            lastMailTabRef.current = nextTab;
          }
          setActiveSection('mail');
        },
      },
      {
        id: 'settings' as const,
        label: '設定',
        icon: Settings,
        active: activeSection === 'settings',
        dotClassName: hasSettingsUpdateBadge
          ? 'bg-[var(--accent-strong)] ring-2 ring-[var(--bg-surface)]'
          : undefined,
        dotLabel: hasSettingsUpdateBadge ? '有新版本可更新' : undefined,
        onClick: () => {
          if (
            !isDesktopViewportRef.current &&
            activeSection === 'mail' &&
            mobileViewRef.current === 'reader'
          ) {
            setMobileView('list');
            clearArticleSelection();
          }
          setMasterPaneCollapsed(false);
          setActiveSection('settings');
        },
      },
    ],
    [
      activeSection,
      boardDrillOpen,
      boardTab,
      unreadMailCount,
      settings.notifyTrackedUpdates,
      trackedSnap.badge,
      hasSettingsUpdateBadge,
      handleSelectHotNav,
      clearArticleSelection,
    ],
  );

  const accountStatusLabel = demoMode
    ? '試用版 · 下載 App'
    : bbs.accountState === 'connected'
      ? `${bbs.effectiveUsername || 'PTT 帳號'}（已連線）`
      : bbs.accountState === 'reconnecting'
        ? 'PTT 自動重連中…'
        : bbs.accountState === 'offline_ready'
          ? `${bbs.effectiveUsername || 'PTT'} · 待機`
          : '登入 PTT 帳號';

  const isTrailingRail = shellLayout.navPlacement === 'trailing';
  const isLeftRail = shellLayout.navPlacement === 'left';
  const isNativeVerticalBar =
    iosLayoutTraits.verticalBarEdge === 'trailing' ||
    iosLayoutTraits.verticalBarEdge === 'leading';
  const masterPaneWidthClass = shellLayout.isCompactTwoPane
    ? COMPACT_TWO_PANE_MASTER_WIDTH_CLASS
    : DESKTOP_MASTER_PANE_WIDTH_CLASS;
  const sideRailBaseWidthRem = shellLayout.isSlimSideRail ? '3.5rem' : '4.5rem';
  const sideRailStyle: React.CSSProperties | undefined = isNativeVerticalBar
    ? undefined
    : {
        width: isTrailingRail
          ? `calc(${sideRailBaseWidthRem} + env(safe-area-inset-right, 0px))`
          : `calc(${sideRailBaseWidthRem} + env(safe-area-inset-left, 0px))`,
      };
  const useCompactRailChrome = shellLayout.isSlimSideRail && !isNativeVerticalBar;
  const sideRailNode = shellLayout.hasSideRail ? (
    <nav
      aria-label="主導覽列"
      data-testid="desktop-nav-rail"
      data-nav-edge={shellLayout.navPlacement}
      data-native-vertical-bar={isNativeVerticalBar ? 'true' : undefined}
      style={sideRailStyle}
      className={`${isNativeVerticalBar ? '' : 'pt-safe '}pb-safe flex ${
        shellLayout.isSlimSideRail ? 'w-[3.5rem]' : 'w-[4.5rem]'
      } shrink-0 flex-col bg-[var(--bg-surface)] ${
        isTrailingRail
          ? `${isNativeVerticalBar ? '' : 'pr-safe '}border-l border-[var(--border-subtle)]`
          : `${isNativeVerticalBar ? '' : 'pl-safe '}border-r border-[var(--border-subtle)]`
      }`}
    >
      <div
        className={`no-scrollbar flex min-h-0 w-full flex-1 flex-col items-center justify-between overflow-y-auto ${
          isNativeVerticalBar ? 'pt-1 pb-2' : useCompactRailChrome ? 'py-2.5' : 'py-3'
        }`}
      >
        <div
          className={`flex w-full flex-col items-center ${
            isNativeVerticalBar
              ? 'gap-1.5 px-2'
              : useCompactRailChrome
                ? 'gap-1 px-1'
                : 'gap-1.5 px-1.5'
          }`}
        >
          <button
            type="button"
            onClick={handleBrandClick}
            title="MinPtt · 熱門文章"
            aria-label="MinPtt 首頁（熱門文章）"
            className={`flex items-center justify-center rounded-xl transition active:scale-95 hover:bg-[var(--bg-hover)] ${
              isNativeVerticalBar
                ? 'mb-1 h-9 w-9'
                : useCompactRailChrome
                  ? 'mb-1 h-9 w-9'
                  : 'mb-2 h-10 w-10'
            }`}
          >
            <img
              src={`${import.meta.env.BASE_URL}favicon.svg`}
              alt="MinPtt"
              className={
                useCompactRailChrome
                  ? 'h-6 w-6 rounded-lg shadow-xs'
                  : 'h-7 w-7 rounded-lg shadow-xs'
              }
            />
          </button>

          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={item.active ? 'page' : undefined}
              aria-label={item.dotLabel ? `${item.label}（${item.dotLabel}）` : undefined}
              onClick={item.onClick}
              title={item.dotLabel ? `${item.label}（${item.dotLabel}）` : item.label}
              className={`relative flex w-full flex-col items-center justify-center gap-1 rounded-xl font-medium transition active:scale-95 ${
                useCompactRailChrome ? 'py-1.5 text-[0.625rem]' : 'py-2 text-[0.6875rem]'
              } ${
                item.active
                  ? 'bg-[var(--accent-soft)] font-semibold text-[var(--accent-strong)]'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <div className="relative flex items-center justify-center">
                <item.icon className="h-5 w-5" />
                {item.dotClassName && (
                  <span
                    data-testid={`${item.id}-nav-dot`}
                    aria-hidden="true"
                    className={`absolute -right-1 -top-0.5 h-2 w-2 rounded-full ${item.dotClassName}`}
                  />
                )}
              </div>
              <span className="max-w-full truncate leading-none">{item.label}</span>
            </button>
          ))}
        </div>

        <div
          className={`flex w-full flex-col items-center ${
            isNativeVerticalBar ? 'px-2' : useCompactRailChrome ? 'px-1' : 'px-1.5'
          }`}
        >
          <button
            type="button"
            onClick={() => openLoginModal('default')}
            data-testid="nav-rail-account-btn"
            title={accountStatusLabel}
            aria-label={accountStatusLabel}
            className={`relative flex w-full flex-col items-center justify-center gap-1 rounded-xl text-[0.625rem] font-medium text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${
              useCompactRailChrome ? 'py-1.5' : 'py-2'
            }`}
          >
            <div
              className={`relative flex items-center justify-center rounded-xl bg-[var(--bg-elevated)] ring-1 ring-[var(--border-subtle)] ${
                useCompactRailChrome ? 'h-8 w-8' : 'h-9 w-9'
              }`}
            >
              {!demoMode && bbs.accountState === 'reconnecting' ? (
                <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-strong)]" />
              ) : (
                <User
                  className={`h-4 w-4 ${
                    !demoMode && bbs.accountState === 'connected'
                      ? 'text-emerald-400'
                      : !demoMode && bbs.accountState === 'offline_ready'
                        ? 'text-amber-400'
                        : 'text-[var(--text-muted)]'
                  }`}
                />
              )}
              {!demoMode && bbs.accountState === 'connected' && (
                <span
                  aria-hidden="true"
                  className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-emerald-400 ring-2 ring-[var(--bg-surface)]"
                />
              )}
              {!demoMode && bbs.accountState === 'offline_ready' && (
                <span
                  aria-hidden="true"
                  className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-amber-400 ring-2 ring-[var(--bg-surface)]"
                />
              )}
            </div>
            <span className="max-w-full truncate px-0.5 leading-none text-[var(--text-muted)]">
              {demoMode
                ? '試用'
                : bbs.accountState === 'connected'
                  ? bbs.effectiveUsername || '已登入'
                  : bbs.accountState === 'reconnecting'
                    ? '重連中'
                    : bbs.accountState === 'offline_ready'
                      ? bbs.effectiveUsername || '待機'
                      : '登入'}
            </span>
          </button>
        </div>
      </div>
    </nav>
  ) : null;

  return (
    <div
      data-app-shell="true"
      className="flex h-full w-full flex-col overflow-hidden bg-[var(--bg-app)]"
    >
      <DemoBanner />
      <PwaInstallPrompt />

      {/* Unified Shell (workspace + mobile bottom nav) so interactive reader swipe-back spans both */}
      <div
        data-app-workspace="true"
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
      >
      {/* Main Unified Responsive Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Navigation Rail (Tablet / Desktop / Leading Split View) */}
        {isLeftRail && sideRailNode}

        {/* Panes Stage (isolated relative stacking context so swipe-back never overlaps side rails) */}
        <div
          className={`${
            isReaderPeeking && !shellLayout.hasSideRail
              ? 'overflow-visible'
              : 'relative overflow-hidden'
          } flex min-h-0 min-w-0 flex-1`}
        >

        {/* Single Inline Mail Workspace (shared across Phone, Foldable, Tablet & Desktop) */}
        {activeSection === 'mail' && (
          <div
            ref={mailContainerRef}
            data-testid="mail-pane"
            aria-hidden={!showMailPane ? true : undefined}
            className={
              showMailPane
                ? `${isTrailingRail ? 'pl-safe' : isLeftRail ? 'pr-safe' : 'pl-safe pr-safe'} flex min-h-0 flex-1 flex-col overflow-hidden`
                : isPeekingMailFromReader
                  ? `${isTrailingRail ? 'pl-safe' : isLeftRail ? 'pr-safe' : 'pl-safe pr-safe'} pointer-events-none relative z-0 flex min-h-0 w-full flex-1 flex-col overflow-hidden bg-[var(--bg-app)]${isReaderPushing ? ' minptt-underlay-push' : ''}`
                  : 'hidden'
            }
          >
            <ErrorBoundary
              variant="panel"
              title="站內信箱載入失敗"
              resetKey={`mail-panel-${activeAccountKey}`}
            >
              <Suspense fallback={<LazyPanelFallback />}>
                <MailPanel
                  key={activeAccountKey}
                  onOpenLogin={() => openLoginModal('default')}
                  onUnreadCountChange={setUnreadMailCount}
                  composePrefill={mailPrefill}
                  onConsumePrefill={handleConsumeMailPrefill}
                  initialTab={mailInitialTab}
                  onTabChange={handleMailTabChange}
                  over18Confirmed={settings.over18Confirmed}
                  activeArticleKey={showArticleReader ? selectedArticleKey : null}
                  isVisible={showMailPane}
                  isPeeking={isPeekingMailFromReader}
                  onOpenTrackedArticle={handleOpenTrackedArticle}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        )}

        {/* Single Inline Settings Workspace (shared across Phone, Foldable, Tablet & Desktop) */}
        {activeSection === 'settings' && (
          <div
            className={`${isTrailingRail ? 'pl-safe' : isLeftRail ? 'pr-safe' : 'pl-safe pr-safe'} minptt-section-in flex min-h-0 flex-1 flex-col overflow-hidden`}
          >
            <ErrorBoundary variant="panel" title="設定畫面載入失敗" resetKey="settings-panel">
              <Suspense fallback={<LazyPanelFallback />}>
                <SettingsPanel
                  open={true}
                  onOpenLogin={() => openLoginModal('default')}
                  onAddAccount={() => openLoginModal('add_account')}
                  appUpdate={settingsAppUpdate}
                  canUseTwoPane={canUseTwoPane}
                  isTwoPane={isDesktopViewport}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        )}

        {/* Single Boards Panel (2-Pane: shared fluid master pane when browsing boards; Mobile: fullscreen) */}
        {mountBoardsPane && (
          <aside
            ref={boardsContainerRef}
            data-testid="boards-pane"
            aria-hidden={!showBoardsPane ? true : undefined}
            className={
              showBoardsPane
                ? `${
                    isDesktopViewport
                      ? isLeftRail
                        ? ''
                        : 'pl-safe '
                      : isTrailingRail
                        ? 'pl-safe '
                        : isLeftRail
                          ? 'pr-safe '
                          : 'pl-safe pr-safe '
                  }flex min-h-0 flex-col overflow-hidden border-[var(--border-subtle)] ${
                    isDesktopViewport
                      ? `${masterPaneWidthClass} shrink-0 border-r`
                      : `w-full flex-1${isBoardPopping ? ' minptt-underlay-pop' : ''}`
                  }`
                : isPeekingBoards
                  ? `${isTrailingRail ? 'pl-safe ' : isLeftRail ? 'pr-safe ' : 'pl-safe pr-safe '}pointer-events-none ${isPeekingBoardsFromReader ? 'relative z-0 flex-1' : 'absolute inset-0 z-0'} flex min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-app)]${isBoardPushing || (isReaderPushing && isPeekingBoardsFromReader) ? ' minptt-underlay-push' : ''}`
                  : 'hidden'
            }
          >
            <ErrorBoundary
              variant="panel"
              title="看板列表載入失敗"
              resetKey={`boards-panel-${selectedBoard}`}
              onReset={() => void boardsPanelProps.onRefreshHot()}
            >
              <BoardsPanel
                {...boardsPanelProps}
                isVisible={showBoardsPane}
                isPeeking={isPeekingBoards}
                isTwoPane={isDesktopViewport}
              />
            </ErrorBoundary>
          </aside>
        )}
        {((isPeekingBoards && !isPeekingBoardsFromReader) || isBoardPopping) && (
          <div
            ref={boardsScrimRef}
            data-testid="boards-swipe-scrim"
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 z-10 bg-black ${
              isBoardPushing ? 'minptt-scrim-in' : isBoardPopping ? 'minptt-scrim-out' : ''
            }`}
            style={boardSwipePhase !== 'idle' ? { opacity: SWIPE_BACK_SCRIM_MAX_OPACITY } : undefined}
          />
        )}

        {/* Article List Pane (2-Pane: shared fluid master pane matching BoardsPanel; Mobile: full-width) */}
        <section
          ref={articleListPaneRef}
          data-testid="article-list-pane"
          aria-hidden={!showArticleList ? true : undefined}
          className={`${
            isDesktopViewport
              ? isLeftRail
                ? ''
                : 'pl-safe '
              : isTrailingRail
                ? 'pl-safe '
                : isLeftRail
                  ? 'pr-safe '
                  : 'pl-safe pr-safe '
          }h-full min-w-0 shrink-0 overflow-hidden border-[var(--border-subtle)] ${
            isDesktopViewport ? 'border-r' : ''
          } ${
            showArticleList
              ? isDesktopViewport
                ? `block ${masterPaneWidthClass}`
                : isPeekingBoards
                  ? `swipe-back-surface-active ${isBoardPushing ? 'minptt-page-push-in ' : ''}absolute inset-0 z-20 block w-full bg-[var(--bg-app)]`
                  : 'block w-full'
              : isPeekingArticleList
                ? `pointer-events-none relative z-0 block w-full bg-[var(--bg-app)]${isReaderPushing ? ' minptt-underlay-push' : ''}`
                : isBoardPopping
                  ? 'pointer-events-none swipe-back-surface-active minptt-page-pop-out absolute inset-0 z-20 block w-full bg-[var(--bg-app)]'
                  : 'hidden'
          }`}
        >
          <ErrorBoundary
            variant="panel"
            title="文章列表載入失敗"
            resetKey={`article-list-${selectedBoard}:${activeQuery}`}
            onReset={() => void loadBoard(selectedBoard, { query: activeQuery, refresh: true })}
          >
          <ArticleList
            board={selectedBoard}
            boardTitle={activeBoardInfo?.title}
            articles={articles}
            pinnedArticles={pinnedArticles}
            selectedArticleKey={isDesktopViewport || isPeekingArticleList ? selectedArticleKey : null}
            loading={loadingBoard}
            loadingMore={loadingMore}
            loadMoreError={loadMoreError}
            error={boardError}
            requiresOver18={requiresOver18}
            activeQuery={activeQuery}
            hasMore={!isHotFeed && Boolean(prevPage)}
            showBackButton={!isHotFeed}
            isHotFeed={isHotFeed}
            hotMode={hotMode}
            hotMeta={hotMeta}
            hotBoards={hotBoards}
            hasPendingHotUpdate={isHotFeed && pendingHotUpdate !== null}
            isVisible={showArticleList}
            isPeeking={isPeekingArticleList || isBoardPopping}
            canSwipeBackToBoards={
              !isDesktopViewport && activeSection === 'boards' && boardDrillOpen && mobileView === 'list'
            }
            swipeBackHost={boardSwipeBackHost}
            scrollToTopSignal={listScrollTopTick}
            onHotModeChange={handleHotModeChange}
            onApplyPendingHotUpdate={handleApplyPendingHotUpdate}
            onScrollTopChange={handleFeedScrollTopChange}
            onOpenBoardsDrawer={() => {
              setActiveSection('boards');
              setBoardDrillOpen(false);
              setMobileView('list');
            }}
            onOpenBoard={handleSelectBoard}
            onSelectArticle={handleSelectArticle}
            onRefresh={() => loadBoard(selectedBoard, { query: activeQuery, refresh: true })}
            onLoadMore={loadMoreArticles}
            onSearch={handleSearchInBoard}
            onConfirmOver18={handleConfirmOver18}
            onComposePost={(targetBoard) => {
              if (demoMode) {
                openLoginModal('default');
                return;
              }
              setComposerTarget({ kind: 'post', board: targetBoard });
            }}
            onEditArticle={(art) => {
              if (demoMode) {
                openLoginModal('default');
                return;
              }
              const resolvedAid = art.aid?.trim() || articleIdToAid(art.id);
              if (!resolvedAid) return;
              const recent = getFreshRecentlyEdited(art.board, art.id);
              setComposerTarget({
                kind: 'edit',
                board: art.board,
                aid: resolvedAid,
                articleId: art.id,
                originalTitle: recent?.title ?? art.title,
                ...(recent?.body !== undefined ? { originalBody: recent.body } : {}),
              });
            }}
            onJumpToArticle={handleSelectBookmark}
            onArticleDeleted={handleArticleDeleted}
            onNotify={handleNotify}
          />
          </ErrorBoundary>
        </section>

        {/* Article Reader Pane (Foldable/Tablet/Desktop: flex-1; Mobile: fullscreen when reader is active) */}
        <main
          ref={articleReaderPaneRef}
          data-testid="article-reader-pane"
          className={
            showArticleReader
              ? isReaderPeeking
                ? `${isTrailingRail ? 'pl-safe ' : isLeftRail ? 'pr-safe ' : 'pl-safe pr-safe '}swipe-back-surface-active ${isReaderPushing ? 'minptt-page-push-in ' : ''}absolute inset-0 z-30 block h-full w-full min-w-0 bg-[var(--bg-app)]`
                : `${
                    isDesktopViewport
                      ? isTrailingRail
                        ? isMasterPaneCollapsed
                          ? 'pl-safe '
                          : ''
                        : 'pr-safe '
                      : isTrailingRail
                        ? 'pl-safe '
                        : isLeftRail
                          ? 'pr-safe '
                          : 'pl-safe pr-safe '
                  }block h-full w-full min-w-0 flex-1`
              : 'hidden h-full min-w-0 flex-1'
          }
        >
          <ErrorBoundary
            variant="panel"
            title="文章內容顯示失敗"
            resetKey={selectedArticleKey ?? 'empty'}
            onBack={isMobileReader ? handleReaderBack : undefined}
            onReset={() => {
              setArticleDetail(null);
              setArticleError(null);
              if (selectedArticle) {
                void loadArticle(selectedArticle.board, selectedArticle.id, { refresh: true });
              }
            }}
          >
            {(showArticleReader || selectedArticle !== null) && (
              <Suspense fallback={<LazyPanelFallback />}>
                <ArticleReader
                  article={articleDetail}
                  preview={selectedArticlePreview}
                  loading={loadingArticle}
                  error={articleError}
                  requiresOver18={articleRequiresOver18}
                  onConfirmOver18={handleConfirmOver18}
                  showBackButton={isMobileReader}
                  preferCompactDock={!isDesktopViewport}
                  canToggleMasterPane={
                    isDesktopViewport && isBrowsing && Boolean(selectedArticle || articleDetail)
                  }
                  masterPaneCollapsed={isMasterPaneCollapsed}
                  onToggleMasterPane={() => setMasterPaneCollapsed((v) => !v)}
                  isVisible={showArticleReader}
                  swipeBackHost={readerSwipeBackHost}
                  onBack={handleReaderBack}
                  initialJump={pendingArticleJump}
                  onConsumeInitialJump={handleConsumeInitialJump}
                  onRefresh={handleRefreshSelectedArticle}
                  onBbsTailSync={handleCurrentArticleBbsTailSync}
                  onLiveModeChange={setLiveModeActive}
                  onPushCommitted={handleArticlePushCommitted}
                  rememberedMyVote={(() => {
                    if (!articleDetail) return undefined;
                    const userLower = (bbs.effectiveUsername || bbs.username || '')
                      .trim()
                      .toLowerCase();
                    if (!userLower) return undefined;
                    const entry = recentlyRatedRef.current.get(
                      `${userLower}:${articleDetail.board.toLowerCase()}:${articleDetail.id}`,
                    );
                    if (!entry) return undefined;
                    if (Date.now() - entry.updatedAt > RECENTLY_RATED_TTL_MS) {
                      return undefined;
                    }
                    return entry.myVote;
                  })()}
                  onRatingChanged={handleArticleRatingChanged}
                  onSearchInBoard={handleSearchInBoard}
                  onSelectBoard={handleSelectBoard}
                  onComposeReply={(art) => {
                    if (demoMode) {
                      openLoginModal('default');
                      return;
                    }
                    const resolvedAid = art.aid?.trim() || articleIdToAid(art.id);
                    if (!resolvedAid) return;
                    setComposerTarget({
                      kind: 'reply',
                      board: art.board,
                      aid: resolvedAid,
                      originalTitle: art.title,
                    });
                  }}
                  onEditArticle={(art) => {
                    if (demoMode) {
                      openLoginModal('default');
                      return;
                    }
                    const resolvedAid = art.aid?.trim() || articleIdToAid(art.id);
                    if (!resolvedAid) return;
                    const recent = getFreshRecentlyEdited(art.board, art.id);
                    setComposerTarget({
                      kind: 'edit',
                      board: art.board,
                      aid: resolvedAid,
                      articleId: art.id,
                      originalTitle: recent?.title ?? art.title,
                      originalBody: recent?.body ?? extractEditableBody(art.lines),
                    });
                  }}
                  onSendMailToUser={handleSendMailToUser}
                  onArticleDeleted={handleArticleDeleted}
                  onNotify={handleNotify}
                  onOpenLogin={handleOpenDefaultLogin}
                />
              </Suspense>
            )}
          </ErrorBoundary>
        </main>
        {isReaderPeeking && shellLayout.hasSideRail && (
          <div
            ref={readerScrimRef}
            data-testid="reader-swipe-scrim"
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 z-20 bg-black ${
              isReaderPushing ? 'minptt-scrim-in' : ''
            }`}
            style={readerSwipePhase !== 'idle' ? { opacity: SWIPE_BACK_SCRIM_MAX_OPACITY } : undefined}
          />
        )}
        </div>

        {/* Trailing Right Navigation Rail (iPhone Duo vertical bar on right edge) */}
        {isTrailingRail && sideRailNode}
      </div>

      {isReaderPeeking && !shellLayout.hasSideRail && (
        <div
          ref={readerScrimRef}
          data-testid="reader-swipe-scrim"
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 z-20 bg-black ${
            isReaderPushing ? 'minptt-scrim-in' : ''
          }`}
          style={readerSwipePhase !== 'idle' ? { opacity: SWIPE_BACK_SCRIM_MAX_OPACITY } : undefined}
        />
      )}

      {/* Mobile Bottom Navigation Bar (< md, exact same 4 shared navItems) */}
      {showMobileBottomNav && (
        <nav
          aria-label="主導覽列"
          data-testid="mobile-bottom-nav"
          className={`pb-safe-nav pl-safe pr-safe grid grid-cols-4 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-md ${
            isReaderPeeking ? 'pointer-events-none relative z-10' : ''
          }`}
        >
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={item.active ? 'page' : undefined}
              aria-label={item.dotLabel ? `${item.label}（${item.dotLabel}）` : undefined}
              title={item.dotLabel ? `${item.label}（${item.dotLabel}）` : undefined}
              onClick={item.onClick}
              className={`relative flex flex-col items-center justify-center gap-0.5 pt-2 pb-1 text-[0.65625rem] font-medium transition active:scale-95 ${
                item.active ? 'text-[var(--accent-strong)]' : 'text-[var(--text-muted)]'
              }`}
            >
              <div className="relative">
                <item.icon className="h-5 w-5" />
                {item.dotClassName && (
                  <span
                    data-testid={`${item.id}-nav-dot`}
                    aria-hidden="true"
                    className={`absolute -right-1 -top-0.5 h-2 w-2 rounded-full ${item.dotClassName}`}
                  />
                )}
              </div>
              <span className="max-w-full truncate px-1">{item.label}</span>
            </button>
          ))}
        </nav>
      )}
      </div>

      {/* Dismissible Self-Update Notification Banner (auto-disabled on Play Store / App Store) */}
      <ErrorBoundary fallback={null} resetKey={appUpdate.update?.latestVersion ?? 'none'}>
        <UpdateBanner
          enabled={appUpdate.enabled}
          update={appUpdate.update}
          dismissed={appUpdate.dismissed}
          yieldOnMobile={isMobileReader || activeSection === 'settings'}
          navPlacement={shellLayout.navPlacement}
          isNativeVerticalBar={isNativeVerticalBar}
          isSlimSideRail={shellLayout.isSlimSideRail}
          onDismiss={appUpdate.dismissUpdate}
          onOpenDownload={appUpdate.openDownload}
        />
      </ErrorBoundary>

      {/* Global Toast */}
      {globalToast && (
        <div
          role="status"
          aria-live="polite"
          data-testid="global-toast"
          className={`minptt-fade-in pointer-events-none fixed ${
            shellLayout.hasSideRail
              ? 'bottom-[calc(var(--safe-area-bottom,env(safe-area-inset-bottom,0px))+var(--keyboard-height,0px)+1.5rem)]'
              : 'bottom-[calc(var(--safe-area-bottom,env(safe-area-inset-bottom,0px))+var(--keyboard-height,0px)+5rem)]'
          } left-1/2 z-[60] max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-2xl border bg-[var(--bg-surface)]/95 px-4 py-2 text-center text-xs font-semibold shadow-2xl backdrop-blur-md ${
            globalToast.kind === 'err'
              ? 'border-rose-500/30 text-rose-300'
              : globalToast.kind === 'info'
                ? 'border-[var(--border-strong)] text-[var(--text-primary)]'
                : 'border-emerald-500/35 text-emerald-300'
          }`}
        >
          {globalToast.text}
        </div>
      )}

      {/* Modals (code-split via React.lazy & isolated ErrorBoundary + Suspense boundaries) */}
      {composerTarget && (
        <ErrorBoundary
          variant="modal"
          title="發文編輯器載入失敗"
          onClose={() => setComposerTarget(null)}
        >
          <Suspense fallback={<LazyModalFallback />}>
            <PostComposerModal
              target={composerTarget}
              onClose={() => setComposerTarget(null)}
              onOpenLogin={() => openLoginModal('default')}
              onPublished={handleArticlePublished}
              onEdited={handleArticleEdited}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      {loginOpen && (
        <ErrorBoundary
          variant="modal"
          title="登入視窗載入失敗"
          onClose={closeLoginModal}
        >
          <Suspense fallback={<LazyModalFallback />}>
            <LoginModal
              open={loginOpen}
              initialMode={loginModalMode}
              onClose={closeLoginModal}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
}

export default function App() {
  return (
    <AppStoreProvider>
      <MinPttAppShell />
    </AppStoreProvider>
  );
}

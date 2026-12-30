import type {
  ArticleDetail,
  ArticleLine,
  ArticleSummary,
  PushItem,
} from '../../shared/types';
import {
  aidToArticleId,
  articleIdToAid,
  extractTitleParts,
  isValidArticleId,
} from '../../shared/aid';
import {
  appendPushesToArticleDetail,
  dedupeNestPushesByFloor,
  formatUtc8ArticleDate,
  isNestCommentArticle,
} from '../../shared/polling';
import {
  copyMissingInlineReplies,
  findMatchingRealPushIndex,
  mergeBbsTailPushes,
} from '../../shared/bbsTailPushes';
import {
  extractEditableBody,
  findOriginFooterStartIndex,
  getArticleLinePlainText,
} from '../lib/articleEditUtils';
import { resolveBbsAccountState } from '../lib/bbsAccountState';
import type { OptimisticPushEntry } from '../components/Reader/ArticleReader';
import type { PublishedArticleInfo } from '../components/Composer/PostComposerModal';
import type { PollArticlePushesResult } from '../api/pttApi';

export interface SelectedArticleRef {
  board: string;
  id: string;
}

export interface ArticleMetaHint {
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

export const OPTIMISTIC_ARTICLE_TTL_MS = 120_000;
export const RECENTLY_DELETED_STORAGE_KEY = 'minptt_recently_deleted_v1';
export const RECENTLY_DELETED_MAX_ENTRIES = 50;
export const RECENTLY_DELETED_TTL_MS = 15 * 60_000;
export const RECENTLY_EDITED_TTL_MS = 900_000;
export const RECENTLY_PUSHED_TTL_MS = 15 * 60_000;
export const RECENTLY_RATED_TTL_MS = 30 * 60_000;
export const RECENTLY_RATED_MAX_ENTRIES = 200;
export const BBS_AUTO_TAIL_SYNC_COOLDOWN_MS = 10_000;
export const HOT_UPDATE_SCROLL_DEFER_THRESHOLD = 120;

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

export interface RecentlyRatedRecord {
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

export function normalizeRecentlyDeletedKey(rawKey: string): string | null {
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

export function deleteFromArticleMap<T>(map: Map<string, T>, boardLower: string, articleId: string): void {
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

export function normalizeArticleTitleForMatch(title: string): string {
  return title.replace(/\s+/g, '').trim().toLowerCase();
}

export function matchesDeletedTombstoneTitle(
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

export function buildOptimisticEditedLines(body: string, prevLines?: ArticleLine[]): ArticleLine[] {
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

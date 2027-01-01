import { extractTitleParts, parseArticleTimestamp } from '../../shared/aid';
import { LruTtlCache } from '../../shared/ttlCache';
import type { ArticleSummary, BoardPageResponse } from '../../shared/types';
import { createAbortError } from '../api/http';
import { fetchBoardPage } from '../api/pttApi';
import { isMeaningfulArticleTitle } from '../app/appOptimistic';
import {
  getArticleThreadKey,
  normalizeThreadTitleText,
} from '../components/Articles/articleListUtils';
import { getBoardInvalidationEpoch } from './boardPageCache';

export const THREAD_CACHE_MAX_ENTRIES = 30;
export const THREAD_CACHE_TTL_MS = 3 * 60 * 1000;
export const THREAD_AUTO_SCAN_MAX_PAGES = 3;

export type ThreadStepDirection = 'prev' | 'next' | 'first';
export type ThreadSlideDirection = 'prev' | 'next';

export interface ThreadTarget {
  board: string;
  /** Canonical comparison & cache key (`${boardLower}\0${normalizedTitle}`). */
  threadKey: string;
  /** Lowercased normalized clean title without leading `Re:` / `Fw:` / `R:`. */
  normalizedTitle: string;
  /** Original-casing clean title preserving brackets for `search?q=thread:<title>`. */
  queryTitle: string;
  /** Full `thread:<queryTitle>` query string. */
  searchQuery: string;
}

export interface ThreadPageChunk {
  /** 1-indexed PTT search page (`1` = newest, larger = older). */
  page: number;
  /** Non-deleted articles returned on this page (newest-first, matching PTT search order). */
  articles: readonly ArticleSummary[];
  /** Next older page (`上頁`, typically `page + 1`) when advertised by PTT. */
  olderPage: number | null;
  /** Next newer page (`下頁`, typically `page - 1`) when advertised by PTT. */
  newerPage: number | null;
  /** Oldest page (`最舊`, highest page number in search mode) when advertised by PTT. */
  oldestPage: number | null;
}

export type ThreadListEntry =
  | {
      kind: 'article';
      article: ArticleSummary;
      /** 1-indexed chronological position when continuous from the oldest page; `null` otherwise. */
      exactIndex: number | null;
      /** Source search page (`0` for memory-only seed prior to hydration). */
      page: number;
    }
  | {
      kind: 'gap';
      /** Highest (oldest) unloaded page inside this gap. */
      olderPageToLoad: number;
      /** Lowest (newest) unloaded page inside this gap. */
      newerPageToLoad: number;
      missingPages: number;
    };

export interface ThreadSnapshot {
  target: ThreadTarget;
  /** `true` once at least one canonical `fetchBoardPage` call succeeded (false for memory-only seed). */
  hydrated: boolean;
  /** Loaded PTT search pages keyed by 1-indexed page number (sparse when jumping directly to `oldestPage`). */
  pages: ReadonlyMap<number, ThreadPageChunk>;
  /** Highest known `oldestPage` reported by `最舊`, if any. */
  oldestPageKnown: number | null;
  /** Next older contiguous page number to load above the current oldest loaded chunk, if any. */
  nextOlderPage: number | null;
  /** `true` when there are unloaded pages older than the oldest loaded page. */
  hasUnloadedOlder: boolean;
  /** `true` when the oldest page itself (or a page without `上頁`) has been loaded. */
  reachedOldest: boolean;
  /** `true` when there is an unloaded gap between loaded pages (e.g. page 1 and page 5). */
  hasPageGap: boolean;
  /** Chronological oldest -> newest display entries (articles and optional gap markers). */
  entries: readonly ThreadListEntry[];
  /** Flattened chronological oldest -> newest article rows (excluding gap markers). */
  items: readonly ArticleSummary[];
  /** Epoch ms when last hydrated (`0` for seed-only snapshots). */
  fetchedAt: number;
  /** Whether the snapshot was fetched with the over-18 confirmation flag. */
  over18?: boolean;
  /** Board invalidation epoch when this snapshot was loaded (for cache coherence). */
  boardEpoch?: number;
  requiresOver18?: boolean;
}

export type ThreadStepResolution =
  | { kind: 'article'; article: ArticleSummary; slide: ThreadSlideDirection }
  | { kind: 'need_page'; page: number }
  | { kind: 'scan_oldest' }
  | { kind: 'boundary'; edge: 'oldest' | 'newest' }
  | { kind: 'not_found' };

interface CachedThreadSnapshotEntry {
  snapshot: ThreadSnapshot;
  epoch: number;
}

interface InFlightThreadPageEntry {
  controller: AbortController;
  waiters: number;
  promise: Promise<BoardPageResponse>;
}

const threadSnapshotCache = new LruTtlCache<string, CachedThreadSnapshotEntry>({
  maxEntries: THREAD_CACHE_MAX_ENTRIES,
  defaultTtlMs: THREAD_CACHE_TTL_MS,
});

const inFlightPageFetches = new Map<string, InFlightThreadPageEntry>();

/** Clears cached thread snapshots and aborts in-flight coalescing state (for tests). */
export function clearThreadNavCache(): void {
  threadSnapshotCache.clear();
  for (const entry of inFlightPageFetches.values()) {
    entry.controller.abort();
  }
  inFlightPageFetches.clear();
}

/** Returns a cached hydrated snapshot for `(threadKey, over18)` if still fresh and un-invalidated. */
export function getCachedThreadSnapshot(
  threadKey: string,
  over18 = true,
): ThreadSnapshot | undefined {
  const cacheKey = makeCacheKey(threadKey, over18);
  const entry = threadSnapshotCache.get(cacheKey);
  if (!entry) return undefined;
  if (entry.epoch !== getBoardInvalidationEpoch(entry.snapshot.target.board)) {
    threadSnapshotCache.delete(cacheKey);
    return undefined;
  }
  return entry.snapshot;
}

function makeCacheKey(threadKey: string, over18: boolean): string {
  return `${threadKey}\0o=${over18 ? 1 : 0}`;
}

/**
 * Resolves a valid `thread:` search target for an article, returning `null` for
 * empty subjects, bare category tags (e.g. `[公告]`), deleted rows, or optimistic drafts.
 */
export function resolveThreadTarget(input: {
  board: string;
  id?: string | null;
  title?: string | null;
  cleanTitle?: string | null;
  isDeleted?: boolean;
}): ThreadTarget | null {
  if (input.isDeleted) return null;
  const board = input.board.trim();
  if (!board) return null;
  if (input.id && input.id.startsWith('optimistic-')) return null;

  const rawSource = (input.title || input.cleanTitle || '').trim();
  if (!rawSource) return null;
  const normalizedTitle = normalizeThreadTitleText(rawSource);
  if (!normalizedTitle) return null;
  const normalizedSubject = normalizedTitle.replace(/^\[[^\]]{0,12}\]\s*/, '').trim();
  if (!isMeaningfulArticleTitle(normalizedTitle) || !isMeaningfulArticleTitle(normalizedSubject)) {
    return null;
  }

  const preferredClean = input.cleanTitle?.trim() || rawSource;
  const queryTitle = extractTitleParts(preferredClean).cleanTitle.trim() || extractTitleParts(rawSource).cleanTitle.trim();
  if (!isMeaningfulArticleTitle(queryTitle)) return null;

  return {
    board,
    threadKey: `${board.toLowerCase()}\0${normalizedTitle}`,
    normalizedTitle,
    queryTitle,
    searchQuery: `thread:${queryTitle}`,
  };
}

/** Returns true when `article` belongs to `snapshot` (by exact threadKey or loaded article ID). */
export function doesArticleMatchThread(
  snapshot: ThreadSnapshot,
  board: string,
  articleId: string,
  threadKey: string | null,
): boolean {
  if (snapshot.target.board.toLowerCase() !== board.trim().toLowerCase()) return false;
  if (threadKey && threadKey === snapshot.target.threadKey) return true;
  return snapshot.items.some((item) => item.id === articleId);
}

/** Chronological comparator: oldest -> newest (`parseArticleTimestamp`, root before reply, then ID). */
export function compareThreadArticlesAsc(a: ArticleSummary, b: ArticleSummary): number {
  const ta = parseArticleTimestamp(a.id);
  const tb = parseArticleTimestamp(b.id);
  if (ta !== null && tb !== null && ta !== tb) return ta - tb;
  if (ta !== null && tb === null) return -1;
  if (ta === null && tb !== null) return 1;
  if (a.isReply !== b.isReply) return a.isReply ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Builds an instant zero-network seed snapshot from in-memory articles (e.g. currently
 * loaded board or hot feed) matching `target.threadKey`.
 */
export function buildSeededThreadSnapshot(
  target: ThreadTarget,
  seedArticles: readonly ArticleSummary[],
): ThreadSnapshot {
  const seen = new Set<string>();
  const matched: ArticleSummary[] = [];
  for (let i = 0; i < seedArticles.length; i++) {
    const art = seedArticles[i];
    if (art.isDeleted || seen.has(art.id)) continue;
    if (getArticleThreadKey(art) !== target.threadKey) continue;
    seen.add(art.id);
    matched.push(art);
  }
  matched.sort(compareThreadArticlesAsc);
  const entries: ThreadListEntry[] = matched.map((article) => ({
    kind: 'article',
    article,
    exactIndex: null,
    page: 0,
  }));
  return {
    target,
    hydrated: false,
    pages: new Map(),
    oldestPageKnown: null,
    nextOlderPage: null,
    hasUnloadedOlder: false,
    reachedOldest: false,
    hasPageGap: false,
    entries,
    items: matched,
    fetchedAt: 0,
  };
}

function pageResponseToChunk(res: BoardPageResponse, requestedPage: number): ThreadPageChunk {
  const page = res.page && res.page > 0 ? res.page : requestedPage;
  const olderPage = res.prevPage !== null && res.prevPage > page ? res.prevPage : null;
  const newerPage = res.nextPage !== null && res.nextPage > 0 && res.nextPage < page ? res.nextPage : null;
  const oldestPage =
    typeof res.oldestPage === 'number' && Number.isFinite(res.oldestPage) && res.oldestPage >= page
      ? res.oldestPage
      : null;
  const articles = res.articles.filter((a) => !a.isDeleted && Boolean(a.id) && !a.id.startsWith('deleted-'));
  return {
    page,
    articles,
    olderPage,
    newerPage,
    oldestPage,
  };
}

/**
 * Compiles loaded sparse/contiguous PTT search page chunks into a chronological
 * (oldest -> newest) `ThreadSnapshot` with exact numbering only when continuous from oldest.
 */
export function buildThreadSnapshot(
  target: ThreadTarget,
  pages: ReadonlyMap<number, ThreadPageChunk>,
  fetchedAt: number,
  requiresOver18?: boolean,
  over18 = true,
  boardEpoch?: number,
): ThreadSnapshot {
  // PTT search pages are numbered 1 = newest, N = oldest.
  // Walk highest (oldest) page down to lowest (newest) page to build chronological order.
  const pageNumsDesc = Array.from(pages.keys()).sort((a, b) => b - a);
  let oldestPageKnown: number | null = null;
  for (const num of pageNumsDesc) {
    const chunk = pages.get(num);
    if (!chunk) continue;
    if (chunk.oldestPage !== null && (oldestPageKnown === null || chunk.oldestPage > oldestPageKnown)) {
      oldestPageKnown = chunk.oldestPage;
    }
  }

  // Deduplicate across overlapping shifted pages, preferring the newer (smaller page number)
  // occurrence when an article drifted between pages during browsing.
  const ownerPageById = new Map<string, number>();
  for (let i = pageNumsDesc.length - 1; i >= 0; i--) {
    const num = pageNumsDesc[i];
    const chunk = pages.get(num);
    if (!chunk) continue;
    for (const art of chunk.articles) {
      if (!ownerPageById.has(art.id)) {
        ownerPageById.set(art.id, num);
      }
    }
  }

  const maxLoadedPage = pageNumsDesc.length > 0 ? pageNumsDesc[0] : 0;
  const oldestLoadedChunk = maxLoadedPage > 0 ? pages.get(maxLoadedPage) ?? null : null;
  // Trust explicit `olderPage === null` on the oldest loaded chunk instead of fabricating
  // `maxLoadedPage + 1` from a stale `oldestPageKnown` captured before the thread shrank.
  const nextOlderPage = oldestLoadedChunk?.olderPage ?? null;
  const reachedOldest = Boolean(oldestLoadedChunk && nextOlderPage === null);
  const hasUnloadedOlder = nextOlderPage !== null;
  if (reachedOldest && oldestPageKnown !== null && oldestPageKnown > maxLoadedPage) {
    oldestPageKnown = maxLoadedPage;
  }

  const entries: ThreadListEntry[] = [];
  const items: ArticleSummary[] = [];
  let hasPageGap = false;
  let continuousFromOldest = reachedOldest;
  let runningIndex = 0;

  for (let i = 0; i < pageNumsDesc.length; i++) {
    const pageNum = pageNumsDesc[i];
    const chunk = pages.get(pageNum);
    if (!chunk) continue;

    if (i > 0) {
      const prevPageNum = pageNumsDesc[i - 1];
      if (prevPageNum - pageNum > 1) {
        hasPageGap = true;
        continuousFromOldest = false;
        entries.push({
          kind: 'gap',
          olderPageToLoad: prevPageNum - 1,
          newerPageToLoad: pageNum + 1,
          missingPages: prevPageNum - pageNum - 1,
        });
      }
    }

    const owned = chunk.articles
      .filter((a) => ownerPageById.get(a.id) === pageNum)
      .sort(compareThreadArticlesAsc);

    for (const article of owned) {
      runningIndex += 1;
      items.push(article);
      entries.push({
        kind: 'article',
        article,
        exactIndex: continuousFromOldest ? runningIndex : null,
        page: pageNum,
      });
    }
  }

  return {
    target,
    hydrated: true,
    pages,
    oldestPageKnown,
    nextOlderPage,
    hasUnloadedOlder,
    reachedOldest,
    hasPageGap,
    entries,
    items,
    fetchedAt,
    over18,
    ...(boardEpoch !== undefined ? { boardEpoch } : {}),
    ...(requiresOver18 ? { requiresOver18: true } : {}),
  };
}

/**
 * Returns a view of `snapshot` with hidden/blocked articles removed without mutating
 * the shared `threadSnapshotCache` entry (preserving `gap` markers and pagination state).
 */
export function filterThreadSnapshot(
  snapshot: ThreadSnapshot,
  isHidden: (article: ArticleSummary) => boolean,
): ThreadSnapshot {
  let changed = false;
  const entries: ThreadListEntry[] = [];
  const items: ArticleSummary[] = [];
  for (let i = 0; i < snapshot.entries.length; i++) {
    const entry = snapshot.entries[i];
    if (entry.kind === 'gap') {
      entries.push(entry);
      continue;
    }
    if (isHidden(entry.article)) {
      changed = true;
      continue;
    }
    entries.push(entry);
    items.push(entry.article);
  }
  if (!changed) return snapshot;
  return {
    ...snapshot,
    entries,
    items,
  };
}

function runCoalescedThreadPage(
  flightKey: string,
  factory: (signal: AbortSignal) => Promise<BoardPageResponse>,
  signal?: AbortSignal,
): Promise<BoardPageResponse> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  let entry = inFlightPageFetches.get(flightKey);
  if (!entry) {
    const controller = new AbortController();
    const created: InFlightThreadPageEntry = {
      controller,
      waiters: 0,
      promise: Promise.resolve(null as unknown as BoardPageResponse),
    };
    inFlightPageFetches.set(flightKey, created);
    let rawPromise: Promise<BoardPageResponse>;
    try {
      rawPromise = factory(controller.signal);
    } catch (syncErr) {
      if (inFlightPageFetches.get(flightKey) === created) {
        inFlightPageFetches.delete(flightKey);
      }
      return Promise.reject(syncErr);
    }
    created.promise = rawPromise.finally(() => {
      if (inFlightPageFetches.get(flightKey) === created) {
        inFlightPageFetches.delete(flightKey);
      }
    });
    // Prevent unhandled rejection when every waiter aborts before the underlying request settles.
    created.promise.catch(() => {});
    entry = created;
  }

  const activeEntry = entry;
  activeEntry.waiters += 1;

  return new Promise<BoardPageResponse>((resolve, reject) => {
    let settled = false;
    const detach = (fromAbort: boolean): boolean => {
      if (settled) return false;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
      if (fromAbort && activeEntry.waiters === 0 && !activeEntry.controller.signal.aborted) {
        if (inFlightPageFetches.get(flightKey) === activeEntry) {
          inFlightPageFetches.delete(flightKey);
        }
        activeEntry.controller.abort();
      }
      return true;
    };
    const onAbort = () => {
      if (detach(true)) reject(createAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    activeEntry.promise.then(
      (value) => {
        if (!detach(false)) return;
        if (activeEntry.controller.signal.aborted) {
          reject(createAbortError());
        } else {
          resolve(value);
        }
      },
      (err) => {
        if (!detach(false)) return;
        reject(activeEntry.controller.signal.aborted ? createAbortError() : err);
      },
    );
  });
}

function isCompatibleBaseSnapshot(
  base: ThreadSnapshot | null | undefined,
  target: ThreadTarget,
  over18: boolean,
  boardEpoch: number,
  allowRequiresOver18 = false,
): base is ThreadSnapshot {
  if (!base || !base.hydrated) return false;
  if (!allowRequiresOver18 && base.requiresOver18) return false;
  if (base.target.threadKey !== target.threadKey) return false;
  if ((base.over18 ?? true) !== over18) return false;
  if (base.boardEpoch !== undefined && base.boardEpoch !== boardEpoch) return false;
  return true;
}

/**
 * Returns true when `snapshot` is hydrated for `(target, over18)` and has not been
 * invalidated by a subsequent board cache invalidation epoch.
 */
export function isThreadSnapshotCurrent(
  snapshot: ThreadSnapshot | null | undefined,
  target: ThreadTarget,
  over18: boolean,
  allowRequiresOver18 = false,
): snapshot is ThreadSnapshot {
  return isCompatibleBaseSnapshot(
    snapshot,
    target,
    over18,
    getBoardInvalidationEpoch(target.board),
    allowRequiresOver18,
  );
}

/**
 * Fetches one `thread:` search page (with refcounted in-flight coalescing unless `refresh` is set),
 * merges it into the target's cached `ThreadSnapshot`, and returns the updated snapshot.
 */
export async function loadThreadPage(params: {
  target: ThreadTarget;
  page?: number;
  base?: ThreadSnapshot | null;
  over18?: boolean;
  refresh?: boolean;
  signal?: AbortSignal;
}): Promise<ThreadSnapshot> {
  const { target, page = 1, base = null, over18 = true, refresh = false, signal } = params;
  if (signal?.aborted) throw createAbortError();
  const startEpoch = getBoardInvalidationEpoch(target.board);
  const cacheKey = makeCacheKey(target.threadKey, over18);
  const validBase = refresh
    ? null
    : isCompatibleBaseSnapshot(base, target, over18, startEpoch)
      ? base
      : null;
  const cachedBefore = refresh ? null : getCachedThreadSnapshot(target.threadKey, over18) ?? null;
  const existing = validBase ?? cachedBefore;

  if (!refresh && existing && existing.pages.has(page)) {
    return existing;
  }

  const flightKeyPrefix = `${cacheKey}\0p=${page}\0`;
  const flightKey = `${flightKeyPrefix}e=${startEpoch}`;
  if (refresh) {
    for (const [key, prior] of Array.from(inFlightPageFetches.entries())) {
      if (key.startsWith(flightKeyPrefix)) {
        inFlightPageFetches.delete(key);
        prior.controller.abort();
      }
    }
  }

  const res = refresh
    ? await fetchBoardPage({
        board: target.board,
        page,
        query: target.searchQuery,
        over18,
        refresh: true,
        signal,
      })
    : await runCoalescedThreadPage(
        flightKey,
        (sharedSignal) =>
          fetchBoardPage({
            board: target.board,
            page,
            query: target.searchQuery,
            over18,
            refresh: false,
            signal: sharedSignal,
          }),
        signal,
      );

  if (signal?.aborted) throw createAbortError();

  if (res.requiresOver18) {
    if (getBoardInvalidationEpoch(target.board) === startEpoch) {
      threadSnapshotCache.delete(cacheKey);
    }
    return buildThreadSnapshot(target, new Map(), Date.now(), true, over18, startEpoch);
  }

  const chunk = pageResponseToChunk(res, page);
  const currentEpoch = getBoardInvalidationEpoch(target.board);
  // Re-read cache after awaiting so concurrent page loads merge instead of overwriting each other.
  const latestBase =
    refresh || currentEpoch !== startEpoch
      ? null
      : getCachedThreadSnapshot(target.threadKey, over18) ?? validBase;
  const nextPages = new Map<number, ThreadPageChunk>(latestBase ? latestBase.pages : undefined);
  nextPages.set(chunk.page, chunk);
  const snapshot = buildThreadSnapshot(target, nextPages, Date.now(), undefined, over18, startEpoch);
  // Only cache snapshots anchored by page 1 so an orphan `page > 1` fetch after mid-flight
  // invalidation cannot hide newer replies behind a false newest-edge boundary.
  if (currentEpoch === startEpoch && nextPages.has(1)) {
    threadSnapshotCache.set(cacheKey, { snapshot, epoch: startEpoch });
  }
  return snapshot;
}

/**
 * Finds the 0-based index of `articleId` inside `snapshot.entries`, or `-1` if absent.
 */
export function findThreadEntryIndex(snapshot: ThreadSnapshot, articleId: string): number {
  for (let i = 0; i < snapshot.entries.length; i++) {
    const entry = snapshot.entries[i];
    if (entry.kind === 'article' && entry.article.id === articleId) {
      return i;
    }
  }
  return -1;
}

/**
 * Resolves the next step for `prev` (older / `[`), `next` (newer / `]`), or `first` (oldest / `=`),
 * respecting unloaded older pages and sparse page gaps without jumping across missing pages.
 */
export function resolveAdjacentThreadArticle(
  snapshot: ThreadSnapshot,
  currentArticleId: string,
  direction: ThreadStepDirection,
): ThreadStepResolution {
  if (direction === 'first') {
    if (snapshot.reachedOldest) {
      // If the oldest loaded page had no visible articles, stop at the leading gap before jumping.
      const firstEntry = snapshot.entries[0];
      if (firstEntry?.kind === 'gap') {
        return { kind: 'need_page', page: firstEntry.olderPageToLoad };
      }
      const oldest = snapshot.items[0];
      if (!oldest) return { kind: 'not_found' };
      if (oldest.id === currentArticleId) return { kind: 'boundary', edge: 'oldest' };
      return { kind: 'article', article: oldest, slide: 'prev' };
    }
    if (snapshot.oldestPageKnown !== null && !snapshot.pages.has(snapshot.oldestPageKnown)) {
      return { kind: 'need_page', page: snapshot.oldestPageKnown };
    }
    return { kind: 'scan_oldest' };
  }

  const entryIdx = findThreadEntryIndex(snapshot, currentArticleId);
  if (entryIdx < 0) {
    return { kind: 'not_found' };
  }

  if (direction === 'prev') {
    if (entryIdx > 0) {
      const prevEntry = snapshot.entries[entryIdx - 1];
      if (prevEntry.kind === 'article') {
        return { kind: 'article', article: prevEntry.article, slide: 'prev' };
      }
      return { kind: 'need_page', page: prevEntry.newerPageToLoad };
    }
    if (snapshot.hasUnloadedOlder && snapshot.nextOlderPage !== null) {
      return { kind: 'need_page', page: snapshot.nextOlderPage };
    }
    return { kind: 'boundary', edge: 'oldest' };
  }

  // direction === 'next'
  if (entryIdx < snapshot.entries.length - 1) {
    const nextEntry = snapshot.entries[entryIdx + 1];
    if (nextEntry.kind === 'article') {
      return { kind: 'article', article: nextEntry.article, slide: 'next' };
    }
    return { kind: 'need_page', page: nextEntry.olderPageToLoad };
  }
  return { kind: 'boundary', edge: 'newest' };
}

/**
 * Formats a truthful compact counter badge for the current article inside a thread:
 * - Exact `i / N` when continuous from the oldest page and the current article is located
 * - `N 篇` when continuous from oldest without a matched current article
 * - `N+ 篇` when older pages remain unloaded
 */
export function formatThreadPositionLabel(
  snapshot: ThreadSnapshot,
  currentArticleId: string,
): { text: string; isExact: boolean; currentIndex: number } {
  const total = snapshot.items.length;
  const currentIndex = snapshot.items.findIndex((a) => a.id === currentArticleId);
  if (snapshot.hydrated && snapshot.reachedOldest && !snapshot.hasPageGap) {
    if (currentIndex >= 0) {
      return { text: `${currentIndex + 1} / ${total}`, isExact: true, currentIndex };
    }
    return { text: `${total} 篇`, isExact: false, currentIndex };
  }
  if (!snapshot.hydrated) {
    return { text: total > 0 ? `${total}+ 篇` : '載入中', isExact: false, currentIndex };
  }
  const entry = currentIndex >= 0
    ? snapshot.entries.find((e): e is Extract<ThreadListEntry, { kind: 'article' }> =>
        e.kind === 'article' && e.article.id === currentArticleId)
    : undefined;
  if (entry?.exactIndex !== null && entry?.exactIndex !== undefined) {
    return { text: `#${entry.exactIndex} · ${total}+`, isExact: false, currentIndex };
  }
  return { text: `${total}${snapshot.hasUnloadedOlder || snapshot.hasPageGap ? '+' : ''} 篇`, isExact: false, currentIndex };
}

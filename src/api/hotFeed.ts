import type {
  ArticleSummary,
  BoardInfo,
  HotArticlesMode,
  HotArticlesResponse,
} from '../../shared/types';
import {
  getBoardHotSearchQuery,
  getMissingActiveFavoriteBoards,
  prioritizeFavoriteBoards,
  rankHotArticles,
  selectUnifiedHotScanBoards,
} from '../../shared/hotRank';
import { LruTtlCache } from '../../shared/ttlCache';
import { isNativeApp } from '../native/pttNative';
import { isDemoMode } from '../lib/demoMode';
import { getDemoHotArticles } from '../lib/demoSnapshot';
import { fetchJson, isAbortError, throwIfAborted } from './http';
import { fetchBoardPage, fetchHotBoards } from './pttApi';

export {
  getBoardHotSearchQuery,
  getMissingActiveFavoriteBoards,
  prioritizeFavoriteBoards,
  selectUnifiedHotScanBoards,
};

const SWR_HOT_ARTICLES_UNIFIED_PREFIX = 'minptt_swr_hotarticles_v2:unified:';
const SWR_HOT_ARTICLES_LEGACY_PREFIX = 'minptt_swr_hotarticles_v1:';
const SWR_MAX_AGE_MS = 24 * 60 * 60_000;
const HOT_ARTICLES_TTL_MS = 180_000;
const HOT_CONCURRENCY = 6;
const MAX_GLOBAL_SCAN_BOARDS = 16;
const MAX_FAVORITE_SCAN_BOARDS = 18;
const MAX_UNIFIED_SCAN_BOARDS = 32;

const hotFeedCache = new LruTtlCache<string, HotArticlesResponse>({
  maxEntries: 40,
  defaultTtlMs: HOT_ARTICLES_TTL_MS,
});
const hotFeedCacheKeys = new Set<string>();
let hotFeedGeneration = 0;

function cacheGet(key: string): HotArticlesResponse | null {
  const value = hotFeedCache.get(key);
  if (value === undefined) {
    hotFeedCacheKeys.delete(key);
    return null;
  }
  return value;
}

function cacheSet(key: string, value: HotArticlesResponse, ttlMs = HOT_ARTICLES_TTL_MS): void {
  hotFeedCache.set(key, value, ttlMs);
  hotFeedCacheKeys.add(key);
  if (hotFeedCacheKeys.size > hotFeedCache.size + 16) {
    for (const tracked of hotFeedCacheKeys) {
      if (!hotFeedCache.has(tracked)) {
        hotFeedCacheKeys.delete(tracked);
      }
    }
  }
}

function getHotFeedSwrKeys(): string[] {
  return [
    getUnifiedSwrKey(true),
    getUnifiedSwrKey(false),
    `${SWR_HOT_ARTICLES_LEGACY_PREFIX}all:over18=1`,
    `${SWR_HOT_ARTICLES_LEGACY_PREFIX}all:over18=0`,
    `${SWR_HOT_ARTICLES_LEGACY_PREFIX}favorites:over18=1`,
    `${SWR_HOT_ARTICLES_LEGACY_PREFIX}favorites:over18=0`,
  ];
}

export function clearHotFeedCacheForTests(): void {
  hotFeedGeneration += 1;
  hotFeedCache.clear();
  hotFeedCacheKeys.clear();
}

export function clearHotFeedSwrCache(): void {
  hotFeedGeneration += 1;
  hotFeedCache.clear();
  hotFeedCacheKeys.clear();
  if (typeof window === 'undefined') return;
  for (const swrKey of getHotFeedSwrKeys()) {
    try {
      window.localStorage.removeItem(swrKey);
    } catch {
      // Ignore storage removal errors
    }
  }
}

/**
 * Evicts a deleted or 404 article from both the in-memory `hotFeedCache` and
 * persisted `localStorage` SWR entries (preserving original `savedAt` timestamps).
 */
export function invalidateHotFeedArticle(board: string, articleId: string): void {
  const boardLower = board.trim().toLowerCase();
  const cleanIdLower = articleId.replace(/\.html$/i, '').trim().toLowerCase();
  if (!boardLower || !cleanIdLower) return;

  const isTarget = (item: Pick<ArticleSummary, 'board' | 'id'>): boolean =>
    item.board.trim().toLowerCase() === boardLower &&
    item.id.replace(/\.html$/i, '').trim().toLowerCase() === cleanIdLower;

  for (const key of Array.from(hotFeedCacheKeys)) {
    const entry = cacheGet(key);
    if (!entry || !entry.articles.some(isTarget)) continue;
    hotFeedCache.set(key, {
      ...entry,
      articles: entry.articles.filter((item) => !isTarget(item)),
    });
  }

  if (typeof window === 'undefined') return;
  for (const swrKey of getHotFeedSwrKeys()) {
    try {
      const raw = window.localStorage.getItem(swrKey);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as { savedAt?: number; data?: HotArticlesResponse };
      if (!parsed?.data?.articles || !Array.isArray(parsed.data.articles)) continue;
      if (!parsed.data.articles.some(isTarget)) continue;
      window.localStorage.setItem(
        swrKey,
        JSON.stringify({
          savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
          data: {
            ...parsed.data,
            articles: parsed.data.articles.filter((item) => !isTarget(item)),
          },
        }),
      );
    } catch {
      // Ignore storage read/quota errors
    }
  }
}

function swrRead(key: string): HotArticlesResponse | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; data?: HotArticlesResponse };
    if (!parsed || typeof parsed.savedAt !== 'number' || !parsed.data || !Array.isArray(parsed.data.articles)) return null;
    if (Date.now() - parsed.savedAt > SWR_MAX_AGE_MS) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function swrWrite(key: string, data: HotArticlesResponse): void {
  try {
    window.localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data }));
  } catch {
    // Ignore storage quota errors
  }
}

function getUnifiedSwrKey(over18: boolean): string {
  return `${SWR_HOT_ARTICLES_UNIFIED_PREFIX}over18=${over18 ? 1 : 0}`;
}

/**
 * Instant SWR hydrate for the unified Hot Articles pool.
 * Falls back cleanly to legacy v1 cache on first launch after upgrade.
 */
export function getStaleHotArticles(
  _mode: HotArticlesMode = 'all',
  over18 = true,
): HotArticlesResponse | null {
  if (!isNativeApp() && isDemoMode()) return null;
  return (
    swrRead(getUnifiedSwrKey(over18)) ??
    swrRead(`${SWR_HOT_ARTICLES_LEGACY_PREFIX}all:over18=${over18 ? 1 : 0}`)
  );
}

function buildBoardNuserMap(hotBoards: BoardInfo[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const b of hotBoards) {
    const key = b.name.trim().toLowerCase();
    if (!key) continue;
    const prev = map.get(key);
    if (prev === undefined || b.nuser > prev) {
      map.set(key, b.nuser);
    }
  }
  return map;
}

function buildFavoriteSignature(favorites: string[], hotBoards: BoardInfo[]): string {
  return prioritizeFavoriteBoards(favorites, hotBoards)
    .slice(0, MAX_FAVORITE_SCAN_BOARDS)
    .map((b) => b.toLowerCase())
    .sort()
    .join(',');
}

function mergeUniqueBoardNames(...lists: string[][]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const item of list) {
      const clean = item.trim();
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

export interface FetchHotArticlesParams {
  /** Retained for backwards compatibility; the pool always scans unified global + active favorites. */
  mode?: HotArticlesMode;
  hotBoards?: BoardInfo[];
  favorites?: string[];
  over18?: boolean;
  refresh?: boolean;
  onProgress?: (partial: HotArticlesResponse) => void;
  signal?: AbortSignal;
}

/**
 * Fetch ONE unified Hot Articles pool covering both:
 * - Top global PTT hot boards (by live online count), AND
 * - User's top active favorite boards (sorted by live `hotBoards` online count descending,
 *   never sliced in raw `.fav` order!).
 *
 * UI can instantaneously filter `全站` / `我的最愛` / specific board from this single pool
 * with zero extra network round-trips.
 */
export async function fetchHotArticles(
  params: FetchHotArticlesParams = {},
): Promise<HotArticlesResponse> {
  const {
    hotBoards: inputHotBoards = [],
    favorites = [],
    over18 = true,
    refresh = false,
    onProgress,
    signal,
  } = params;

  const gen = hotFeedGeneration;
  throwIfAborted(signal);

  if (!isNativeApp() && isDemoMode()) {
    return getDemoHotArticles();
  }

  const isNative = isNativeApp();
  let hotBoards = inputHotBoards;

  // Always ensure live `hotBoards` online counts are available BEFORE selecting favorites,
  // otherwise a 55-board `.fav` list would fall back to raw `.fav` order and miss busy boards!
  if (hotBoards.length === 0) {
    try {
      hotBoards = await fetchHotBoards(false, signal);
    } catch (err) {
      if (isAbortError(err)) throw err;
      hotBoards = [];
    }
  }
  throwIfAborted(signal);

  const favSig = buildFavoriteSignature(favorites, hotBoards);
  const cacheKey = `hot-feed:${isNative ? 'native' : 'web'}:unified:over18=${over18 ? 1 : 0}:fav=${favSig}`;

  if (!refresh) {
    const cached = cacheGet(cacheKey);
    if (cached) return cached;
  }

  const boardNuserMap = buildBoardNuserMap(hotBoards);
  const favoriteSet = new Set(
    favorites.map((f) => f.trim().toLowerCase()).filter(Boolean),
  );

  if (isNative) {
    const targetBoards = selectUnifiedHotScanBoards({
      hotBoards,
      favorites,
      maxGlobalBoards: MAX_GLOBAL_SCAN_BOARDS,
      maxFavoriteBoards: MAX_FAVORITE_SCAN_BOARDS,
      maxTotalBoards: MAX_UNIFIED_SCAN_BOARDS,
    });

    if (targetBoards.length === 0) {
      return {
        mode: 'all',
        articles: [],
        scannedBoards: [],
        skippedOver18Boards: [],
        failedBoards: [],
        updatedAt: Date.now(),
      };
    }

    const collected: ArticleSummary[] = [];
    const scannedBoards: string[] = [];
    const skippedOver18Boards: string[] = [];
    const failedBoards: string[] = [];

    for (let i = 0; i < targetBoards.length; i += HOT_CONCURRENCY) {
      throwIfAborted(signal);
      const batch = targetBoards.slice(i, i + HOT_CONCURRENCY);
      await Promise.all(
        batch.map(async (board) => {
          try {
            const isFav = favoriteSet.has(board.toLowerCase());
            const query = getBoardHotSearchQuery(board, boardNuserMap, isFav);
            const page = await fetchBoardPage({
              board,
              query,
              over18,
              refresh,
              ...(signal ? { signal } : {}),
            });
            if (page.requiresOver18) {
              skippedOver18Boards.push(board);
              return;
            }
            scannedBoards.push(board);
            collected.push(...page.articles);
          } catch (err) {
            if (isAbortError(err)) throw err;
            failedBoards.push(board);
          }
        }),
      );
      throwIfAborted(signal);

      if (onProgress && i + HOT_CONCURRENCY < targetBoards.length && collected.length > 0) {
        onProgress({
          mode: 'all',
          articles: rankHotArticles(collected, {
            mode: 'unified',
            boardNuserMap,
            favoriteBoards: favorites,
          }),
          scannedBoards: [...scannedBoards],
          skippedOver18Boards: [...skippedOver18Boards],
          failedBoards: [...failedBoards],
          updatedAt: Date.now(),
        });
      }
    }

    if (scannedBoards.length === 0 && skippedOver18Boards.length === 0 && failedBoards.length > 0) {
      throw new Error('無法連線至 PTT 彙整熱門文章，請稍後重試');
    }

    const result: HotArticlesResponse = {
      mode: 'all',
      articles: rankHotArticles(collected, {
        mode: 'unified',
        boardNuserMap,
        favoriteBoards: favorites,
      }),
      scannedBoards,
      skippedOver18Boards,
      failedBoards,
      updatedAt: Date.now(),
    };
    if (gen === hotFeedGeneration) {
      cacheSet(cacheKey, result, HOT_ARTICLES_TTL_MS);
      if (result.articles.length > 0) {
        swrWrite(getUnifiedSwrKey(over18), result);
      }
    }
    return result;
  }

  // Web / PWA relay fallback (passes top live-popularity-sorted favorites, never raw slice(0, 20))
  const prioritizedFavs = prioritizeFavoriteBoards(favorites, hotBoards).slice(
    0,
    MAX_FAVORITE_SCAN_BOARDS,
  );
  const qs = new URLSearchParams();
  qs.set('mode', 'unified');
  qs.set('over18', over18 ? '1' : '0');
  if (refresh) {
    qs.set('refresh', '1');
    qs.set('_t', String(Date.now()));
  }
  if (prioritizedFavs.length > 0) {
    qs.set('favorites', prioritizedFavs.join(','));
  }

  const result = await fetchJson<HotArticlesResponse>(
    `/api/articles/hot?${qs.toString()}`,
    refresh,
    signal,
  );
  if (gen === hotFeedGeneration) {
    cacheSet(cacheKey, result, HOT_ARTICLES_TTL_MS);
    if (result.articles.length > 0) {
      swrWrite(getUnifiedSwrKey(over18), result);
    }
  }
  return result;
}

export interface FetchMissingFavoritesParams {
  existingArticles: ArticleSummary[];
  scannedBoards: string[];
  skippedOver18Boards?: string[];
  hotBoards?: BoardInfo[];
  favorites: string[];
  over18?: boolean;
  signal?: AbortSignal;
}

/**
 * Incrementally scan ONLY newly-synced active favorite boards that were not yet
 * covered in `scannedBoards` / `skippedOver18Boards`, then merge & re-rank cleanly
 * into the existing unified hot pool.
 *
 * Returns `null` immediately (0 network calls) when all top active favorites are already covered.
 */
export async function fetchMissingFavoriteHotBoards(
  params: FetchMissingFavoritesParams,
): Promise<HotArticlesResponse | null> {
  const {
    existingArticles,
    scannedBoards,
    skippedOver18Boards = [],
    hotBoards: inputHotBoards = [],
    favorites,
    over18 = true,
    signal,
  } = params;

  const gen = hotFeedGeneration;
  throwIfAborted(signal);
  if (favorites.length === 0) return null;
  if (!isNativeApp() && isDemoMode()) return null;

  let hotBoards = inputHotBoards;
  if (hotBoards.length === 0) {
    try {
      hotBoards = await fetchHotBoards(false, signal);
    } catch (err) {
      if (isAbortError(err)) throw err;
      hotBoards = [];
    }
  }
  throwIfAborted(signal);

  const missingBoards = getMissingActiveFavoriteBoards({
    favorites,
    hotBoards,
    scannedBoards,
    skippedOver18Boards,
    maxFavoriteBoards: MAX_FAVORITE_SCAN_BOARDS,
  });

  if (missingBoards.length === 0) return null;

  const isNative = isNativeApp();
  const boardNuserMap = buildBoardNuserMap(hotBoards);

  const newlyCollected: ArticleSummary[] = [];
  const newlyScanned: string[] = [];
  const newlySkippedOver18: string[] = [];
  const newlyFailed: string[] = [];

  if (isNative) {
    for (let i = 0; i < missingBoards.length; i += HOT_CONCURRENCY) {
      throwIfAborted(signal);
      const batch = missingBoards.slice(i, i + HOT_CONCURRENCY);
      await Promise.all(
        batch.map(async (board) => {
          try {
            const query = getBoardHotSearchQuery(board, boardNuserMap, true);
            const page = await fetchBoardPage({
              board,
              query,
              over18,
              refresh: false,
              ...(signal ? { signal } : {}),
            });
            if (page.requiresOver18) {
              newlySkippedOver18.push(board);
              return;
            }
            newlyScanned.push(board);
            newlyCollected.push(...page.articles);
          } catch (err) {
            if (isAbortError(err)) throw err;
            newlyFailed.push(board);
          }
        }),
      );
      throwIfAborted(signal);
    }
  } else {
    const qs = new URLSearchParams();
    qs.set('mode', 'favorites');
    qs.set('over18', over18 ? '1' : '0');
    qs.set('favorites', missingBoards.join(','));
    const partial = await fetchJson<HotArticlesResponse>(
      `/api/articles/hot?${qs.toString()}`,
      false,
      signal,
    );
    newlyCollected.push(...partial.articles);
    newlyScanned.push(...partial.scannedBoards);
    newlySkippedOver18.push(...partial.skippedOver18Boards);
    newlyFailed.push(...partial.failedBoards);
  }

  if (newlyScanned.length === 0 && newlySkippedOver18.length === 0) {
    return null;
  }

  const mergedArticles = rankHotArticles([...existingArticles, ...newlyCollected], {
    mode: 'unified',
    boardNuserMap,
    favoriteBoards: favorites,
  });
  const mergedScanned = mergeUniqueBoardNames(scannedBoards, newlyScanned);
  const mergedSkippedOver18 = mergeUniqueBoardNames(skippedOver18Boards, newlySkippedOver18);

  const merged: HotArticlesResponse = {
    mode: 'all',
    articles: mergedArticles,
    scannedBoards: mergedScanned,
    skippedOver18Boards: mergedSkippedOver18,
    failedBoards: newlyFailed,
    updatedAt: Date.now(),
  };

  const favSig = buildFavoriteSignature(favorites, hotBoards);
  const cacheKey = `hot-feed:${isNative ? 'native' : 'web'}:unified:over18=${over18 ? 1 : 0}:fav=${favSig}`;
  if (gen === hotFeedGeneration) {
    cacheSet(cacheKey, merged, HOT_ARTICLES_TTL_MS);
    if (merged.articles.length > 0) {
      swrWrite(getUnifiedSwrKey(over18), merged);
    }
  }
  return merged;
}

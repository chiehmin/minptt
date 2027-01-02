import type {
  ArticleSummary,
  BoardInfo,
  HotArticlesResponse,
} from '../../shared/types';
import {
  getBoardHotSearchQuery,
  getMissingActiveFavoriteBoards,
  prioritizeFavoriteBoards,
  rankHotArticles,
  selectUnifiedHotScanBoards,
} from '../../shared/hotRank';
import { isNativeApp } from '../native/pttNative';
import { CAN_RUN_EXTENSION_BUILD, isExtensionApp } from '../native/extensionEnv';
import { CAN_USE_DEMO_SNAPSHOT, shouldUseDemoSnapshot } from '../lib/demoMode';
import { getDemoHotArticles } from '../lib/demoSnapshot';
import {
  clearHotFeedCacheForTests,
  clearHotFeedSwrCache,
  getCachedHotFeed,
  getHotFeedGeneration,
  getStaleHotArticles,
  HOT_ARTICLES_TTL_MS,
  invalidateHotFeedArticle,
  setCachedHotFeed,
  writeHotFeedSwr,
} from './hotFeedCache';
import {
  extractHttpStatus,
  isPttRateLimitStatus,
  pttHttpCircuit,
} from '../../shared/pttHttpCircuit';
import { fetchJson, isAbortError, throwIfAborted } from './http';
import { fetchBoardPage, fetchHotBoards } from './pttApi';

export {
  clearHotFeedCacheForTests,
  clearHotFeedSwrCache,
  getBoardHotSearchQuery,
  getMissingActiveFavoriteBoards,
  getStaleHotArticles,
  invalidateHotFeedArticle,
  prioritizeFavoriteBoards,
  selectUnifiedHotScanBoards,
};

const HOT_CONCURRENCY = 6;
const MAX_GLOBAL_SCAN_BOARDS = 16;
const MAX_FAVORITE_SCAN_BOARDS = 18;
const MAX_UNIFIED_SCAN_BOARDS = 32;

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

  const gen = getHotFeedGeneration();
  throwIfAborted(signal);

  if (CAN_USE_DEMO_SNAPSHOT && shouldUseDemoSnapshot(isNativeApp())) {
    return getDemoHotArticles();
  }

  const isNative = isNativeApp() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp());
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
    const cached = getCachedHotFeed(cacheKey);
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
    const scanController = new AbortController();
    const onOuterAbort = () => scanController.abort();
    signal?.addEventListener('abort', onOuterAbort, { once: true });

    let cursor = 0;
    let completed = 0;
    let lastProgressAt = 0;
    const worker = async () => {
      while (!scanController.signal.aborted && cursor < targetBoards.length) {
        if (pttHttpCircuit.isOpen()) {
          scanController.abort();
          break;
        }
        const board = targetBoards[cursor++];
        try {
          const isFav = favoriteSet.has(board.toLowerCase());
          const query = getBoardHotSearchQuery(board, boardNuserMap, isFav);
          const page = await fetchBoardPage({
            board,
            query,
            over18,
            refresh,
            signal: scanController.signal,
          });
          if (page.requiresOver18) {
            skippedOver18Boards.push(board);
          } else {
            scannedBoards.push(board);
            collected.push(...page.articles);
          }
        } catch (err) {
          if (isAbortError(err)) {
            if (signal?.aborted) throw err;
            failedBoards.push(board);
            break;
          }
          const status = extractHttpStatus(err);
          failedBoards.push(board);
          if (isPttRateLimitStatus(status)) {
            pttHttpCircuit.trip(status);
            scanController.abort();
            break;
          }
        }
        completed++;
        if (
          onProgress &&
          completed < targetBoards.length &&
          completed - lastProgressAt >= HOT_CONCURRENCY &&
          collected.length > 0 &&
          !scanController.signal.aborted
        ) {
          lastProgressAt = completed;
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
    };

    try {
      // Allow an explicit pull-to-refresh to send a single probe board while the shared
      // circuit is open so a transient background throttle cannot lock out Hot Feed for 120s.
      if (refresh && pttHttpCircuit.isOpen() && cursor < targetBoards.length) {
        const probeBoard = targetBoards[cursor++];
        try {
          const isFav = favoriteSet.has(probeBoard.toLowerCase());
          const query = getBoardHotSearchQuery(probeBoard, boardNuserMap, isFav);
          const page = await fetchBoardPage({
            board: probeBoard,
            query,
            over18,
            refresh,
            signal: scanController.signal,
          });
          if (page.requiresOver18) {
            skippedOver18Boards.push(probeBoard);
          } else if (pttHttpCircuit.isOpen()) {
            failedBoards.push(probeBoard);
          } else {
            scannedBoards.push(probeBoard);
            collected.push(...page.articles);
          }
          completed++;
        } catch (err) {
          if (isAbortError(err)) {
            if (signal?.aborted) throw err;
            failedBoards.push(probeBoard);
            scanController.abort();
          } else {
            const status = extractHttpStatus(err);
            failedBoards.push(probeBoard);
            if (isPttRateLimitStatus(status)) {
              pttHttpCircuit.trip(status);
            }
            scanController.abort();
          }
        }
      }
      if (!scanController.signal.aborted && !pttHttpCircuit.isOpen() && cursor < targetBoards.length) {
        const workerCount = Math.min(HOT_CONCURRENCY, targetBoards.length - cursor);
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
      }
    } finally {
      signal?.removeEventListener('abort', onOuterAbort);
    }
    throwIfAborted(signal);
    if (cursor < targetBoards.length && (pttHttpCircuit.isOpen() || scanController.signal.aborted)) {
      for (let i = cursor; i < targetBoards.length; i++) {
        failedBoards.push(targetBoards[i]);
      }
    }

    if (scannedBoards.length === 0 && (failedBoards.length > 0 || pttHttpCircuit.isOpen())) {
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
    const isDegradedPartial = failedBoards.length > scannedBoards.length;
    if (gen === getHotFeedGeneration()) {
      setCachedHotFeed(cacheKey, result, isDegradedPartial ? 15_000 : HOT_ARTICLES_TTL_MS);
      if (result.articles.length > 0 && !isDegradedPartial) {
        writeHotFeedSwr(over18, result);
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
  if (gen === getHotFeedGeneration()) {
    const isDegradedPartial = result.failedBoards.length > result.scannedBoards.length;
    setCachedHotFeed(cacheKey, result, isDegradedPartial ? 15_000 : HOT_ARTICLES_TTL_MS);
    if (result.articles.length > 0 && !isDegradedPartial) {
      writeHotFeedSwr(over18, result);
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

  const gen = getHotFeedGeneration();
  throwIfAborted(signal);
  if (favorites.length === 0) return null;
  if (CAN_USE_DEMO_SNAPSHOT && shouldUseDemoSnapshot(isNativeApp())) return null;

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

  const isNative = isNativeApp() || (CAN_RUN_EXTENSION_BUILD && isExtensionApp());
  const boardNuserMap = buildBoardNuserMap(hotBoards);

  const newlyCollected: ArticleSummary[] = [];
  const newlyScanned: string[] = [];
  const newlySkippedOver18: string[] = [];
  const newlyFailed: string[] = [];

  if (isNative) {
    const scanController = new AbortController();
    const onOuterAbort = () => scanController.abort();
    signal?.addEventListener('abort', onOuterAbort, { once: true });
    let cursor = 0;
    const worker = async () => {
      while (!scanController.signal.aborted && cursor < missingBoards.length) {
        if (pttHttpCircuit.isOpen()) {
          scanController.abort();
          break;
        }
        const board = missingBoards[cursor++];
        try {
          const query = getBoardHotSearchQuery(board, boardNuserMap, true);
          const page = await fetchBoardPage({
            board,
            query,
            over18,
            refresh: false,
            signal: scanController.signal,
          });
          if (page.requiresOver18) {
            newlySkippedOver18.push(board);
          } else {
            newlyScanned.push(board);
            newlyCollected.push(...page.articles);
          }
        } catch (err) {
          if (isAbortError(err)) {
            if (signal?.aborted) throw err;
            newlyFailed.push(board);
            break;
          }
          const status = extractHttpStatus(err);
          newlyFailed.push(board);
          if (isPttRateLimitStatus(status)) {
            pttHttpCircuit.trip(status);
            scanController.abort();
            break;
          }
        }
      }
    };
    try {
      await Promise.all(
        Array.from({ length: Math.min(HOT_CONCURRENCY, missingBoards.length) }, () => worker()),
      );
    } finally {
      signal?.removeEventListener('abort', onOuterAbort);
    }
    throwIfAborted(signal);
    if (cursor < missingBoards.length && (pttHttpCircuit.isOpen() || scanController.signal.aborted)) {
      for (let i = cursor; i < missingBoards.length; i++) {
        newlyFailed.push(missingBoards[i]);
      }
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
  if (gen === getHotFeedGeneration()) {
    const isDegradedPartial = newlyFailed.length > newlyScanned.length;
    setCachedHotFeed(cacheKey, merged, isDegradedPartial ? 15_000 : HOT_ARTICLES_TTL_MS);
    if (merged.articles.length > 0 && !isDegradedPartial) {
      writeHotFeedSwr(over18, merged);
    }
  }
  return merged;
}

import type { ArticleSummary, HotArticlesResponse } from '../../shared/types';
import { LruTtlCache } from '../../shared/ttlCache';
import { CAN_USE_DEMO_SNAPSHOT, shouldUseDemoSnapshot } from '../lib/demoMode';
import {
  readSwrCache,
  safeStorageGet,
  safeStorageRemove,
  safeStorageSet,
  writeSwrCache,
} from '../lib/safeStorage';
import { isNativeApp } from '../native/pttNative';

const SWR_HOT_ARTICLES_UNIFIED_PREFIX = 'minptt_swr_hotarticles_v2:unified:';
const SWR_HOT_ARTICLES_LEGACY_PREFIX = 'minptt_swr_hotarticles_v1:';
const SWR_MAX_AGE_MS = 24 * 60 * 60_000;
export const HOT_ARTICLES_TTL_MS = 180_000;

const hotFeedCache = new LruTtlCache<string, HotArticlesResponse>({
  maxEntries: 40,
  defaultTtlMs: HOT_ARTICLES_TTL_MS,
});
let hotFeedGeneration = 0;

function getUnifiedSwrKey(over18: boolean): string {
  return `${SWR_HOT_ARTICLES_UNIFIED_PREFIX}over18=${over18 ? 1 : 0}`;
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

function swrRead(key: string): HotArticlesResponse | null {
  const data = readSwrCache<HotArticlesResponse>(key, SWR_MAX_AGE_MS);
  return data && Array.isArray(data.articles) ? data : null;
}

export function getHotFeedGeneration(): number {
  return hotFeedGeneration;
}

export function getCachedHotFeed(key: string): HotArticlesResponse | null {
  return hotFeedCache.get(key) ?? null;
}

export function setCachedHotFeed(
  key: string,
  value: HotArticlesResponse,
  ttlMs = HOT_ARTICLES_TTL_MS,
): void {
  hotFeedCache.set(key, value, ttlMs);
}

export function writeHotFeedSwr(over18: boolean, data: HotArticlesResponse): void {
  writeSwrCache(getUnifiedSwrKey(over18), data);
}

export function clearHotFeedCacheForTests(): void {
  hotFeedGeneration += 1;
  hotFeedCache.clear();
}

export function clearHotFeedSwrCache(): void {
  hotFeedGeneration += 1;
  hotFeedCache.clear();
  for (const swrKey of getHotFeedSwrKeys()) {
    safeStorageRemove(swrKey);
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

  for (const key of Array.from(hotFeedCache.keys())) {
    const remainingTtl = hotFeedCache.getRemainingTtl(key);
    const entry = getCachedHotFeed(key);
    if (!entry || !entry.articles.some(isTarget)) continue;
    hotFeedCache.set(
      key,
      {
        ...entry,
        articles: entry.articles.filter((item) => !isTarget(item)),
      },
      remainingTtl,
    );
  }

  for (const swrKey of getHotFeedSwrKeys()) {
    try {
      const raw = safeStorageGet(swrKey);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as { savedAt?: number; data?: HotArticlesResponse };
      if (!parsed?.data?.articles || !Array.isArray(parsed.data.articles)) continue;
      if (!parsed.data.articles.some(isTarget)) continue;
      safeStorageSet(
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

/**
 * Instant SWR hydrate for the unified Hot Articles pool.
 * Falls back cleanly to legacy v1 cache on first launch after upgrade.
 */
export function getStaleHotArticles(over18 = true): HotArticlesResponse | null {
  if (CAN_USE_DEMO_SNAPSHOT && shouldUseDemoSnapshot(isNativeApp())) return null;
  return (
    swrRead(getUnifiedSwrKey(over18)) ??
    swrRead(`${SWR_HOT_ARTICLES_LEGACY_PREFIX}all:over18=${over18 ? 1 : 0}`)
  );
}

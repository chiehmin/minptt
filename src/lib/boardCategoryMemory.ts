import { parseArticleTimestamp } from '../../shared/aid';
import { HOT_ARTICLES_BOARD, type ArticleSummary } from '../../shared/types';
import {
  BOARD_CATEGORY_SEEDS_UPDATED_AT,
  getBoardCategorySeed,
} from '../data/pttBoardCategorySeeds';
import { safeStorageGet, safeStorageSet } from './safeStorage';

export const BOARD_CATEGORY_MEMORY_STORAGE_KEY = 'minptt_board_categories_v1';
export const BOARD_CATEGORY_DISPLAY_LIMIT = 6;
export const BOARD_CATEGORY_MAX_PER_BOARD = 12;
export const BOARD_CATEGORY_MAX_BOARDS = 80;
export const BOARD_CATEGORY_INITIAL_MIN_SAMPLE = 12;
export const BOARD_CATEGORY_VISIT_DECAY = 0.8;
export const BOARD_CATEGORY_HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000;
export const BOARD_CATEGORY_MAX_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
export const BOARD_CATEGORY_MIN_SCORE = 0.25;
export const BOARD_CATEGORY_STALE_RESULT_AGE_MS = 90 * 24 * 60 * 60 * 1000;

const SEED_BASE_SCORE = 1.5;
const SEED_STEP_SCORE = 0.1;
const MAX_CATEGORY_LENGTH = 24;
const DEFAULT_SEED_UPDATED_AT_MS = (() => {
  const parsed = Date.parse(`${BOARD_CATEGORY_SEEDS_UPDATED_AT}T00:00:00Z`);
  return Number.isFinite(parsed) ? parsed : 0;
})();
const HOT_BOARD_LOWER = HOT_ARTICLES_BOARD.toLowerCase();
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_CATEGORIES = new Set(['__all__', '__boom__', '__hot30__']);

interface BoardCategoryEntry {
  score: number;
  lastSeenAt: number;
}

interface BoardCategoryRecord {
  updatedAt: number;
  lastSig?: string;
  categories: Record<string, BoardCategoryEntry>;
}

interface BoardCategoryStore {
  version: 1;
  boards: Record<string, BoardCategoryRecord>;
}

type CategoryArticleLike = Pick<ArticleSummary, 'category' | 'isDeleted'>;
type TimestampArticleLike = Pick<ArticleSummary, 'id' | 'isDeleted'>;

function sanitizeBoardKey(board: string): string | null {
  const key = board.trim().toLowerCase();
  if (!key || key === HOT_BOARD_LOWER || FORBIDDEN_KEYS.has(key)) return null;
  return key;
}

function sanitizeCategoryLabel(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_CATEGORY_LENGTH ||
    FORBIDDEN_KEYS.has(trimmed) ||
    RESERVED_CATEGORIES.has(trimmed) ||
    trimmed.includes('[') ||
    trimmed.includes(']')
  ) {
    return null;
  }
  return trimmed;
}

function readStore(): BoardCategoryStore {
  const empty: BoardCategoryStore = { version: 1, boards: Object.create(null) };
  const raw = safeStorageGet(BOARD_CATEGORY_MEMORY_STORAGE_KEY);
  if (!raw) return empty;
  try {
    const parsed = JSON.parse(raw) as Partial<BoardCategoryStore> | null;
    if (!parsed || parsed.version !== 1 || !parsed.boards || typeof parsed.boards !== 'object') {
      return empty;
    }
    const boards: Record<string, BoardCategoryRecord> = Object.create(null);
    for (const key of Object.keys(parsed.boards)) {
      const safeKey = sanitizeBoardKey(key);
      if (!safeKey) continue;
      const rec = parsed.boards[key];
      if (!rec || typeof rec !== 'object' || typeof rec.updatedAt !== 'number' || !Number.isFinite(rec.updatedAt)) {
        continue;
      }
      if (!rec.categories || typeof rec.categories !== 'object') continue;
      const categories: Record<string, BoardCategoryEntry> = Object.create(null);
      let count = 0;
      for (const catKey of Object.keys(rec.categories)) {
        const safeCat = sanitizeCategoryLabel(catKey);
        if (!safeCat) continue;
        const entry = rec.categories[catKey];
        if (
          !entry ||
          typeof entry.score !== 'number' ||
          !Number.isFinite(entry.score) ||
          entry.score <= 0 ||
          typeof entry.lastSeenAt !== 'number' ||
          !Number.isFinite(entry.lastSeenAt)
        ) {
          continue;
        }
        categories[safeCat] = { score: entry.score, lastSeenAt: entry.lastSeenAt };
        count += 1;
      }
      if (count > 0) {
        boards[safeKey] = {
          updatedAt: rec.updatedAt,
          ...(typeof rec.lastSig === 'string' ? { lastSig: rec.lastSig } : {}),
          categories,
        };
      }
    }
    return { version: 1, boards };
  } catch {
    return empty;
  }
}

function writeStore(store: BoardCategoryStore): void {
  const keys = Object.keys(store.boards);
  if (keys.length > BOARD_CATEGORY_MAX_BOARDS) {
    keys.sort((a, b) => store.boards[b].updatedAt - store.boards[a].updatedAt);
    const keep = new Set(keys.slice(0, BOARD_CATEGORY_MAX_BOARDS));
    for (const key of keys) {
      if (!keep.has(key)) delete store.boards[key];
    }
  }
  const plainBoards: Record<string, BoardCategoryRecord> = {};
  for (const key of Object.keys(store.boards)) {
    const rec = store.boards[key];
    const plainCats: Record<string, BoardCategoryEntry> = {};
    for (const cat of Object.keys(rec.categories)) {
      plainCats[cat] = rec.categories[cat];
    }
    plainBoards[key] = {
      updatedAt: rec.updatedAt,
      ...(rec.lastSig !== undefined ? { lastSig: rec.lastSig } : {}),
      categories: plainCats,
    };
  }
  safeStorageSet(BOARD_CATEGORY_MEMORY_STORAGE_KEY, JSON.stringify({ version: 1, boards: plainBoards }));
}

function countArticleCategories(articles: ReadonlyArray<CategoryArticleLike>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const a of articles) {
    if (a.isDeleted) continue;
    const cat = sanitizeCategoryLabel(a.category);
    if (!cat) continue;
    counts.set(cat, (counts.get(cat) ?? 0) + 1);
  }
  return counts;
}

function createSeedEntries(boardKey: string, now: number): Record<string, BoardCategoryEntry> {
  const entries: Record<string, BoardCategoryEntry> = Object.create(null);
  const seeds = getBoardCategorySeed(boardKey);
  seeds.forEach((rawCat, idx) => {
    const cat = sanitizeCategoryLabel(rawCat);
    if (!cat) return;
    entries[cat] = {
      score: Math.max(BOARD_CATEGORY_MIN_SCORE, Number((SEED_BASE_SCORE - idx * SEED_STEP_SCORE).toFixed(4))),
      lastSeenAt: now,
    };
  });
  return entries;
}

function decayEntries(
  record: BoardCategoryRecord,
  now: number,
  applyVisitDecay: boolean,
): Record<string, BoardCategoryEntry> {
  const elapsedMs = Math.max(0, now - record.updatedAt);
  const timeFactor = Math.pow(0.5, elapsedMs / BOARD_CATEGORY_HALF_LIFE_MS);
  const factor = timeFactor * (applyVisitDecay ? BOARD_CATEGORY_VISIT_DECAY : 1);
  const next: Record<string, BoardCategoryEntry> = Object.create(null);
  for (const cat of Object.keys(record.categories)) {
    const entry = record.categories[cat];
    if (now - entry.lastSeenAt > BOARD_CATEGORY_MAX_IDLE_MS) continue;
    const score = Number((entry.score * factor).toFixed(4));
    if (score < BOARD_CATEGORY_MIN_SCORE) continue;
    next[cat] = { score, lastSeenAt: entry.lastSeenAt };
  }
  return next;
}

function rankCategories(entries: Record<string, BoardCategoryEntry>, limit: number): string[] {
  return Object.keys(entries)
    .sort((a, b) => {
      const diff = entries[b].score - entries[a].score;
      if (diff !== 0) return diff;
      const seenDiff = entries[b].lastSeenAt - entries[a].lastSeenAt;
      if (seenDiff !== 0) return seenDiff;
      return a.localeCompare(b, 'zh-Hant');
    })
    .slice(0, limit);
}

function trimEntries(
  entries: Record<string, BoardCategoryEntry>,
  maxEntries: number,
): Record<string, BoardCategoryEntry> {
  const ranked = rankCategories(entries, maxEntries);
  const trimmed: Record<string, BoardCategoryEntry> = Object.create(null);
  for (const cat of ranked) {
    trimmed[cat] = entries[cat];
  }
  return trimmed;
}

function buildBatchSignature(articles: ReadonlyArray<CategoryArticleLike & { id?: string }>): string {
  if (articles.length === 0) return '';
  const first = articles[0]?.id ?? '';
  const last = articles[articles.length - 1]?.id ?? '';
  return `${first}:${last}:${articles.length}`;
}

function shouldReseedFromBundle(
  boardKey: string,
  existing: BoardCategoryRecord | undefined,
  decayed: Record<string, BoardCategoryEntry> | null,
  now: number,
  seedUpdatedAtMs: number,
): boolean {
  if (!existing) return true;
  if (getBoardCategorySeed(boardKey).length === 0) return false;
  // All prior entries decayed/expired after long inactivity -> start fresh from the bundled seed
  // rather than leaving an empty record that loses initial chips on sparse index pages.
  if (decayed !== null && Object.keys(decayed).length === 0) return true;
  // Infrequent visitor (>= 1 half-life / 14d since last visit) whose record predates a newer
  // release's rebuilt seed table -> adopt the fresher release seed instead of stale local memory.
  if (
    seedUpdatedAtMs > 0 &&
    seedUpdatedAtMs > existing.updatedAt &&
    now - existing.updatedAt >= BOARD_CATEGORY_HALF_LIFE_MS
  ) {
    return true;
  }
  return false;
}

function mergeObservedEntries(
  boardKey: string,
  existing: BoardCategoryRecord | undefined,
  counts: Map<string, number>,
  now: number,
  applyVisitDecay: boolean,
  seedUpdatedAtMs: number,
): Record<string, BoardCategoryEntry> {
  const decayed = existing ? decayEntries(existing, now, applyVisitDecay) : null;
  const base = shouldReseedFromBundle(boardKey, existing, decayed, now, seedUpdatedAtMs)
    ? createSeedEntries(boardKey, now)
    : decayed ?? Object.create(null);
  for (const [cat, count] of counts.entries()) {
    const prev = base[cat];
    base[cat] = {
      score: Number(((prev?.score ?? 0) + count).toFixed(4)),
      lastSeenAt: now,
    };
  }
  return base;
}

/**
 * Pure read-only preview of a board's ranked categories (combining persisted decayed memory, or
 * curated initial seeds on first visit / stale infrequent return, with the currently visible
 * batch). Never mutates storage.
 */
export function previewBoardCategories(
  board: string,
  articles: ReadonlyArray<CategoryArticleLike>,
  opts?: { now?: number; limit?: number; includeArticles?: boolean; seedUpdatedAtMs?: number },
): string[] {
  const now = opts?.now ?? Date.now();
  const limit = opts?.limit ?? BOARD_CATEGORY_DISPLAY_LIMIT;
  const seedUpdatedAtMs = opts?.seedUpdatedAtMs ?? DEFAULT_SEED_UPDATED_AT_MS;
  const counts = opts?.includeArticles === false ? new Map<string, number>() : countArticleCategories(articles);
  const boardKey = sanitizeBoardKey(board);
  if (!boardKey) {
    const fallback: Record<string, BoardCategoryEntry> = Object.create(null);
    for (const [cat, count] of counts.entries()) {
      fallback[cat] = { score: count, lastSeenAt: now };
    }
    return rankCategories(fallback, limit);
  }
  const store = readStore();
  const existing = Object.prototype.hasOwnProperty.call(store.boards, boardKey)
    ? store.boards[boardKey]
    : undefined;
  const merged = mergeObservedEntries(boardKey, existing, counts, now, false, seedUpdatedAtMs);
  return rankCategories(merged, limit);
}

/**
 * Records a newly loaded board batch into `localStorage` with visit + time decay (seeding major
 * boards on their very first visit, after full idle expiry, or when returning infrequently after a
 * newer release's seed rebuild) and returns the ranked top categories for the visit lock.
 */
export function recordBoardCategories(
  board: string,
  articles: ReadonlyArray<CategoryArticleLike & { id?: string }>,
  opts?: {
    now?: number;
    applyVisitDecay?: boolean;
    force?: boolean;
    batchSig?: string;
    limit?: number;
    seedUpdatedAtMs?: number;
  },
): string[] {
  const now = opts?.now ?? Date.now();
  const limit = opts?.limit ?? BOARD_CATEGORY_DISPLAY_LIMIT;
  const applyVisitDecay = opts?.applyVisitDecay ?? true;
  const seedUpdatedAtMs = opts?.seedUpdatedAtMs ?? DEFAULT_SEED_UPDATED_AT_MS;
  const counts = countArticleCategories(articles);
  const boardKey = sanitizeBoardKey(board);
  if (!boardKey) {
    return previewBoardCategories(board, articles, { now, limit, seedUpdatedAtMs });
  }

  const store = readStore();
  const existing = Object.prototype.hasOwnProperty.call(store.boards, boardKey)
    ? store.boards[boardKey]
    : undefined;
  const sig = opts?.batchSig ?? buildBatchSignature(articles);
  const decayedCheck = existing ? decayEntries(existing, now, false) : null;
  const needsReseed = shouldReseedFromBundle(boardKey, existing, decayedCheck, now, seedUpdatedAtMs);

  if (counts.size === 0) {
    if (!existing || needsReseed) return rankCategories(createSeedEntries(boardKey, now), limit);
    return rankCategories(decayedCheck ?? Object.create(null), limit);
  }

  // Skip double-decaying the exact same cached page when returning within the SWR cache window,
  // unless the record expired or a newer release seed should take over for an infrequent visit.
  if (existing && !opts?.force && !needsReseed && sig && existing.lastSig === sig) {
    return rankCategories(decayedCheck ?? Object.create(null), limit);
  }

  const merged = trimEntries(
    mergeObservedEntries(boardKey, existing, counts, now, applyVisitDecay, seedUpdatedAtMs),
    BOARD_CATEGORY_MAX_PER_BOARD,
  );
  store.boards[boardKey] = {
    updatedAt: now,
    ...(sig ? { lastSig: sig } : {}),
    categories: merged,
  };
  writeStore(store);
  return rankCategories(merged, limit);
}

/**
 * Immediately removes a retired/renamed category from a board's persisted memory (e.g. after a
 * server search returns 0 posts or only stale archived posts older than 90 days).
 */
export function evictRememberedBoardCategory(board: string, category: string): boolean {
  const boardKey = sanitizeBoardKey(board);
  const safeCat = sanitizeCategoryLabel(category);
  if (!boardKey || !safeCat) return false;
  const store = readStore();
  if (!Object.prototype.hasOwnProperty.call(store.boards, boardKey)) return false;
  const rec = store.boards[boardKey];
  if (!Object.prototype.hasOwnProperty.call(rec.categories, safeCat)) return false;
  delete rec.categories[safeCat];
  if (Object.keys(rec.categories).length === 0) {
    delete store.boards[boardKey];
  }
  writeStore(store);
  return true;
}

/**
 * Returns true when a server category search yielded zero non-deleted posts, or when every post
 * with a parseable PTT timestamp is older than `BOARD_CATEGORY_STALE_RESULT_AGE_MS` (90 days).
 */
export function areSearchResultsStaleOrEmpty(
  articles: ReadonlyArray<TimestampArticleLike>,
  now = Date.now(),
): boolean {
  let nonDeletedCount = 0;
  let newestTsMs: number | null = null;
  for (const a of articles) {
    if (a.isDeleted) continue;
    nonDeletedCount += 1;
    const tsSec = parseArticleTimestamp(a.id);
    if (tsSec !== null) {
      const tsMs = tsSec * 1000;
      if (newestTsMs === null || tsMs > newestTsMs) {
        newestTsMs = tsMs;
      }
    }
  }
  if (nonDeletedCount === 0) return true;
  if (newestTsMs === null) return false;
  return now - newestTsMs > BOARD_CATEGORY_STALE_RESULT_AGE_MS;
}

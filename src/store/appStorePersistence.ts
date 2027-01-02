import { flattenFavoriteBoards, HOT_ARTICLES_BOARD, type ArticleDetail } from '../../shared/types';
import { isValidBoardName, parseArticleTimestamp } from '../../shared/aid';
import { CAN_RUN_EXTENSION_BUILD, IS_EXTENSION_BUILD, isExtensionApp } from '../native/extensionEnv';
import {
  clampFontScale,
  DEFAULT_BOARD_PUSH_THRESHOLD,
  DEFAULT_FONT_SCALE,
  legacyFontSizeToScale,
  MAX_BOARD_PUSH_THRESHOLD_ENTRIES,
  MAX_BOARD_PUSH_THRESHOLD,
  MIN_BOARD_PUSH_THRESHOLD,
  scaleToLegacyFontSize,
  type AppSettings,
  type AppTheme,
  type BoardLatestArticleRef,
  type BoardReadWatermark,
  type BookmarkedArticle,
  type FontSizeScale,
  type HotFeedLayout,
  type HotGroupSort,
  type LayoutMode,
  type PersistedState,
  type PushColorStyle,
  type ReaderDockSide,
  type ReaderWidth,
  type ReadTitleStyle,
  type ReadingHistoryEntry,
  type StartupPage,
} from './appStoreTypes';
import { sanitizeFavoriteTree } from './favoriteTreeOps';

export const STORAGE_KEY = 'minptt_state_v1';
export const THEME_STORAGE_KEY = 'minptt_theme_v1';
export const LAST_VISITED_BOARD_STORAGE_KEY = 'minptt_last_board_v1';
export const LAST_READ_FLOORS_STORAGE_KEY = 'minptt_read_floors_v1';
export const MAX_BLOCKED_AUTHORS = 500;
export const MAX_BLOCKED_KEYWORDS = 200;
export const MAX_BLOCKED_BOARDS = 200;
export const MAX_READ_PUSH_SCORES = 600;
export const TRIMMED_READ_PUSH_SCORES = 400;

export const FORBIDDEN_MAP_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Normalizes a numeric score onto `www.ptt.cc`'s `.nrec` display bucket scale
 * (matching `parsePushScore` in `shared/pttParserCore.ts`):
 * `>= 100` -> `100` (`爆`), `1..99` -> exact, `-9..0` -> `0` (blank),
 * `-99..-10` -> `-10..-90` (`X1..X9`), `<= -100` -> `-100` (`XX`).
 */
export function normalizePushScoreBucket(score: number): number {
  if (!Number.isFinite(score)) return 0;
  const n = Math.trunc(score);
  if (n >= 100) return 100;
  if (n > 0) return n;
  if (n <= -100) return -100;
  if (n <= -10) return -Math.floor(Math.abs(n) / 10) * 10;
  return 0;
}

/**
 * Returns `false` when an `ArticleDetail` cannot reliably represent the list's `.nrec` baseline
 * (e.g. oversized post truncated by `www.ptt.cc`, or a `CONFIG_NEST` post missing `#article-rating`).
 */
export function hasReliableDetailPushScore(
  detail: Pick<ArticleDetail, 'commentMode' | 'rating' | 'truncatedWarning'>,
): boolean {
  return !detail.truncatedWarning && !(detail.commentMode === 'nest' && !detail.rating);
}

/**
 * Extracts the `.nrec`-comparable push-score bucket from a parsed `ArticleDetail`.
 * Uses `rating.score` on `CONFIG_NEST` articles (mirroring `isArticleLikelyStale`).
 */
export function getDetailPushScoreBucket(
  detail: Pick<ArticleDetail, 'commentMode' | 'rating' | 'stats'>,
): number {
  if (detail.commentMode === 'nest') {
    return normalizePushScoreBucket(detail.rating?.score ?? 0);
  }
  return normalizePushScoreBucket(detail.stats.score);
}

/**
 * Sanitizes and normalizes a persisted `readPushScores` map (`0` and negative buckets are valid).
 */
export function normalizeReadPushScoresMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const into = Object.create(null) as Record<string, number>;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const sep = k.indexOf(':');
    const key = sep > 0 ? `${k.slice(0, sep).toLowerCase()}:${k.slice(sep + 1)}` : k;
    if (!key || FORBIDDEN_MAP_KEYS.has(key)) continue;
    const bucket = normalizePushScoreBucket(v);
    if (Object.hasOwn(into, key)) {
      into[key] = Math.max(into[key], bucket);
    } else {
      into[key] = bucket;
    }
  }
  const entries = Object.entries(into);
  return Object.fromEntries(
    entries.length > MAX_READ_PUSH_SCORES ? entries.slice(-TRIMMED_READ_PUSH_SCORES) : entries,
  );
}

/**
 * Computes the compact new-push badge text (`+3`, `+99+`, or `新推`) for an already-read article row
 * using zero-request `.nrec` bucket growth and any already-fetched tracked-thread unread count.
 * Returns `undefined` when unread, selected, deleted, unchanged, or when booed deeper without
 * tracked unread pushes.
 */
export function formatArticleNewPushBadge(opts: {
  read: boolean;
  isDeleted?: boolean;
  selected?: boolean;
  currentPushScore: number;
  seenPushScore?: number;
  trackedUnreadCount?: number;
}): string | undefined {
  const { read, isDeleted = false, selected = false, currentPushScore, seenPushScore, trackedUnreadCount } = opts;
  if (!read || isDeleted || selected) return undefined;

  const tracked =
    typeof trackedUnreadCount === 'number' && Number.isFinite(trackedUnreadCount) && trackedUnreadCount > 0
      ? Math.floor(trackedUnreadCount)
      : 0;

  let nrecDelta = 0;
  let nrecOverflow = false;
  let minNrecDelta = 0;
  if (
    typeof currentPushScore === 'number' &&
    Number.isFinite(currentPushScore) &&
    typeof seenPushScore === 'number' &&
    Number.isFinite(seenPushScore)
  ) {
    const cur = normalizePushScoreBucket(currentPushScore);
    const seen = normalizePushScoreBucket(seenPushScore);
    if (cur > seen) {
      if (seen >= 0 && cur < 100) {
        nrecDelta = cur - seen;
      } else {
        // Climbed into `爆` (>=100) or out of a coarse 10-wide `X1..XX` bucket.
        // Compute the guaranteed lower bound across bucket intervals: `seen` is its bucket max,
        // while `cur`'s bucket min is `100` (`爆`), `cur` (`1..99`), or `cur - 9` (`-9..0` & `X1..X9`).
        const curMin = cur === 100 ? 100 : cur > 0 ? cur : cur - 9;
        minNrecDelta = Math.max(1, curMin - seen);
        nrecOverflow = true;
      }
    }
  }

  if (nrecOverflow) {
    if (tracked >= minNrecDelta) {
      return tracked > 99 ? '+99+' : `+${tracked}`;
    }
    return '新推';
  }
  const exactCount = Math.max(tracked, nrecDelta);
  if (exactCount > 0) {
    return exactCount > 99 ? '+99+' : `+${exactCount}`;
  }
  return undefined;
}

/** Formats natural Traditional Chinese screen-reader wording for a `+N` / `+99+` / `新推` pill. */
export function formatArticleNewPushSrLabel(badge: string): string {
  if (badge === '新推') return '有新推文';
  if (badge === '+99+') return '有超過 99 則新推文';
  if (badge.startsWith('+')) return `有 ${badge.slice(1)} 則新推文`;
  return `有新推文 ${badge}`;
}

export function normalizeFloorMap(raw: unknown, into: Record<string, number>): void {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue;
    const sep = k.indexOf(':');
    const key = sep > 0 ? `${k.slice(0, sep).toLowerCase()}:${k.slice(sep + 1)}` : k;
    if (FORBIDDEN_MAP_KEYS.has(key)) continue;
    const prev = Object.hasOwn(into, key) ? into[key] : 0;
    into[key] = Math.max(prev, v);
  }
}

export function readLastVisitedBoard(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LAST_VISITED_BOARD_STORAGE_KEY)?.trim() ?? '';
    if (
      !raw ||
      raw === '.' ||
      raw === '..' ||
      raw === '_hot' ||
      raw === HOT_ARTICLES_BOARD ||
      !isValidBoardName(raw)
    ) {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

export function writeLastVisitedBoard(board: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = board?.trim() ?? '';
    if (
      !clean ||
      clean === '.' ||
      clean === '..' ||
      clean === '_hot' ||
      clean === HOT_ARTICLES_BOARD ||
      !isValidBoardName(clean)
    ) {
      return;
    }
    window.localStorage.setItem(LAST_VISITED_BOARD_STORAGE_KEY, clean);
  } catch {
    // Ignore storage quota/privacy mode failures
  }
}

export const DEFAULT_FAVORITES = [
  'Gossiping',
  'C_Chat',
  'Stock',
  'Tech_Job',
  'Lifeismoney',
  'NBA',
  'Baseball',
  'iOS',
  'MobileComm',
  'Beauty',
  'Soft_Job',
];

export const DEFAULT_STATE: PersistedState = {
  favorites: DEFAULT_FAVORITES,
  pttFavorites: null,
  pttFavoritesOwner: null,
  pttFavoriteTree: null,
  bookmarks: [],
  history: [],
  readIds: {},
  readPushScores: {},
  boardReadWatermarks: {},
  boardLatestRead: {},
  lastReadFloors: {},
  blockedAuthors: [],
  blockedKeywords: [],
  blockedBoards: [],
  hiddenArticleKeys: [],
  hiddenPushKeys: [],
  settings: {
    theme: 'dark',
    fontSize: 'md',
    fontScale: DEFAULT_FONT_SCALE,
    articleFontScale: null,
    pushColorStyle: 'modern',
    readerDockSide: 'right',
    readerWidth: 'standard',
    layoutMode: 'auto',
    readTitleStyle: 'distinct',
    hideHotThumbnails: false,
    showBoardUnreadIndicator: false,
    showArticleNewPushIndicator: true,
    autoLoadImages: true,
    showLinkPreviews: import.meta.env.VITE_EXTENSION_BUILD !== '1',
    mergeConsecutivePushes: true,
    highlightSameIpPushes: false,
    autoTrackPosts: true,
    autoTrackPushes: true,
    notifyTrackedUpdates: true,
    dailyAutoLogin: false,
    reverseArticleList: false,
    over18Confirmed: false,
    pwaBannerDismissed: false,
    appendPostSignature: true,
    hotFeedLayout: 'by-board',
    hotGroupSort: 'hot',
    startupPage: 'hot',
    boardPushThresholds: {},
  },
};

export function sanitizeBoardPushThresholds(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries: Array<[string, number]> = [];
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const clean = key.trim().toLowerCase();
    if (!clean || FORBIDDEN_MAP_KEYS.has(clean)) continue;
    const num = typeof val === 'number' ? val : Number(val);
    if (!Number.isFinite(num)) continue;
    const clamped = Math.max(
      MIN_BOARD_PUSH_THRESHOLD,
      Math.min(MAX_BOARD_PUSH_THRESHOLD, Math.round(num)),
    );
    if (clamped === DEFAULT_BOARD_PUSH_THRESHOLD) continue;
    entries.push([clean, clamped]);
  }
  const trimmed =
    entries.length > MAX_BOARD_PUSH_THRESHOLD_ENTRIES
      ? entries.slice(-MAX_BOARD_PUSH_THRESHOLD_ENTRIES)
      : entries;
  return Object.fromEntries(trimmed);
}

export function dedupeCaseInsensitive(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(clean);
  }
  return out;
}

export function makeArticleKey(board: string, id: string): string {
  return `${board.toLowerCase()}:${id}`;
}

/** Normalizes a `board:articleId` key so the board prefix matches `makeArticleKey` casing. */
export function normalizeArticleKey(raw: string): string {
  const sep = raw.indexOf(':');
  return sep > 0 ? makeArticleKey(raw.slice(0, sep), raw.slice(sep + 1)) : raw;
}

export function makePushKey(board: string, id: string, floor: number): string {
  return `${board.toLowerCase()}:${id}:${floor}`;
}

export const MAX_BOARD_READ_WATERMARKS = 300;

export function normalizeArticleId(id: string): string {
  return id.replace(/\.html$/i, '').trim();
}

export function isCoveredByReadWatermark(
  watermarks: Record<string, BoardReadWatermark>,
  board: string,
  id: string,
): boolean {
  const boardLower = board.toLowerCase();
  if (FORBIDDEN_MAP_KEYS.has(boardLower) || !Object.hasOwn(watermarks, boardLower)) return false;
  const wm = watermarks[boardLower];
  if (!wm) return false;
  const cleanId = normalizeArticleId(id);
  if (!cleanId) return false;
  if (cleanId === wm.id) return true;
  const ts = parseArticleTimestamp(cleanId);
  if (ts === null) return false;
  if (ts < wm.ts) return true;
  if (ts > wm.ts) return false;
  return cleanId <= wm.id;
}

export function sanitizeBoardReadWatermarks(raw: unknown): Record<string, BoardReadWatermark> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries: Array<[string, BoardReadWatermark]> = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const boardLower = k.trim().toLowerCase();
    if (!boardLower || FORBIDDEN_MAP_KEYS.has(boardLower) || !v || typeof v !== 'object') continue;
    const rec = v as { ts?: unknown; id?: unknown };
    const cleanId = typeof rec.id === 'string' ? normalizeArticleId(rec.id) : '';
    const parsedTs = cleanId ? parseArticleTimestamp(cleanId) : null;
    const ts =
      parsedTs ?? (typeof rec.ts === 'number' && Number.isFinite(rec.ts) && rec.ts > 0 ? Math.trunc(rec.ts) : null);
    if (!cleanId || ts === null) continue;
    entries.push([boardLower, { ts, id: cleanId }]);
  }
  const trimmed =
    entries.length > MAX_BOARD_READ_WATERMARKS
      ? entries.slice(-MAX_BOARD_READ_WATERMARKS)
      : entries;
  return Object.fromEntries(trimmed);
}

export function advanceBoardLatestReadMap(
  prevMap: Record<string, BoardReadWatermark>,
  board: string,
  id: string,
): Record<string, BoardReadWatermark> {
  const boardLower = board.trim().toLowerCase();
  const cleanId = normalizeArticleId(id);
  const ts = parseArticleTimestamp(cleanId);
  if (!boardLower || FORBIDDEN_MAP_KEYS.has(boardLower) || !cleanId || ts === null) {
    return prevMap;
  }
  const cur = Object.hasOwn(prevMap, boardLower) ? prevMap[boardLower] : undefined;
  if (cur) {
    if (cur.ts > ts) return prevMap;
    if (cur.ts === ts && cur.id === cleanId) return prevMap;
  }
  const next = { ...prevMap };
  delete next[boardLower];
  const entries = Object.entries(next);
  const trimmed =
    entries.length >= MAX_BOARD_READ_WATERMARKS
      ? Object.fromEntries(entries.slice(-(MAX_BOARD_READ_WATERMARKS - 1)))
      : next;
  trimmed[boardLower] = { ts, id: cleanId };
  return trimmed;
}

export function seedBoardLatestRead(
  rawBoardLatestRead: unknown,
  watermarks: Record<string, BoardReadWatermark>,
  readIds: Record<string, number>,
  history: readonly ReadingHistoryEntry[],
): Record<string, BoardReadWatermark> {
  let merged = sanitizeBoardReadWatermarks(rawBoardLatestRead);
  for (const [boardLower, wm] of Object.entries(watermarks)) {
    merged = advanceBoardLatestReadMap(merged, boardLower, wm.id);
  }
  for (const key of Object.keys(readIds)) {
    const colonIdx = key.indexOf(':');
    if (colonIdx <= 0) continue;
    const boardLower = key.slice(0, colonIdx);
    const id = key.slice(colonIdx + 1);
    merged = advanceBoardLatestReadMap(merged, boardLower, id);
  }
  // Only migrate history into boardLatestRead on one-time upgrades where `boardLatestRead`
  // has never been persisted; afterwards, preserve explicit rewinds from `markBoardReadUpTo`.
  if (rawBoardLatestRead === undefined) {
    for (const item of history) {
      merged = advanceBoardLatestReadMap(merged, item.board, item.id);
    }
  }
  return merged;
}

export function isBoardLatestArticleUnread(
  board: string,
  latest: BoardLatestArticleRef | null | undefined,
  readIds: Record<string, number>,
  boardReadWatermarks: Record<string, BoardReadWatermark>,
  boardLatestRead: Record<string, BoardReadWatermark>,
): boolean {
  if (!latest) return false;
  const boardLower = board.trim().toLowerCase();
  const cleanId = normalizeArticleId(latest.id);
  if (!boardLower || FORBIDDEN_MAP_KEYS.has(boardLower) || !cleanId) return false;
  if (Boolean(readIds[makeArticleKey(boardLower, cleanId)])) return false;
  if (isCoveredByReadWatermark(boardReadWatermarks, boardLower, cleanId)) return false;
  const maxRead = Object.hasOwn(boardLatestRead, boardLower) ? boardLatestRead[boardLower] : undefined;
  if (maxRead) {
    if (latest.ts < maxRead.ts) return false;
    if (latest.ts === maxRead.ts && cleanId === maxRead.id) return false;
  }
  return true;
}

export const MAX_HIDDEN_CONTENT_KEYS = 500;

export function sanitizeHiddenKeys(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_HIDDEN_CONTENT_KEYS) break;
  }
  return out;
}

export const VALID_THEMES = new Set<AppTheme>(['dark', 'oled', 'light']);
export const VALID_FONT_SIZES = new Set<FontSizeScale>(['sm', 'md', 'lg', 'xl']);
export const VALID_PUSH_COLOR_STYLES = new Set<PushColorStyle>(['modern', 'classic']);
export const VALID_READER_DOCK_SIDES = new Set<ReaderDockSide>(['right', 'left']);
export const VALID_READER_WIDTHS = new Set<ReaderWidth>(['standard', 'wide', 'full']);
export const VALID_LAYOUT_MODES = new Set<LayoutMode>(['auto', 'single']);
export const VALID_READ_TITLE_STYLES = new Set<ReadTitleStyle>(['distinct', 'subtle']);
export const VALID_HOT_FEED_LAYOUTS = new Set<HotFeedLayout>(['mixed', 'by-board']);
export const VALID_HOT_GROUP_SORTS = new Set<HotGroupSort>(['hot', 'favorites', 'popularity']);
export const VALID_STARTUP_PAGES = new Set<StartupPage>(['hot', 'favorites', 'hot_boards', 'last_board']);

export function sanitizeBookmarks(raw: unknown): BookmarkedArticle[] {
  if (!Array.isArray(raw)) return [];
  const out: BookmarkedArticle[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const board = typeof rec.board === 'string' ? rec.board.trim() : '';
    if (!id || !board) continue;
    const dedupeKey = `${board.toLowerCase()}:${id}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      id,
      board,
      title: typeof rec.title === 'string' ? rec.title : '',
      author: typeof rec.author === 'string' ? rec.author : '',
      date: typeof rec.date === 'string' ? rec.date : '',
      savedAt: typeof rec.savedAt === 'number' && Number.isFinite(rec.savedAt) ? rec.savedAt : 0,
    });
    if (out.length >= 200) break;
  }
  return out;
}

export function sanitizeHistory(raw: unknown): ReadingHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: ReadingHistoryEntry[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const board = typeof rec.board === 'string' ? rec.board.trim() : '';
    if (!id || !board) continue;
    const dedupeKey = `${board.toLowerCase()}:${id}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      id,
      board,
      title: typeof rec.title === 'string' ? rec.title : '',
      author: typeof rec.author === 'string' ? rec.author : '',
      date: typeof rec.date === 'string' ? rec.date : '',
      visitedAt:
        typeof rec.visitedAt === 'number' && Number.isFinite(rec.visitedAt) ? rec.visitedAt : 0,
    });
    if (out.length >= 100) break;
  }
  return out;
}

export function persistStateToStorage(stateToSave: PersistedState): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stateToSave));
    return true;
  } catch {
    // QuotaExceededError recovery: evict expendable SWR cache keys and retry once.
    try {
      const swrKeys: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith('minptt_swr_')) {
          swrKeys.push(k);
        }
      }
      for (const k of swrKeys) {
        window.localStorage.removeItem(k);
      }
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stateToSave));
      return true;
    } catch {
      try {
        const compact: PersistedState = {
          ...stateToSave,
          history: stateToSave.history.slice(0, 30),
          readIds: Object.fromEntries(Object.entries(stateToSave.readIds).slice(-120)),
          readPushScores: Object.fromEntries(Object.entries(stateToSave.readPushScores).slice(-120)),
          lastReadFloors: Object.fromEntries(
            Object.entries(stateToSave.lastReadFloors).slice(-80),
          ),
        };
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(compact));
        return true;
      } catch {
        return false;
      }
    }
  }
}

function getDefaultState(): PersistedState {
  if (!CAN_RUN_EXTENSION_BUILD || IS_EXTENSION_BUILD || !isExtensionApp()) {
    return DEFAULT_STATE;
  }
  return {
    ...DEFAULT_STATE,
    settings: { ...DEFAULT_STATE.settings, showLinkPreviews: false },
  };
}

export function loadState(): PersistedState {
  const defaultState = getDefaultState();
  try {
    let sidecarFloors: unknown = null;
    try {
      const sidecarFloorsRaw = window.localStorage.getItem(LAST_READ_FLOORS_STORAGE_KEY);
      sidecarFloors = sidecarFloorsRaw ? (JSON.parse(sidecarFloorsRaw) as unknown) : null;
    } catch {
      // Corrupt sidecar floors must never discard the main minptt_state_v1 payload
      sidecarFloors = null;
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      if (!sidecarFloors) return defaultState;
      const onlyFloors = Object.create(null) as Record<string, number>;
      normalizeFloorMap(sidecarFloors, onlyFloors);
      const entries = Object.entries(onlyFloors);
      return {
        ...defaultState,
        lastReadFloors: Object.fromEntries(entries.length > 350 ? entries.slice(-240) : entries),
      };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedState> | null;
    if (!parsed || typeof parsed !== 'object') return defaultState;

    // Normalize legacy mixed-case readIds keys to lowercase board keys
    const normalizedReadIds = Object.create(null) as Record<string, number>;
    if (parsed.readIds && typeof parsed.readIds === 'object' && !Array.isArray(parsed.readIds)) {
      for (const [k, v] of Object.entries(parsed.readIds)) {
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        const sep = k.indexOf(':');
        const key = sep > 0 ? `${k.slice(0, sep).toLowerCase()}:${k.slice(sep + 1)}` : k;
        if (FORBIDDEN_MAP_KEYS.has(key)) continue;
        const prev = Object.hasOwn(normalizedReadIds, key) ? normalizedReadIds[key] : 0;
        normalizedReadIds[key] = Math.max(prev, v);
      }
    }
    const readEntries = Object.entries(normalizedReadIds);
    const cappedReadIds = Object.fromEntries(
      readEntries.length > 600 ? readEntries.slice(-400) : readEntries,
    );

    const normalizedFloors = Object.create(null) as Record<string, number>;
    normalizeFloorMap(parsed.lastReadFloors, normalizedFloors);
    normalizeFloorMap(sidecarFloors, normalizedFloors);
    const floorEntries = Object.entries(normalizedFloors);
    const cappedFloors = Object.fromEntries(
      floorEntries.length > 350 ? floorEntries.slice(-240) : floorEntries,
    );

    const rawPttOwner =
      typeof parsed.pttFavoritesOwner === 'string' && parsed.pttFavoritesOwner.trim().length > 0
        ? parsed.pttFavoritesOwner.trim()
        : null;
    const pttFavorites =
      rawPttOwner && Array.isArray(parsed.pttFavorites)
        ? dedupeCaseInsensitive(parsed.pttFavorites)
        : null;
    const pttFavoritesOwner = pttFavorites !== null ? rawPttOwner : null;
    const pttFavoriteTree =
      pttFavorites !== null && Array.isArray(parsed.pttFavoriteTree)
        ? sanitizeFavoriteTree(parsed.pttFavoriteTree)
        : null;
    const resolvedPttFavorites =
      pttFavoriteTree !== null
        ? dedupeCaseInsensitive(flattenFavoriteBoards(pttFavoriteTree))
        : pttFavorites;

    const rawSettings: Partial<Record<keyof AppSettings, unknown>> =
      parsed.settings && typeof parsed.settings === 'object'
        ? (parsed.settings as Partial<Record<keyof AppSettings, unknown>>)
        : {};

    const rawLegacyFontSize = VALID_FONT_SIZES.has(rawSettings.fontSize as FontSizeScale)
      ? (rawSettings.fontSize as FontSizeScale)
      : null;
    let resolvedFontScale: number;
    let resolvedFontSize: FontSizeScale;
    if (typeof rawSettings.fontScale === 'number' && Number.isFinite(rawSettings.fontScale)) {
      resolvedFontScale = clampFontScale(rawSettings.fontScale);
      const derivedFontSize = scaleToLegacyFontSize(resolvedFontScale);
      resolvedFontSize = derivedFontSize;
    } else if (rawLegacyFontSize !== null) {
      resolvedFontScale = legacyFontSizeToScale(rawLegacyFontSize);
      resolvedFontSize = rawLegacyFontSize;
    } else {
      resolvedFontScale = DEFAULT_FONT_SCALE;
      resolvedFontSize = DEFAULT_STATE.settings.fontSize;
    }

    const resolvedArticleFontScale =
      typeof rawSettings.articleFontScale === 'number' &&
      Number.isFinite(rawSettings.articleFontScale)
        ? clampFontScale(rawSettings.articleFontScale)
        : null;

    const resolvedPushColorStyle = VALID_PUSH_COLOR_STYLES.has(
      rawSettings.pushColorStyle as PushColorStyle,
    )
      ? (rawSettings.pushColorStyle as PushColorStyle)
      : DEFAULT_STATE.settings.pushColorStyle;

    const resolvedReaderDockSide = VALID_READER_DOCK_SIDES.has(
      rawSettings.readerDockSide as ReaderDockSide,
    )
      ? (rawSettings.readerDockSide as ReaderDockSide)
      : DEFAULT_STATE.settings.readerDockSide;

    const resolvedReaderWidth = VALID_READER_WIDTHS.has(rawSettings.readerWidth as ReaderWidth)
      ? (rawSettings.readerWidth as ReaderWidth)
      : DEFAULT_STATE.settings.readerWidth;

    const resolvedLayoutMode = VALID_LAYOUT_MODES.has(rawSettings.layoutMode as LayoutMode)
      ? (rawSettings.layoutMode as LayoutMode)
      : DEFAULT_STATE.settings.layoutMode;

    const legacySettings = rawSettings as Record<string, unknown>;
    const resolvedHideHotThumbnails =
      typeof rawSettings.hideHotThumbnails === 'boolean'
        ? rawSettings.hideHotThumbnails
        : legacySettings.listDensity === 'ultra' && legacySettings.hideHotThumbnailsInUltra !== false
          ? true
          : DEFAULT_STATE.settings.hideHotThumbnails;

    const sanitizedHistory = sanitizeHistory(parsed.history);
    const sanitizedWatermarks = sanitizeBoardReadWatermarks(parsed.boardReadWatermarks);
    const seededBoardLatestRead = seedBoardLatestRead(
      parsed.boardLatestRead,
      sanitizedWatermarks,
      cappedReadIds,
      sanitizedHistory,
    );

    return {
      favorites: Array.isArray(parsed.favorites)
        ? dedupeCaseInsensitive(parsed.favorites)
        : DEFAULT_FAVORITES,
      pttFavorites: resolvedPttFavorites,
      pttFavoritesOwner,
      pttFavoriteTree,
      bookmarks: sanitizeBookmarks(parsed.bookmarks),
      history: sanitizedHistory,
      readIds: cappedReadIds,
      readPushScores: normalizeReadPushScoresMap(parsed.readPushScores),
      boardReadWatermarks: sanitizedWatermarks,
      boardLatestRead: seededBoardLatestRead,
      lastReadFloors: cappedFloors,
      blockedAuthors: dedupeCaseInsensitive(parsed.blockedAuthors).slice(0, MAX_BLOCKED_AUTHORS),
      blockedKeywords: dedupeCaseInsensitive(parsed.blockedKeywords).slice(0, MAX_BLOCKED_KEYWORDS),
      blockedBoards: dedupeCaseInsensitive(parsed.blockedBoards)
        .filter((b) => isValidBoardName(b))
        .slice(0, MAX_BLOCKED_BOARDS),
      hiddenArticleKeys: sanitizeHiddenKeys(parsed.hiddenArticleKeys),
      hiddenPushKeys: sanitizeHiddenKeys(parsed.hiddenPushKeys),
      settings: {
        theme: VALID_THEMES.has(rawSettings.theme as AppTheme)
          ? (rawSettings.theme as AppTheme)
          : DEFAULT_STATE.settings.theme,
        fontSize: resolvedFontSize,
        fontScale: resolvedFontScale,
        articleFontScale: resolvedArticleFontScale,
        pushColorStyle: resolvedPushColorStyle,
        readerDockSide: resolvedReaderDockSide,
        readerWidth: resolvedReaderWidth,
        layoutMode: resolvedLayoutMode,
        readTitleStyle: VALID_READ_TITLE_STYLES.has(rawSettings.readTitleStyle as ReadTitleStyle)
          ? (rawSettings.readTitleStyle as ReadTitleStyle)
          : DEFAULT_STATE.settings.readTitleStyle,
        hideHotThumbnails: resolvedHideHotThumbnails,
        showBoardUnreadIndicator:
          typeof rawSettings.showBoardUnreadIndicator === 'boolean'
            ? rawSettings.showBoardUnreadIndicator
            : DEFAULT_STATE.settings.showBoardUnreadIndicator,
        showArticleNewPushIndicator:
          typeof rawSettings.showArticleNewPushIndicator === 'boolean'
            ? rawSettings.showArticleNewPushIndicator
            : DEFAULT_STATE.settings.showArticleNewPushIndicator,
        autoLoadImages:
          typeof rawSettings.autoLoadImages === 'boolean'
            ? rawSettings.autoLoadImages
            : DEFAULT_STATE.settings.autoLoadImages,
        showLinkPreviews:
          typeof rawSettings.showLinkPreviews === 'boolean'
            ? rawSettings.showLinkPreviews
            : !IS_EXTENSION_BUILD &&
                !(CAN_RUN_EXTENSION_BUILD && isExtensionApp()) &&
                typeof rawSettings.autoLoadImages === 'boolean'
              ? rawSettings.autoLoadImages
              : DEFAULT_STATE.settings.showLinkPreviews &&
                !(CAN_RUN_EXTENSION_BUILD && isExtensionApp()),
        mergeConsecutivePushes:
          typeof rawSettings.mergeConsecutivePushes === 'boolean'
            ? rawSettings.mergeConsecutivePushes
            : DEFAULT_STATE.settings.mergeConsecutivePushes,
        highlightSameIpPushes:
          typeof rawSettings.highlightSameIpPushes === 'boolean'
            ? rawSettings.highlightSameIpPushes
            : DEFAULT_STATE.settings.highlightSameIpPushes,
        autoTrackPosts:
          typeof rawSettings.autoTrackPosts === 'boolean'
            ? rawSettings.autoTrackPosts
            : DEFAULT_STATE.settings.autoTrackPosts,
        autoTrackPushes:
          typeof rawSettings.autoTrackPushes === 'boolean'
            ? rawSettings.autoTrackPushes
            : DEFAULT_STATE.settings.autoTrackPushes,
        notifyTrackedUpdates:
          typeof rawSettings.notifyTrackedUpdates === 'boolean'
            ? rawSettings.notifyTrackedUpdates
            : DEFAULT_STATE.settings.notifyTrackedUpdates,
        dailyAutoLogin:
          typeof rawSettings.dailyAutoLogin === 'boolean'
            ? rawSettings.dailyAutoLogin
            : DEFAULT_STATE.settings.dailyAutoLogin,
        reverseArticleList:
          typeof rawSettings.reverseArticleList === 'boolean'
            ? rawSettings.reverseArticleList
            : DEFAULT_STATE.settings.reverseArticleList,
        over18Confirmed:
          typeof rawSettings.over18Confirmed === 'boolean'
            ? rawSettings.over18Confirmed
            : DEFAULT_STATE.settings.over18Confirmed,
        pwaBannerDismissed:
          typeof rawSettings.pwaBannerDismissed === 'boolean'
            ? rawSettings.pwaBannerDismissed
            : DEFAULT_STATE.settings.pwaBannerDismissed,
        appendPostSignature:
          typeof rawSettings.appendPostSignature === 'boolean'
            ? rawSettings.appendPostSignature
            : DEFAULT_STATE.settings.appendPostSignature,
        hotFeedLayout: VALID_HOT_FEED_LAYOUTS.has(rawSettings.hotFeedLayout as HotFeedLayout)
          ? (rawSettings.hotFeedLayout as HotFeedLayout)
          : DEFAULT_STATE.settings.hotFeedLayout,
        hotGroupSort: VALID_HOT_GROUP_SORTS.has(rawSettings.hotGroupSort as HotGroupSort)
          ? (rawSettings.hotGroupSort as HotGroupSort)
          : DEFAULT_STATE.settings.hotGroupSort,
        startupPage: VALID_STARTUP_PAGES.has(rawSettings.startupPage as StartupPage)
          ? (rawSettings.startupPage as StartupPage)
          : DEFAULT_STATE.settings.startupPage,
        boardPushThresholds: sanitizeBoardPushThresholds(rawSettings.boardPushThresholds),
      },
    };
  } catch {
    return defaultState;
  }
}

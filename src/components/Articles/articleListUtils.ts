import { useCallback } from 'react';
import type { ArticleSummary } from '../../../shared/types';
import { articleIdToAid, extractTitleParts } from '../../../shared/aid';
import type { FontSizeScale } from '../../store/useAppStore';
import {
  DEFAULT_LONG_PRESS_DELAY_MS,
  DEFAULT_LONG_PRESS_MOVE_THRESHOLD_PX,
  useLongPress,
} from '../../hooks/useLongPress';
import { LIST_META_FONT_CLASS } from '../../lib/pushColorClasses';

export const LONG_PRESS_DELAY_MS = DEFAULT_LONG_PRESS_DELAY_MS;
export const LONG_PRESS_MOVE_THRESHOLD_PX = DEFAULT_LONG_PRESS_MOVE_THRESHOLD_PX;
export const HOT_GROUP_INITIAL_LIMIT = 4;
export const LIST_SKELETON_ROWS: ReadonlyArray<readonly [string, string]> = [
  ['84%', '34%'],
  ['66%', '28%'],
  ['92%', '40%'],
  ['74%', '30%'],
  ['88%', '26%'],
  ['60%', '36%'],
  ['80%', '32%'],
  ['70%', '28%'],
  ['86%', '34%'],
];

export function resolveDeletableArticleAid(
  article: Pick<ArticleSummary, 'id' | 'aid' | 'author' | 'isDeleted'>,
  isAuthenticated: boolean,
  username: string | null,
): string | null {
  if (article.isDeleted || !isAuthenticated || !username) return null;
  const userLower = username.trim().toLowerCase();
  const authorLower = article.author.trim().toLowerCase();
  if (!userLower || !authorLower || authorLower !== userLower) return null;
  const aid = article.aid?.trim() || articleIdToAid(article.id);
  return aid || null;
}

export interface HotFeedMeta {
  scannedCount: number;
  scannedBoards?: string[];
  skippedOver18Boards: string[];
  updatedAt: number;
}

export const MAX_THUMB_CACHE_ENTRIES = 80;
export const PULL_UP_OVERLAY_HEIGHT_PX = 44;

export interface ReversedArticleAnchor {
  key: string;
  offsetTop: number;
}

export function mergeBoundedRecord<V>(
  prev: Record<string, V>,
  updates: Record<string, V>,
  maxEntries = MAX_THUMB_CACHE_ENTRIES,
): Record<string, V> {
  let changed = false;
  for (const [key, value] of Object.entries(updates)) {
    if (prev[key] !== value) {
      changed = true;
      break;
    }
  }
  if (!changed) return prev;
  const next: Record<string, V> = { ...prev, ...updates };
  const keys = Object.keys(next);
  if (keys.length <= maxEntries) return next;
  const trimmed: Record<string, V> = {};
  const startIdx = keys.length - maxEntries;
  for (let i = startIdx; i < keys.length; i++) {
    const k = keys[i];
    trimmed[k] = next[k];
  }
  return trimmed;
}

export function captureTopVisibleArticleAnchor(scrollEl: HTMLElement): ReversedArticleAnchor | null {
  const rows = scrollEl.querySelectorAll<HTMLElement>('[data-article-key]');
  const len = rows.length;
  if (len === 0) return null;
  const scrollRect = scrollEl.getBoundingClientRect();
  const hasScrollLayout = scrollRect.height > 0 || scrollRect.top !== 0;

  // Rows are ordered monotonically top-to-bottom; binary-search for the first row whose
  // bottom extends past `scrollRect.top` so large reversed lists stay O(log N) instead of O(N).
  let lo = 0;
  let hi = len - 1;
  let matchIdx = -1;
  let hasRowLayout = hasScrollLayout;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const rect = rows[mid].getBoundingClientRect();
    if (rect.height > 0 || rect.top !== 0) {
      hasRowLayout = true;
    }
    if (rect.bottom > scrollRect.top) {
      matchIdx = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  if (matchIdx !== -1 && hasRowLayout) {
    for (let i = matchIdx; i < len; i++) {
      const key = rows[i].getAttribute('data-article-key');
      if (key) {
        return { key, offsetTop: rows[i].getBoundingClientRect().top - scrollRect.top };
      }
    }
  }

  // Fallback for zero-height/non-layout environments (e.g. happy-dom) where only row 0 or no row measures.
  const firstRect = rows[0].getBoundingClientRect();
  if (!hasRowLayout && firstRect.height === 0 && firstRect.top === 0) {
    return null;
  }
  const firstKey = rows[0].getAttribute('data-article-key');
  return firstKey ? { key: firstKey, offsetTop: firstRect.top - scrollRect.top } : null;
}

export function findArticleRowByKey(scrollEl: HTMLElement, key: string): HTMLElement | null {
  const rows = scrollEl.querySelectorAll<HTMLElement>('[data-article-key]');
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].getAttribute('data-article-key') === key) {
      return rows[i];
    }
  }
  return null;
}

export interface ArticleFontScaleConfig {
  pushBadge: string;
  pushBadgeCjk: string;
  stackedCategory: string;
  reBadge: string;
  categoryBadge: string;
  meta: string;
  boardBadge: string;
  pinnedBadge: string;
  pinnedTitle: string;
  pinnedMeta: string;
  pinnedPadding: string;
  groupHeaderTitle: string;
  groupHeaderSubtitle: string;
  groupHeaderAction: string;
  groupToggle: string;
}

export const SCALED_ARTICLE_FONT_CLASSES: ArticleFontScaleConfig = {
  pushBadge: 'text-[length:calc(0.875rem*var(--list-font-scale,1))]',
  pushBadgeCjk: 'text-[length:calc(0.8125rem*var(--list-font-scale,1))]',
  stackedCategory: 'text-[length:calc(0.6875rem*var(--list-font-scale,1))]',
  reBadge: 'text-[length:calc(0.65625rem*var(--list-font-scale,1))]',
  categoryBadge: 'text-[length:calc(0.6875rem*var(--list-font-scale,1))]',
  meta: LIST_META_FONT_CLASS,
  boardBadge: 'text-[length:calc(0.6875rem*var(--list-font-scale,1))]',
  pinnedBadge: 'text-[length:calc(0.65625rem*var(--list-font-scale,1))]',
  pinnedTitle: 'text-[length:calc(0.8125rem*var(--list-font-scale,1))]',
  pinnedMeta: 'text-[length:calc(0.71875rem*var(--list-font-scale,1))]',
  pinnedPadding: 'py-2',
  groupHeaderTitle: 'text-[length:calc(0.9375rem*var(--list-font-scale,1))]',
  groupHeaderSubtitle: 'text-[length:calc(0.78125rem*var(--list-font-scale,1))]',
  groupHeaderAction: 'text-[length:calc(0.75rem*var(--list-font-scale,1))]',
  groupToggle: 'text-[length:calc(0.75rem*var(--list-font-scale,1))]',
};

export const ARTICLE_FONT_SCALE_CLASSES: Record<FontSizeScale, ArticleFontScaleConfig> = {
  sm: SCALED_ARTICLE_FONT_CLASSES,
  md: SCALED_ARTICLE_FONT_CLASSES,
  lg: SCALED_ARTICLE_FONT_CLASSES,
  xl: SCALED_ARTICLE_FONT_CLASSES,
};

export function getArticleFontScale(fontSize: FontSizeScale): ArticleFontScaleConfig {
  return ARTICLE_FONT_SCALE_CLASSES[fontSize] ?? ARTICLE_FONT_SCALE_CLASSES.md;
}

/**
 * Stack standard PTT categories (<= 4 display columns: up to 2 CJK or 4 ASCII chars)
 * above the push count in the fixed-width left gutter. Wider custom bracket tags
 * (e.g. `賣/台北/皆可`, `極好雷`, `iPhone`) stay inline in the title without truncation.
 */
export function canStackCategoryInGutter(category: string | null): category is string {
  if (!category) return false;
  let cols = 0;
  for (const ch of category) {
    const cp = ch.codePointAt(0) ?? 0;
    cols += cp > 0x7f ? 2 : 1;
    if (cols > 4) return false;
  }
  return cols > 0;
}

const RECOMMEND_TOKEN_RE = /(?:^|\s)recommend:-?\d+(?=\s|$)/gi;
const RECOMMEND_POSITIVE_TOKEN_RE = /(?:^|\s)recommend:(\d+)(?=\s|$)/i;
const EXACT_RECOMMEND_RE = /^recommend:(\d+)$/i;

export function isThreadSearchQuery(query: string): boolean {
  return /^thread:/i.test(query.trim());
}

export type SameThreadRole = 'root' | 'reply';

/**
 * Normalizes a PTT article title into a lowercase comparison key for same-title
 * thread highlighting, stripping leading `Re:` / `Fw:` / `R:` prefixes and collapsing
 * whitespace. Returns `null` when the subject after an optional `[category]` tag is
 * empty so bare untitled posts like `[公告]` are never falsely grouped together.
 */
export function normalizeThreadTitleText(rawTitle: string | null | undefined): string | null {
  if (!rawTitle) return null;
  const trimmed = rawTitle.trim();
  if (!trimmed) return null;
  const base = extractTitleParts(trimmed).cleanTitle.replace(/\s+/g, ' ').trim();
  if (!base) return null;
  const subject = base.replace(/^\[[^\]]{0,12}\]\s*/, '').trim();
  if (!subject) return null;
  return base.toLowerCase();
}

export function getArticleThreadKey(
  article: Pick<ArticleSummary, 'board' | 'title' | 'cleanTitle' | 'isDeleted'>,
): string | null {
  if (article.isDeleted) return null;
  const boardKey = article.board.trim().toLowerCase();
  if (!boardKey) return null;
  const normalized = normalizeThreadTitleText(article.title || article.cleanTitle);
  return normalized ? `${boardKey}\0${normalized}` : null;
}

export function getSameThreadRole(
  article: Pick<ArticleSummary, 'board' | 'title' | 'cleanTitle' | 'isDeleted' | 'isReply'>,
  selected: boolean,
  activeThreadKey: string | null,
): SameThreadRole | null {
  if (selected || !activeThreadKey || article.isDeleted) return null;
  if (getArticleThreadKey(article) !== activeThreadKey) return null;
  return article.isReply ? 'reply' : 'root';
}

/**
 * Sets, replaces, or strips a `recommend:<threshold>` token for server-side PTT Web search.
 * Returns `null` for `thread:` queries because `www.ptt.cc` treats text after `thread:`
 * literally and returns 0 results when combined with `recommend:`.
 */
export function withRecommendQuery(activeQuery: string, threshold: number | null): string | null {
  const trimmed = activeQuery.trim();
  if (trimmed && isThreadSearchQuery(trimmed)) {
    return null;
  }
  const base = trimmed.replace(RECOMMEND_TOKEN_RE, ' ').replace(/\s+/g, ' ').trim();
  if (threshold === null) return base;
  const token = `recommend:${Math.round(threshold)}`;
  return base ? `${token} ${base}` : token;
}

export function parseRecommendThreshold(query: string): number | null {
  const match = EXACT_RECOMMEND_RE.exec(query.trim());
  if (!match) return null;
  const n = Number.parseInt(match[1], 10);
  return Number.isFinite(n) ? n : null;
}

/** Extracts a standalone `recommend:<N>` threshold only when the query contains a single non-negative `recommend:` token (returns `null` for `thread:` or multi-token queries). */
export function parseInlineRecommendThreshold(query: string): number | null {
  const trimmed = query.trim();
  if (!trimmed || isThreadSearchQuery(trimmed)) return null;
  const tokens = trimmed.match(RECOMMEND_TOKEN_RE);
  if (!tokens || tokens.length !== 1) return null;
  const match = RECOMMEND_POSITIVE_TOKEN_RE.exec(trimmed);
  if (!match) return null;
  const n = Number.parseInt(match[1], 10);
  return Number.isFinite(n) ? n : null;
}

/** Returns true when `query` already contains exactly one `recommend:` token equal to `threshold`. */
export function hasSingleMatchingRecommendToken(query: string, threshold: number): boolean {
  return parseInlineRecommendThreshold(query) === Math.round(threshold);
}

export function getPushCountStyle(pushRaw: string, score: number): string {
  if (pushRaw === '爆' || score >= 100) {
    return 'text-rose-400 font-bold';
  }
  if (score >= 50) {
    return 'text-amber-400 font-bold';
  }
  if (score >= 10) {
    return 'text-amber-300 font-semibold';
  }
  if (score > 0) {
    return 'text-emerald-400 font-semibold';
  }
  if (pushRaw.startsWith('X') || score < 0) {
    return 'text-slate-400 font-bold';
  }
  return 'text-[var(--text-muted)] opacity-55 font-medium';
}

export function useRowLongPress(
  article: ArticleSummary,
  onSelect: (article: ArticleSummary) => void,
  onOpenActions: (article: ArticleSummary, source: 'touch' | 'contextmenu') => void,
  onLongPressTouchEnd: () => void,
) {
  const {
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onTouchCancel,
    onContextMenu,
    consumeSuppressedClick,
  } = useLongPress({
    disabled: Boolean(article.isDeleted),
    delayMs: LONG_PRESS_DELAY_MS,
    moveThresholdPx: LONG_PRESS_MOVE_THRESHOLD_PX,
    ghostClickMs: 500,
    clearSelectionOnFire: false,
    handleTouchContextMenu: false,
    onOpen: (source) => onOpenActions(article, source),
    onLongPressTouchEnd,
  });

  const onClick = useCallback(
    (e: React.MouseEvent) => {
      if (consumeSuppressedClick()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      onSelect(article);
    },
    [consumeSuppressedClick, article, onSelect],
  );

  return {
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onTouchCancel,
    onClick,
    onContextMenu,
  };
}

export const FILTER_DOCK_HIDE_DELTA_PX = 36;
export const FILTER_DOCK_SHOW_DELTA_PX = 20;
export const FILTER_DOCK_EDGE_PIN_PX = 24;
export const FILTER_DOCK_BOUNCE_GUARD_PX = 16;
export const FILTER_DOCK_MIN_OVERFLOW_PX = 60;

export interface FilterDockScrollState {
  lastScrollTop: number | null;
  accum: number;
  hidden: boolean;
}

export interface FilterDockScrollInput {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  reversed: boolean;
}

export function createFilterDockScrollState(hidden = false): FilterDockScrollState {
  return { lastScrollTop: null, accum: 0, hidden };
}

/**
 * Pure scroll-direction hysteresis for the mobile floating board filter capsule.
 * Guards against short lists, edge jitter, and iOS elastic overscroll bounce, and flips
 * direction automatically when `reverseArticleList` is active (newest articles at bottom).
 */
export function stepFilterDockScrollVisibility(
  prev: FilterDockScrollState,
  input: FilterDockScrollInput,
): FilterDockScrollState {
  const { scrollTop, scrollHeight, clientHeight, reversed } = input;
  const maxScroll = scrollHeight - clientHeight;
  if (clientHeight <= 0 || maxScroll < FILTER_DOCK_MIN_OVERFLOW_PX) {
    return { lastScrollTop: Math.max(0, scrollTop), accum: 0, hidden: false };
  }

  // Clamp & ignore iOS rubber-band overscroll outside [0, maxScroll] so rebounds never flap.
  if (scrollTop < 0 || scrollTop > maxScroll + 1) {
    return {
      lastScrollTop: scrollTop < 0 ? 0 : maxScroll,
      accum: 0,
      hidden: prev.hidden,
    };
  }

  const clamped = Math.min(maxScroll, Math.max(0, scrollTop));
  const distFromBottom = maxScroll - clamped;
  const newestDist = reversed ? distFromBottom : clamped;
  const oldestDist = reversed ? clamped : distFromBottom;

  if (newestDist <= FILTER_DOCK_EDGE_PIN_PX) {
    return { lastScrollTop: clamped, accum: 0, hidden: false };
  }

  if (prev.lastScrollTop === null) {
    return { lastScrollTop: clamped, accum: 0, hidden: prev.hidden };
  }

  const dy = clamped - prev.lastScrollTop;
  if (dy === 0) return prev;

  // Positive = scrolling away from the newest edge (toward older articles).
  const awayDelta = reversed ? -dy : dy;
  let accum = (awayDelta > 0 && prev.accum < 0) || (awayDelta < 0 && prev.accum > 0) ? 0 : prev.accum;
  accum += awayDelta;

  let hidden = prev.hidden;
  if (!hidden && accum >= FILTER_DOCK_HIDE_DELTA_PX && oldestDist > FILTER_DOCK_BOUNCE_GUARD_PX) {
    hidden = true;
    accum = 0;
  } else if (hidden && accum <= -FILTER_DOCK_SHOW_DELTA_PX) {
    hidden = false;
    accum = 0;
  }

  return { lastScrollTop: clamped, accum, hidden };
}

export type HorizontalFadeClass =
  | ''
  | 'chip-strip-fade-right'
  | 'chip-strip-fade-left'
  | 'chip-strip-fade-both';

export function getHorizontalFadeClass(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
): HorizontalFadeClass {
  const maxScroll = scrollWidth - clientWidth;
  if (maxScroll <= 2) return '';
  const atLeft = scrollLeft <= 2;
  const atRight = scrollLeft >= maxScroll - 2;
  if (atLeft) return 'chip-strip-fade-right';
  if (atRight) return 'chip-strip-fade-left';
  return 'chip-strip-fade-both';
}

/** Case-insensitive category label equality (e.g. `Live` vs `LIVE`). */
export function categoriesMatch(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Builds the `www.ptt.cc` board search query for a silent category chip click.
 * Uses an unclosed prefix (`[BOX`) for classic 3-letter ASCII categories or categories observed
 * with padded brackets (`[BOX ]`) because `extractTitleParts` trims whitespace inside `[...]`,
 * while `www.ptt.cc/bbs/.../search?q=[BOX]` misses padded `[BOX ]` titles. CJK and all other
 * categories keep the closing `]` so short tags like `[問]` never collide with `[問卦]`.
 */
export function buildCategorySearchQuery(
  category: string,
  articles?: ReadonlyArray<Pick<ArticleSummary, 'title' | 'isDeleted'>>,
): string {
  const trimmed = category.trim();
  if (!trimmed) return '';
  const targetLower = trimmed.toLowerCase();
  if (articles && articles.length > 0) {
    for (const a of articles) {
      if (a.isDeleted || typeof a.title !== 'string') continue;
      const withoutPrefix = a.title.trim().replace(/^(?:(?:Re|Fw|R)\s*:\s*)+/i, '');
      const m = /^\[([^\]]{1,12})\]/.exec(withoutPrefix);
      if (m && m[1].trim().toLowerCase() === targetLower && m[1] !== m[1].trim()) {
        return `[${trimmed}`;
      }
    }
  }
  if (/^[A-Za-z]{3}$/.test(trimmed)) {
    return `[${trimmed}`;
  }
  return `[${trimmed}]`;
}

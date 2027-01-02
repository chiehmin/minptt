import type { ArticleLine, PushItem, PushTag, RichSegment } from '../../../shared/types';
import { findMatchingRealPushIndex } from '../../../shared/bbsTailPushes';
import { isPreviewableUrl } from '../../../shared/linkPreview';
import { formatUtc8PushTime } from '../../../shared/polling';
import type { PushPartialError } from '../../bbs/session';
import { prefersReducedMotion } from '../../lib/motion';
import { isValidPushIp, splitPushIpAndTime } from '../../lib/pushSameIp';
import { safeHttpUrl } from '../../lib/safeUrl';

export type PushFilter = 'all' | 'op' | 'push' | 'boo' | 'media';

export const INITIAL_PUSH_BATCH = 180;
export const PUSH_BATCH_STEP = 200;
export const LIVE_REFRESH_INTERVAL_MS = 15_000;
export const BOTTOM_NEAR_THRESHOLD_PX = 48;
export const BOTTOM_FEEDBACK_DURATION_MS = 2500;
export const BBS_SYNC_OFFER_DURATION_MS = 6000;
export const BBS_SYNC_LONG_PRESS_MS = 500;
export const BBS_SYNC_LONG_PRESS_MOVE_PX = 10;
export const BBS_SYNC_ERROR_DURATION_MS = 3500;
export const MAX_LINK_PREVIEWS_PER_ARTICLE = 10;
export const MAX_LINK_PREVIEWS_PER_PUSH = 2;
export const MAX_PUSH_LINK_PREVIEWS_PER_ARTICLE = 30;
export const CLASSIC_PUSH_MAX_LINES = 10;
export const PUSH_DRAFT_STORAGE_KEY = 'minptt_push_drafts_v1';
export const MAX_PUSH_DRAFTS = 30;
export const READER_TOAST_DURATION_MS = 3000;

export function makePushDraftKey(owner: string, articleKey: string): string {
  if (!articleKey) return '';
  const normOwner = owner.trim().toLowerCase() || '_anon';
  return `${normOwner}::${articleKey}`;
}

export function readPushDraft(articleKey: string): string {
  if (!articleKey) return '';
  try {
    const storage = globalThis.localStorage;
    if (!storage) return '';
    const raw = storage.getItem(PUSH_DRAFT_STORAGE_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
    const record = parsed as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(record, articleKey)) return '';
    const val = record[articleKey];
    return typeof val === 'string' ? val : '';
  } catch {
    return '';
  }
}

export function writePushDraft(articleKey: string, text: string): void {
  if (!articleKey) return;
  try {
    const storage = globalThis.localStorage;
    if (!storage) return;
    let map: Record<string, string> = {};
    const raw = storage.getItem(PUSH_DRAFT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string' && v.trim()) {
            map[k] = v;
          }
        }
      }
    }
    delete map[articleKey];
    if (text && text.trim()) {
      map[articleKey] = text;
    }
    const keys = Object.keys(map);
    if (keys.length === 0) {
      storage.removeItem(PUSH_DRAFT_STORAGE_KEY);
      return;
    }
    if (keys.length > MAX_PUSH_DRAFTS) {
      const trimmed: Record<string, string> = {};
      for (let i = keys.length - MAX_PUSH_DRAFTS; i < keys.length; i++) {
        trimmed[keys[i]] = map[keys[i]];
      }
      map = trimmed;
    }
    storage.setItem(PUSH_DRAFT_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore restricted/quota storage errors
  }
}

export interface QuickPushProgressState {
  sent: number;
  current: number;
  total: number;
  phase: 'sending' | 'cooldown';
  cooldownRemainingSec?: number;
}

export function isPushPartialError(err: unknown): err is PushPartialError {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as Partial<PushPartialError>;
  return (
    candidate.name === 'PushPartialError' &&
    typeof candidate.sentCount === 'number' &&
    typeof candidate.totalCount === 'number' &&
    typeof candidate.remainingText === 'string'
  );
}

const PTT_ARTICLE_PATH_RE = /^\/bbs\/([^/]+)\/([MG]\.\d+\.[A-Z]\.[0-9A-F]{3})\.html$/i;
const CLASSIC_PUSH_BARE_TIME_RE = /^\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}$/;

/**
 * Infers whether a classic PTT board records commenter IP from the latest real parsed push's
 * `ipDatetime`. Skips client-synthesized optimistic pushes (which omit IP) and deleted/removed
 * tombstones, and returns `null` if a Nest comment is encountered. Used strictly as a conservative
 * composer preview hint when authoritative BBS board attributes are not yet cached.
 */
export function inferBoardPushShowIp(
  pushes:
    | ReadonlyArray<Pick<PushItem, 'ipDatetime' | 'isOptimistic' | 'isDeleted' | 'isRemoved' | 'mode'>>
    | null
    | undefined,
): boolean | null {
  if (!pushes || pushes.length === 0) return null;
  for (let i = pushes.length - 1; i >= 0; i--) {
    const push = pushes[i];
    if (!push || push.isOptimistic) continue;
    if (push.mode === 'nest') return null;
    if (push.isDeleted || push.isRemoved) continue;
    const raw = push.ipDatetime?.trim();
    if (!raw) continue;
    const { ip, time } = splitPushIpAndTime(raw);
    if (ip !== null) {
      return isValidPushIp(ip) ? true : null;
    }
    return CLASSIC_PUSH_BARE_TIME_RE.test(time) ? false : null;
  }
  return null;
}

function normalizePreviewDedupKey(safeUrl: string): string {
  const hashIdx = safeUrl.indexOf('#');
  const withoutHash = hashIdx === -1 ? safeUrl : safeUrl.slice(0, hashIdx);
  return normalizePttArticleUrlKey(withoutHash) ?? withoutHash;
}

function normalizePttArticleUrlKey(safeUrl: string): string | null {
  try {
    const parsed = new URL(safeUrl);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'www.ptt.cc' && host !== 'ptt.cc') return null;
    const match = PTT_ARTICLE_PATH_RE.exec(parsed.pathname);
    if (!match) return null;
    return `ptt:${match[1].toLowerCase()}/${match[2].toUpperCase()}`;
  } catch {
    return null;
  }
}

function collectPreviewUrlsFromSegments(
  segments: readonly RichSegment[],
  seen: Set<string>,
  remaining: number,
  trimmedArticleUrl: string,
  articleDedupKey: string | undefined,
): string[] {
  if (remaining <= 0 || segments.length === 0) return [];
  const urls: string[] = [];
  for (const seg of segments) {
    if (urls.length >= remaining) break;
    if (seg.type !== 'link') continue;
    const rawUrl = seg.url.trim();
    if (!rawUrl) continue;
    const safeUrl = safeHttpUrl(rawUrl);
    if (!safeUrl) continue;
    const dedupKey = normalizePreviewDedupKey(safeUrl);
    if (rawUrl === trimmedArticleUrl || (articleDedupKey && dedupKey === articleDedupKey)) {
      continue;
    }
    if (!isPreviewableUrl(rawUrl)) continue;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    urls.push(rawUrl);
  }
  return urls;
}

export function collectArticleLinkPreviews(
  lines: ArticleLine[],
  articleUrl?: string,
  enabled = true,
): Map<number, string[]> {
  const map = new Map<number, string[]>();
  if (!enabled) return map;

  const seen = new Set<string>();
  const trimmedArticleUrl = articleUrl?.trim() ?? '';
  const safeArticleUrl = safeHttpUrl(trimmedArticleUrl);
  const articleDedupKey = safeArticleUrl ? normalizePreviewDedupKey(safeArticleUrl) : undefined;
  let total = 0;

  for (let idx = 0; idx < lines.length && total < MAX_LINK_PREVIEWS_PER_ARTICLE; idx++) {
    const line = lines[idx];
    if (line.isMeta || line.isSignature || line.isQuote) continue;
    const lineUrls = collectPreviewUrlsFromSegments(
      line.segments,
      seen,
      MAX_LINK_PREVIEWS_PER_ARTICLE - total,
      trimmedArticleUrl,
      articleDedupKey,
    );
    if (lineUrls.length > 0) {
      total += lineUrls.length;
      map.set(idx, lineUrls);
    }
  }

  return map;
}

export interface PushLinkPreviewEntry {
  body?: readonly string[];
  inlineReplies?: readonly string[];
}

export function collectPushLinkPreviews(
  pushes: readonly PushItem[],
  opts: {
    enabled?: boolean;
    articleUrl?: string;
    excludeUrls?: Iterable<string>;
    maxPerPush?: number;
    maxTotal?: number;
  } = {},
): Map<number, PushLinkPreviewEntry> {
  const map = new Map<number, PushLinkPreviewEntry>();
  const {
    enabled = true,
    articleUrl,
    excludeUrls,
    maxPerPush = MAX_LINK_PREVIEWS_PER_PUSH,
    maxTotal = MAX_PUSH_LINK_PREVIEWS_PER_ARTICLE,
  } = opts;
  if (!enabled || maxPerPush <= 0 || maxTotal <= 0 || pushes.length === 0) {
    return map;
  }

  const seen = new Set<string>();
  if (excludeUrls) {
    for (const raw of excludeUrls) {
      const safe = safeHttpUrl(raw);
      if (safe) seen.add(normalizePreviewDedupKey(safe));
    }
  }
  const trimmedArticleUrl = articleUrl?.trim() ?? '';
  const safeArticleUrl = safeHttpUrl(trimmedArticleUrl);
  const articleDedupKey = safeArticleUrl ? normalizePreviewDedupKey(safeArticleUrl) : undefined;
  let total = 0;

  const collectFromLines = (lines: readonly ArticleLine[]): string[] => {
    const out: string[] = [];
    for (const line of lines) {
      if (line.isMeta || line.isSignature || line.isQuote) continue;
      const budget = Math.min(maxPerPush - out.length, maxTotal - total);
      if (budget <= 0) break;
      const found = collectPreviewUrlsFromSegments(
        line.segments,
        seen,
        budget,
        trimmedArticleUrl,
        articleDedupKey,
      );
      for (const u of found) {
        out.push(u);
        total++;
      }
    }
    return out;
  };

  for (const push of pushes) {
    if (total >= maxTotal) break;
    if (push.isDeleted || push.isRemoved || push.isOptimistic) continue;

    let bodyUrls: string[];
    if (push.commentLines && push.commentLines.length > 0) {
      bodyUrls = collectFromLines(push.commentLines);
    } else {
      bodyUrls = collectPreviewUrlsFromSegments(
        push.segments,
        seen,
        Math.min(maxPerPush, maxTotal - total),
        trimmedArticleUrl,
        articleDedupKey,
      );
      total += bodyUrls.length;
    }

    const inlineUrls =
      push.inlineReplies && push.inlineReplies.length > 0 && total < maxTotal
        ? collectFromLines(push.inlineReplies)
        : [];

    if (bodyUrls.length > 0 || inlineUrls.length > 0) {
      map.set(push.floor, {
        ...(bodyUrls.length > 0 ? { body: bodyUrls } : {}),
        ...(inlineUrls.length > 0 ? { inlineReplies: inlineUrls } : {}),
      });
    }
  }

  return map;
}

export interface OptimisticPushEntry {
  id: string;
  tag: PushTag;
  userId: string;
  content: string;
  ipDatetime: string;
  baseCount: number;
  commentLines?: ArticleLine[];
  mode?: 'legacy' | 'nest';
}

export function formatOptimisticPushTime(now = new Date()): string {
  // PTT operates in Asia/Taipei (fixed UTC+8, no DST)
  return formatUtc8PushTime(now);
}

export const SCROLL_ANCHOR_TOP_PADDING_PX = 16;
export const SCROLL_ANCHOR_MAX_SETTLE_MS = 1800;
export const SCROLL_ANCHOR_SETTLE_TICKS_MS = [120, 360, 800, 1350] as const;
const SMOOTH_SCROLL_MAX_DISTANCE_RATIO = 2.5;
const SMOOTH_SCROLL_MIN_DISTANCE_PX = 1600;
export const BOTTOM_SETTLE_MAX_MS = 1600;
export const BOTTOM_SETTLE_TICKS_MS = [120, 320, 680, 1150] as const;
export const PROGRAMMATIC_SCROLL_GUARD_MS = 900;
export const USER_INTERACT_COOLDOWN_MS = 350;
export const LIVE_UNPIN_DISTANCE_PX = 120;
export const LIVE_REPIN_DISTANCE_PX = 80;
export const LIVE_PROGRAMMATIC_SCROLL_WINDOW_MS = 900;

export interface ScrollAnchorOptions {
  elementId: string;
  articleKey: string;
  align?: 'top' | 'center';
  topPaddingPx?: number;
  maxSettleMs?: number;
  immediateIfPresent?: boolean;
  fallbackScrollIntoView?: ScrollIntoViewOptions;
}

export function shouldUseInstantJump(scroller: HTMLDivElement, targetTop: number): boolean {
  if (prefersReducedMotion()) return true;
  const ch = scroller.clientHeight;
  if (ch <= 0) return false;
  const maxTop = Math.max(0, scroller.scrollHeight - ch);
  const clamped = Math.max(0, Math.min(maxTop, targetTop));
  const distance = Math.abs(clamped - scroller.scrollTop);
  return (
    distance > Math.max(SMOOTH_SCROLL_MIN_DISTANCE_PX, ch * SMOOTH_SCROLL_MAX_DISTANCE_RATIO)
  );
}

export function alignElementInScroller(
  scroller: HTMLDivElement | null,
  targetEl: HTMLElement,
  align: 'top' | 'center',
  topPaddingPx: number,
  fallbackScrollIntoView: ScrollIntoViewOptions,
): 'direct' | 'fallback' {
  if (!scroller) {
    targetEl.scrollIntoView(fallbackScrollIntoView);
    return 'fallback';
  }
  const scrollerRect = scroller.getBoundingClientRect();
  const targetRect = targetEl.getBoundingClientRect();
  const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const hasMeasurableLayout =
    maxScrollTop > 0 ||
    scrollerRect.height > 0 ||
    targetRect.top !== 0 ||
    targetRect.height > 0;
  if (!hasMeasurableLayout) {
    targetEl.scrollIntoView(fallbackScrollIntoView);
    return 'fallback';
  }
  const targetTopInContent =
    scrollerRect.height > 0 || targetRect.top !== 0 || scrollerRect.top !== 0
      ? targetRect.top - scrollerRect.top + scroller.scrollTop
      : targetEl.offsetTop;
  const rawTop =
    align === 'center'
      ? targetTopInContent - Math.max(0, (scroller.clientHeight - targetRect.height) / 2)
      : targetTopInContent - topPaddingPx;
  const nextTop = Math.max(0, Math.min(maxScrollTop, Math.round(rawTop)));
  if (Math.abs(scroller.scrollTop - nextTop) >= 1) {
    scroller.scrollTop = nextTop;
  }
  return 'direct';
}

/**
 * Reconciles optimistically appended pushes with refreshed `article.pushes` from PTT:
 * retains any optimistic push not yet present in `realPushes` and deduplicates each entry
 * cleanly once the matching real push arrives (supporting repeated identical comments,
 * slight index shifts when OP deletes earlier pushes, and PTT truncation/Big5 substitution).
 */
export function reconcileOptimisticPushes(
  realPushes: PushItem[],
  optimistic: OptimisticPushEntry[],
  authorId: string,
): { mergedPushes: PushItem[]; remainingOptimistic: OptimisticPushEntry[] } {
  if (optimistic.length === 0) {
    return { mergedPushes: realPushes, remainingOptimistic: [] };
  }

  const usedRealIndices = new Set<number>();
  const remainingOptimistic: OptimisticPushEntry[] = [];
  let minMatchIdx = 0;

  for (const opt of optimistic) {
    const matchedIdx = findMatchingRealPushIndex(realPushes, opt, usedRealIndices, minMatchIdx);
    if (matchedIdx >= 0) {
      usedRealIndices.add(matchedIdx);
      minMatchIdx = Math.max(minMatchIdx, matchedIdx + 1);
    } else {
      remainingOptimistic.push(opt);
    }
  }

  if (remainingOptimistic.length === 0) {
    return { mergedPushes: realPushes, remainingOptimistic: [] };
  }

  let maxRealFloor = realPushes.length;
  for (const p of realPushes) {
    if (p.floor > maxRealFloor) maxRealFloor = p.floor;
  }

  const appended: PushItem[] = remainingOptimistic.map((opt, idx) => ({
    floor: maxRealFloor + idx + 1,
    tag: opt.tag,
    userId: opt.userId,
    content: opt.content,
    segments: [{ type: 'text', text: opt.content }],
    ipDatetime: opt.ipDatetime,
    isOp: Boolean(authorId && opt.userId.toLowerCase() === authorId.toLowerCase()),
    media: [],
    isOptimistic: true,
    ...(opt.commentLines ? { commentLines: opt.commentLines } : {}),
    ...(opt.mode ? { mode: opt.mode } : {}),
  }));

  return {
    mergedPushes: [...realPushes, ...appended],
    remainingOptimistic,
  };
}

export interface ArticlePreviewMeta {
  board: string;
  id: string;
  title?: string;
  category?: string;
  author?: string;
  date?: string;
}

export function stripCategoryPrefix(rawTitle: string, category?: string | null): string {
  if (!category) return rawTitle;
  const escaped = category.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const stripped = rawTitle.replace(
    new RegExp(`^((?:(?:Re|Fw|R):\\s*)?)\\[${escaped}\\]\\s*`, 'i'),
    '$1',
  );
  return stripped.trim() || rawTitle;
}

export const READER_SKELETON_PARAGRAPH_1 = ['94%', '100%', '86%', '58%'] as const;
export const READER_SKELETON_PARAGRAPH_2 = ['98%', '82%', '46%'] as const;
export const READER_SKELETON_PUSHES = ['76%', '56%', '88%', '64%'] as const;


export function ansiClassToCss(colorClass?: string): string {
  if (!colorClass) return '';
  return colorClass
    .split(/\s+/)
    .map((c) => `ptt-ansi-${c}`)
    .join(' ');
}

export type PushColorStyle = 'modern' | 'classic';
export type PushSheetOpenSource = 'click' | 'touch' | 'contextmenu';

export function matchesPushUser(p: PushItem, targetUserId: string, authorId: string): boolean {
  const targetLower = targetUserId.trim().toLowerCase();
  if (!targetLower) return false;
  if (p.userId.trim().toLowerCase() === targetLower) return true;
  return (
    Boolean(authorId) &&
    targetLower === authorId.trim().toLowerCase() &&
    Boolean(p.inlineReplies?.length)
  );
}

export function matchesPushTabFilter(p: PushItem, pushFilter: PushFilter): boolean {
  if (pushFilter === 'op') return p.isOp || Boolean(p.inlineReplies?.length);
  if (pushFilter === 'push') return p.tag === '推';
  if (pushFilter === 'boo') return p.tag === '噓';
  if (pushFilter === 'media') return p.media.length > 0;
  return true;
}

export interface PushUserSheetTarget {
  userId: string;
  isOp: boolean;
  ip?: string;
  pushTag?: string;
  pushContent?: string;
  pushFloor?: number;
  pushIndex?: number;
  pushKey?: string;
}

export type PushPolarity = '推' | '噓' | null;

export const MAX_PUSH_MERGE_GAP_MINUTES = 15;
const MINUTES_PER_DAY = 24 * 60;
const PUSH_MD_HM_RE = /^(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})$/;
const PUSH_HM_RE = /^(\d{1,2}):(\d{2})$/;

export interface PushMergeMeta {
  mergedWithPrev: boolean;
  mergedWithNext: boolean;
  groupStartIdx: number;
  groupEndIdx: number;
  groupEndFloor: number;
  groupTag: PushItem['tag'];
  groupVoteCount: number;
}

const settledPushDraftListeners = new Map<
  string,
  Set<(expectedText: string, nextText?: string) => void>
>();

export function subscribeSettledPushDraft(
  articleKey: string,
  listener: (expectedText: string, nextText?: string) => void,
): () => void {
  let set = settledPushDraftListeners.get(articleKey);
  if (!set) {
    set = new Set();
    settledPushDraftListeners.set(articleKey, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      settledPushDraftListeners.delete(articleKey);
    }
  };
}

export function notifySettledPushDraft(
  articleKey: string,
  expectedText: string,
  nextText?: string,
): void {
  const set = settledPushDraftListeners.get(articleKey);
  if (!set) return;
  for (const listener of Array.from(set)) {
    if (nextText === undefined) {
      listener(expectedText);
    } else {
      listener(expectedText, nextText);
    }
  }
}

const ARTICLE_ID_EPOCH_RE = /^[MG]\.(\d{9,11})\./;

export function resolveArticleBaseYear(articleId?: string): number {
  const m = articleId ? ARTICLE_ID_EPOCH_RE.exec(articleId) : null;
  if (m) {
    const sec = Number(m[1]);
    if (Number.isFinite(sec) && sec > 0) {
      return new Date(sec * 1000 + 8 * 3_600_000).getUTCFullYear();
    }
  }
  return new Date(Date.now() + 8 * 3_600_000).getUTCFullYear();
}

export function extractPushTime(ipDatetime: string): string {
  return splitPushIpAndTime(ipDatetime).time;
}

/**
 * Computes elapsed minutes between two consecutive PTT push timestamps
 * (`MM/DD HH:MM` or `HH:MM`), handling midnight and year-end rollover.
 * Returns `null` if either timestamp cannot be parsed.
 */
export function getPushTimeGapMinutes(
  prevTime: string,
  currTime: string,
  baseYear?: number,
): number | null {
  if (!prevTime || !currTime) return null;
  if (prevTime === currTime) return 0;

  const pm = PUSH_MD_HM_RE.exec(prevTime);
  const cm = PUSH_MD_HM_RE.exec(currTime);
  if (pm && cm) {
    const pMonth = Number(pm[1]);
    const pDay = Number(pm[2]);
    const cMonth = Number(cm[1]);
    const cDay = Number(cm[2]);
    const needsLeap = (pMonth === 2 && pDay === 29) || (cMonth === 2 && cDay === 29);
    const year = needsLeap ? 2024 : (baseYear ?? 2024);
    const prevMs = Date.UTC(year, pMonth - 1, pDay, Number(pm[3]), Number(pm[4]));
    let currMs = Date.UTC(year, cMonth - 1, cDay, Number(cm[3]), Number(cm[4]));
    let diffMin = Math.round((currMs - prevMs) / 60_000);
    if (diffMin < -180 * MINUTES_PER_DAY) {
      currMs = Date.UTC(year + 1, cMonth - 1, cDay, Number(cm[3]), Number(cm[4]));
      diffMin = Math.round((currMs - prevMs) / 60_000);
    }
    return diffMin;
  }

  const ph = PUSH_HM_RE.exec(prevTime);
  const ch = PUSH_HM_RE.exec(currTime);
  if (ph && ch) {
    const prevMin = Number(ph[1]) * 60 + Number(ph[2]);
    const currMin = Number(ch[1]) * 60 + Number(ch[2]);
    let diff = currMin - prevMin;
    if (diff < -12 * 60) diff += MINUTES_PER_DAY;
    return diff;
  }

  return null;
}

export function formatPushFloorLabel(startFloor: number, endFloor: number): string {
  return endFloor > startFloor ? `${startFloor}–${endFloor}F` : `${startFloor}F`;
}

export function canMergePushWithPrev(
  prev: PushItem | null,
  curr: PushItem,
  currIsFirstNew: boolean,
  commentMode?: 'legacy' | 'nest',
  groupPolarity?: PushPolarity,
  baseYear?: number,
): boolean {
  if (!prev || currIsFirstNew) return false;
  if (prev.userId !== curr.userId) return false;
  if (curr.floor !== prev.floor + 1) return false;
  if (prev.inlineReplies?.length) return false;
  if (prev.isDeleted || prev.isRemoved || curr.isDeleted || curr.isRemoved) return false;
  if (commentMode === 'nest' || prev.mode === 'nest' || curr.mode === 'nest') return false;
  const activePolarity: PushPolarity =
    groupPolarity !== undefined
      ? groupPolarity
      : prev.tag === '推' || prev.tag === '噓'
        ? prev.tag
        : null;
  if (
    (activePolarity === '推' && curr.tag === '噓') ||
    (activePolarity === '噓' && curr.tag === '推')
  ) {
    return false;
  }
  const gapMin = getPushTimeGapMinutes(
    extractPushTime(prev.ipDatetime),
    extractPushTime(curr.ipDatetime),
    baseYear,
  );
  if (gapMin !== null && (gapMin < 0 || gapMin > MAX_PUSH_MERGE_GAP_MINUTES)) {
    return false;
  }
  return true;
}

export function computePushMergeLayout(
  pushes: PushItem[],
  enabled: boolean,
  commentMode: 'legacy' | 'nest' | undefined,
  canShowNewDivider: boolean,
  baselineFloor: number,
  baseYear?: number,
): PushMergeMeta[] {
  const result: PushMergeMeta[] = new Array(pushes.length);
  if (!enabled || pushes.length === 0) {
    for (let i = 0; i < pushes.length; i++) {
      const p = pushes[i];
      const isVote = p.tag === '推' || p.tag === '噓';
      result[i] = {
        mergedWithPrev: false,
        mergedWithNext: false,
        groupStartIdx: i,
        groupEndIdx: i,
        groupEndFloor: p.floor,
        groupTag: p.tag,
        groupVoteCount: isVote ? 1 : 0,
      };
    }
    return result;
  }

  let groupPolarity: PushPolarity = null;
  let groupStartIdx = 0;
  let groupVoteCount = 0;
  let runningYear = baseYear;

  for (let i = 0; i < pushes.length; i++) {
    const p = pushes[i];
    const prev = i > 0 ? pushes[i - 1] : null;
    if (prev && runningYear !== undefined) {
      const pm = PUSH_MD_HM_RE.exec(extractPushTime(prev.ipDatetime));
      const cm = PUSH_MD_HM_RE.exec(extractPushTime(p.ipDatetime));
      if (pm && cm && Number(cm[1]) < Number(pm[1]) - 6) {
        runningYear += 1;
      }
    }
    const isFirstNew =
      canShowNewDivider && p.floor > baselineFloor && (!prev || prev.floor <= baselineFloor);
    const mergedWithPrev = canMergePushWithPrev(
      prev,
      p,
      isFirstNew,
      commentMode,
      groupPolarity,
      runningYear,
    );

    if (mergedWithPrev) {
      result[i - 1].mergedWithNext = true;
      if (p.tag === '推' || p.tag === '噓') {
        groupPolarity = p.tag;
        groupVoteCount += 1;
        result[groupStartIdx].groupTag = p.tag;
        result[groupStartIdx].groupVoteCount = groupVoteCount;
      }
      result[groupStartIdx].groupEndIdx = i;
      result[groupStartIdx].groupEndFloor = p.floor;
      result[i] = {
        mergedWithPrev: true,
        mergedWithNext: false,
        groupStartIdx,
        groupEndIdx: i,
        groupEndFloor: p.floor,
        groupTag: result[groupStartIdx].groupTag,
        groupVoteCount,
      };
    } else {
      groupPolarity = p.tag === '推' || p.tag === '噓' ? p.tag : null;
      groupStartIdx = i;
      groupVoteCount = groupPolarity ? 1 : 0;
      result[i] = {
        mergedWithPrev: false,
        mergedWithNext: false,
        groupStartIdx: i,
        groupEndIdx: i,
        groupEndFloor: p.floor,
        groupTag: p.tag,
        groupVoteCount,
      };
    }
  }

  // Propagate final group bounds to every continuation row for O(1) lookup (e.g. merged copy)
  for (let i = 0; i < result.length; i++) {
    const start = result[i].groupStartIdx;
    if (start !== i) {
      result[i].groupEndIdx = result[start].groupEndIdx;
      result[i].groupEndFloor = result[start].groupEndFloor;
      result[i].groupTag = result[start].groupTag;
      result[i].groupVoteCount = result[start].groupVoteCount;
    }
  }

  return result;
}


export function extractCommentPlainText(p: PushItem): string {
  if (p.commentLines && p.commentLines.length > 0) {
    return p.commentLines
      .map((line) =>
        line.segments
          .map((seg) => {
            if (seg.type === 'text') return seg.text;
            if (seg.type === 'link') return seg.url;
            if (seg.type === 'image') return seg.originalUrl || seg.url;
            if (seg.type === 'youtube') return seg.url;
            if (seg.type === 'floorRef') return seg.raw;
            return '';
          })
          .join(''),
      )
      .join('\n');
  }
  return p.content;
}

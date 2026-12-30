import React, {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowUp,
  Ban,
  BarChart3,
  Bell,
  BellOff,
  Bookmark,
  Check,
  ChevronDown,
  Copy,
  CornerDownLeft,
  ExternalLink,
  EyeOff,
  Flag,
  Globe,
  Highlighter,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Link2,
  Loader2,
  Mail,
  MessageSquare,
  Monitor,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Radio,
  RefreshCw,
  Reply,
  Search,
  Send,
  Share2,
  ShieldAlert,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  User,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  ArticleDetail,
  ArticleLine,
  ArticleRatingInfo,
  PushItem,
  PushTag,
  PushType,
  RichSegment,
  VoteDetailItem,
} from '../../../shared/types';
import { getBig5ByteLength, splitPushText } from '../../../shared/aid';
import { findMatchingRealPushIndex } from '../../../shared/bbsTailPushes';
import { isPreviewableUrl } from '../../../shared/linkPreview';
import { getImageFallbackCandidates, isSameUserId } from '../../../shared/pttParserCore';
import { extractShortenableUrls, replaceUrlsInText } from '../../../shared/mediaTools';
import {
  getUtf8ByteLength,
  NEST_COMMENT_LINE_COLS,
  NEST_COMMENT_MAX_BYTES,
  NEST_COMMENT_MAX_ROWS,
  wrapCommentForNest,
} from '../../../shared/nestComments';
import { shortenUrlsInText, uploadImageFile } from '../../api/mediaTools';
import { isAbortError } from '../../api/http';
import { invalidateArticleCache } from '../../api/pttApi';
import { formatUtc8PushTime } from '../../../shared/polling';
import {
  useAppModeration,
  useAppReadingState,
  useAppSettings,
  useAppStoreActions,
  type ReaderDockSide,
} from '../../store/useAppStore';
import { useBbsSessionSelector } from '../../hooks/useBbsSession';
import { ToastHost, useScopedToast } from '../UI/ToastHost';
import { resolveBbsAccountState } from '../../lib/bbsAccountState';
import {
  extractMaxPushFloor,
  getLastMyFloor,
  getTrackedOwnerKey,
  getTrackedThreadKey,
  reconcileMyFloorsWithDetail,
  resolveTrackedOwnerUsername,
  type ArticleInitialJump,
} from '../../lib/trackedThreads';
import { trackedThreadsStore, useTrackedThread } from '../../lib/trackedThreadsStore';
import {
  pttBbsSession,
  type PushArticleResult,
  type PushPartialError,
  type PushProgressInfo,
} from '../../bbs/session';
import {
  DEMO_APP_DOWNLOAD_URL,
  isDemoMode,
} from '../../lib/demoMode';
import { copyTextNative, openExternalUrl, shareArticleNative } from '../../native/pttNative';
import { useBackHandler } from '../../lib/backButton';
import { deriveUrlReplacements } from '../../lib/urlReplacements';
import { prefersReducedMotion, triggerIconPop } from '../../lib/motion';
import { formatPttArticleDate, parsePttAuthorDisplay } from '../../lib/formatArticleMeta';
import { LoadingProgressBar, ProgressiveLoadingCard } from '../Layout/LoadingState';
import {
  ARTICLE_TITLE_FONT_CLASS,
  getPushContentColorClass,
  getPushTagColorClass,
  getPushUserIdColorClass,
  getReaderMobileDockClusterClass,
  getReaderWidthClass,
  getSameIpBadgeToneClass,
  PUSH_OP_BADGE_CLASS,
  PUSH_SELF_BADGE_CLASS,
  PUSH_TEXT_FONT_CLASS,
} from '../../lib/pushColorClasses';
import {
  buildSameIpGroups,
  EMPTY_SAME_IP_GROUPS,
  splitPushIpAndTime,
} from '../../lib/pushSameIp';
import {
  AutoImage,
  ImageLightbox,
  LinkPreviewCard,
  ScrollAnchorContext,
  safeHttpUrl,
  YouTubeCard,
} from './MediaWidgets';
import { ReportContentModal } from '../Moderation/ReportContentModal';
import { BottomSheet } from '../UI/BottomSheet';
import type { ReportContentTarget } from '../../lib/legalLinks';
import { handleBoardModeCopy, renderBoardModeText } from './boardModeCells';
import {
  PUSH_LONG_PRESS_GHOST_CLICK_MS,
  usePushRowLongPress,
} from './usePushRowLongPress';
import {
  clearWindowSelection,
  useGhostClickGuard,
} from '../../hooks/useGhostClickGuard';
import {
  isScrolledNearBottom,
  PTR_THRESHOLD,
  usePullToRefresh,
  usePullUpToRefresh,
  useSwipeBack,
  type SwipeBackHost,
} from '../../hooks/useMobileGestures';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { PullToRefreshIndicator } from '../Layout/PullToRefreshIndicator';

type PushFilter = 'all' | 'op' | 'push' | 'boo' | 'media';

const INITIAL_PUSH_BATCH = 180;
const PUSH_BATCH_STEP = 200;
const LIVE_REFRESH_INTERVAL_MS = 15_000;
const BOTTOM_NEAR_THRESHOLD_PX = 48;
const BOTTOM_FEEDBACK_DURATION_MS = 2500;
const BBS_SYNC_OFFER_DURATION_MS = 6000;
const BBS_SYNC_LONG_PRESS_MS = 500;
const BBS_SYNC_LONG_PRESS_MOVE_PX = 10;
const BBS_SYNC_ERROR_DURATION_MS = 3500;
const MAX_LINK_PREVIEWS_PER_ARTICLE = 10;
const CLASSIC_PUSH_MAX_LINES = 10;
const PUSH_DRAFT_STORAGE_KEY = 'minptt_push_drafts_v1';
const MAX_PUSH_DRAFTS = 30;
const READER_TOAST_DURATION_MS = 3000;

function makePushDraftKey(owner: string, articleKey: string): string {
  if (!articleKey) return '';
  const normOwner = owner.trim().toLowerCase() || '_anon';
  return `${normOwner}::${articleKey}`;
}

function readPushDraft(articleKey: string): string {
  if (!articleKey) return '';
  try {
    const storage = globalThis.localStorage;
    if (!storage) return '';
    const raw = storage.getItem(PUSH_DRAFT_STORAGE_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
    const val = (parsed as Record<string, unknown>)[articleKey];
    return typeof val === 'string' ? val : '';
  } catch {
    return '';
  }
}

function writePushDraft(articleKey: string, text: string): void {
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

interface QuickPushProgressState {
  sent: number;
  current: number;
  total: number;
  phase: 'sending' | 'cooldown';
  cooldownRemainingSec?: number;
}

function isPushPartialError(err: unknown): err is PushPartialError {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as Partial<PushPartialError>;
  return (
    candidate.name === 'PushPartialError' &&
    typeof candidate.sentCount === 'number' &&
    typeof candidate.totalCount === 'number' &&
    typeof candidate.remainingText === 'string'
  );
}

export function collectArticleLinkPreviews(
  lines: ArticleLine[],
  articleUrl?: string,
  autoLoadImages = true,
): Map<number, string[]> {
  const map = new Map<number, string[]>();
  if (!autoLoadImages) return map;

  const seen = new Set<string>();
  const trimmedArticleUrl = articleUrl?.trim() ?? '';
  const safeArticleUrl = safeHttpUrl(trimmedArticleUrl);
  let total = 0;

  for (let idx = 0; idx < lines.length && total < MAX_LINK_PREVIEWS_PER_ARTICLE; idx++) {
    const line = lines[idx];
    if (line.isMeta || line.isSignature || line.isQuote) continue;
    const lineUrls: string[] = [];
    for (const seg of line.segments) {
      if (total >= MAX_LINK_PREVIEWS_PER_ARTICLE) break;
      if (seg.type !== 'link') continue;
      const rawUrl = seg.url.trim();
      if (!rawUrl) continue;
      const safeUrl = safeHttpUrl(rawUrl);
      if (!safeUrl) continue;
      if (rawUrl === trimmedArticleUrl || (safeArticleUrl && safeUrl === safeArticleUrl)) {
        continue;
      }
      if (!isPreviewableUrl(rawUrl)) continue;
      if (seen.has(safeUrl)) continue;
      seen.add(safeUrl);
      lineUrls.push(rawUrl);
      total++;
    }
    if (lineUrls.length > 0) {
      map.set(idx, lineUrls);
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

const SCROLL_ANCHOR_TOP_PADDING_PX = 16;
const SCROLL_ANCHOR_MAX_SETTLE_MS = 1800;
const SCROLL_ANCHOR_SETTLE_TICKS_MS = [120, 360, 800, 1350] as const;
const SMOOTH_SCROLL_MAX_DISTANCE_RATIO = 2.5;
const SMOOTH_SCROLL_MIN_DISTANCE_PX = 1600;
const BOTTOM_SETTLE_MAX_MS = 1600;
const BOTTOM_SETTLE_TICKS_MS = [120, 320, 680, 1150] as const;
const PROGRAMMATIC_SCROLL_GUARD_MS = 900;
const USER_INTERACT_COOLDOWN_MS = 350;
const LIVE_UNPIN_DISTANCE_PX = 120;
const LIVE_REPIN_DISTANCE_PX = 80;
const LIVE_PROGRAMMATIC_SCROLL_WINDOW_MS = 900;

interface ScrollAnchorOptions {
  elementId: string;
  articleKey: string;
  align?: 'top' | 'center';
  topPaddingPx?: number;
  maxSettleMs?: number;
  immediateIfPresent?: boolean;
  fallbackScrollIntoView?: ScrollIntoViewOptions;
}

function shouldUseInstantJump(scroller: HTMLDivElement, targetTop: number): boolean {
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

function alignElementInScroller(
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

function stripCategoryPrefix(rawTitle: string, category?: string | null): string {
  if (!category) return rawTitle;
  const escaped = category.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const stripped = rawTitle.replace(
    new RegExp(`^((?:(?:Re|Fw|R):\\s*)?)\\[${escaped}\\]\\s*`, 'i'),
    '$1',
  );
  return stripped.trim() || rawTitle;
}

const READER_SKELETON_PARAGRAPH_1 = ['94%', '100%', '86%', '58%'] as const;
const READER_SKELETON_PARAGRAPH_2 = ['98%', '82%', '46%'] as const;
const READER_SKELETON_PUSHES = ['76%', '56%', '88%', '64%'] as const;

interface ArticleReaderProps {
  article: ArticleDetail | null;
  /** Optional known summary metadata shown immediately while fetching full article HTML. */
  preview?: ArticlePreviewMeta | null;
  loading: boolean;
  error: string | null;
  requiresOver18?: boolean;
  onConfirmOver18?: () => void;
  showBackButton?: boolean;
  /** Keep the phone-style compact bottom dock (pill + Refresh/Jump/More) regardless of viewport width. */
  preferCompactDock?: boolean;
  canToggleMasterPane?: boolean;
  masterPaneCollapsed?: boolean;
  onToggleMasterPane?: () => void;
  isVisible?: boolean;
  /** Optional parent-owned swipe-back host so the whole reader slides over ArticleList. */
  swipeBackHost?: SwipeBackHost;
  onBack?: () => void;
  onRefresh: () => void;
  /** Optional BBS tail push sync fallback / 2nd-tap / long-press in live-bottom-footer. */
  onBbsTailSync?: () => Promise<{ addedCount: number; updatedInlineReplies: number }>;
  /** Optional parent-owned real-time PTT long-polling controller (`bbs.js` protocol). */
  onLiveModeChange?: (active: boolean) => void;
  /** Notifies parent when the user commits optimistic push(es) so leaving/re-opening preserves them during stale HTML windows. */
  onPushCommitted?: (board: string, articleId: string, entries: OptimisticPushEntry[]) => void;
  /** Recently recorded vote for this article/user (used when HTML omits `rating.myVote`). */
  rememberedMyVote?: 1 | -1 | 0;
  /** Notifies parent when the user's vote on this article changes or is backfilled from rating details. */
  onRatingChanged?: (board: string, articleId: string, myVote: 1 | -1 | 0) => void;
  onSearchInBoard: (query: string, board?: string) => void;
  onSelectBoard?: (board: string) => void;
  onComposeReply?: (article: ArticleDetail) => void;
  onEditArticle?: (article: ArticleDetail) => void;
  onSendMailToUser?: (userId: string, subjectHint?: string) => void;
  onArticleDeleted?: (board: string, articleId: string) => void;
  onNotify?: (kind: 'ok' | 'err', message: string) => void;
  onOpenLogin: () => void;
  initialJump?: ArticleInitialJump | null;
  onConsumeInitialJump?: (nonce: number) => void;
}

function ansiClassToCss(colorClass?: string): string {
  if (!colorClass) return '';
  return colorClass
    .split(/\s+/)
    .map((c) => `ptt-ansi-${c}`)
    .join(' ');
}

type PushColorStyle = 'modern' | 'classic';
type PushSheetOpenSource = 'click' | 'touch' | 'contextmenu';

const ARTICLE_BODY_FONT_CLASS =
  'text-[length:calc(0.96875rem*var(--article-font-scale,1))] leading-[1.72]';

function matchesPushUser(p: PushItem, targetUserId: string, authorId: string): boolean {
  if (p.userId === targetUserId) return true;
  return (
    Boolean(authorId) &&
    targetUserId.toLowerCase() === authorId.toLowerCase() &&
    Boolean(p.inlineReplies?.length)
  );
}

function matchesPushTabFilter(p: PushItem, pushFilter: PushFilter): boolean {
  if (pushFilter === 'op') return p.isOp || Boolean(p.inlineReplies?.length);
  if (pushFilter === 'push') return p.tag === '推';
  if (pushFilter === 'boo') return p.tag === '噓';
  if (pushFilter === 'media') return p.media.length > 0;
  return true;
}

interface PushUserSheetTarget {
  userId: string;
  isOp: boolean;
  ip?: string;
  pushTag?: string;
  pushContent?: string;
  pushFloor?: number;
  pushIndex?: number;
  pushKey?: string;
}

type PushPolarity = '推' | '噓' | null;

const MAX_PUSH_MERGE_GAP_MINUTES = 15;
const MINUTES_PER_DAY = 24 * 60;
const PUSH_MD_HM_RE = /^(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{2})$/;
const PUSH_HM_RE = /^(\d{1,2}):(\d{2})$/;

interface PushMergeMeta {
  mergedWithPrev: boolean;
  mergedWithNext: boolean;
  groupStartIdx: number;
  groupEndIdx: number;
  groupEndFloor: number;
  groupTag: PushItem['tag'];
  groupVoteCount: number;
}

const settledPushDraftListeners = new Map<string, Set<(submittedText: string) => void>>();

function subscribeSettledPushDraft(
  articleKey: string,
  listener: (submittedText: string) => void,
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

function notifySettledPushDraft(articleKey: string, submittedText: string): void {
  const set = settledPushDraftListeners.get(articleKey);
  if (!set) return;
  for (const listener of Array.from(set)) {
    listener(submittedText);
  }
}

const ARTICLE_ID_EPOCH_RE = /^[MG]\.(\d{9,11})\./;

function resolveArticleBaseYear(articleId?: string): number {
  const m = articleId ? ARTICLE_ID_EPOCH_RE.exec(articleId) : null;
  if (m) {
    const sec = Number(m[1]);
    if (Number.isFinite(sec) && sec > 0) {
      return new Date(sec * 1000 + 8 * 3_600_000).getUTCFullYear();
    }
  }
  return new Date(Date.now() + 8 * 3_600_000).getUTCFullYear();
}

function extractPushTime(ipDatetime: string): string {
  return splitPushIpAndTime(ipDatetime).time;
}

/**
 * Computes elapsed minutes between two consecutive PTT push timestamps
 * (`MM/DD HH:MM` or `HH:MM`), handling midnight and year-end rollover.
 * Returns `null` if either timestamp cannot be parsed.
 */
function getPushTimeGapMinutes(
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

function formatPushFloorLabel(startFloor: number, endFloor: number): string {
  return endFloor > startFloor ? `${startFloor}–${endFloor}F` : `${startFloor}F`;
}

function canMergePushWithPrev(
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

function computePushMergeLayout(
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

interface FloorRefPreviewCardProps {
  target: PushItem;
  fromFloor: number;
  pushColorStyle: PushColorStyle;
  className?: string;
  onJump?: (targetFloor: number, fromFloor: number) => void;
  onClose?: () => void;
}

function FloorRefPreviewCard({
  target,
  fromFloor,
  pushColorStyle,
  className = '',
  onJump,
  onClose,
}: FloorRefPreviewCardProps) {
  const previewDeleted = Boolean(target.isDeleted);
  const previewRemoved = Boolean(target.isRemoved);
  const previewTombstone = previewDeleted || previewRemoved;
  return (
    <div
      data-testid="floor-ref-preview"
      data-no-long-press="true"
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      className={`minptt-preview-in rounded-xl border border-[var(--accent)]/30 bg-[var(--bg-elevated)] px-3 py-2 text-xs shadow-xs ${className}`.trim()}
    >
      <div className="flex items-center gap-1.5">
        <span
          className={`inline-flex h-4 min-w-[1rem] shrink-0 items-center justify-center rounded px-0.5 text-[0.625rem] font-bold leading-none ${getPushTagColorClass(
            target.tag,
            pushColorStyle,
            previewTombstone,
          )}`}
        >
          {target.mode === 'nest' && target.tag === '→' ? (
            <MessageSquare className="h-2.5 w-2.5" />
          ) : (
            target.tag
          )}
        </span>
        <span
          className={`min-w-0 truncate font-semibold ${getPushUserIdColorClass(pushColorStyle, {
            isOp: target.isOp,
            isTombstone: previewTombstone,
          })}`}
        >
          {target.userId}
        </span>
        <span className="font-mono-num ml-auto shrink-0 text-[0.625rem] text-[var(--text-muted)]">
          {target.floor}F
        </span>
        {onJump && (
          <button
            type="button"
            data-testid="floor-preview-jump"
            onClick={() => onJump(target.floor, fromFloor)}
            className="shrink-0 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[0.6875rem] font-semibold text-[var(--accent-strong)] transition active:scale-95 hover:brightness-110"
          >
            跳至此樓
          </button>
        )}
        {onClose && (
          <button
            type="button"
            aria-label="關閉樓層預覽"
            data-testid="floor-preview-close"
            onClick={onClose}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
      <p className="mt-1 line-clamp-3 break-words text-[0.75rem] leading-relaxed text-[var(--text-secondary)]">
        {previewDeleted
          ? '此留言已由作者刪除'
          : previewRemoved
            ? `此留言已被板主移除${target.removalReason ? `（${target.removalReason}）` : ''}`
            : extractCommentPlainText(target) || '（無文字內容）'}
      </p>
    </div>
  );
}

interface PushRowProps {
  push: PushItem;
  pushIndex: number;
  pushKey: string;
  authorId?: string;
  commentMode?: 'legacy' | 'nest';
  sameAsPrev: boolean;
  mergedWithPrev: boolean;
  mergedWithNext: boolean;
  groupEndFloor: number;
  groupTag: PushItem['tag'];
  groupVoteCount: number;
  isFirstNew: boolean;
  newCount: number;
  isNew: boolean;
  isSelf: boolean;
  sameIpGroupIndex: number | null;
  isHighlighted: boolean;
  isUserHighlighted: boolean;
  isUserHighlightActive: boolean;
  isOpInsertHighlighted: boolean;
  isOpInsertHighlightActive: boolean;
  pushColorStyle: PushColorStyle;
  canManageOwnComment: boolean;
  autoLoadImages: boolean;
  onSelectUser: (target: PushUserSheetTarget, source?: PushSheetOpenSource) => void;
  onFilterIp?: (ip: string) => void;
  onLongPressTouchEnd: () => void;
  onOpenLightbox: (url: string) => void;
  onJumpToFloor: (floor: number, fromFloor?: number, inInlineReply?: boolean) => void;
  onQuoteFloor: (floor: number) => void;
  floorPreviewTarget?: PushItem | null;
  floorPreviewInInlineReply?: boolean;
  onJumpFromFloorPreview?: (targetFloor: number, fromFloor: number) => void;
  onCloseFloorPreview?: () => void;
  onEditComment?: (floor: number, newText: string) => Promise<void>;
  onDeleteComment?: (floor: number) => Promise<void>;
}

function extractCommentPlainText(p: PushItem): string {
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

function renderRichSegments(
  segments: RichSegment[],
  autoLoadImages: boolean,
  onOpenLightbox: (url: string) => void,
  compactImages = false,
  onJumpToFloor?: (floor: number) => void,
) {
  return segments.map((seg, idx) => {
    if (seg.type === 'text') {
      return (
        <span key={idx} className={ansiClassToCss(seg.colorClass)}>
          {seg.text}
        </span>
      );
    }
    if (seg.type === 'floorRef') {
      if (!onJumpToFloor) {
        return (
          <span
            key={idx}
            data-testid={`floor-ref-${seg.floor}`}
            className="mx-0.5 inline-flex items-center rounded bg-[var(--accent)]/10 px-1.5 py-0.5 text-xs font-medium text-[var(--accent-strong)]"
          >
            {seg.raw}
          </span>
        );
      }
      return (
        <button
          key={idx}
          type="button"
          data-testid={`floor-ref-${seg.floor}`}
          onClick={() => onJumpToFloor(seg.floor)}
          title={`預覽或跳至 ${seg.floor}F`}
          className="mx-0.5 inline-flex items-center rounded bg-[var(--accent)]/10 px-1.5 py-0.5 text-xs font-medium text-[var(--accent-strong)] transition hover:bg-[var(--accent)]/20 active:scale-95"
        >
          {seg.raw}
        </button>
      );
    }
    if (seg.type === 'link') {
      const safeUrl = safeHttpUrl(seg.url);
      if (!safeUrl) {
        return <span key={idx}>{seg.label}</span>;
      }
      return (
        <a
          key={idx}
          href={safeUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            e.preventDefault();
            void openExternalUrl(safeUrl);
          }}
          className="break-all text-sky-400 underline decoration-sky-400/40 underline-offset-2 hover:text-sky-300"
        >
          {seg.label}
        </a>
      );
    }
    if (seg.type === 'image') {
      return (
        <AutoImage
          key={idx}
          url={seg.url}
          originalUrl={seg.originalUrl}
          autoLoad={autoLoadImages}
          onOpenLightbox={onOpenLightbox}
          compact={compactImages}
        />
      );
    }
    if (seg.type === 'youtube') {
      return <YouTubeCard key={idx} videoId={seg.videoId} url={seg.url} compact={compactImages} />;
    }
    return null;
  });
}

function renderBoardModeSegments(
  segments: RichSegment[],
  onOpenLightbox: (url: string) => void,
) {
  return segments.map((seg, idx) => {
    if (seg.type === 'text') {
      const ansiCss = ansiClassToCss(seg.colorClass);
      return (
        <span
          key={idx}
          className={ansiCss ? `ptt-board-seg ${ansiCss}` : 'ptt-board-seg'}
        >
          {renderBoardModeText(seg.text)}
        </span>
      );
    }
    if (seg.type === 'image') {
      const safeOrig = safeHttpUrl(seg.originalUrl);
      const safeImg = safeHttpUrl(seg.url);
      if (!safeOrig && !safeImg) {
        return (
          <span key={idx} className="ptt-board-seg">
            {renderBoardModeText(seg.originalUrl)}
          </span>
        );
      }
      return (
        <a
          key={idx}
          href={safeOrig || safeImg}
          onClick={(e) => {
            e.preventDefault();
            if (safeImg) onOpenLightbox(seg.url);
            else if (safeOrig) void openExternalUrl(safeOrig);
          }}
        >
          {seg.originalUrl}
        </a>
      );
    }
    if (seg.type === 'youtube') {
      const safeUrl = safeHttpUrl(seg.url);
      if (!safeUrl) {
        return (
          <span key={idx} className="ptt-board-seg">
            {renderBoardModeText(seg.url)}
          </span>
        );
      }
      return (
        <a
          key={idx}
          href={safeUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            e.preventDefault();
            void openExternalUrl(safeUrl);
          }}
        >
          {seg.url}
        </a>
      );
    }
    if (seg.type === 'floorRef') {
      return (
        <span key={idx} className="ptt-board-seg">
          {renderBoardModeText(seg.raw)}
        </span>
      );
    }
    if (seg.type === 'link') {
      const safeUrl = safeHttpUrl(seg.url);
      if (!safeUrl) {
        return (
          <span key={idx} className="ptt-board-seg">
            {renderBoardModeText(seg.label)}
          </span>
        );
      }
      return (
        <a
          key={idx}
          href={safeUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            e.preventDefault();
            void openExternalUrl(safeUrl);
          }}
        >
          {renderBoardModeText(seg.label)}
        </a>
      );
    }
    return null;
  });
}

interface ArticleBodyProps {
  lines: ArticleLine[];
  articleUrl?: string;
  truncatedWarning?: string;
  boardMode: boolean;
  boardModeZoomed: boolean;
  autoLoadImages: boolean;
  onToggleBoardZoom: () => void;
  onOpenLightbox: (url: string) => void;
  onJumpToFloor?: (floor: number) => void;
}

const ArticleBody = React.memo(function ArticleBody({
  lines,
  articleUrl,
  truncatedWarning,
  boardMode,
  boardModeZoomed,
  autoLoadImages,
  onToggleBoardZoom,
  onOpenLightbox,
  onJumpToFloor,
}: ArticleBodyProps) {
  // Memoize 80-col Board Mode line rendering independently of `boardModeZoomed` so
  // toggling 1x zoom never re-runs `renderBoardModeText` across thousands of cells.
  const boardModeLines = useMemo(() => {
    if (!boardMode) return null;
    return lines.map((line, idx) => (
      <div key={idx} className="ptt-board-mode-line">
        {line.segments.length > 0
          ? renderBoardModeSegments(line.segments, onOpenLightbox)
          : '\u00A0'}
      </div>
    ));
  }, [boardMode, lines, onOpenLightbox]);

  const previewUrlsByLine = useMemo(
    () =>
      boardMode
        ? new Map<number, string[]>()
        : collectArticleLinkPreviews(lines, articleUrl, autoLoadImages),
    [lines, articleUrl, autoLoadImages, boardMode],
  );

  if (boardMode) {
    return (
      <>
        <div
          data-surface="dark"
          className="-mx-4 mt-4 overflow-hidden rounded-none border-y border-x-0 border-slate-800 bg-black shadow-lg @[30rem]/reader:mx-0 @[30rem]/reader:rounded-xl @[30rem]/reader:border-x"
        >
          <div className="flex flex-nowrap items-center justify-between gap-2 border-b border-slate-800/90 bg-slate-950/95 px-3 py-1.5 text-[0.6875rem] text-slate-300">
            <span className="inline-flex min-w-0 items-center gap-1.5 truncate whitespace-nowrap font-semibold text-emerald-400">
              <Monitor className="h-3.5 w-3.5 shrink-0" />
              <span className="@[30rem]/reader:hidden">看板模式 · 80欄</span>
              <span className="hidden @[30rem]/reader:inline">看板模式（80 欄原色）</span>
            </span>
            <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
              <button
                type="button"
                onClick={onToggleBoardZoom}
                className="inline-flex min-h-[2rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-md bg-slate-800 px-2.5 py-1 font-medium text-slate-200 transition hover:bg-slate-700"
              >
                {boardModeZoomed ? (
                  <>
                    <ZoomOut className="h-3 w-3" />
                    適應寬度
                  </>
                ) : (
                  <>
                    <ZoomIn className="h-3 w-3" />
                    1x 放大
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="ptt-board-mode px-1.5 py-2.5 @[30rem]/reader:px-3 @[30rem]/reader:py-3" onCopy={handleBoardModeCopy}>
            <div
              className={`ptt-board-mode-content${boardModeZoomed ? ' ptt-board-mode-zoomed' : ''}`}
            >
              {boardModeLines}
            </div>
          </div>
        </div>

        {truncatedWarning && (
          <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-300">
            {truncatedWarning}
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <div
        data-testid="article-body"
        className={`mt-5 break-words whitespace-pre-wrap ${ARTICLE_BODY_FONT_CLASS} text-[var(--text-primary)]`}
      >
        {lines.map((line, idx) => {
          if (line.segments.length === 0) {
            return <div key={idx} className="h-3.5" />;
          }
          if (line.isMeta) {
            return (
              <div
                key={idx}
                className="mt-0.5 text-xs leading-relaxed text-[var(--text-muted)]"
              >
                {renderRichSegments(line.segments, autoLoadImages, onOpenLightbox, false, onJumpToFloor)}
              </div>
            );
          }
          if (line.isSignature) {
            return (
              <div
                key={idx}
                className="text-xs leading-relaxed text-[var(--text-muted)]"
              >
                {renderRichSegments(line.segments, autoLoadImages, onOpenLightbox, false, onJumpToFloor)}
              </div>
            );
          }
          if (line.isQuote) {
            return (
              <div
                key={idx}
                className="border-l-2 border-emerald-500/40 pl-3 text-[0.94em] text-[var(--text-secondary)]"
              >
                {renderRichSegments(line.segments, autoLoadImages, onOpenLightbox, false, onJumpToFloor)}
              </div>
            );
          }
          const linePreviews = previewUrlsByLine.get(idx);
          if (linePreviews && linePreviews.length > 0) {
            return (
              <React.Fragment key={idx}>
                <div className="min-h-[1.3em]">
                  {renderRichSegments(line.segments, autoLoadImages, onOpenLightbox, false, onJumpToFloor)}
                </div>
                {linePreviews.map((previewUrl) => (
                  <LinkPreviewCard
                    key={previewUrl}
                    url={previewUrl}
                    autoLoad={autoLoadImages}
                  />
                ))}
              </React.Fragment>
            );
          }
          return (
            <div key={idx} className="min-h-[1.3em]">
              {renderRichSegments(line.segments, autoLoadImages, onOpenLightbox, false, onJumpToFloor)}
            </div>
          );
        })}
      </div>

      {truncatedWarning && (
        <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-300">
          {truncatedWarning}
        </div>
      )}
    </>
  );
});

const PushRow = React.memo(function PushRow({
  push: p,
  pushIndex,
  pushKey,
  authorId,
  commentMode,
  sameAsPrev,
  mergedWithPrev,
  mergedWithNext,
  groupEndFloor,
  groupTag,
  groupVoteCount,
  isFirstNew,
  newCount,
  isNew,
  isSelf,
  sameIpGroupIndex,
  isHighlighted,
  isUserHighlighted,
  isUserHighlightActive,
  isOpInsertHighlighted,
  isOpInsertHighlightActive,
  pushColorStyle,
  canManageOwnComment,
  autoLoadImages,
  onSelectUser,
  onFilterIp,
  onLongPressTouchEnd,
  onOpenLightbox,
  onJumpToFloor,
  onQuoteFloor,
  floorPreviewTarget = null,
  floorPreviewInInlineReply = false,
  onJumpFromFloorPreview,
  onCloseFloorPreview,
  onEditComment,
  onDeleteComment,
}: PushRowProps) {
  const handleFloorRefClick = useCallback(
    (targetFloor: number) => {
      onJumpToFloor(targetFloor, p.floor, false);
    },
    [onJumpToFloor, p.floor],
  );
  const handleInlineReplyFloorRefClick = useCallback(
    (targetFloor: number) => {
      onJumpToFloor(targetFloor, p.floor, true);
    },
    [onJumpToFloor, p.floor],
  );
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const editInputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!canManageOwnComment || p.isDeleted || p.isRemoved) {
      setEditing(false);
      setConfirmingDelete(false);
      setEditError(null);
      setDeleteError(null);
    }
  }, [canManageOwnComment, p.isDeleted, p.isRemoved]);

  const editWrap = useMemo(
    () => (editing ? wrapCommentForNest(editText) : null),
    [editing, editText],
  );
  const editRawBytes = useMemo(
    () => (editing ? getUtf8ByteLength(editText) : 0),
    [editing, editText],
  );
  const isEditOverLimit = Boolean(
    editWrap?.truncated || editRawBytes > NEST_COMMENT_MAX_BYTES,
  );

  const isTombstone = Boolean(p.isDeleted || p.isRemoved);
  const isNestComment = p.mode === 'nest' || commentMode === 'nest';

  const buildUserSheetTarget = useCallback((): PushUserSheetTarget => {
    const { ip } = splitPushIpAndTime(p.ipDatetime);
    return {
      userId: p.userId,
      isOp: p.isOp,
      ip: ip ?? undefined,
      pushTag: p.tag,
      pushContent: isTombstone ? undefined : extractCommentPlainText(p),
      pushFloor: p.floor,
      pushIndex,
      pushKey,
    };
  }, [isTombstone, p, pushIndex, pushKey]);

  const handleOpenSheetFromRow = useCallback(
    (source: 'touch' | 'contextmenu') => {
      onSelectUser(buildUserSheetTarget(), source);
    },
    [buildUserSheetTarget, onSelectUser],
  );

  const longPressHandlers = usePushRowLongPress({
    disabled: editing,
    onOpen: handleOpenSheetFromRow,
    onLongPressTouchEnd,
  });

  const effectiveHeaderTag = !isNestComment && !isTombstone ? groupTag : p.tag;
  const tagColor = getPushTagColorClass(effectiveHeaderTag, pushColorStyle, isTombstone);
  const userIdColorClass = getPushUserIdColorClass(pushColorStyle, {
    isOp: p.isOp,
    isTombstone,
    interactive: true,
  });
  const pushContentColorClass = getPushContentColorClass(pushColorStyle);

  const handleOpenEdit = () => {
    setConfirmingDelete(false);
    setDeleteError(null);
    setEditError(null);
    setEditText(extractCommentPlainText(p));
    setEditing(true);
  };

  const handleSaveEdit = async () => {
    if (!onEditComment || savingEdit) return;
    const trimmed = editText.trim();
    if (!trimmed) {
      setEditError('留言內容不可為空');
      return;
    }
    if (isEditOverLimit) {
      setEditError(`留言超出上限（最多 ${NEST_COMMENT_MAX_ROWS} 行 / ${NEST_COMMENT_MAX_BYTES} 位元組）`);
      return;
    }
    setSavingEdit(true);
    setEditError(null);
    try {
      await onEditComment(p.floor, trimmed);
      setEditing(false);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : '更新留言失敗，請稍後重試');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!onDeleteComment || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await onDeleteComment(p.floor);
      setConfirmingDelete(false);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : '刪除留言失敗，請稍後重試');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <React.Fragment>
      {isFirstNew && newCount > 0 && (
        <div
          id="minptt-new-pushes-divider"
          className="flex items-center gap-2 bg-emerald-500/10 px-3 py-1.5 text-[0.6875rem] font-semibold text-emerald-400 @[30rem]/reader:px-3.5"
        >
          <span className="h-px flex-1 bg-emerald-500/30" />
          <span>以下為 {newCount} 則新推文</span>
          <span className="h-px flex-1 bg-emerald-500/30" />
        </div>
      )}
      <div
        id={`minptt-floor-${p.floor}`}
        data-floor={p.floor}
        data-merged-continuation={mergedWithPrev ? 'true' : undefined}
        data-self={isSelf ? 'true' : undefined}
        data-same-ip-group={sameIpGroupIndex !== null ? String(sameIpGroupIndex) : undefined}
        data-highlighted={isUserHighlighted ? 'true' : undefined}
        data-highlight-active={isUserHighlightActive ? 'true' : undefined}
        {...longPressHandlers}
        className={`no-touch-callout pointer-fine:select-text! px-3 py-2.5 transition-[background-color,box-shadow,opacity] @[30rem]/reader:px-3.5 ${
          isHighlighted
            ? isUserHighlighted
              ? 'border-l-2 border-l-[var(--accent)] pl-[0.625rem] @[30rem]/reader:pl-[0.75rem] ring-1 ring-inset ring-[var(--accent)] bg-[var(--accent)]/10'
              : 'ring-1 ring-inset ring-[var(--accent)] bg-[var(--accent)]/10'
            : isUserHighlightActive
              ? 'border-l-2 border-l-[var(--accent)] bg-[var(--accent)]/20 pl-[0.625rem] @[30rem]/reader:pl-[0.75rem] ring-1 ring-inset ring-[var(--accent)]/45'
              : isUserHighlighted
                ? 'border-l-2 border-l-[var(--accent)] bg-[var(--accent)]/12 pl-[0.625rem] @[30rem]/reader:pl-[0.75rem]'
                : isNew
                  ? 'bg-emerald-500/[0.07]'
                  : isSelf
                    ? 'border-l-2 border-l-sky-400/70 bg-sky-500/[0.045] pl-[0.625rem] @[30rem]/reader:pl-[0.75rem]'
                    : p.isOp
                      ? 'bg-emerald-500/[0.04]'
                      : ''
        } ${
          mergedWithPrev
            ? 'border-t-0 pt-0.5'
            : sameAsPrev && !isFirstNew
              ? 'border-t-0 pt-1.5'
              : ''
        } ${
          mergedWithNext ? 'border-b-0! pb-0.5' : ''
        } ${
          p.inlineReplies && p.inlineReplies.length > 0 ? 'border-b-[var(--border-strong)]' : ''
        }`}
      >
        <div
          className={`min-w-0 ${
            sameAsPrev && !isFirstNew && !mergedWithPrev
              ? isUserHighlighted
                ? 'border-l-2 border-l-[var(--accent)]/45 pl-2.5'
                : 'border-l-2 border-l-[var(--border-strong)] pl-2.5'
              : ''
          }`}
        >
          {mergedWithPrev && !editing && !isTombstone ? (
            <div className={`break-words ${pushContentColorClass} ${PUSH_TEXT_FONT_CLASS}`}>
              {renderRichSegments(
                p.segments,
                autoLoadImages,
                onOpenLightbox,
                true,
                handleFloorRefClick,
              )}
            </div>
          ) : (
            <>
          <div className="flex items-center gap-1.5 text-xs">
            <span
              data-testid={`push-tag-${p.floor}`}
              className={`inline-flex h-[1.125rem] min-w-[1.125rem] shrink-0 items-center justify-center rounded px-0.5 text-[0.6875rem] font-bold leading-none ${tagColor}`}
            >
              {isNestComment && p.tag === '→' ? (
                <MessageSquare className="h-2.5 w-2.5" />
              ) : (
                effectiveHeaderTag
              )}
            </span>
            {!isNestComment &&
              !isTombstone &&
              (effectiveHeaderTag === '推' || effectiveHeaderTag === '噓') &&
              groupVoteCount > 1 && (
                <span
                  data-testid={`push-tag-count-${p.floor}`}
                  className={`font-mono-num -ml-1 shrink-0 text-[0.65625rem] font-bold leading-none ${
                    pushColorStyle === 'classic'
                      ? effectiveHeaderTag === '推'
                        ? 'text-[var(--ansi-hl)]'
                        : 'text-[var(--ansi-f1-hl)]'
                      : effectiveHeaderTag === '推'
                        ? 'text-emerald-400'
                        : 'text-rose-400'
                  }`}
                >
                  ×{groupVoteCount}
                </span>
              )}
            <button
              type="button"
              onClick={() => onSelectUser(buildUserSheetTarget(), 'click')}
              title="點擊開啟此 ID 的快捷選單"
              className={`no-touch-callout min-w-0 truncate select-none font-semibold ${userIdColorClass}`}
            >
              {p.userId}
            </button>
              {p.isOp && (
                <span className={PUSH_OP_BADGE_CLASS}>
                  原PO
                </span>
              )}
              {isSelf && (
                <span
                  data-testid={`push-self-badge-${p.floor}`}
                  className={PUSH_SELF_BADGE_CLASS}
                >
                  我
                </span>
              )}
              {sameIpGroupIndex !== null && !isTombstone && (() => {
                const { ip: ipForBadge } = splitPushIpAndTime(p.ipDatetime);
                if (!ipForBadge) return null;
                return (
                  <button
                    type="button"
                    data-testid={`push-same-ip-badge-${p.floor}`}
                    onClick={() => onFilterIp?.(ipForBadge)}
                    title={`點擊篩選同 IP（${ipForBadge}，共用網路亦可能相同）`}
                    aria-label={`篩選同 IP 群組 ${sameIpGroupIndex}`}
                    className={`no-touch-callout font-mono-num shrink-0 select-none rounded px-1 py-0.5 text-[0.625rem] font-semibold leading-none transition active:scale-95 ${getSameIpBadgeToneClass(sameIpGroupIndex)}`}
                  >
                    IP#{sameIpGroupIndex}
                  </button>
                );
              })()}
              {(() => {
                const { ip: ipOnly, time: timeOnly } = splitPushIpAndTime(p.ipDatetime);
                return (
                  <span
                    title={p.ipDatetime}
                    className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap"
                  >
                    {p.isEdited && !isTombstone && (
                      <span
                        data-testid={`comment-edited-${p.floor}`}
                        className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-xs text-[var(--text-muted)]"
                      >
                        已編輯
                      </span>
                    )}
                    {ipOnly && (
                      <span className="font-mono-num hidden text-[0.65625rem] text-[var(--text-muted)] @[30rem]/reader:inline">
                        {ipOnly}
                      </span>
                    )}
                    <button
                      type="button"
                      data-testid={`floor-badge-${p.floor}`}
                      onClick={() => onQuoteFloor(p.floor)}
                      title={
                        groupEndFloor > p.floor
                          ? '點擊引用此段首樓（長按任一行可引用單樓）'
                          : '點擊引用樓層'
                      }
                      aria-label={`引用 ${p.floor}F`}
                      className="no-touch-callout font-mono-num select-none rounded px-1 py-0.5 text-right text-[0.65625rem] font-medium text-[var(--text-muted)] transition hover:bg-[var(--accent)]/15 hover:text-[var(--accent-strong)] active:scale-95"
                    >
                      {formatPushFloorLabel(p.floor, groupEndFloor)}
                    </button>
                    {timeOnly && (
                      <span className="font-mono-num text-right text-[0.65625rem] text-[var(--text-muted)]">
                        {timeOnly}
                      </span>
                    )}
                  </span>
                );
              })()}
            </div>

            {p.isDeleted ? (
              <div
                data-testid={`comment-deleted-${p.floor}`}
                className="mt-1 text-xs italic text-[var(--text-muted)]"
              >
                此留言已由作者刪除
              </div>
            ) : p.isRemoved ? (
              <div
                data-testid={`comment-removed-${p.floor}`}
                className="mt-1 text-xs italic text-[var(--text-muted)]"
              >
                此留言已被板主移除{p.removalReason ? `（${p.removalReason}）` : ''}
              </div>
            ) : editing ? (
              <div
                data-testid={`edit-comment-box-${p.floor}`}
                className="mt-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-app)] p-2.5"
              >
                <div className="relative">
                  <textarea
                    ref={editInputRef}
                    data-testid={`edit-comment-input-${p.floor}`}
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        if (!isEditOverLimit) {
                          void handleSaveEdit();
                        }
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        if (!savingEdit) setEditing(false);
                      }
                    }}
                    rows={3}
                    disabled={savingEdit}
                    className={`w-full resize-y rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2 pl-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:text-xs ${
                      editText.length > 0 && !savingEdit ? 'pr-9' : 'pr-2.5'
                    }`}
                  />
                  {editText.length > 0 && !savingEdit && (
                    <button
                      type="button"
                      data-testid={`edit-comment-clear-btn-${p.floor}`}
                      aria-label="清空編輯文字"
                      title="清空文字"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setEditText('');
                        setEditError(null);
                        editInputRef.current?.focus();
                      }}
                      className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                {editError && (
                  <p className="mt-1 text-xs text-rose-400">{editError}</p>
                )}
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span
                    data-testid={`edit-comment-counter-${p.floor}`}
                    className={`font-mono-num text-xs ${
                      isEditOverLimit
                        ? 'font-semibold text-rose-400'
                        : editRawBytes >= NEST_COMMENT_MAX_BYTES - 100
                          ? 'font-semibold text-amber-400'
                          : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {editWrap?.rowCount ?? 0}/{NEST_COMMENT_MAX_ROWS} 行 · {editRawBytes}/
                    {NEST_COMMENT_MAX_BYTES} B{isEditOverLimit ? '（超出上限）' : ''}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid={`cancel-edit-comment-btn-${p.floor}`}
                      disabled={savingEdit}
                      onClick={() => {
                        setEditing(false);
                        setEditError(null);
                      }}
                      className="rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] disabled:opacity-45"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      data-testid={`save-comment-btn-${p.floor}`}
                      disabled={savingEdit || !editText.trim() || isEditOverLimit}
                      onClick={() => void handleSaveEdit()}
                      className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1 text-xs font-bold text-[var(--accent-fg)] transition hover:brightness-110 disabled:opacity-45"
                    >
                      {savingEdit && <Loader2 className="h-3 w-3 animate-spin" />}
                      儲存
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div
                className={`mt-1 break-words ${pushContentColorClass} ${PUSH_TEXT_FONT_CLASS}`}
              >
                {p.commentLines && p.commentLines.length > 0 ? (
                  <div
                    data-testid={`nest-comment-lines-${p.floor}`}
                    className="space-y-0.5 whitespace-pre-wrap"
                  >
                    {p.commentLines.map((line, lineIdx) =>
                      line.segments.length === 0 ? (
                        <div key={lineIdx} className="h-2.5" />
                      ) : (
                        <div key={lineIdx} className="min-h-[1.25em]">
                          {renderRichSegments(
                            line.segments,
                            autoLoadImages,
                            onOpenLightbox,
                            true,
                            handleFloorRefClick,
                          )}
                        </div>
                      ),
                    )}
                  </div>
                ) : (
                  renderRichSegments(
                    p.segments,
                    autoLoadImages,
                    onOpenLightbox,
                    true,
                    handleFloorRefClick,
                  )
                )}
              </div>
            )}

            {canManageOwnComment && !editing && !isTombstone && (
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                {!confirmingDelete ? (
                  <>
                    <button
                      type="button"
                      data-testid={`edit-comment-btn-${p.floor}`}
                      aria-label={`編輯 ${p.floor}F 留言`}
                      onClick={handleOpenEdit}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <Pencil className="h-3 w-3" />
                      編輯
                    </button>
                    <button
                      type="button"
                      data-testid={`delete-comment-btn-${p.floor}`}
                      aria-label={`刪除 ${p.floor}F 留言`}
                      onClick={() => {
                        setDeleteError(null);
                        setConfirmingDelete(true);
                      }}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-[var(--text-muted)] transition hover:bg-rose-500/10 hover:text-rose-400"
                    >
                      <Trash2 className="h-3 w-3" />
                      刪除
                    </button>
                  </>
                ) : (
                  <div
                    data-testid={`confirm-delete-comment-${p.floor}`}
                    className="flex flex-wrap items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs"
                  >
                    <span className="font-medium text-rose-300">確定刪除此留言？</span>
                    {deleteError && <span className="text-rose-400">{deleteError}</span>}
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`cancel-delete-comment-btn-${p.floor}`}
                        disabled={deleting}
                        onClick={() => {
                          setConfirmingDelete(false);
                          setDeleteError(null);
                        }}
                        className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text-primary)] disabled:opacity-45"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        data-testid={`confirm-delete-comment-btn-${p.floor}`}
                        disabled={deleting}
                        onClick={() => void handleConfirmDelete()}
                        className="inline-flex items-center gap-1 rounded-md bg-rose-600 px-2 py-0.5 text-xs font-bold text-white disabled:opacity-55"
                      >
                        {deleting && <Loader2 className="h-3 w-3 animate-spin" />}
                        確認刪除
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
            </>
          )}
          {floorPreviewTarget && !floorPreviewInInlineReply && (
            <FloorRefPreviewCard
              target={floorPreviewTarget}
              fromFloor={p.floor}
              pushColorStyle={pushColorStyle}
              className={`mt-1.5 ${mergedWithNext ? 'mb-1' : ''}`}
              onJump={onJumpFromFloorPreview}
              onClose={onCloseFloorPreview}
            />
          )}
        </div>
      </div>

      {p.inlineReplies && p.inlineReplies.length > 0 && (
        <div
          data-testid={`inline-reply-${p.floor}`}
          data-highlighted={isOpInsertHighlighted ? 'true' : undefined}
          data-highlight-active={isOpInsertHighlightActive ? 'true' : undefined}
          className={`border-b-[var(--border-strong)] border-l-[3px] border-l-[var(--accent)] py-3 pr-3 pl-[0.5625rem] sm:pr-3.5 sm:pl-[0.6875rem] ${
            isOpInsertHighlightActive
              ? 'bg-[var(--accent)]/14 ring-1 ring-inset ring-[var(--accent)]/45'
              : isOpInsertHighlighted
                ? 'bg-[var(--accent)]/10'
                : 'bg-[var(--bg-app)]'
          }`}
        >
          <div className="mb-1.5 flex items-center gap-1.5 text-xs">
            <span className={PUSH_OP_BADGE_CLASS}>原PO</span>
            {authorId && (
              <span
                className={`min-w-0 truncate font-semibold ${getPushUserIdColorClass(pushColorStyle, { isOp: true })}`}
              >
                {authorId}
              </span>
            )}
            <span className="ml-auto shrink-0 text-[0.65625rem] font-medium text-[var(--text-muted)]">
              作者補充
            </span>
          </div>
          <div
            className={`space-y-0.5 whitespace-pre-wrap break-words leading-relaxed text-[var(--text-primary)] ${PUSH_TEXT_FONT_CLASS}`}
          >
            {p.inlineReplies.map((line, lineIdx) => {
              if (line.segments.length === 0) {
                return <div key={lineIdx} className="h-2.5" />;
              }
              return (
                <div key={lineIdx} className="min-h-[1.25em]">
                  {renderRichSegments(
                    line.segments,
                    autoLoadImages,
                    onOpenLightbox,
                    true,
                    handleInlineReplyFloorRefClick,
                  )}
                </div>
              );
            })}
          </div>
          {floorPreviewTarget && floorPreviewInInlineReply && (
            <FloorRefPreviewCard
              target={floorPreviewTarget}
              fromFloor={p.floor}
              pushColorStyle={pushColorStyle}
              className="mt-2"
              onJump={onJumpFromFloorPreview}
              onClose={onCloseFloorPreview}
            />
          )}
        </div>
      )}
    </React.Fragment>
  );
});

interface QuickPushBarHandle {
  insertFloorQuote: (floor: number) => void;
}

interface QuickPushBarProps {
  board: string;
  articleId: string;
  aid: string | null;
  articleKey: string;
  authorId: string;
  commentMode?: 'legacy' | 'nest';
  pushColorStyle?: PushColorStyle;
  readerDockSide?: ReaderDockSide;
  readerWidthClass?: string;
  preferCompactDock?: boolean;
  isVisible?: boolean;
  onOpenLogin: () => void;
  onScrollTop: () => void;
  onScrollToPushes: () => void;
  onScrollToLatest: () => void;
  mobileRefreshLoading?: boolean;
  mobileMoreOpen?: boolean;
  mobileJump?: {
    kind: 'top' | 'pushes' | 'latest';
    label: string;
  } | null;
  onMobileRefresh?: () => void;
  onMobileToggleMore?: () => void;
  onPushingChange?: (pushing: boolean) => void;
  onPushCommitted: (payload: {
    articleKey: string;
    board: string;
    articleId: string;
    chunks: string[];
    primaryTag: PushTag;
    userId: string;
    isNest?: boolean;
  }) => void;
}

interface PendingPushContext {
  articleKey: string;
  draftKey: string;
  board: string;
  articleId: string;
  content: string;
  chunks: string[];
  isNest: boolean;
  sentCount: number;
  committedCount: number;
  primaryTag: PushTag;
  resolvedUser: string;
  settled: boolean;
}

const QuickPushBar = React.memo(
  React.forwardRef<QuickPushBarHandle, QuickPushBarProps>(function QuickPushBar(
    {
      board,
      articleId,
      aid,
      articleKey,
      authorId,
      commentMode,
      pushColorStyle = 'modern',
      readerDockSide = 'right',
      readerWidthClass = 'max-w-3xl',
      preferCompactDock = false,
      isVisible = true,
      onOpenLogin,
      onScrollTop,
      onScrollToPushes,
      onScrollToLatest,
      mobileRefreshLoading = false,
      mobileMoreOpen = false,
      mobileJump = null,
      onMobileRefresh,
      onMobileToggleMore,
      onPushingChange,
      onPushCommitted,
    },
    ref,
  ) {
    const bbs = useBbsSessionSelector((s) => ({
      accountState: resolveBbsAccountState(s),
      isAuthenticated: s.isAuthenticated,
      username: s.username,
      savedUsername: s.savedUsername,
      effectiveUsername: s.effectiveUsername,
    }));
    const draftOwner = (bbs.effectiveUsername || bbs.username || bbs.savedUsername || '').trim().toLowerCase() || '_anon';
    const draftKey = makePushDraftKey(draftOwner, articleKey);
    const activeDraftKeyRef = useRef(draftKey);
    activeDraftKeyRef.current = draftKey;
    const prevDraftKeyRef = useRef(draftKey);
    const [pushType, setPushType] = useState<PushType>('push');
    const [pushText, setPushText] = useState(() => readPushDraft(draftKey));
    const [isComposerFocused, setIsComposerFocused] = useState(false);
    const [pushing, setPushing] = useState(false);
    const pushingRef = useRef(false);
    const pendingPushRef = useRef<PendingPushContext | null>(null);
    const onPushingChangeRef = useRef(onPushingChange);
    onPushingChangeRef.current = onPushingChange;
    const onPushCommittedRef = useRef(onPushCommitted);
    onPushCommittedRef.current = onPushCommitted;
    const [pushProgress, setPushProgress] = useState<QuickPushProgressState | null>(null);
    const [pushFeedback, setPushFeedback] = useState<{
      kind: 'ok' | 'info' | 'err';
      text: string;
    } | null>(null);
    const [uploadingImage, setUploadingImage] = useState(false);
    const [shorteningUrls, setShorteningUrls] = useState(false);
    const pushInputRef = useRef<HTMLTextAreaElement | null>(null);
    const pushTextRef = useRef(pushText);
    pushTextRef.current = pushText;
    const lastSelectionRef = useRef<{ start: number; end: number } | null>(null);
    const pendingCaretRef = useRef<number | null>(null);
    const imageInputRef = useRef<HTMLInputElement | null>(null);
    const pushAbortRef = useRef<AbortController | null>(null);
    const mediaAbortRef = useRef<AbortController | null>(null);
    const shortenAbortRef = useRef<AbortController | null>(null);
    const pushFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const activeArticleKeyRef = useRef(articleKey);
    activeArticleKeyRef.current = articleKey;
    const mountedRef = useRef(true);
    const isNestMode = commentMode === 'nest';
    const demoMode = isDemoMode();
    const expanded =
      isNestMode ||
      isComposerFocused ||
      pushText.length > 0 ||
      uploadingImage ||
      shorteningUrls;
    const mobileComposerActive =
      isComposerFocused || pushText.length > 0 || uploadingImage || shorteningUrls;
    const hasMobileDockActions = Boolean(onMobileRefresh || onMobileToggleMore || mobileJump);
    const mobileIdle = !mobileComposerActive && hasMobileDockActions;
    const showMobileDock = mobileIdle;

    const updatePushText = useCallback((next: string) => {
      pushTextRef.current = next;
      setPushText(next);
    }, []);

    const prevTextareaValueRef = useRef<string | null>(null);
    const prevTextareaWidthRef = useRef<number>(0);
    const syncTextareaHeight = useCallback((el: HTMLTextAreaElement | null) => {
      if (!el) return;
      const width = el.clientWidth;
      if (
        prevTextareaValueRef.current === el.value &&
        prevTextareaWidthRef.current === width &&
        el.style.height
      ) {
        return;
      }
      prevTextareaValueRef.current = el.value;
      prevTextareaWidthRef.current = width;
      if (!el.value) {
        if (el.style.height) el.style.height = '';
        return;
      }
      const prevHeight = el.style.height;
      el.style.height = 'auto';
      if (el.scrollHeight > 0) {
        const nextHeight = `${Math.min(el.scrollHeight, 112)}px`;
        if (nextHeight !== prevHeight || el.style.height !== nextHeight) {
          el.style.height = nextHeight;
        }
      } else if (prevHeight) {
        el.style.height = prevHeight;
      }
    }, []);

    const captureSelection = useCallback((el: HTMLTextAreaElement) => {
      if (
        document.activeElement === el &&
        typeof el.selectionStart === 'number' &&
        typeof el.selectionEnd === 'number'
      ) {
        lastSelectionRef.current = {
          start: el.selectionStart,
          end: el.selectionEnd,
        };
      }
    }, []);

    const clearFeedbackTimer = useCallback(() => {
      if (pushFeedbackTimerRef.current) {
        clearTimeout(pushFeedbackTimerRef.current);
        pushFeedbackTimerRef.current = null;
      }
    }, []);

    const showPushFeedback = useCallback(
      (kind: 'ok' | 'info' | 'err', text: string, autoHideMs?: number) => {
        clearFeedbackTimer();
        setPushFeedback({ kind, text });
        if (autoHideMs && autoHideMs > 0) {
          pushFeedbackTimerRef.current = setTimeout(() => {
            setPushFeedback(null);
            pushFeedbackTimerRef.current = null;
          }, autoHideMs);
        }
      },
      [clearFeedbackTimer],
    );

    useImperativeHandle(
      ref,
      () => ({
        insertFloorQuote(floor: number) {
          if (pushingRef.current) return;
          const token = `>>${floor} `;
          const prev = pushTextRef.current;
          const next = !prev ? token : `${prev}${!/\s$/.test(prev) ? ' ' : ''}${token}`;
          const nextPos = next.length;
          pendingCaretRef.current = nextPos;
          lastSelectionRef.current = { start: nextPos, end: nextPos };
          updatePushText(next);
          setIsComposerFocused(true);
          pushInputRef.current?.focus();
          requestAnimationFrame(() => {
            if (!mountedRef.current) return;
            const targetEl = pushInputRef.current;
            if (!targetEl) return;
            targetEl.focus();
            try {
              targetEl.setSelectionRange(nextPos, nextPos);
            } catch {
              // ignore selection errors on detached or non-selectable inputs
            }
            syncTextareaHeight(targetEl);
            targetEl.scrollTop = targetEl.scrollHeight;
          });
        },
      }),
      [syncTextareaHeight, updatePushText],
    );

    const flushPendingOrDraft = useCallback((targetDraftKey: string) => {
      const ctx = pendingPushRef.current;
      if (pushingRef.current && ctx && !ctx.settled && ctx.draftKey === targetDraftKey) {
        if (!ctx.isNest && ctx.sentCount > ctx.committedCount) {
          const deltaChunks = ctx.chunks.slice(ctx.committedCount, ctx.sentCount);
          const isFirstChunk = ctx.committedCount === 0;
          ctx.committedCount = ctx.sentCount;
          if (deltaChunks.length > 0) {
            onPushCommittedRef.current({
              articleKey: ctx.articleKey,
              board: ctx.board,
              articleId: ctx.articleId,
              chunks: deltaChunks,
              primaryTag: isFirstChunk ? ctx.primaryTag : '→',
              userId: ctx.resolvedUser,
              isNest: false,
            });
          }
        }
        const remaining =
          !ctx.isNest && ctx.sentCount > 0
            ? ctx.chunks.slice(ctx.sentCount).join('\n')
            : ctx.content;
        writePushDraft(ctx.draftKey, remaining);
      } else if (!pushingRef.current) {
        writePushDraft(targetDraftKey, pushTextRef.current);
      }
    }, []);

    useEffect(() => {
      onPushingChangeRef.current?.(pushing);
      return () => {
        if (pushing) {
          onPushingChangeRef.current?.(false);
        }
      };
    }, [pushing]);

    useEffect(() => {
      if (pushingRef.current || prevDraftKeyRef.current !== draftKey) return;
      const key = draftKey;
      const text = pushText;
      if (!text.trim()) {
        writePushDraft(key, '');
        return;
      }
      const timer = setTimeout(() => {
        if (!pushingRef.current && activeDraftKeyRef.current === key) {
          writePushDraft(key, text);
        }
      }, 250);
      return () => clearTimeout(timer);
    }, [draftKey, pushText]);

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
        flushPendingOrDraft(activeDraftKeyRef.current);
        pushingRef.current = false;
        onPushingChangeRef.current?.(false);
        pushAbortRef.current?.abort();
        pushAbortRef.current = null;
        mediaAbortRef.current?.abort();
        mediaAbortRef.current = null;
        shortenAbortRef.current?.abort();
        shortenAbortRef.current = null;
        clearFeedbackTimer();
      };
    }, [clearFeedbackTimer, flushPendingOrDraft]);

    // Reload owner-scoped draft when switching accounts on the same article
    // (article switches remount QuickPushBar via `key={articleKey}`).
    useEffect(() => {
      if (prevDraftKeyRef.current === draftKey) return;
      mediaAbortRef.current?.abort();
      mediaAbortRef.current = null;
      shortenAbortRef.current?.abort();
      shortenAbortRef.current = null;
      setUploadingImage(false);
      setShorteningUrls(false);
      if (!pushingRef.current) {
        writePushDraft(prevDraftKeyRef.current, pushTextRef.current);
        updatePushText(readPushDraft(draftKey));
      }
      prevDraftKeyRef.current = draftKey;
    }, [draftKey, updatePushText]);

    useEffect(() => {
      return subscribeSettledPushDraft(draftKey, (submittedText) => {
        if (!mountedRef.current || activeDraftKeyRef.current !== draftKey) return;
        if (!pushingRef.current && pushTextRef.current.trim() === submittedText) {
          updatePushText('');
          lastSelectionRef.current = null;
          pendingCaretRef.current = null;
        }
      });
    }, [draftKey, updatePushText]);

    useEffect(() => {
      if (!isVisible) {
        setIsComposerFocused(false);
        pushInputRef.current?.blur();
      }
    }, [isVisible]);

    useLayoutEffect(() => {
      const el = pushInputRef.current;
      if (!el) return;
      if (expanded && isVisible) {
        syncTextareaHeight(el);
      } else if (!expanded) {
        el.style.height = '';
      }
      if (pendingCaretRef.current !== null) {
        const pos = Math.max(0, Math.min(pendingCaretRef.current, el.value.length));
        pendingCaretRef.current = null;
        try {
          el.setSelectionRange(pos, pos);
        } catch {
          // ignore selection errors on detached or non-selectable inputs
        }
        el.scrollTop = el.scrollHeight;
      }
    }, [pushText, expanded, isVisible, readerWidthClass, isNestMode, syncTextareaHeight]);

    const accountState = bbs.accountState;
    const isSignedIn = accountState !== 'logged_out';
    const displayUser = bbs.effectiveUsername || bbs.username;
    const byteLimit = 34;
    const splitLines = useMemo(
      () => (!isNestMode && pushText.trim() ? splitPushText(pushText, byteLimit) : []),
      [isNestMode, pushText, byteLimit],
    );
    const splitLineCount = Math.max(1, splitLines.length);
    const lastLineBytes = useMemo(() => {
      if (isNestMode || !pushText) return 0;
      if (/\n$/.test(pushText)) return 0;
      if (splitLines.length > 0) {
        return getBig5ByteLength(splitLines[splitLines.length - 1]);
      }
      return getBig5ByteLength(pushText);
    }, [isNestMode, pushText, splitLines]);
    const nestWrap = useMemo(
      () => (isNestMode ? wrapCommentForNest(pushText, NEST_COMMENT_LINE_COLS) : null),
      [isNestMode, pushText],
    );
    const nestRawBytes = useMemo(
      () => (isNestMode ? getUtf8ByteLength(pushText) : 0),
      [isNestMode, pushText],
    );
    const isNestOverLimit = Boolean(
      isNestMode && (nestWrap?.truncated || nestRawBytes > NEST_COMMENT_MAX_BYTES),
    );
    const shortenableUrls = useMemo(
      () => extractShortenableUrls(pushText, 28),
      [pushText],
    );

    const insertUrlIntoPushText = useCallback(
      (url: string) => {
        const cleanUrl = url.trim();
        if (!cleanUrl) return;
        const el = pushInputRef.current;
        const current = pushTextRef.current;
        const hasLiveSelection =
          el != null &&
          typeof el.selectionStart === 'number' &&
          typeof el.selectionEnd === 'number' &&
          (document.activeElement === el ||
            el.selectionStart !== el.selectionEnd ||
            el.selectionStart > 0);
        const savedSel = lastSelectionRef.current;

        let rawStart: number;
        let rawEnd: number;
        if (hasLiveSelection && el) {
          rawStart = el.selectionStart!;
          rawEnd = el.selectionEnd!;
        } else if (savedSel) {
          rawStart = savedSel.start;
          rawEnd = savedSel.end;
        } else {
          rawStart = current.length;
          rawEnd = current.length;
        }

        const start = Math.max(0, Math.min(rawStart, current.length));
        const end = Math.max(start, Math.min(rawEnd, current.length));
        const before = current.slice(0, start);
        const after = current.slice(end);
        const needSpaceBefore = before.length > 0 && !/\s$/.test(before);
        const needSpaceAfter = after.length > 0 && !/^\s/.test(after);
        const inserted = `${needSpaceBefore ? ' ' : ''}${cleanUrl}${needSpaceAfter ? ' ' : ''}`;
        const nextText = `${before}${inserted}${after}`;
        const nextCaretPos = before.length + inserted.length;

        pendingCaretRef.current = nextCaretPos;
        lastSelectionRef.current = { start: nextCaretPos, end: nextCaretPos };
        updatePushText(nextText);
        setIsComposerFocused(true);

        if (el) {
          el.focus();
        }
        requestAnimationFrame(() => {
          if (!mountedRef.current) return;
          const targetEl = pushInputRef.current;
          if (!targetEl) return;
          targetEl.focus();
          try {
            targetEl.setSelectionRange(nextCaretPos, nextCaretPos);
          } catch {
            // ignore selection errors on detached or non-selectable inputs
          }
          syncTextareaHeight(targetEl);
          targetEl.scrollTop = targetEl.scrollHeight;
        });
      },
      [syncTextareaHeight, updatePushText],
    );

    const handleUploadImage = useCallback(
      async (file: File) => {
        if (pushingRef.current || pushing || uploadingImage || demoMode) return;
        const targetArticleKey = articleKey;
        const targetDraftKey = draftKey;
        const controller = new AbortController();
        mediaAbortRef.current?.abort();
        mediaAbortRef.current = controller;
        setUploadingImage(true);
        try {
          const result = await uploadImageFile(file, { signal: controller.signal });
          if (
            !mountedRef.current ||
            pushingRef.current ||
            controller.signal.aborted ||
            activeArticleKeyRef.current !== targetArticleKey ||
            activeDraftKeyRef.current !== targetDraftKey
          ) {
            return;
          }
          insertUrlIntoPushText(result.url);
          showPushFeedback('ok', '已上傳圖片', 3000);
        } catch (err) {
          if (
            !mountedRef.current ||
            controller.signal.aborted ||
            activeArticleKeyRef.current !== targetArticleKey ||
            activeDraftKeyRef.current !== targetDraftKey ||
            isAbortError(err)
          ) {
            return;
          }
          showPushFeedback(
            'err',
            err instanceof Error ? err.message : '圖片上傳失敗，請稍後重試',
            5000,
          );
        } finally {
          if (mediaAbortRef.current === controller) {
            mediaAbortRef.current = null;
          }
          if (
            mountedRef.current &&
            !controller.signal.aborted &&
            activeArticleKeyRef.current === targetArticleKey &&
            activeDraftKeyRef.current === targetDraftKey
          ) {
            setUploadingImage(false);
          }
        }
      },
      [articleKey, demoMode, draftKey, insertUrlIntoPushText, pushing, showPushFeedback, uploadingImage],
    );

    const handleImageFileChange = useCallback(
      (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        void handleUploadImage(file);
      },
      [handleUploadImage],
    );

    const handleInputPaste = useCallback(
      (e: React.ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const items = Array.from(e.clipboardData?.items ?? []);
        let imageFile: File | null = null;
        for (const item of items) {
          if (item.kind === 'file' && item.type.startsWith('image/')) {
            imageFile = item.getAsFile();
            if (imageFile) break;
          }
        }
        if (!imageFile) {
          const files = Array.from(e.clipboardData?.files ?? []);
          imageFile = files.find((f) => f.type.startsWith('image/')) ?? null;
        }
        if (!imageFile) return;
        e.preventDefault();
        if (pushingRef.current || pushing || uploadingImage || demoMode) return;
        void handleUploadImage(imageFile);
      },
      [demoMode, handleUploadImage, pushing, uploadingImage],
    );

    const handleShortenPushUrls = useCallback(async () => {
      if (pushingRef.current || pushing || shorteningUrls || demoMode) return;
      const sourceText = pushTextRef.current;
      if (extractShortenableUrls(sourceText, 28).length === 0) {
        showPushFeedback('ok', '輸入框內沒有需要縮短的長網址', 2500);
        return;
      }
      const targetArticleKey = articleKey;
      const targetDraftKey = draftKey;
      const controller = new AbortController();
      shortenAbortRef.current?.abort();
      shortenAbortRef.current = controller;
      setShorteningUrls(true);
      try {
        const result = await shortenUrlsInText(sourceText, 28, { signal: controller.signal });
        if (
          !mountedRef.current ||
          pushingRef.current ||
          controller.signal.aborted ||
          activeArticleKeyRef.current !== targetArticleKey ||
          activeDraftKeyRef.current !== targetDraftKey
        ) {
          return;
        }
        if (result.shortenedCount > 0) {
          const liveText = pushTextRef.current;
          if (liveText === sourceText) {
            updatePushText(result.text);
            if (result.failedCount > 0) {
              showPushFeedback(
                'ok',
                `已縮短 ${result.shortenedCount} 個網址（${result.failedCount} 個失敗）`,
                4000,
              );
            } else {
              showPushFeedback('ok', '已縮短網址', 3000);
            }
          } else {
            const replacements = deriveUrlReplacements(sourceText, result.text);
            const mergedText = replaceUrlsInText(liveText, replacements);
            if (mergedText !== liveText) {
              updatePushText(mergedText);
              if (result.failedCount > 0) {
                showPushFeedback(
                  'ok',
                  `已縮短 ${result.shortenedCount} 個網址（${result.failedCount} 個失敗）`,
                  4000,
                );
              } else {
                showPushFeedback('ok', '已縮短網址', 3000);
              }
            } else {
              showPushFeedback('info', '輸入內容已變更，未套用縮網址', 3500);
            }
          }
        } else if (result.failedCount > 0) {
          showPushFeedback('err', '縮短網址失敗，請稍後重試', 5000);
        } else {
          showPushFeedback('ok', '輸入框內沒有需要縮短的長網址', 2500);
        }
      } catch (err) {
        if (
          !mountedRef.current ||
          controller.signal.aborted ||
          activeArticleKeyRef.current !== targetArticleKey ||
          activeDraftKeyRef.current !== targetDraftKey ||
          isAbortError(err)
        ) {
          return;
        }
        showPushFeedback(
          'err',
          err instanceof Error ? err.message : '縮短網址失敗，請稍後重試',
          5000,
        );
      } finally {
        if (shortenAbortRef.current === controller) {
          shortenAbortRef.current = null;
        }
        if (
          mountedRef.current &&
          !controller.signal.aborted &&
          activeArticleKeyRef.current === targetArticleKey &&
          activeDraftKeyRef.current === targetDraftKey
        ) {
          setShorteningUrls(false);
        }
      }
    }, [articleKey, demoMode, draftKey, pushing, shorteningUrls, showPushFeedback, updatePushText]);

    const handleCancelRemainingPush = useCallback(() => {
      pushAbortRef.current?.abort();
    }, []);

    const submitComment = async () => {
      if (pushingRef.current || pushing || uploadingImage || shorteningUrls) return;
      if (isDemoMode() || !isSignedIn) {
        onOpenLogin();
        return;
      }
      if (!aid) {
        showPushFeedback('err', '此文章無法換算文章代碼，暫不支援快速推文', 4500);
        return;
      }
      const content = pushTextRef.current.trim();
      if (!content) return;
      if (isNestMode) {
        const checkWrap = wrapCommentForNest(pushTextRef.current, NEST_COMMENT_LINE_COLS);
        const checkBytes = getUtf8ByteLength(pushTextRef.current);
        if (checkWrap.truncated || checkBytes > NEST_COMMENT_MAX_BYTES) {
          showPushFeedback(
            'err',
            `留言超出上限（最多 ${NEST_COMMENT_MAX_ROWS} 行 / ${NEST_COMMENT_MAX_BYTES} 位元組）`,
            5000,
          );
          return;
        }
      }

      pushingRef.current = true;
      onPushingChangeRef.current?.(true);
      const classicChunks = isNestMode ? [content] : splitPushText(content, byteLimit);
      const submitArticleKey = articleKey;
      const submitDraftKey = draftKey;
      const submitBoard = board;
      const submitArticleId = articleId;
      const chosenType: PushType = isNestMode ? 'arrow' : pushType;
      const controller = new AbortController();
      pushAbortRef.current?.abort();
      pushAbortRef.current = controller;

      const resolveCommitMeta = () => {
        const snap = pttBbsSession.getSnapshot();
        const resolvedUser =
          snap.effectiveUsername || snap.username || bbs.effectiveUsername || bbs.username || '';
        const isOp = Boolean(
          authorId && resolvedUser && authorId.toLowerCase() === resolvedUser.toLowerCase(),
        );
        const primaryTag: PushTag = isNestMode
          ? '→'
          : isOp
            ? '→'
            : chosenType === 'push'
              ? '推'
              : chosenType === 'boo'
                ? '噓'
                : '→';
        return { resolvedUser, primaryTag };
      };

      const initialMeta = resolveCommitMeta();
      const submitCtx: PendingPushContext = {
        articleKey: submitArticleKey,
        draftKey: submitDraftKey,
        board: submitBoard,
        articleId: submitArticleId,
        content,
        chunks: classicChunks,
        isNest: isNestMode,
        sentCount: 0,
        committedCount: 0,
        primaryTag: initialMeta.primaryTag,
        resolvedUser: initialMeta.resolvedUser,
        settled: false,
      };
      pendingPushRef.current = submitCtx;

      setPushing(true);
      setPushFeedback(null);
      setPushProgress(
        !isNestMode && classicChunks.length > 1
          ? { sent: 0, current: 1, total: classicChunks.length, phase: 'sending' }
          : null,
      );
      try {
        const onProgress = (curOrSent: number, total: number, info?: PushProgressInfo) => {
          if (!isNestMode) {
            const observedSent =
              info?.phase === 'cooldown'
                ? info.sent
                : info?.sent ?? Math.max(0, curOrSent - 1);
            if (observedSent > submitCtx.sentCount) {
              submitCtx.sentCount = observedSent;
            }
          }
          if (!mountedRef.current || activeArticleKeyRef.current !== submitArticleKey) return;
          if (isNestMode) return;
          if (info?.phase === 'cooldown') {
            setPushProgress({
              sent: info.sent,
              current: info.currentLine,
              total: info.total,
              phase: 'cooldown',
              cooldownRemainingSec: info.cooldownRemainingSec,
            });
          } else if (total > 1) {
            setPushProgress({
              sent: info?.sent ?? Math.max(0, curOrSent - 1),
              current: info?.currentLine ?? curOrSent,
              total,
              phase: 'sending',
            });
          }
        };
        let reportedPushResult: PushArticleResult | null = null;
        const rawRes = (await pttBbsSession.pushArticle(
          submitBoard,
          aid,
          chosenType,
          content,
          onProgress,
          {
            signal: controller.signal,
            onResult: (result) => {
              reportedPushResult = result;
            },
          },
        )) as number | Partial<PushArticleResult> | void;

        submitCtx.settled = true;
        writePushDraft(submitDraftKey, '');

        const structured: Partial<PushArticleResult> | null =
          reportedPushResult ?? (rawRes && typeof rawRes === 'object' ? rawRes : null);
        const resolvedMode: 'legacy' | 'nest' =
          structured?.mode === 'nest' || structured?.mode === 'legacy'
            ? structured.mode
            : isNestMode
              ? 'nest'
              : 'legacy';
        const resolvedIsNest = resolvedMode === 'nest';
        const sentCountNum =
          structured && Array.isArray(structured.sentLines)
            ? structured.sentLines.length
            : typeof rawRes === 'number'
              ? rawRes
              : resolvedIsNest
                ? 1
                : classicChunks.length;
        const actualChunks =
          structured && Array.isArray(structured.sentLines) && structured.sentLines.length > 0
            ? structured.sentLines
            : resolvedIsNest
              ? [content]
              : sentCountNum === classicChunks.length
                ? classicChunks
                : wrapCommentForNest(content, NEST_COMMENT_LINE_COLS).rows.slice(
                    0,
                    Math.max(1, sentCountNum),
                  );
        const wasTruncated = Boolean(structured?.truncated);
        const { resolvedUser, primaryTag } = resolveCommitMeta();

        const finalChunks = actualChunks.length > 0 ? actualChunks : [content];
        if (resolvedIsNest || submitCtx.committedCount === 0) {
          onPushCommittedRef.current({
            articleKey: submitArticleKey,
            board: submitBoard,
            articleId: submitArticleId,
            chunks: finalChunks,
            primaryTag: resolvedIsNest ? '→' : primaryTag,
            userId: resolvedUser,
            isNest: resolvedIsNest,
          });
        } else if (finalChunks.length > submitCtx.committedCount) {
          onPushCommittedRef.current({
            articleKey: submitArticleKey,
            board: submitBoard,
            articleId: submitArticleId,
            chunks: finalChunks.slice(submitCtx.committedCount),
            primaryTag: '→',
            userId: resolvedUser,
            isNest: false,
          });
        }
        submitCtx.committedCount = finalChunks.length;
        notifySettledPushDraft(submitDraftKey, content);

        if (!mountedRef.current || activeArticleKeyRef.current !== submitArticleKey) return;
        updatePushText('');
        lastSelectionRef.current = null;
        pendingCaretRef.current = null;
        setIsComposerFocused(false);
        pushInputRef.current?.blur();

        showPushFeedback(
          'ok',
          resolvedIsNest
            ? wasTruncated
              ? '留言已送出（超出上限部分已截斷）'
              : '留言已送出'
            : sentCountNum > 1
              ? wasTruncated
                ? `已送出 ${sentCountNum} 行（超出上限部分已截斷）`
                : `已自動拆成 ${sentCountNum} 行送出`
              : '推文已送出',
          wasTruncated ? 5000 : 3000,
        );
      } catch (err) {
        submitCtx.settled = true;
        if (isPushPartialError(err)) {
          if (err.sentCount > submitCtx.committedCount) {
            const { resolvedUser, primaryTag } = resolveCommitMeta();
            const isFirstChunk = submitCtx.committedCount === 0;
            const sentChunks = classicChunks.slice(submitCtx.committedCount, err.sentCount);
            submitCtx.committedCount = err.sentCount;
            if (sentChunks.length > 0) {
              onPushCommittedRef.current({
                articleKey: submitArticleKey,
                board: submitBoard,
                articleId: submitArticleId,
                chunks: sentChunks,
                primaryTag: isFirstChunk ? primaryTag : '→',
                userId: resolvedUser,
                isNest: false,
              });
            }
          }
          writePushDraft(submitDraftKey, err.remainingText);
          if (!mountedRef.current || activeArticleKeyRef.current !== submitArticleKey) return;
          updatePushText(err.remainingText);
          const nextCaret = err.remainingText.length;
          pendingCaretRef.current = nextCaret;
          lastSelectionRef.current = { start: nextCaret, end: nextCaret };
          setIsComposerFocused(true);
          showPushFeedback(err.cancelled ? 'ok' : 'err', err.message, 8000);
        } else {
          if (!mountedRef.current || activeArticleKeyRef.current !== submitArticleKey) {
            if (!isNestMode && submitCtx.sentCount > submitCtx.committedCount) {
              const { resolvedUser, primaryTag } = resolveCommitMeta();
              const isFirstChunk = submitCtx.committedCount === 0;
              const sentChunks = classicChunks.slice(
                submitCtx.committedCount,
                submitCtx.sentCount,
              );
              submitCtx.committedCount = submitCtx.sentCount;
              if (sentChunks.length > 0) {
                onPushCommittedRef.current({
                  articleKey: submitArticleKey,
                  board: submitBoard,
                  articleId: submitArticleId,
                  chunks: sentChunks,
                  primaryTag: isFirstChunk ? primaryTag : '→',
                  userId: resolvedUser,
                  isNest: false,
                });
              }
            }
            const remaining =
              !isNestMode && submitCtx.sentCount > 0
                ? classicChunks.slice(submitCtx.sentCount).join('\n')
                : content;
            writePushDraft(submitDraftKey, remaining);
            return;
          }
          showPushFeedback(
            'err',
            err instanceof Error
              ? err.message
              : isNestMode
                ? '留言失敗，請稍後重試'
                : '推文失敗，請稍後重試',
            6000,
          );
        }
      } finally {
        if (pendingPushRef.current === submitCtx) {
          pendingPushRef.current = null;
        }
        if (pushAbortRef.current === controller) {
          pushAbortRef.current = null;
          pushingRef.current = false;
          onPushingChangeRef.current?.(false);
          if (mountedRef.current && activeArticleKeyRef.current === submitArticleKey) {
            setPushing(false);
            setPushProgress(null);
          }
        }
      }
    };

    const handlePushSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      await submitComment();
    };

    return (
      <div className="@container/reader pb-safe-nav border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-3 pt-2 backdrop-blur-md">
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          data-testid="quick-push-image-input"
          disabled={pushing || uploadingImage || demoMode}
          onChange={handleImageFileChange}
          className="hidden"
        />

        {pushing && (
          <div
            role="status"
            data-testid="quick-push-progress"
            className={`mb-2 flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
              !bbs.isAuthenticated || pushProgress?.phase === 'cooldown'
                ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400'
            }`}
          >
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
            <span className="min-w-0 flex-1">
              {!bbs.isAuthenticated
                ? '等待自動重連 PTT…'
                : isNestMode
                  ? '送出留言中…'
                  : pushProgress?.phase === 'cooldown'
                    ? `等待看板冷卻 ${pushProgress.cooldownRemainingSec ?? 0} 秒後繼續（第 ${pushProgress.sent + 1}/${pushProgress.total} 則）`
                    : pushProgress && pushProgress.total > 1
                      ? `正在送出第 ${pushProgress.current}/${pushProgress.total} 則推文…`
                      : '送出推文中…'}
            </span>
            {bbs.isAuthenticated &&
              !isNestMode &&
              pushProgress &&
              (pushProgress.phase === 'cooldown' ||
                (pushProgress.phase === 'sending' && pushProgress.total > 1)) && (
                <button
                  type="button"
                  data-testid="quick-push-cancel-remaining-btn"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleCancelRemainingPush}
                  className={`ml-auto inline-flex min-h-[1.75rem] shrink-0 items-center rounded-md border px-2 py-0.5 text-xs font-semibold transition active:scale-95 ${
                    pushProgress.phase === 'cooldown'
                      ? 'border-amber-400/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                      : 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                  }`}
                >
                  取消剩餘
                </button>
              )}
          </div>
        )}

        {!pushing && pushFeedback && (
          <div
            role={pushFeedback.kind === 'err' ? 'alert' : 'status'}
            data-testid="quick-push-feedback"
            className={`mb-2 flex items-center justify-between gap-2 rounded-lg pl-2.5 pr-1 py-1 text-xs ${
              pushFeedback.kind === 'ok'
                ? 'bg-emerald-500/15 text-emerald-300'
                : pushFeedback.kind === 'info'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                  : 'bg-rose-500/15 text-rose-300'
            }`}
          >
            <span>{pushFeedback.text}</span>
            <button
              type="button"
              aria-label="關閉推文通知"
              onClick={() => {
                clearFeedbackTimer();
                setPushFeedback(null);
              }}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition hover:bg-black/15"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {!demoMode && !pushing && shortenableUrls.length > 0 && (
          <div className={`mx-auto mb-2 flex ${readerWidthClass} items-center`}>
            <button
              type="button"
              data-testid="quick-push-shorten-pill"
              disabled={pushing || shorteningUrls}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void handleShortenPushUrls()}
              className="inline-flex min-h-[2rem] items-center gap-1.5 rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3 py-1 text-xs font-semibold text-[var(--accent-strong)] transition hover:brightness-110 active:scale-95 disabled:opacity-50"
            >
              {shorteningUrls ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              ) : (
                <Link2 className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>
                {shorteningUrls
                  ? '縮短網址中…'
                  : shortenableUrls.length > 1
                    ? `縮短 ${shortenableUrls.length} 個長網址`
                    : '偵測到長網址 · 一鍵縮短'}
              </span>
            </button>
          </div>
        )}

        <div
          className={`mx-auto flex ${readerWidthClass} ${
            preferCompactDock ? 'gap-1.5' : 'gap-1.5 @[30rem]/reader:gap-2'
          } ${
            expanded && !mobileIdle
              ? 'items-end'
              : expanded
                ? preferCompactDock
                  ? 'items-center'
                  : 'items-center @[30rem]/reader:items-end'
                : 'items-center'
          }`}
        >
          {/* Desktop Quick Jump Utilities (shown only when Reader container is wide enough and not in single-pane compact dock) */}
          <div
            data-testid="reader-desktop-jump-actions"
            className={
              preferCompactDock
                ? 'hidden'
                : 'hidden shrink-0 items-center gap-1 @[30rem]/reader:flex'
            }
          >
            <button
              type="button"
              onClick={onScrollTop}
              title="回到頂部"
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <ArrowUp className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onScrollToPushes}
              title="跳至推文區 (g)"
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <ArrowDown className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onScrollToLatest}
              title="跳至最底最新推文"
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <ArrowDownToLine className="h-4 w-4" />
            </button>
          </div>

          {demoMode ? (
            <div
              className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs ${
                preferCompactDock ? '' : '@[30rem]/reader:rounded-xl @[30rem]/reader:bg-[var(--bg-app)]'
              }`}
            >
              <span className="truncate text-[var(--text-secondary)]">
                {preferCompactDock ? (
                  '試用版 · 推文請下載'
                ) : (
                  <>
                    <span className="@[30rem]/reader:hidden">試用版 · 推文請下載</span>
                    <span className="hidden @[30rem]/reader:inline">
                      網頁試用版僅供純瀏覽；推文與互動請下載 App
                    </span>
                  </>
                )}
              </span>
              <a
                href={DEMO_APP_DOWNLOAD_URL}
                target="_blank"
                rel="noopener noreferrer"
                className={`shrink-0 rounded-full bg-[var(--accent)] px-2.5 py-1 text-[0.6875rem] font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110 ${
                  preferCompactDock ? '' : '@[30rem]/reader:rounded-lg'
                }`}
              >
                下載 App
              </a>
            </div>
          ) : (
            /* Unified 1-row idle -> 2-row spacious expanding composer (never unmounts textarea on expand) */
            <form
              onSubmit={handlePushSubmit}
              onFocusCapture={() => setIsComposerFocused(true)}
              onBlurCapture={(e) => {
                const nextTarget = e.relatedTarget as Node | null;
                if (!nextTarget || !e.currentTarget.contains(nextTarget)) {
                  setIsComposerFocused(false);
                }
              }}
              data-testid={isNestMode ? 'nest-comment-form' : 'quick-push-form'}
              data-expanded={expanded ? 'true' : 'false'}
              className={
                expanded && !mobileIdle
                  ? 'flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5'
                  : expanded
                    ? preferCompactDock
                      ? 'flex min-w-0 flex-1 flex-nowrap items-center gap-1.5'
                      : 'flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 @[30rem]/reader:flex-wrap @[30rem]/reader:gap-x-2 @[30rem]/reader:gap-y-1.5'
                    : 'flex min-w-0 flex-1 flex-nowrap items-center gap-1.5'
              }
            >
              {/* Toolbar Left: [推|噓|→] (legacy) + expanded media tools (Upload Image & Shorten URL) */}
              <div
                className={
                  expanded && !mobileIdle
                    ? 'order-2 flex shrink-0 items-center gap-1.5'
                    : expanded
                      ? preferCompactDock
                        ? 'hidden shrink-0 items-center gap-1.5'
                        : 'hidden shrink-0 items-center gap-1.5 @[30rem]/reader:order-2 @[30rem]/reader:flex'
                      : preferCompactDock
                        ? 'hidden shrink-0 items-center gap-1.5'
                        : 'hidden shrink-0 items-center gap-1.5 @[30rem]/reader:order-1 @[30rem]/reader:flex'
                }
              >
                {!isNestMode && (
                  <div
                    data-testid="legacy-push-type-selector"
                    className="flex shrink-0 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-0.5 text-xs font-bold"
                  >
                    {(pushColorStyle === 'classic'
                      ? ([
                          {
                            id: 'push',
                            label: '推',
                            activeCls:
                              'segment-active bg-[var(--bg-segment-active)] text-[var(--ansi-hl)] ring-1 ring-inset ring-[var(--border-strong)] shadow-xs',
                            inactiveCls: 'text-[var(--ansi-hl)] opacity-75 hover:opacity-100',
                          },
                          {
                            id: 'boo',
                            label: '噓',
                            activeCls:
                              'segment-active bg-[var(--bg-segment-active)] text-[var(--ansi-f1-hl)] ring-1 ring-inset ring-[var(--border-strong)] shadow-xs',
                            inactiveCls: 'text-[var(--ansi-f1-hl)] opacity-75 hover:opacity-100',
                          },
                          {
                            id: 'arrow',
                            label: '→',
                            activeCls:
                              'segment-active bg-[var(--bg-segment-active)] text-[var(--ansi-f1-hl)] ring-1 ring-inset ring-[var(--border-strong)] shadow-xs',
                            inactiveCls: 'text-[var(--ansi-f1-hl)] opacity-75 hover:opacity-100',
                          },
                        ] as const)
                      : ([
                          {
                            id: 'push',
                            label: '推',
                            activeCls: 'bg-emerald-500 text-[var(--accent-fg)]',
                            inactiveCls: 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                          },
                          {
                            id: 'boo',
                            label: '噓',
                            activeCls: 'bg-rose-600 text-white',
                            inactiveCls: 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                          },
                          {
                            id: 'arrow',
                            label: '→',
                            activeCls: 'bg-slate-500 text-white',
                            inactiveCls: 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                          },
                        ] as const)
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setPushType(opt.id)}
                        className={`min-h-[2rem] min-w-[2rem] rounded-lg px-2 py-1 transition ${
                          pushType === opt.id ? opt.activeCls : opt.inactiveCls
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}

                {expanded && (
                  <>
                    <button
                      type="button"
                      data-testid="quick-push-upload-btn"
                      aria-label="上傳圖片"
                      title="上傳圖片"
                      disabled={pushing || uploadingImage || demoMode}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        if (pushInputRef.current) {
                          captureSelection(pushInputRef.current);
                        }
                        imageInputRef.current?.click();
                      }}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] text-[var(--text-secondary)] transition hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-45"
                    >
                      {uploadingImage ? (
                        <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-strong)]" />
                      ) : (
                        <ImagePlus className="h-4 w-4" />
                      )}
                    </button>

                    <button
                      type="button"
                      data-testid="quick-push-shorten-btn"
                      aria-label="縮網址"
                      title="縮短輸入框中的長網址"
                      disabled={pushing || shorteningUrls || demoMode}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void handleShortenPushUrls()}
                      className={`relative flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border bg-[var(--bg-app)] transition active:scale-95 disabled:opacity-45 ${
                        shortenableUrls.length > 0
                          ? 'border-emerald-500/50 text-emerald-400 hover:border-emerald-400'
                          : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {shorteningUrls ? (
                        <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-strong)]" />
                      ) : (
                        <Link2 className="h-4 w-4" />
                      )}
                      {!shorteningUrls && shortenableUrls.length > 0 && (
                        <span
                          data-testid="quick-push-shorten-badge"
                          aria-hidden="true"
                          className="absolute -right-1 -top-1 flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-[var(--accent)] px-1 font-mono-num text-[0.625rem] font-bold leading-none text-[var(--accent-fg)]"
                        >
                          {shortenableUrls.length}
                        </span>
                      )}
                    </button>
                  </>
                )}
              </div>

              {/* Stable Full-Width Auto-Expanding Textarea */}
              <div
                className={
                  mobileIdle
                    ? expanded && !preferCompactDock
                      ? 'relative order-2 min-w-0 flex-1 @[30rem]/reader:order-1 @[30rem]/reader:w-full @[30rem]/reader:flex-none'
                      : 'relative order-2 min-w-0 flex-1'
                    : 'relative order-1 w-full'
                }
              >
                {mobileIdle && (
                  <MessageSquare
                    aria-hidden="true"
                    className={`pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--accent-strong)] ${
                      preferCompactDock ? '' : '@[30rem]/reader:hidden'
                    }`}
                  />
                )}
                <textarea
                  ref={pushInputRef}
                  data-testid={isNestMode ? 'nest-comment-input' : 'quick-push-input'}
                  rows={1}
                  readOnly={pushing}
                  value={pushText}
                  onChange={(e) => {
                    updatePushText(e.target.value);
                    captureSelection(e.target);
                  }}
                  onSelect={(e) => captureSelection(e.currentTarget)}
                  onKeyUp={(e) => captureSelection(e.currentTarget)}
                  onClick={(e) => captureSelection(e.currentTarget)}
                  onPaste={handleInputPaste}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return;
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (isNestMode) {
                      if (e.metaKey || e.ctrlKey) {
                        e.preventDefault();
                        if (
                          !pushing &&
                          !uploadingImage &&
                          !shorteningUrls &&
                          !isNestOverLimit &&
                          (!isSignedIn || pushTextRef.current.trim())
                        ) {
                          void submitComment();
                        }
                      }
                      return;
                    }
                    if (e.metaKey || e.ctrlKey) {
                      e.preventDefault();
                      if (
                        !pushing &&
                        !uploadingImage &&
                        !shorteningUrls &&
                        (!isSignedIn || pushTextRef.current.trim())
                      ) {
                        void submitComment();
                      }
                      return;
                    }
                    const isTouchPrimary =
                      typeof window !== 'undefined' &&
                      typeof window.matchMedia === 'function' &&
                      window.matchMedia('(pointer: coarse)').matches;
                    if (!e.shiftKey && !isTouchPrimary) {
                      e.preventDefault();
                      if (
                        !pushing &&
                        !uploadingImage &&
                        !shorteningUrls &&
                        (!isSignedIn || pushTextRef.current.trim())
                      ) {
                        void submitComment();
                      }
                    }
                  }}
                  placeholder={
                    isNestMode
                      ? accountState === 'connected' && displayUser
                        ? `以 ${displayUser} 留言（Enter 換行，Cmd/Ctrl+Enter 送出）...`
                        : accountState === 'reconnecting'
                          ? '自動重連中，可先輸入留言…'
                          : accountState === 'offline_ready'
                            ? displayUser
                              ? `以 ${displayUser} 留言...`
                              : '輸入留言...'
                            : '輸入留言...'
                      : accountState === 'connected' && displayUser
                        ? `以 ${displayUser} 推文...`
                        : accountState === 'reconnecting'
                          ? '自動重連中，可先輸入推文…'
                          : accountState === 'offline_ready'
                            ? displayUser
                              ? `以 ${displayUser} 推文...`
                              : '輸入推文...'
                            : '輸入推文...'
                  }
                  className={`block w-full resize-none border border-[var(--border-subtle)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none ${
                    mobileIdle
                      ? preferCompactDock
                        ? 'h-9 overflow-hidden rounded-full bg-[var(--bg-elevated)] py-2 pl-9 pr-3 text-[0.9375rem] leading-snug placeholder:truncate'
                        : `h-9 overflow-hidden rounded-full bg-[var(--bg-elevated)] py-2 pl-9 pr-3 text-[0.9375rem] leading-snug placeholder:truncate @[30rem]/reader:rounded-xl @[30rem]/reader:bg-[var(--bg-app)] @[30rem]/reader:px-3 @[30rem]/reader:text-sm ${
                            expanded
                              ? '@[30rem]/reader:h-auto @[30rem]/reader:max-h-28 @[30rem]/reader:overflow-y-auto'
                              : ''
                          }`
                      : `max-h-28 overflow-y-auto rounded-xl bg-[var(--bg-app)] py-2 pl-3 text-[0.9375rem] leading-snug ${
                          preferCompactDock ? '' : '@[30rem]/reader:text-sm'
                        } ${pushText.length > 0 && !pushing ? 'pr-9' : 'pr-3'}`
                  }`}
                />
                {!mobileIdle && pushText.length > 0 && !pushing && (
                  <button
                    type="button"
                    data-testid="quick-push-clear-btn"
                    aria-label={isNestMode ? '清空留言文字' : '清空推文文字'}
                    title="清空文字"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      updatePushText('');
                      writePushDraft(draftKey, '');
                      lastSelectionRef.current = null;
                      pendingCaretRef.current = 0;
                      pushInputRef.current?.focus();
                    }}
                    className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              {/* Toolbar Right: Crisp Counter + Send */}
              <div
                className={
                  expanded && !mobileIdle
                    ? 'order-3 ml-auto flex shrink-0 items-center gap-2'
                    : expanded
                      ? preferCompactDock
                        ? 'hidden shrink-0 items-center gap-2'
                        : 'hidden shrink-0 items-center gap-2 @[30rem]/reader:order-3 @[30rem]/reader:ml-auto @[30rem]/reader:flex'
                      : preferCompactDock
                        ? 'hidden shrink-0 items-center gap-1.5'
                        : 'hidden shrink-0 items-center gap-1.5 @[30rem]/reader:order-3 @[30rem]/reader:flex'
                }
              >
                {isNestMode ? (
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    <span
                      data-testid="nest-row-counter"
                      className={`font-mono-num text-[0.6875rem] ${
                        nestWrap?.truncated && nestRawBytes <= NEST_COMMENT_MAX_BYTES
                          ? 'font-bold text-rose-400'
                          : isNestOverLimit
                            ? 'font-bold text-rose-400'
                            : (nestWrap?.rowCount ?? 0) >= NEST_COMMENT_MAX_ROWS - 2
                              ? 'font-semibold text-amber-400'
                              : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {nestWrap?.rowCount ?? 0}/{NEST_COMMENT_MAX_ROWS} 行
                    </span>
                    <span
                      data-testid="nest-byte-counter"
                      className={`font-mono-num text-[0.6875rem] ${
                        nestRawBytes > NEST_COMMENT_MAX_BYTES
                          ? 'font-bold text-rose-400'
                          : nestRawBytes >= NEST_COMMENT_MAX_BYTES - 100
                            ? 'font-semibold text-amber-400'
                            : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {nestRawBytes}/{NEST_COMMENT_MAX_BYTES} B
                    </span>
                    {isNestOverLimit && (
                      <span
                        data-testid="nest-limit-warning"
                        role="alert"
                        className="text-[0.6875rem] font-bold text-rose-400"
                      >
                        超出上限
                      </span>
                    )}
                  </span>
                ) : expanded ? (
                  <span
                    data-testid="quick-push-counter"
                    className={`font-mono-num text-[0.6875rem] ${
                      splitLineCount > CLASSIC_PUSH_MAX_LINES
                        ? 'font-semibold text-amber-400'
                        : splitLineCount > 1
                          ? 'font-semibold text-[var(--accent-strong)]'
                          : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {pushProgress
                      ? pushProgress.phase === 'cooldown'
                        ? `冷卻 ${pushProgress.cooldownRemainingSec ?? 0}s`
                        : `${pushProgress.current}/${pushProgress.total}`
                      : splitLineCount > 1
                        ? `共 ${splitLineCount} 則 · 末行 ${lastLineBytes}/${byteLimit}B`
                        : `${lastLineBytes}/${byteLimit}B`}
                  </span>
                ) : null}

                {isComposerFocused && !pushing && !pushText && (
                  <button
                    type="button"
                    data-testid="quick-push-collapse-btn"
                    aria-label="收合推文輸入框"
                    title="收合"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      pushInputRef.current?.blur();
                      setIsComposerFocused(false);
                    }}
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95 ${
                      preferCompactDock ? '' : '@[30rem]/reader:hidden'
                    }`}
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}

                <button
                  type="submit"
                  data-testid={isNestMode ? 'nest-comment-submit' : 'quick-push-submit'}
                  aria-label={isNestMode ? '送出留言' : '送出推文'}
                  disabled={
                    pushing ||
                    uploadingImage ||
                    shorteningUrls ||
                    isNestOverLimit ||
                    (isSignedIn && !pushText.trim())
                  }
                  className="flex h-8 shrink-0 items-center gap-1 rounded-xl bg-[var(--accent)] px-3 text-xs font-bold text-[var(--accent-fg)] transition active:scale-95 hover:brightness-110 disabled:opacity-45"
                >
                  {pushing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  <span
                    className={
                      expanded
                        ? 'inline'
                        : preferCompactDock
                          ? 'hidden'
                          : 'hidden @[38rem]/reader:inline'
                    }
                  >
                    {pushing ? (!bbs.isAuthenticated ? '重連中' : '送出中') : '送出'}
                  </span>
                </button>
              </div>
            </form>
          )}

          {/* Compact Thumb Action Cluster (Refresh / Smart Jump / More) when composer is idle */}
          {showMobileDock && (
            <div
              data-testid="reader-mobile-bottom-actions"
              data-dock-side={readerDockSide}
              className={`flex shrink-0 items-center gap-0.5 ${
                preferCompactDock ? '' : '@[30rem]/reader:hidden'
              } ${getReaderMobileDockClusterClass(readerDockSide)}`}
            >
              {onMobileRefresh && (
                <button
                  type="button"
                  data-testid="reader-bottom-refresh"
                  onClick={onMobileRefresh}
                  title="重新整理推文"
                  aria-label="重新整理推文"
                  className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <RefreshCw
                    className={`h-4 w-4 ${
                      mobileRefreshLoading ? 'animate-spin text-[var(--accent-strong)]' : ''
                    }`}
                  />
                </button>
              )}
              {mobileJump && (
                <button
                  type="button"
                  data-testid="reader-bottom-jump"
                  onClick={
                    mobileJump.kind === 'top'
                      ? onScrollTop
                      : mobileJump.kind === 'pushes'
                        ? onScrollToPushes
                        : onScrollToLatest
                  }
                  title={mobileJump.label}
                  aria-label={mobileJump.label}
                  className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  {mobileJump.kind === 'top' ? (
                    <ArrowUp className="h-4 w-4" />
                  ) : mobileJump.kind === 'pushes' ? (
                    <ArrowDown className="h-4 w-4" />
                  ) : (
                    <ArrowDownToLine className="h-4 w-4" />
                  )}
                </button>
              )}
              {onMobileToggleMore && (
                <button
                  type="button"
                  data-testid="reader-bottom-more"
                  onClick={onMobileToggleMore}
                  title="更多功能"
                  aria-label="更多功能"
                  aria-haspopup="dialog"
                  aria-expanded={mobileMoreOpen}
                  className={`flex h-9 w-9 items-center justify-center rounded-xl transition active:scale-95 hover:bg-[var(--bg-hover)] ${
                    mobileMoreOpen
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <MoreHorizontal className="h-4.5 w-4.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }),
);

export const ArticleReader = React.memo(function ArticleReader({
  article,
  preview,
  loading,
  error,
  requiresOver18 = false,
  onConfirmOver18,
  showBackButton,
  preferCompactDock = false,
  canToggleMasterPane = false,
  masterPaneCollapsed = false,
  onToggleMasterPane,
  isVisible = true,
  swipeBackHost,
  onBack,
  onRefresh,
  onBbsTailSync,
  onLiveModeChange,
  onPushCommitted,
  rememberedMyVote,
  onRatingChanged,
  onSearchInBoard,
  onSelectBoard,
  onComposeReply,
  onEditArticle,
  onSendMailToUser,
  onArticleDeleted,
  onNotify,
  onOpenLogin,
  initialJump = null,
  onConsumeInitialJump,
}: ArticleReaderProps) {
  const bbs = useBbsSessionSelector((s) => ({
    isAuthenticated: s.isAuthenticated,
    isBbsConnected: Boolean(s.isAuthenticated || s.status === 'logged_in'),
    accountState: Boolean(s.isAuthenticated || s.status === 'logged_in')
      ? ('connected' as const)
      : resolveBbsAccountState(s),
    username: s.username,
    effectiveUsername: s.effectiveUsername,
    trackedUserLower: resolveTrackedOwnerUsername(s),
  }));
  const isBbsConnected = bbs.isBbsConnected;
  const readerAccountState = bbs.accountState;
  const isReaderSignedIn = readerAccountState !== 'logged_out';
  const trackedUserLower = bbs.trackedUserLower;
  const trackedOwnerKey = getTrackedOwnerKey(trackedUserLower);
  const currentTrackedThread = useTrackedThread(trackedOwnerKey, article?.board, article?.id);
  const myLastFloor = useMemo(() => {
    if (!article || article.pushes.length === 0) return null;
    if (trackedUserLower && !isDemoMode()) {
      for (let i = article.pushes.length - 1; i >= 0; i--) {
        const p = article.pushes[i];
        if (!p.isDeleted && !p.isRemoved && p.userId.toLowerCase() === trackedUserLower) {
          return p.floor;
        }
      }
    }
    return currentTrackedThread ? getLastMyFloor(currentTrackedThread) : null;
  }, [article, trackedUserLower, currentTrackedThread]);
  const [readerRootEl, setReaderRootEl] = useState<HTMLDivElement | null>(null);
  const readerRootElRef = useRef<HTMLDivElement | null>(null);
  readerRootElRef.current = readerRootEl;
  const fallbackSwipeBackHost = useMemo<SwipeBackHost>(
    () => ({ getSurface: () => readerRootElRef.current }),
    [],
  );
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [articleContentEl, setArticleContentEl] = useState<HTMLElement | null>(null);
  const scrollElRef = useRef<HTMLDivElement | null>(null);
  scrollElRef.current = scrollEl;
  const articleContentElRef = useRef<HTMLElement | null>(null);
  articleContentElRef.current = articleContentEl;
  const scrollAnchorCleanupRef = useRef<(() => void) | null>(null);
  const userInteractingRef = useRef(false);
  const touchActiveRef = useRef(false);
  const pointerActiveRef = useRef(false);
  const userInteractCooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastScrollTopRef = useRef(0);
  const pushSectionRef = useRef<HTMLDivElement | null>(null);
  const pushMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const quickPushRef = useRef<QuickPushBarHandle | null>(null);

  const [copiedAid, setCopiedAid] = useState(false);
  const [copyFallbackText, setCopyFallbackText] = useState<string | null>(null);
  const [sharedToast, setSharedToast] = useState(false);
  const {
    scope: readerToastScope,
    show: showScopedReaderToast,
    dismiss: dismissScopedReaderToast,
  } = useScopedToast();
  const [isPushing, setIsPushing] = useState(false);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [pushFilter, setPushFilter] = useState<PushFilter>('all');
  const [filterUserId, setFilterUserId] = useState<string | null>(null);
  const [filterIp, setFilterIp] = useState<string | null>(null);
  const [highlightUserId, setHighlightUserId] = useState<string | null>(null);
  const [highlightCursor, setHighlightCursor] = useState(0);
  const [pushUserSheet, setPushUserSheet] = useState<PushUserSheetTarget | null>(null);
  const pushUserSheetRef = useRef(pushUserSheet);
  pushUserSheetRef.current = pushUserSheet;
  const { arm: armGhostClickGuard } = useGhostClickGuard();
  const [showAuthorMenu, setShowAuthorMenu] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [moreMenuAnchor, setMoreMenuAnchor] = useState<'bottom' | 'header'>('header');
  const [reportTarget, setReportTarget] = useState<ReportContentTarget | null>(null);
  const [showRatingDetails, setShowRatingDetails] = useState(false);
  const [ratingDetailsLoading, setRatingDetailsLoading] = useState(false);
  const [ratingDetailsError, setRatingDetailsError] = useState<string | null>(null);
  const [ratingDetailsData, setRatingDetailsData] = useState<{
    summary: ArticleRatingInfo | null;
    items: VoteDetailItem[];
  } | null>(null);
  const [ratingOverride, setRatingOverride] = useState<{
    articleKey: string;
    upvotes: number;
    downvotes: number;
    score: number;
    myVote: 1 | -1 | 0;
  } | null>(null);
  const [ratingBusy, setRatingBusy] = useState(false);
  const [ratingFeedback, setRatingFeedback] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [highlightedFloor, setHighlightedFloor] = useState<number | null>(null);
  const [floorPreview, setFloorPreview] = useState<{
    fromFloor: number;
    targetFloor: number;
    inInlineReply?: boolean;
  } | null>(null);
  const [floorJumpStack, setFloorJumpStack] = useState<number[]>([]);
  const floorJumpStackRef = useRef<number[]>([]);
  floorJumpStackRef.current = floorJumpStack;
  const [confirmDeleteArticle, setConfirmDeleteArticle] = useState(false);
  const [deletingArticle, setDeletingArticle] = useState(false);
  const [deleteArticleError, setDeleteArticleError] = useState<string | null>(null);
  const [inPushZone, setInPushZone] = useState(false);
  const [isAtBottom, setIsAtBottom] = useState(false);
  const [isLongArticle, setIsLongArticle] = useState(false);
  const isAtBottomRef = useRef(false);
  const [boardMode, setBoardMode] = useState(false);
  const [boardModeZoomed, setBoardModeZoomed] = useState(false);
  const [ptrRefreshing, setPtrRefreshing] = useState(false);
  const [bottomRefreshing, setBottomRefreshing] = useState(false);
  const [bbsTailSyncing, setBbsTailSyncing] = useState(false);
  const [bbsSyncOfferActive, setBbsSyncOfferActive] = useState(false);
  const [bottomFeedback, setBottomFeedback] = useState<{
    kind: 'new' | 'latest' | 'demo' | 'error';
    text: string;
  } | null>(null);

  // Incremental push rendering + Live 15s mode + New Push floor divider + Optimistic pushes
  const [visiblePushLimit, setVisiblePushLimit] = useState(INITIAL_PUSH_BATCH);
  const [liveMode, setLiveMode] = useState(false);
  const liveModeRef = useRef(liveMode);
  liveModeRef.current = liveMode;
  const liveFollowPinnedRef = useRef(false);
  const [livePausedNewCount, setLivePausedNewCount] = useState(0);
  const programmaticLiveScrollUntilRef = useRef(0);
  const [baselineFloor, setBaselineFloor] = useState(0);
  const [optimisticPushes, setOptimisticPushes] = useState<OptimisticPushEntry[]>([]);
  const trackedArticleKeyRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const onBbsTailSyncRef = useRef(onBbsTailSync);
  onBbsTailSyncRef.current = onBbsTailSync;
  const isReaderSignedInRef = useRef(isReaderSignedIn);
  isReaderSignedInRef.current = isReaderSignedIn;
  const isBbsConnectedRef = useRef(isBbsConnected);
  isBbsConnectedRef.current = isBbsConnected;
  const onLiveModeChangeRef = useRef(onLiveModeChange);
  onLiveModeChangeRef.current = onLiveModeChange;
  const onPushCommittedRef = useRef(onPushCommitted);
  onPushCommittedRef.current = onPushCommitted;
  const onRatingChangedRef = useRef(onRatingChanged);
  onRatingChangedRef.current = onRatingChanged;
  const rememberedMyVoteRef = useRef(rememberedMyVote);
  rememberedMyVoteRef.current = rememberedMyVote;
  const errorRef = useRef(error);
  errorRef.current = error;
  const ratingDetailsSeqRef = useRef(0);
  const ratingDetailsInFlightKeyRef = useRef<string | null>(null);
  const hasExternalLivePoller = Boolean(onLiveModeChange);
  const postPushTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const scrollToBottomTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const bottomSettleCleanupRef = useRef<(() => void) | null>(null);
  const programmaticScrollUntilRef = useRef(0);
  const scrollRafIdsRef = useRef<number[]>([]);
  const scrollMetricsRafRef = useRef<number | null>(null);
  const scrollMetricsDirtyRef = useRef(false);
  const copiedAidTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sharedToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightFloorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightScrollRafRef = useRef<number | null>(null);
  const ratingFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bottomFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bottomRefreshFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bbsSyncOfferTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressClickGuardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const longPressTriggeredRef = useRef(false);
  const bbsTailSyncingRef = useRef(false);
  const bottomRefreshingRef = useRef(false);
  bottomRefreshingRef.current = bottomRefreshing;
  const loadingRef = useRef(false);
  loadingRef.current = loading;
  const bbsTailSyncSeqRef = useRef(0);
  const lastBbsSyncSuccessAtRef = useRef(0);
  const bottomRefreshPendingRef = useRef<{
    active: boolean;
    sawLoading: boolean;
    prevCount: number;
    prevError: string | null;
    wasAtBottom: boolean;
    articleKey: string;
  } | null>(null);
  const prevLivePushCountRef = useRef<{ articleKey: string; count: number }>({
    articleKey: '',
    count: 0,
  });
  const articlePushCountRef = useRef(0);
  articlePushCountRef.current = article?.pushes.length ?? 0;
  const articlePushCountByKeyRef = useRef<Map<string, number>>(new Map());
  if (article) {
    const k = `${article.board.toLowerCase()}:${article.id}`;
    articlePushCountByKeyRef.current.set(k, article.pushes.length);
    if (articlePushCountByKeyRef.current.size > 50) {
      const oldest = articlePushCountByKeyRef.current.keys().next().value;
      if (oldest) articlePushCountByKeyRef.current.delete(oldest);
    }
  }

  const clearScrollToBottomTimers = useCallback(() => {
    for (const rafId of scrollRafIdsRef.current) {
      cancelAnimationFrame(rafId);
    }
    scrollRafIdsRef.current = [];
    for (const timer of scrollToBottomTimersRef.current) {
      clearTimeout(timer);
    }
    scrollToBottomTimersRef.current = [];
    const settleCleanup = bottomSettleCleanupRef.current;
    bottomSettleCleanupRef.current = null;
    settleCleanup?.();
    programmaticScrollUntilRef.current = 0;
  }, []);

  const clearPostPushTimers = useCallback(() => {
    clearScrollToBottomTimers();
    for (const timer of postPushTimersRef.current) {
      clearTimeout(timer);
    }
    postPushTimersRef.current = [];
  }, [clearScrollToBottomTimers]);

  const momentumScrollUntilRef = useRef(0);
  const prevScrollClientHeightRef = useRef<number | null>(null);

  const resetUserInteraction = useCallback(() => {
    if (userInteractCooldownTimerRef.current) {
      clearTimeout(userInteractCooldownTimerRef.current);
      userInteractCooldownTimerRef.current = null;
    }
    touchActiveRef.current = false;
    pointerActiveRef.current = false;
    userInteractingRef.current = false;
    momentumScrollUntilRef.current = 0;
  }, []);

  const scrollAnchorContextValue = useMemo(
    () => ({
      getScrollEl: () => scrollElRef.current,
      isUserInteracting: () =>
        userInteractingRef.current || Date.now() < momentumScrollUntilRef.current,
      isProgrammaticScrolling: () =>
        Date.now() < programmaticScrollUntilRef.current ||
        scrollAnchorCleanupRef.current !== null ||
        bottomSettleCleanupRef.current !== null,
    }),
    [],
  );

  const cancelActiveScrollAnchor = useCallback(() => {
    const cleanup = scrollAnchorCleanupRef.current;
    scrollAnchorCleanupRef.current = null;
    cleanup?.();
  }, []);

  const scrollToAnchoredElement = useCallback(
    ({
      elementId,
      articleKey: expectedKey,
      align = 'top',
      topPaddingPx = SCROLL_ANCHOR_TOP_PADDING_PX,
      maxSettleMs = SCROLL_ANCHOR_MAX_SETTLE_MS,
      immediateIfPresent = false,
      fallbackScrollIntoView = { block: align === 'center' ? 'center' : 'start' },
    }: ScrollAnchorOptions) => {
      cancelActiveScrollAnchor();
      clearScrollToBottomTimers();

      let cancelled = false;
      const rafIds: number[] = [];
      const timerIds: Array<ReturnType<typeof setTimeout>> = [];
      let observer: ResizeObserver | null = null;
      let gestureScroller: HTMLDivElement | null = null;
      let windowKeyListenerAttached = false;

      const onUserGesture = () => {
        cleanup();
      };

      const cleanup = () => {
        if (cancelled) return;
        cancelled = true;
        if (scrollAnchorCleanupRef.current === cleanup) {
          scrollAnchorCleanupRef.current = null;
        }
        for (const id of rafIds) {
          cancelAnimationFrame(id);
        }
        rafIds.length = 0;
        for (const tid of timerIds) {
          clearTimeout(tid);
        }
        timerIds.length = 0;
        if (observer) {
          observer.disconnect();
          observer = null;
        }
        if (gestureScroller) {
          gestureScroller.removeEventListener('touchstart', onUserGesture);
          gestureScroller.removeEventListener('wheel', onUserGesture);
          gestureScroller.removeEventListener('pointerdown', onUserGesture);
          gestureScroller.removeEventListener('keydown', onUserGesture);
          gestureScroller = null;
        }
        if (windowKeyListenerAttached) {
          window.removeEventListener('keydown', onUserGesture);
          windowKeyListenerAttached = false;
        }
      };

      scrollAnchorCleanupRef.current = cleanup;

      const attachGestureCancellation = () => {
        const scroller = scrollElRef.current;
        if (scroller && !gestureScroller) {
          gestureScroller = scroller;
          scroller.addEventListener('touchstart', onUserGesture, { passive: true });
          scroller.addEventListener('wheel', onUserGesture, { passive: true });
          scroller.addEventListener('pointerdown', onUserGesture, { passive: true });
          scroller.addEventListener('keydown', onUserGesture, { passive: true });
        }
        if (!windowKeyListenerAttached) {
          window.addEventListener('keydown', onUserGesture, { passive: true });
          windowKeyListenerAttached = true;
        }
      };

      const findTargetEl = (): HTMLElement | null => {
        const contentRoot = articleContentElRef.current;
        if (contentRoot) {
          const scoped = contentRoot.querySelector<HTMLElement>(`[id="${elementId}"]`);
          if (scoped) return scoped;
        }
        return document.getElementById(elementId);
      };

      const performAlign = (): 'direct' | 'fallback' | 'missing' => {
        if (cancelled || !mountedRef.current || trackedArticleKeyRef.current !== expectedKey) {
          cleanup();
          return 'missing';
        }
        const targetEl = findTargetEl();
        if (!targetEl) return 'missing';
        return alignElementInScroller(
          scrollElRef.current,
          targetEl,
          align,
          topPaddingPx,
          fallbackScrollIntoView,
        );
      };

      const startSettleWatch = () => {
        if (cancelled || !mountedRef.current || trackedArticleKeyRef.current !== expectedKey) {
          cleanup();
          return;
        }
        attachGestureCancellation();
        const activeScroller = scrollElRef.current;
        const activeContent = articleContentElRef.current;
        if (typeof ResizeObserver !== 'undefined' && (activeContent || activeScroller)) {
          observer = new ResizeObserver(() => {
            if (cancelled || !mountedRef.current || trackedArticleKeyRef.current !== expectedKey) {
              cleanup();
              return;
            }
            performAlign();
          });
          if (activeContent) observer.observe(activeContent);
          if (activeScroller) observer.observe(activeScroller);
        }
        for (const delay of SCROLL_ANCHOR_SETTLE_TICKS_MS) {
          if (delay >= maxSettleMs) continue;
          const tid = setTimeout(() => {
            if (cancelled || !mountedRef.current || trackedArticleKeyRef.current !== expectedKey) {
              cleanup();
              return;
            }
            performAlign();
          }, delay);
          timerIds.push(tid);
        }
      };

      attachGestureCancellation();
      const capTimer = setTimeout(() => {
        cleanup();
      }, maxSettleMs);
      timerIds.push(capTimer);

      if (immediateIfPresent) {
        const existingEl = findTargetEl();
        if (existingEl) {
          const mode = alignElementInScroller(
            scrollElRef.current,
            existingEl,
            align,
            topPaddingPx,
            fallbackScrollIntoView,
          );
          if (mode === 'direct') {
            startSettleWatch();
          } else {
            cleanup();
          }
          return;
        }
      }

      const raf1 = requestAnimationFrame(() => {
        if (cancelled || !mountedRef.current || trackedArticleKeyRef.current !== expectedKey) {
          cleanup();
          return;
        }
        const raf2 = requestAnimationFrame(() => {
          if (cancelled || !mountedRef.current || trackedArticleKeyRef.current !== expectedKey) {
            cleanup();
            return;
          }
          const mode = performAlign();
          if (mode === 'fallback') {
            cleanup();
            return;
          }
          startSettleWatch();
        });
        rafIds.push(raf2);
      });
      rafIds.push(raf1);
    },
    [cancelActiveScrollAnchor, clearScrollToBottomTimers],
  );

  const clearToastTimers = useCallback(() => {
    if (copiedAidTimerRef.current) {
      clearTimeout(copiedAidTimerRef.current);
      copiedAidTimerRef.current = null;
    }
    if (sharedToastTimerRef.current) {
      clearTimeout(sharedToastTimerRef.current);
      sharedToastTimerRef.current = null;
    }
    if (highlightFloorTimerRef.current) {
      clearTimeout(highlightFloorTimerRef.current);
      highlightFloorTimerRef.current = null;
    }
    if (highlightScrollRafRef.current !== null) {
      cancelAnimationFrame(highlightScrollRafRef.current);
      highlightScrollRafRef.current = null;
    }
    if (ratingFeedbackTimerRef.current) {
      clearTimeout(ratingFeedbackTimerRef.current);
      ratingFeedbackTimerRef.current = null;
    }
    if (scrollMetricsRafRef.current !== null) {
      cancelAnimationFrame(scrollMetricsRafRef.current);
      scrollMetricsRafRef.current = null;
    }
    scrollMetricsDirtyRef.current = false;
    cancelActiveScrollAnchor();
  }, [cancelActiveScrollAnchor]);

  const clearBbsSyncOffer = useCallback(() => {
    if (bbsSyncOfferTimerRef.current) {
      clearTimeout(bbsSyncOfferTimerRef.current);
      bbsSyncOfferTimerRef.current = null;
    }
    setBbsSyncOfferActive(false);
  }, []);

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  }, []);

  const clearBottomTimers = useCallback(() => {
    if (bottomFeedbackTimerRef.current) {
      clearTimeout(bottomFeedbackTimerRef.current);
      bottomFeedbackTimerRef.current = null;
    }
    if (bottomRefreshFallbackTimerRef.current) {
      clearTimeout(bottomRefreshFallbackTimerRef.current);
      bottomRefreshFallbackTimerRef.current = null;
    }
    if (bbsSyncOfferTimerRef.current) {
      clearTimeout(bbsSyncOfferTimerRef.current);
      bbsSyncOfferTimerRef.current = null;
    }
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    if (longPressClickGuardTimerRef.current) {
      clearTimeout(longPressClickGuardTimerRef.current);
      longPressClickGuardTimerRef.current = null;
    }
    longPressOriginRef.current = null;
    longPressTriggeredRef.current = false;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      bbsTailSyncSeqRef.current++;
      bbsTailSyncingRef.current = false;
      ratingDetailsSeqRef.current++;
      ratingDetailsInFlightKeyRef.current = null;
      clearPostPushTimers();
      clearBottomTimers();
      clearToastTimers();
      resetUserInteraction();
    };
  }, [clearPostPushTimers, clearBottomTimers, clearToastTimers, resetUserInteraction]);

  const showBottomFeedback = useCallback(
    (
      kind: 'new' | 'latest' | 'demo' | 'error',
      text: string,
      durationMs = BOTTOM_FEEDBACK_DURATION_MS,
    ) => {
      if (bottomFeedbackTimerRef.current) {
        clearTimeout(bottomFeedbackTimerRef.current);
      }
      setBottomFeedback({ kind, text });
      bottomFeedbackTimerRef.current = setTimeout(() => {
        setBottomFeedback(null);
        bottomFeedbackTimerRef.current = null;
      }, durationMs);
    },
    [],
  );

  const scheduleScrollToBottom = useCallback(
    (
      expectedKey: string | null,
      opts?: {
        respectUserInteraction?: boolean;
        markLiveProgrammatic?: boolean;
        allowInstant?: boolean;
        forceInstant?: boolean;
        settle?: boolean;
      },
    ) => {
      cancelActiveScrollAnchor();
      clearScrollToBottomTimers();

      const startBottomSettle = (scroller: HTMLDivElement, usedInstant: boolean) => {
        let cancelled = false;
        const timerIds: Array<ReturnType<typeof setTimeout>> = [];
        let observer: ResizeObserver | null = null;
        let windowKeyListenerAttached = false;
        let lastObservedScrollHeight = scroller.scrollHeight;
        let lastObservedScrollTop = scroller.scrollTop;
        let hasReachedBottom =
          usedInstant ||
          isScrolledNearBottom(
            scroller.scrollTop,
            scroller.clientHeight,
            scroller.scrollHeight,
            BOTTOM_NEAR_THRESHOLD_PX,
          );
        let lastSnappedTop: number | null = hasReachedBottom ? scroller.scrollTop : null;

        const onUserGesture = () => {
          cleanup();
        };

        const cleanup = () => {
          if (cancelled) return;
          cancelled = true;
          if (bottomSettleCleanupRef.current === cleanup) {
            bottomSettleCleanupRef.current = null;
          }
          for (const tid of timerIds) {
            clearTimeout(tid);
          }
          timerIds.length = 0;
          if (observer) {
            observer.disconnect();
            observer = null;
          }
          scroller.removeEventListener('scroll', onScroll);
          scroller.removeEventListener('touchstart', onUserGesture);
          scroller.removeEventListener('wheel', onUserGesture);
          scroller.removeEventListener('pointerdown', onUserGesture);
          scroller.removeEventListener('keydown', onUserGesture);
          if (windowKeyListenerAttached) {
            window.removeEventListener('keydown', onUserGesture);
            windowKeyListenerAttached = false;
          }
        };

        const isInvalid = () =>
          cancelled ||
          !mountedRef.current ||
          scrollElRef.current !== scroller ||
          (expectedKey !== null && trackedArticleKeyRef.current !== expectedKey) ||
          userInteractingRef.current ||
          Boolean(opts?.respectUserInteraction && !liveFollowPinnedRef.current);

        const checkUpwardEscape = (curTop: number): boolean => {
          const nextMaxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
          if (
            curTop < lastObservedScrollTop - 4 ||
            (lastSnappedTop !== null && curTop < lastSnappedTop - 16)
          ) {
            // Browser shrink-clamping (e.g. keyboard closing or placeholder decoding shorter)
            // pulls scrollTop down to the new bottom; treat it as staying pinned, not escaping.
            if (nextMaxTop < lastObservedScrollTop && curTop >= nextMaxTop - 4) {
              lastObservedScrollTop = curTop;
              lastSnappedTop = Math.min(lastSnappedTop ?? curTop, curTop);
              lastObservedScrollHeight = scroller.scrollHeight;
              return false;
            }
            cleanup();
            return true;
          }
          if (curTop > lastObservedScrollTop) {
            lastObservedScrollTop = curTop;
          }
          return false;
        };

        const onScroll = () => {
          if (isInvalid()) {
            cleanup();
            return;
          }
          const curTop = scroller.scrollTop;
          if (checkUpwardEscape(curTop)) return;
          if (
            isScrolledNearBottom(
              curTop,
              scroller.clientHeight,
              lastObservedScrollHeight,
              BOTTOM_NEAR_THRESHOLD_PX,
            )
          ) {
            hasReachedBottom = true;
            lastSnappedTop = Math.max(lastSnappedTop ?? 0, curTop);
          }
        };

        const realignIfGrown = (fromTick: boolean) => {
          if (isInvalid()) {
            cleanup();
            return;
          }
          const curTop = scroller.scrollTop;
          if (checkUpwardEscape(curTop)) return;
          const nextSh = scroller.scrollHeight;
          const nextMaxTop = Math.max(0, nextSh - scroller.clientHeight);
          const grew = nextSh > lastObservedScrollHeight + 2;
          if (grew || nextSh < lastObservedScrollHeight - 2) {
            lastObservedScrollHeight = nextSh;
          }
          if (usedInstant || hasReachedBottom) {
            if (grew || (fromTick && nextMaxTop - curTop > BOTTOM_NEAR_THRESHOLD_PX)) {
              if (opts?.markLiveProgrammatic) {
                programmaticLiveScrollUntilRef.current =
                  Date.now() + LIVE_PROGRAMMATIC_SCROLL_WINDOW_MS;
              }
              scroller.scrollTop = nextMaxTop;
              lastScrollTopRef.current = nextMaxTop;
              lastObservedScrollTop = nextMaxTop;
              lastSnappedTop = nextMaxTop;
              hasReachedBottom = true;
            }
          } else if (grew) {
            programmaticScrollUntilRef.current = Date.now() + PROGRAMMATIC_SCROLL_GUARD_MS;
            if (opts?.markLiveProgrammatic) {
              programmaticLiveScrollUntilRef.current =
                Date.now() + LIVE_PROGRAMMATIC_SCROLL_WINDOW_MS;
            }
            if (typeof scroller.scrollTo === 'function') {
              scroller.scrollTo({ top: nextSh, behavior: 'smooth' });
            } else {
              scroller.scrollTop = nextMaxTop;
            }
          }
        };

        bottomSettleCleanupRef.current = cleanup;
        scroller.addEventListener('scroll', onScroll, { passive: true });
        scroller.addEventListener('touchstart', onUserGesture, { passive: true });
        scroller.addEventListener('wheel', onUserGesture, { passive: true });
        scroller.addEventListener('pointerdown', onUserGesture, { passive: true });
        scroller.addEventListener('keydown', onUserGesture, { passive: true });
        window.addEventListener('keydown', onUserGesture, { passive: true });
        windowKeyListenerAttached = true;

        const activeContent = articleContentElRef.current;
        if (typeof ResizeObserver !== 'undefined' && (activeContent || scroller)) {
          observer = new ResizeObserver(() => realignIfGrown(false));
          if (activeContent) observer.observe(activeContent);
          observer.observe(scroller);
        }
        for (const delay of BOTTOM_SETTLE_TICKS_MS) {
          if (delay >= BOTTOM_SETTLE_MAX_MS) continue;
          timerIds.push(setTimeout(() => realignIfGrown(true), delay));
        }
        timerIds.push(setTimeout(cleanup, BOTTOM_SETTLE_MAX_MS));
      };

      const rafId = requestAnimationFrame(() => {
        scrollRafIdsRef.current = scrollRafIdsRef.current.filter((id) => id !== rafId);
        if (expectedKey !== null && trackedArticleKeyRef.current !== expectedKey) return;
        if (
          opts?.respectUserInteraction &&
          (userInteractingRef.current || !liveFollowPinnedRef.current)
        ) {
          return;
        }
        const t = setTimeout(() => {
          scrollToBottomTimersRef.current = scrollToBottomTimersRef.current.filter((id) => id !== t);
          if (expectedKey !== null && trackedArticleKeyRef.current !== expectedKey) return;
          if (
            opts?.respectUserInteraction &&
            (userInteractingRef.current || !liveFollowPinnedRef.current)
          ) {
            return;
          }
          const scroller = scrollElRef.current;
          if (scroller) {
            const targetHeight = scroller.scrollHeight;
            const useInstant = Boolean(
              opts?.forceInstant ||
                (opts?.allowInstant && shouldUseInstantJump(scroller, targetHeight)),
            );
            const behavior: ScrollBehavior = useInstant ? 'auto' : 'smooth';
            if (opts?.markLiveProgrammatic) {
              programmaticLiveScrollUntilRef.current =
                Date.now() + LIVE_PROGRAMMATIC_SCROLL_WINDOW_MS;
            }
            programmaticScrollUntilRef.current = useInstant
              ? 0
              : Date.now() + PROGRAMMATIC_SCROLL_GUARD_MS;
            if (typeof scroller.scrollTo === 'function') {
              scroller.scrollTo({ top: targetHeight, behavior });
            } else {
              scroller.scrollTop = targetHeight;
            }
            if (useInstant) {
              lastScrollTopRef.current = scroller.scrollTop;
            }
            if (opts?.settle) {
              startBottomSettle(scroller, useInstant);
            }
          }
        }, 40);
        scrollToBottomTimersRef.current.push(t);
      });
      scrollRafIdsRef.current.push(rafId);
    },
    [cancelActiveScrollAnchor, clearScrollToBottomTimers],
  );

  const scrollToBottomSmooth = useCallback(() => {
    scheduleScrollToBottom(trackedArticleKeyRef.current);
  }, [scheduleScrollToBottom]);

  const settings = useAppSettings();
  const { isBookmarked } = useAppReadingState();
  const {
    blockedAuthors,
    isBlockedAuthor,
    hiddenPushKeys,
    isHiddenArticle,
  } = useAppModeration();
  const {
    toggleBookmark,
    addBlockedAuthor,
    removeBlockedAuthor,
    hideArticle,
    unhideArticle,
    hidePush,
    getLastReadFloor,
    setLastReadFloor,
  } = useAppStoreActions();
  const pushColorStyle: PushColorStyle = settings.pushColorStyle ?? 'modern';
  const readerDockSide: ReaderDockSide = settings.readerDockSide ?? 'right';
  const readerWidthClass = getReaderWidthClass(settings.readerWidth ?? 'standard');
  const mergeConsecutivePushes = settings.mergeConsecutivePushes ?? true;
  const highlightSameIpPushes = settings.highlightSameIpPushes ?? false;

  useEffect(() => {
    if (!highlightSameIpPushes) {
      setFilterIp(null);
    }
  }, [highlightSameIpPushes]);

  const handlePtrRefresh = useCallback(() => {
    clearPostPushTimers();
    setPtrRefreshing(true);
    onRefresh();
  }, [clearPostPushTimers, onRefresh]);

  useEffect(() => {
    if (!ptrRefreshing) return;
    if (!loading) {
      const t = setTimeout(() => setPtrRefreshing(false), 120);
      return () => clearTimeout(t);
    }
  }, [ptrRefreshing, loading]);

  const articleKey = article ? `${article.board.toLowerCase()}:${article.id}` : '';

  const handleBbsTailSync = useCallback(
    async (opts?: { wasAtBottom?: boolean }) => {
      const syncFn = onBbsTailSyncRef.current;
      if (!article || !syncFn || isDemoMode() || !isReaderSignedInRef.current) return;
      if (article.commentMode === 'nest') return;
      if (bbsTailSyncingRef.current) return;

      const reqKey = `${article.board.toLowerCase()}:${article.id}`;
      const wasAtBottom = opts?.wasAtBottom ?? isAtBottomRef.current;
      const seq = ++bbsTailSyncSeqRef.current;

      clearBbsSyncOffer();
      clearLongPress();
      bbsTailSyncingRef.current = true;
      setBbsTailSyncing(true);
      setBottomFeedback(null);

      try {
        const { addedCount, updatedInlineReplies } = await syncFn();
        if (!mountedRef.current || trackedArticleKeyRef.current !== reqKey) return;

        if (addedCount > 0 && updatedInlineReplies > 0) {
          lastBbsSyncSuccessAtRef.current = Date.now();
          showBottomFeedback('new', `已從 BBS 補抓 +${addedCount} 則最新推文與回覆`);
        } else if (addedCount > 0) {
          lastBbsSyncSuccessAtRef.current = Date.now();
          showBottomFeedback('new', `已從 BBS 補抓 +${addedCount} 則最新推文`);
        } else if (updatedInlineReplies > 0) {
          lastBbsSyncSuccessAtRef.current = Date.now();
          showBottomFeedback('new', '已從 BBS 更新最新回覆');
        } else {
          showBottomFeedback('latest', '目前已是最新推文');
        }

        if ((addedCount > 0 || updatedInlineReplies > 0) && wasAtBottom) {
          setVisiblePushLimit((cur) => Math.max(cur, articlePushCountRef.current + addedCount + 10));
          scrollToBottomSmooth();
        }
      } catch (err) {
        if (!mountedRef.current || trackedArticleKeyRef.current !== reqKey) return;
        const rawMsg = err instanceof Error ? err.message : String(err || '請稍後再試');
        const cleanMsg = rawMsg.trim() || '請稍後再試';
        showBottomFeedback('error', `BBS 同步失敗：${cleanMsg}`, BBS_SYNC_ERROR_DURATION_MS);
      } finally {
        if (bbsTailSyncSeqRef.current === seq) {
          bbsTailSyncingRef.current = false;
          if (mountedRef.current) {
            setBbsTailSyncing(false);
          }
        }
      }
    },
    [article, clearBbsSyncOffer, clearLongPress, showBottomFeedback, scrollToBottomSmooth],
  );

  const finalizeBottomRefresh = useCallback(
    (currentPushCount: number) => {
      const pending = bottomRefreshPendingRef.current;
      if (!pending || !pending.active) return;
      bottomRefreshPendingRef.current = null;
      if (bottomRefreshFallbackTimerRef.current) {
        clearTimeout(bottomRefreshFallbackTimerRef.current);
        bottomRefreshFallbackTimerRef.current = null;
      }
      setBottomRefreshing(false);
      if (pending.articleKey !== trackedArticleKeyRef.current) return;

      if (errorRef.current) {
        clearBbsSyncOffer();
        const cleanErr = errorRef.current.trim();
        showBottomFeedback(
          'error',
          cleanErr ? `更新失敗：${cleanErr}` : '更新失敗，請稍後重試',
          BBS_SYNC_ERROR_DURATION_MS,
        );
        return;
      }

      const delta = Math.max(0, currentPushCount - pending.prevCount);
      if (delta > 0) {
        clearBbsSyncOffer();
        showBottomFeedback('new', `+${delta} 則新推文`);
        if (pending.wasAtBottom) {
          setVisiblePushLimit((cur) => Math.max(cur, currentPushCount + 10));
          scrollToBottomSmooth();
        }
        return;
      }

      const canSync = Boolean(
        onBbsTailSyncRef.current &&
          isReaderSignedInRef.current &&
          !isDemoMode() &&
          articleRef.current?.commentMode !== 'nest',
      );
      if (canSync && isBbsConnectedRef.current) {
        void handleBbsTailSync({ wasAtBottom: pending.wasAtBottom });
        return;
      }
      if (canSync) {
        if (bottomFeedbackTimerRef.current) {
          clearTimeout(bottomFeedbackTimerRef.current);
          bottomFeedbackTimerRef.current = null;
        }
        setBottomFeedback(null);
        if (bbsSyncOfferTimerRef.current) {
          clearTimeout(bbsSyncOfferTimerRef.current);
        }
        setBbsSyncOfferActive(true);
        bbsSyncOfferTimerRef.current = setTimeout(() => {
          setBbsSyncOfferActive(false);
          bbsSyncOfferTimerRef.current = null;
        }, BBS_SYNC_OFFER_DURATION_MS);
        return;
      }

      showBottomFeedback('latest', '目前已是最新推文');
    },
    [showBottomFeedback, scrollToBottomSmooth, clearBbsSyncOffer, handleBbsTailSync],
  );

  const handleBottomRefresh = useCallback(() => {
    if (!article) return;
    if (isDemoMode()) {
      showBottomFeedback('demo', '試用快照為每日定時更新');
      return;
    }
    if (bottomRefreshing || bbsTailSyncingRef.current || loading) return;

    clearPostPushTimers();

    if (
      bbsSyncOfferActive &&
      onBbsTailSyncRef.current &&
      isReaderSignedInRef.current &&
      article.commentMode !== 'nest'
    ) {
      void handleBbsTailSync();
      return;
    }

    clearBbsSyncOffer();
    const currentKey = `${article.board.toLowerCase()}:${article.id}`;
    bottomRefreshPendingRef.current = {
      active: true,
      sawLoading: false,
      prevCount: article.pushes.length,
      prevError: errorRef.current,
      wasAtBottom: isAtBottomRef.current,
      articleKey: currentKey,
    };
    setBottomRefreshing(true);
    setBottomFeedback(null);
    onRefresh();

    if (bottomRefreshFallbackTimerRef.current) {
      clearTimeout(bottomRefreshFallbackTimerRef.current);
    }
    // Safety fallback if parent onRefresh completes synchronously without toggling `loading`
    bottomRefreshFallbackTimerRef.current = setTimeout(() => {
      bottomRefreshFallbackTimerRef.current = null;
      const pending = bottomRefreshPendingRef.current;
      if (pending && pending.active && !pending.sawLoading) {
        finalizeBottomRefresh(articlePushCountRef.current);
      }
    }, 350);
  }, [
    article,
    bottomRefreshing,
    loading,
    bbsSyncOfferActive,
    onRefresh,
    showBottomFeedback,
    finalizeBottomRefresh,
    handleBbsTailSync,
    clearBbsSyncOffer,
    clearPostPushTimers,
  ]);

  const handleFooterPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (
        !article ||
        article.commentMode === 'nest' ||
        !onBbsTailSyncRef.current ||
        !isReaderSignedInRef.current ||
        isDemoMode() ||
        bottomRefreshing ||
        bbsTailSyncingRef.current ||
        loading
      ) {
        return;
      }
      clearLongPress();
      if (longPressClickGuardTimerRef.current) {
        clearTimeout(longPressClickGuardTimerRef.current);
        longPressClickGuardTimerRef.current = null;
      }
      longPressTriggeredRef.current = false;
      longPressOriginRef.current = {
        x: e.clientX,
        y: e.clientY,
        pointerId: e.pointerId,
      };
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        longPressOriginRef.current = null;
        if (
          !mountedRef.current ||
          bottomRefreshingRef.current ||
          bbsTailSyncingRef.current ||
          loadingRef.current
        ) {
          return;
        }
        longPressTriggeredRef.current = true;
        try {
          window.getSelection()?.removeAllRanges();
        } catch {
          // ignore selection clearing errors
        }
        void handleBbsTailSync();
      }, BBS_SYNC_LONG_PRESS_MS);
    },
    [article, bottomRefreshing, loading, clearLongPress, handleBbsTailSync],
  );

  const handleFooterPointerMove = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      const origin = longPressOriginRef.current;
      if (!origin || e.pointerId !== origin.pointerId) return;
      if (
        Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > BBS_SYNC_LONG_PRESS_MOVE_PX
      ) {
        clearLongPress();
      }
    },
    [clearLongPress],
  );

  const handleFooterPointerEnd = useCallback(() => {
    clearLongPress();
    if (longPressTriggeredRef.current) {
      if (longPressClickGuardTimerRef.current) {
        clearTimeout(longPressClickGuardTimerRef.current);
      }
      longPressClickGuardTimerRef.current = setTimeout(() => {
        longPressTriggeredRef.current = false;
        longPressClickGuardTimerRef.current = null;
      }, 350);
    }
  }, [clearLongPress]);

  const handleFooterClick = useCallback(() => {
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      if (longPressClickGuardTimerRef.current) {
        clearTimeout(longPressClickGuardTimerRef.current);
        longPressClickGuardTimerRef.current = null;
      }
      return;
    }
    handleBottomRefresh();
  }, [handleBottomRefresh]);

  useEffect(() => {
    const pending = bottomRefreshPendingRef.current;
    if (!pending || !pending.active) return;
    if (!article || pending.articleKey !== articleKey) {
      bottomRefreshPendingRef.current = null;
      setBottomRefreshing(false);
      return;
    }
    if (loading) {
      pending.sawLoading = true;
      if (bottomRefreshFallbackTimerRef.current) {
        clearTimeout(bottomRefreshFallbackTimerRef.current);
        bottomRefreshFallbackTimerRef.current = null;
      }
      return;
    }
    if (
      pending.sawLoading ||
      article.pushes.length > pending.prevCount ||
      Boolean(error && error !== pending.prevError)
    ) {
      finalizeBottomRefresh(article.pushes.length);
    }
  }, [loading, error, article, articleKey, finalizeBottomRefresh]);

  const closePushUserSheet = useCallback(() => {
    setPushUserSheet(null);
  }, []);

  useEffect(() => {
    if (pushUserSheet !== null) {
      clearWindowSelection();
    }
  }, [pushUserSheet]);

  const closeAuthorMenu = useCallback(() => {
    setShowAuthorMenu(false);
  }, []);

  const closeMoreMenu = useCallback(() => {
    if (deletingArticle) return;
    setShowMoreMenu(false);
    setConfirmDeleteArticle(false);
    setDeleteArticleError(null);
  }, [deletingArticle]);

  const closeRatingDetails = useCallback(() => {
    setShowRatingDetails(false);
  }, []);

  const pushUserSwipe = useSheetSwipeDismiss({
    enabled: Boolean(article && pushUserSheet),
    onClose: closePushUserSheet,
  });

  const authorMenuSwipe = useSheetSwipeDismiss({
    enabled: Boolean(article && showAuthorMenu && article.authorId),
    onClose: closeAuthorMenu,
  });

  const moreMenuSwipe = useSheetSwipeDismiss({
    enabled: Boolean(article && showMoreMenu && moreMenuAnchor === 'bottom' && !deletingArticle),
    onClose: closeMoreMenu,
  });

  const ratingDetailsSwipe = useSheetSwipeDismiss({
    enabled: Boolean(article && showRatingDetails),
    onClose: closeRatingDetails,
  });

  const isCurrentArticleHidden = Boolean(article && isHiddenArticle(article.board, article.id));

  const ptr = usePullToRefresh({
    target: scrollEl,
    onRefresh: handlePtrRefresh,
    refreshing: ptrRefreshing && loading,
    enabled:
      isVisible &&
      Boolean(article) &&
      !isCurrentArticleHidden &&
      lightboxIdx === null &&
      !pushUserSheet &&
      !showMoreMenu &&
      !showAuthorMenu &&
      !showRatingDetails &&
      !reportTarget &&
      copyFallbackText === null,
  });

  const pullUp = usePullUpToRefresh({
    target: scrollEl,
    onRefresh: handleBottomRefresh,
    refreshing: bottomRefreshing || bbsTailSyncing || loading,
    enabled:
      isVisible &&
      Boolean(article) &&
      !isCurrentArticleHidden &&
      lightboxIdx === null &&
      !pushUserSheet &&
      !showMoreMenu &&
      !showAuthorMenu &&
      !showRatingDetails &&
      !reportTarget &&
      copyFallbackText === null,
  });

  useSwipeBack({
    target: readerRootEl,
    onBack: () => onBack?.(),
    enabled:
      isVisible &&
      Boolean(showBackButton && onBack) &&
      !isPushing &&
      lightboxIdx === null &&
      !pushUserSheet &&
      !showMoreMenu &&
      !showAuthorMenu &&
      !showRatingDetails &&
      !reportTarget &&
      copyFallbackText === null,
    edgeOnly: false,
    mobileOnly: false,
    host: swipeBackHost ?? fallbackSwipeBackHost,
  });

  // Android back-button overlays in priority order (LIFO: lightbox > sheet > menus > user filter > user highlight),
  // strictly gated on `isVisible` so a CSS-hidden reader never swallows Back presses.
  useBackHandler(isVisible && floorPreview !== null, () => {
    setFloorPreview(null);
  });
  useBackHandler(
    isVisible &&
      highlightUserId !== null &&
      filterUserId === null &&
      filterIp === null &&
      !pushUserSheet,
    () => {
      setHighlightUserId(null);
      setHighlightCursor(0);
    },
  );
  useBackHandler(isVisible && (filterUserId !== null || filterIp !== null), () => {
    setFilterUserId(null);
    setFilterIp(null);
  });
  useBackHandler(isVisible && showAuthorMenu, () => {
    setShowAuthorMenu(false);
  });
  useBackHandler(isVisible && showRatingDetails, () => {
    setShowRatingDetails(false);
  });
  useBackHandler(isVisible && showMoreMenu, () => {
    if (deletingArticle) return;
    if (confirmDeleteArticle) {
      setConfirmDeleteArticle(false);
      setDeleteArticleError(null);
    } else {
      setShowMoreMenu(false);
      setDeleteArticleError(null);
    }
  });
  useBackHandler(isVisible && pushUserSheet !== null, () => {
    setPushUserSheet(null);
  });
  useBackHandler(isVisible && lightboxIdx !== null, () => {
    setLightboxIdx(null);
  });
  useBackHandler(isVisible && copyFallbackText !== null, () => {
    setCopyFallbackText(null);
  });

  useEffect(() => {
    if (
      !pushUserSheet &&
      !showMoreMenu &&
      !showAuthorMenu &&
      !showRatingDetails &&
      copyFallbackText === null &&
      floorPreview === null
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (copyFallbackText !== null) {
        setCopyFallbackText(null);
        return;
      }
      if (showRatingDetails) {
        setShowRatingDetails(false);
      } else if (pushUserSheet) {
        setPushUserSheet(null);
      } else if (showMoreMenu && !deletingArticle) {
        setShowMoreMenu(false);
        setConfirmDeleteArticle(false);
        setDeleteArticleError(null);
      } else if (showAuthorMenu) {
        setShowAuthorMenu(false);
      } else if (floorPreview !== null) {
        setFloorPreview(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pushUserSheet, showMoreMenu, showAuthorMenu, showRatingDetails, deletingArticle, copyFallbackText, floorPreview]);

  // Track article transitions & record baseline floor for "new pushes" highlight
  useEffect(() => {
    if (!article) {
      trackedArticleKeyRef.current = null;
      clearPostPushTimers();
      clearBottomTimers();
      clearToastTimers();
      resetUserInteraction();
      liveFollowPinnedRef.current = false;
      programmaticLiveScrollUntilRef.current = 0;
      lastScrollTopRef.current = 0;
      setLivePausedNewCount(0);
      bottomRefreshPendingRef.current = null;
      prevLivePushCountRef.current = { articleKey: '', count: 0 };
      setLightboxIdx(null);
      setCopiedAid(false);
      setSharedToast(false);
      dismissScopedReaderToast();
      setBaselineFloor(0);
      setOptimisticPushes([]);
      setPushFilter('all');
      setFilterUserId(null);
      setFilterIp(null);
      setHighlightUserId(null);
      setHighlightCursor(0);
      setPushUserSheet(null);
      setShowAuthorMenu(false);
      setShowMoreMenu(false);
      setShowRatingDetails(false);
      setRatingDetailsData(null);
      setRatingDetailsError(null);
      setRatingDetailsLoading(false);
      setRatingOverride(null);
      setRatingBusy(false);
      setRatingFeedback(null);
      setHighlightedFloor(null);
      setFloorPreview(null);
      setReportTarget(null);
      setCopyFallbackText(null);
      floorJumpStackRef.current = [];
      setFloorJumpStack([]);
      setConfirmDeleteArticle(false);
      setDeletingArticle(false);
      setDeleteArticleError(null);
      setLiveMode(false);
      setInPushZone(false);
      isAtBottomRef.current = false;
      setIsAtBottom(false);
      setIsLongArticle(false);
      setBottomRefreshing(false);
      bbsTailSyncSeqRef.current++;
      bbsTailSyncingRef.current = false;
      ratingDetailsSeqRef.current++;
      ratingDetailsInFlightKeyRef.current = null;
      lastBbsSyncSuccessAtRef.current = 0;
      setBbsTailSyncing(false);
      setBbsSyncOfferActive(false);
      setBottomFeedback(null);
      setBoardMode(false);
      setBoardModeZoomed(false);
      setVisiblePushLimit(INITIAL_PUSH_BATCH);
      return;
    }
    const key = `${article.board.toLowerCase()}:${article.id}`;
    if (trackedArticleKeyRef.current !== key) {
      trackedArticleKeyRef.current = key;
      clearPostPushTimers();
      clearBottomTimers();
      clearToastTimers();
      resetUserInteraction();
      liveFollowPinnedRef.current = false;
      programmaticLiveScrollUntilRef.current = 0;
      lastScrollTopRef.current = 0;
      setLivePausedNewCount(0);
      bottomRefreshPendingRef.current = null;
      prevLivePushCountRef.current = { articleKey: key, count: article.pushes.length };
      const matchingUnreadBaseline =
        initialJump &&
        initialJump.kind === 'unread' &&
        initialJump.baselineFloor !== undefined &&
        getTrackedThreadKey(initialJump.board, initialJump.articleId) ===
          getTrackedThreadKey(article.board, article.id)
          ? initialJump.baselineFloor
          : null;
      const prevSeen =
        matchingUnreadBaseline !== null
          ? matchingUnreadBaseline
          : getLastReadFloor(article.board, article.id);
      setLightboxIdx(null);
      setCopiedAid(false);
      setSharedToast(false);
      dismissScopedReaderToast();
      setBaselineFloor(prevSeen);
      setOptimisticPushes([]);
      setPushFilter('all');
      setFilterUserId(null);
      setFilterIp(null);
      setHighlightUserId(null);
      setHighlightCursor(0);
      setPushUserSheet(null);
      setShowAuthorMenu(false);
      setShowMoreMenu(false);
      setShowRatingDetails(false);
      setRatingDetailsData(null);
      setRatingDetailsError(null);
      setRatingDetailsLoading(false);
      setRatingOverride(null);
      setRatingBusy(false);
      setRatingFeedback(null);
      setHighlightedFloor(null);
      setFloorPreview(null);
      setReportTarget(null);
      setCopyFallbackText(null);
      floorJumpStackRef.current = [];
      setFloorJumpStack([]);
      setConfirmDeleteArticle(false);
      setDeletingArticle(false);
      setDeleteArticleError(null);
      setLiveMode(false);
      setInPushZone(false);
      isAtBottomRef.current = false;
      setIsAtBottom(false);
      setIsLongArticle(false);
      setBottomRefreshing(false);
      bbsTailSyncSeqRef.current++;
      bbsTailSyncingRef.current = false;
      ratingDetailsSeqRef.current++;
      ratingDetailsInFlightKeyRef.current = null;
      lastBbsSyncSuccessAtRef.current = 0;
      setBbsTailSyncing(false);
      setBbsSyncOfferActive(false);
      setBottomFeedback(null);
      setBoardMode(Boolean(article.hasAnsiArt));
      setBoardModeZoomed(false);
      setVisiblePushLimit(
        prevSeen > 0 && article.pushes.length > prevSeen
          ? Math.max(INITIAL_PUSH_BATCH, prevSeen + 80)
          : INITIAL_PUSH_BATCH,
      );
      scrollEl?.scrollTo({ top: 0 });
    }
    if (isVisible && article.pushes.length > 0) {
      let maxFloor = article.pushes.length;
      for (const p of article.pushes) {
        if (p.floor > maxFloor) maxFloor = p.floor;
      }
      setLastReadFloor(article.board, article.id, maxFloor);
    }
    if (isVisible && !article.requiresOver18) {
      trackedThreadsStore.syncOpenedArticle(trackedOwnerKey, article);
    }
  }, [
    article,
    isVisible,
    trackedOwnerKey,
    initialJump,
    scrollEl,
    getLastReadFloor,
    setLastReadFloor,
    clearPostPushTimers,
    clearBottomTimers,
    clearToastTimers,
    resetUserInteraction,
  ]);

  // Clear local optimistic rating override when refreshed article rating arrives
  useEffect(() => {
    setRatingOverride(null);
  }, [articleKey, article?.rating]);

  // Prune optimistic pushes cleanly once the refreshed article includes them
  useEffect(() => {
    if (!article || optimisticPushes.length === 0) return;
    const { remainingOptimistic } = reconcileOptimisticPushes(
      article.pushes,
      optimisticPushes,
      article.authorId,
    );
    if (remainingOptimistic.length !== optimisticPushes.length) {
      setOptimisticPushes(remainingOptimistic);
    }
  }, [article, optimisticPushes]);

  // Sync real-time Live mode state to parent long-polling loop when supported;
  // fall back to 15s interval only when rendered standalone without `onLiveModeChange`.
  useEffect(() => {
    const active = Boolean(liveMode && article && !isCurrentArticleHidden && isVisible && !isDemoMode());
    if (hasExternalLivePoller) {
      onLiveModeChangeRef.current?.(active);
      return () => {
        onLiveModeChangeRef.current?.(false);
      };
    }
    if (!active) return;

    let timer: ReturnType<typeof setInterval> | null = null;
    const startPolling = () => {
      if (timer !== null) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      timer = setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        onRefreshRef.current();
      }, LIVE_REFRESH_INTERVAL_MS);
    };
    const stopPolling = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        stopPolling();
      } else {
        startPolling();
      }
    };

    startPolling();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      stopPolling();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [liveMode, article?.id, article?.board, isCurrentArticleHidden, isVisible, hasExternalLivePoller]);

  // When Live mode is active, auto-follow newly arriving pushes while pinned (or show resume pill when user scrolled up)
  useEffect(() => {
    if (!article) return;
    const prev = prevLivePushCountRef.current;
    const count = article.pushes.length;
    if (prev.articleKey === articleKey && count > prev.count) {
      const recentlySyncedFromBbs = Date.now() - lastBbsSyncSuccessAtRef.current < 500;
      if (
        liveMode &&
        !bottomRefreshPendingRef.current?.active &&
        !bbsTailSyncingRef.current &&
        !recentlySyncedFromBbs
      ) {
        const delta = count - prev.count;
        if (liveFollowPinnedRef.current && !userInteractingRef.current) {
          clearBbsSyncOffer();
          setVisiblePushLimit((cur) => Math.max(cur, count + 10));
          showBottomFeedback('new', `+${delta} 則新推文`);
          scheduleScrollToBottom(articleKey, {
            respectUserInteraction: true,
            markLiveProgrammatic: true,
          });
        } else {
          setLivePausedNewCount((c) => c + delta);
        }
      }
    }
    prevLivePushCountRef.current = { articleKey, count };
  }, [article, articleKey, liveMode, showBottomFeedback, scheduleScrollToBottom, clearBbsSyncOffer]);

  const { mergedPushes, mergedStats } = useMemo(() => {
    if (!article) {
      return {
        mergedPushes: [] as PushItem[],
        mergedStats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
      };
    }
    const { mergedPushes: combined, remainingOptimistic } = reconcileOptimisticPushes(
      article.pushes,
      optimisticPushes,
      article.authorId,
    );
    if (remainingOptimistic.length === 0) {
      return { mergedPushes: combined, mergedStats: article.stats };
    }
    let addPush = 0;
    let addBoo = 0;
    let addArrow = 0;
    for (const opt of remainingOptimistic) {
      if (opt.tag === '推') addPush++;
      else if (opt.tag === '噓') addBoo++;
      else addArrow++;
    }
    return {
      mergedPushes: combined,
      mergedStats: {
        total: article.stats.total + remainingOptimistic.length,
        push: article.stats.push + addPush,
        boo: article.stats.boo + addBoo,
        arrow: article.stats.arrow + addArrow,
        score: article.stats.score + addPush - addBoo,
      },
    };
  }, [article, optimisticPushes]);

  const blockedSet = useMemo(
    () => new Set(blockedAuthors.map((a) => a.toLowerCase())),
    [blockedAuthors],
  );
  const blockedSetRef = useRef(blockedSet);
  blockedSetRef.current = blockedSet;

  const hiddenPushKeySet = useMemo(() => new Set(hiddenPushKeys), [hiddenPushKeys]);
  const hiddenPushKeySetRef = useRef(hiddenPushKeySet);
  hiddenPushKeySetRef.current = hiddenPushKeySet;

  const sameIpGroups = useMemo(() => {
    if (!highlightSameIpPushes || mergedPushes.length < 2) return EMPTY_SAME_IP_GROUPS;
    return buildSameIpGroups(mergedPushes);
  }, [highlightSameIpPushes, mergedPushes]);

  const sameIpGroupByFloor = useMemo(() => {
    if (sameIpGroups.size === 0) return null;
    const map = new Map<number, number>();
    for (let i = 0; i < mergedPushes.length; i++) {
      const p = mergedPushes[i];
      if (p.isDeleted || p.isRemoved) continue;
      const ip = splitPushIpAndTime(p.ipDatetime).ip;
      if (!ip) continue;
      const group = sameIpGroups.get(ip.toLowerCase());
      if (group) map.set(p.floor, group.index);
    }
    return map;
  }, [sameIpGroups, mergedPushes]);

  const { filteredPushes, hiddenBlockedPushCount } = useMemo(() => {
    if (!article) return { filteredPushes: [], hiddenBlockedPushCount: 0 };
    const boardLower = article.board.toLowerCase();
    const filterIpLower = filterIp ? filterIp.toLowerCase() : null;
    let hidden = 0;
    const list = mergedPushes.filter((p) => {
      if (
        blockedSet.has(p.userId.toLowerCase()) ||
        hiddenPushKeySet.has(`${boardLower}:${article.id}:${p.floor}`)
      ) {
        hidden++;
        return false;
      }
      if (filterUserId && !matchesPushUser(p, filterUserId, article.authorId)) {
        return false;
      }
      if (filterIpLower) {
        const { ip } = splitPushIpAndTime(p.ipDatetime);
        if (!ip || ip.toLowerCase() !== filterIpLower) return false;
      }
      return matchesPushTabFilter(p, pushFilter);
    });
    return { filteredPushes: list, hiddenBlockedPushCount: hidden };
  }, [article, mergedPushes, blockedSet, hiddenPushKeySet, filterUserId, filterIp, pushFilter]);

  const highlightedPushIndices = useMemo(() => {
    if (!article || !highlightUserId) return [] as number[];
    const indices: number[] = [];
    for (let i = 0; i < filteredPushes.length; i++) {
      if (matchesPushUser(filteredPushes[i], highlightUserId, article.authorId)) {
        indices.push(i);
      }
    }
    return indices;
  }, [article, filteredPushes, highlightUserId]);

  const highlightedPushIndexSet = useMemo(
    () => new Set(highlightedPushIndices),
    [highlightedPushIndices],
  );

  const highlightCount = highlightedPushIndices.length;
  const safeHighlightCursor =
    highlightCount > 0 ? Math.min(highlightCursor, highlightCount - 1) : 0;
  const activeHighlightedPushIndex =
    highlightCount > 0 ? highlightedPushIndices[safeHighlightCursor] : -1;

  useEffect(() => {
    if (highlightCount === 0) {
      setHighlightCursor(0);
    } else {
      setHighlightCursor((cur) => (cur >= highlightCount ? highlightCount - 1 : cur));
    }
  }, [highlightCount]);

  const pushUserStats = useMemo(() => {
    if (!article || !pushUserSheet) return null;
    let total = 0;
    let push = 0;
    let boo = 0;
    let arrow = 0;
    for (const p of mergedPushes) {
      if (isSameUserId(p.userId, pushUserSheet.userId)) {
        total++;
        if (p.tag === '推') push++;
        else if (p.tag === '噓') boo++;
        else arrow++;
      }
    }
    return { total, push, boo, arrow };
  }, [article, mergedPushes, pushUserSheet]);

  const articleBaseYear = useMemo(() => resolveArticleBaseYear(article?.id), [article?.id]);

  const { mediaPushCount, opPushCount } = useMemo(() => {
    const boardLower = article?.board.toLowerCase() ?? '';
    const artId = article?.id ?? '';
    let mediaCount = 0;
    let opCount = 0;
    for (const p of mergedPushes) {
      if (blockedSet.has(p.userId.toLowerCase())) continue;
      if (artId && hiddenPushKeySet.has(`${boardLower}:${artId}:${p.floor}`)) continue;
      if (p.media.length > 0) mediaCount++;
      if (p.isOp || Boolean(p.inlineReplies?.length)) opCount++;
    }
    return { mediaPushCount: mediaCount, opPushCount: opCount };
  }, [article?.board, article?.id, mergedPushes, blockedSet, hiddenPushKeySet]);

  const newPushCount = useMemo(() => {
    if (!article || baselineFloor <= 0) return 0;
    let count = 0;
    for (const p of mergedPushes) {
      if (p.floor > baselineFloor) count++;
    }
    return count;
  }, [article, baselineFloor, mergedPushes]);

  const canShowNewPushDivider =
    newPushCount > 0 && pushFilter === 'all' && !filterUserId && !filterIp;

  const renderedPushes = useMemo(() => {
    if (visiblePushLimit >= filteredPushes.length) return filteredPushes;
    if (!mergeConsecutivePushes || article?.commentMode === 'nest' || visiblePushLimit <= 0) {
      return filteredPushes.slice(0, visiblePushLimit);
    }
    let end = visiblePushLimit;
    let groupStart = end - 1;
    while (groupStart > 0) {
      const prev = filteredPushes[groupStart - 1];
      const curr = filteredPushes[groupStart];
      const currIsFirstNew =
        canShowNewPushDivider && curr.floor > baselineFloor && prev.floor <= baselineFloor;
      if (!canMergePushWithPrev(prev, curr, currIsFirstNew, article?.commentMode, undefined, articleBaseYear)) {
        break;
      }
      groupStart--;
    }
    let groupPolarity: PushPolarity = null;
    for (let i = groupStart; i < end; i++) {
      const tag = filteredPushes[i].tag;
      if (tag === '推' || tag === '噓') groupPolarity = tag;
    }
    while (end < filteredPushes.length) {
      const prev = filteredPushes[end - 1];
      const curr = filteredPushes[end];
      const currIsFirstNew =
        canShowNewPushDivider && curr.floor > baselineFloor && prev.floor <= baselineFloor;
      if (
        !canMergePushWithPrev(prev, curr, currIsFirstNew, article?.commentMode, groupPolarity, articleBaseYear)
      ) {
        break;
      }
      if (curr.tag === '推' || curr.tag === '噓') groupPolarity = curr.tag;
      end++;
    }
    return filteredPushes.slice(0, end);
  }, [
    filteredPushes,
    visiblePushLimit,
    mergeConsecutivePushes,
    article?.commentMode,
    canShowNewPushDivider,
    baselineFloor,
    articleBaseYear,
  ]);

  // Auto-expand more pushes smoothly as user scrolls near bottom of long threads
  const hasMorePushesToRender = renderedPushes.length < filteredPushes.length;
  useEffect(() => {
    const sentinel = pushMoreSentinelRef.current;
    if (!sentinel || !scrollEl || !hasMorePushesToRender) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisiblePushLimit((n) => n + PUSH_BATCH_STEP);
        }
      },
      { root: scrollEl, rootMargin: '420px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [scrollEl, hasMorePushesToRender]);

  const pushMergeLayout = useMemo(
    () =>
      computePushMergeLayout(
        renderedPushes,
        mergeConsecutivePushes,
        article?.commentMode,
        canShowNewPushDivider,
        baselineFloor,
        articleBaseYear,
      ),
    [
      renderedPushes,
      mergeConsecutivePushes,
      article?.commentMode,
      canShowNewPushDivider,
      baselineFloor,
      articleBaseYear,
    ],
  );

  const articleRef = useRef(article);
  articleRef.current = article;
  const articleKeyRef = useRef(articleKey);
  articleKeyRef.current = articleKey;
  const mergedPushesRef = useRef(mergedPushes);
  mergedPushesRef.current = mergedPushes;
  const visiblePushLimitRef = useRef(visiblePushLimit);
  visiblePushLimitRef.current = visiblePushLimit;
  const pushFilterRef = useRef(pushFilter);
  pushFilterRef.current = pushFilter;
  const filterUserIdRef = useRef(filterUserId);
  filterUserIdRef.current = filterUserId;
  const filterIpRef = useRef(filterIp);
  filterIpRef.current = filterIp;
  const handleToggleFilterIp = useCallback((ip: string) => {
    const normalized = ip.trim();
    if (!normalized) return;
    setFilterIp((prev) => (prev?.toLowerCase() === normalized.toLowerCase() ? null : normalized));
    setFilterUserId(null);
    setHighlightUserId(null);
    setHighlightCursor(0);
  }, []);
  const onNotifyRef = useRef(onNotify);
  onNotifyRef.current = onNotify;

  const openLightboxByUrl = useCallback((url: string) => {
    const curArticle = articleRef.current;
    if (!curArticle || curArticle.media.length === 0) return;
    const idx = curArticle.media.findIndex(
      (m) =>
        m.url === url ||
        getImageFallbackCandidates(m.url, m.originalUrl).includes(url),
    );
    setLightboxIdx(idx >= 0 ? idx : 0);
  }, []);

  const handleToggleBoardMode = useCallback(() => {
    setBoardMode((v) => {
      if (v) setBoardModeZoomed(false);
      return !v;
    });
  }, []);

  const handleToggleBoardZoom = useCallback(() => {
    setBoardModeZoomed((v) => !v);
  }, []);

  const handleSelectPushUser = useCallback(
    (target: PushUserSheetTarget, source: PushSheetOpenSource = 'click') => {
      if (source === 'touch') {
        clearWindowSelection();
        armGhostClickGuard(2_000);
      }
      const cur = pushUserSheetRef.current;
      if (
        source === 'touch' &&
        cur &&
        cur.userId === target.userId &&
        cur.pushKey !== undefined &&
        cur.pushKey === target.pushKey
      ) {
        return;
      }
      setPushUserSheet(target);
    },
    [armGhostClickGuard],
  );

  const handlePushLongPressTouchEnd = useCallback(() => {
    clearWindowSelection();
    armGhostClickGuard(PUSH_LONG_PRESS_GHOST_CLICK_MS);
  }, [armGhostClickGuard]);

  const scrollToHighlightPush = useCallback(
    (floor: number, needsExpansion: boolean) => {
      cancelActiveScrollAnchor();
      const elementId = `minptt-floor-${floor}`;
      const expectedKey = articleKeyRef.current;
      const findEl = (): HTMLElement | null =>
        articleContentElRef.current?.querySelector<HTMLElement>(`[id="${elementId}"]`) ??
        document.getElementById(elementId);

      if (highlightScrollRafRef.current !== null) {
        cancelAnimationFrame(highlightScrollRafRef.current);
        highlightScrollRafRef.current = null;
      }

      if (!needsExpansion) {
        const el = findEl();
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return;
        }
      }

      highlightScrollRafRef.current = requestAnimationFrame(() => {
        highlightScrollRafRef.current = null;
        if (!mountedRef.current || trackedArticleKeyRef.current !== expectedKey) return;
        const el = findEl();
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return;
        }
        highlightScrollRafRef.current = requestAnimationFrame(() => {
          highlightScrollRafRef.current = null;
          if (!mountedRef.current || trackedArticleKeyRef.current !== expectedKey) return;
          findEl()?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
      });
    },
    [cancelActiveScrollAnchor],
  );

  const handleToggleHighlightUser = useCallback(
    (target: PushUserSheetTarget) => {
      const curArticle = articleRef.current;
      if (!curArticle) return;
      if (highlightUserId === target.userId) {
        setHighlightUserId(null);
        setHighlightCursor(0);
        return;
      }
      const wasFiltered = filterUserIdRef.current !== null || filterIpRef.current !== null;
      setFilterUserId(null);
      setFilterIp(null);
      setHighlightUserId(target.userId);
      // Resolve anchor index against the post-clear list so highlightCursor matches
      // the tapped push even when switching directly out of filterUserId mode.
      const nextMatches: Array<{ filteredIdx: number; floor: number }> = [];
      let filteredIdx = 0;
      const boardLower = curArticle.board.toLowerCase();
      for (const p of mergedPushesRef.current) {
        if (blockedSet.has(p.userId.toLowerCase())) continue;
        if (hiddenPushKeySetRef.current.has(`${boardLower}:${curArticle.id}:${p.floor}`)) continue;
        if (!matchesPushTabFilter(p, pushFilter)) continue;
        if (matchesPushUser(p, target.userId, curArticle.authorId)) {
          nextMatches.push({ filteredIdx, floor: p.floor });
        }
        filteredIdx++;
      }
      let anchor = 0;
      if (typeof target.pushFloor === 'number') {
        const floorMatchIdx = nextMatches.findIndex((m) => m.floor === target.pushFloor);
        if (floorMatchIdx >= 0) anchor = floorMatchIdx;
      } else if (typeof target.pushIndex === 'number' && !wasFiltered) {
        const idxMatch = nextMatches.findIndex((m) => m.filteredIdx === target.pushIndex);
        if (idxMatch >= 0) anchor = idxMatch;
      }
      setHighlightCursor(anchor);
      const anchored = nextMatches[anchor];
      if (anchored) {
        const needsExpansion = anchored.filteredIdx + 1 > visiblePushLimitRef.current;
        if (needsExpansion) {
          setVisiblePushLimit((cur) => Math.max(cur, anchored.filteredIdx + 20));
        }
        if (wasFiltered || needsExpansion) {
          scrollToHighlightPush(anchored.floor, true);
        }
      }
    },
    [blockedSet, highlightUserId, pushFilter, scrollToHighlightPush],
  );

  const handleStepHighlight = useCallback(
    (delta: -1 | 1) => {
      const count = highlightedPushIndices.length;
      if (count <= 1) return;
      const nextCursor = (safeHighlightCursor + delta + count) % count;
      setHighlightCursor(nextCursor);
      const targetFilteredIdx = highlightedPushIndices[nextCursor];
      const targetPush = filteredPushes[targetFilteredIdx];
      if (!targetPush) return;
      if (liveModeRef.current) {
        liveFollowPinnedRef.current = false;
        programmaticLiveScrollUntilRef.current = 0;
        clearScrollToBottomTimers();
      }
      const needsExpansion = targetFilteredIdx + 1 > visiblePushLimitRef.current;
      if (needsExpansion) {
        setVisiblePushLimit((cur) => Math.max(cur, targetFilteredIdx + 20));
      }
      scrollToHighlightPush(targetPush.floor, needsExpansion);
    },
    [
      clearScrollToBottomTimers,
      filteredPushes,
      highlightedPushIndices,
      safeHighlightCursor,
      scrollToHighlightPush,
    ],
  );

  const pushUserMergedGroup = useMemo(() => {
    if (!pushUserSheet || pushUserSheet.pushContent === undefined) return null;
    let idx =
      pushUserSheet.pushIndex !== undefined &&
      renderedPushes[pushUserSheet.pushIndex]?.floor === pushUserSheet.pushFloor
        ? pushUserSheet.pushIndex
        : -1;
    if (idx < 0 && pushUserSheet.pushFloor !== undefined) {
      idx = renderedPushes.findIndex((item) => item.floor === pushUserSheet.pushFloor);
    }
    if (idx < 0) return null;
    const meta = pushMergeLayout[idx];
    if (!meta || meta.groupEndIdx <= meta.groupStartIdx) return null;
    const items = renderedPushes
      .slice(meta.groupStartIdx, meta.groupEndIdx + 1)
      .filter((item) => !item.isDeleted && !item.isRemoved);
    if (items.length < 2) return null;
    return {
      items,
      startFloor: items[0].floor,
      endFloor: items[items.length - 1].floor,
    };
  }, [pushUserSheet, renderedPushes, pushMergeLayout]);

  const handleCopyPush = useCallback(async (target: PushUserSheetTarget) => {
    if (target.pushContent === undefined) return;
    const formatted = `${target.pushTag ? `${target.pushTag} ` : ''}${target.userId}: ${target.pushContent}`;
    const copied = await copyTextNative(formatted);
    if (copied) {
      onNotifyRef.current?.('ok', '已複製推文');
    } else if (mountedRef.current) {
      setCopyFallbackText(formatted);
    }
  }, []);

  const handleCopyPushGroup = useCallback(async (items: PushItem[]) => {
    if (items.length === 0) return;
    const formatted = items
      .map((item) => `${item.tag ? `${item.tag} ` : ''}${item.userId}: ${extractCommentPlainText(item)}`)
      .join('\n');
    const copied = await copyTextNative(formatted);
    if (copied) {
      onNotifyRef.current?.('ok', `已複製整段推文（${items.length} 則）`);
    } else if (mountedRef.current) {
      setCopyFallbackText(formatted);
    }
  }, []);

  const handleQuoteFloor = useCallback((floor: number) => {
    quickPushRef.current?.insertFloorQuote(floor);
  }, []);

  const notifyReader = useCallback(
    (kind: 'ok' | 'err', text: string) => {
      if (onNotifyRef.current) {
        onNotifyRef.current(kind, text);
        return;
      }
      showScopedReaderToast({
        kind,
        text,
        role: kind === 'err' ? 'alert' : 'status',
        testId: 'reader-toast',
        durationMs: READER_TOAST_DURATION_MS,
      });
    },
    [showScopedReaderToast],
  );

  const floorPreviewTargetPush = useMemo(() => {
    if (!floorPreview) return null;
    const found = mergedPushes.find((item) => item.floor === floorPreview.targetFloor);
    if (!found) return null;
    if (
      blockedSet.has(found.userId.toLowerCase()) ||
      hiddenPushKeySet.has(`${articleKey}:${found.floor}`)
    ) {
      return null;
    }
    return found;
  }, [floorPreview, mergedPushes, blockedSet, hiddenPushKeySet, articleKey]);

  useEffect(() => {
    if (!floorPreview) return;
    if (
      !floorPreviewTargetPush ||
      !filteredPushes.some((p) => p.floor === floorPreview.fromFloor)
    ) {
      setFloorPreview(null);
    }
  }, [floorPreview, floorPreviewTargetPush, filteredPushes]);

  const handleJumpToFloor = useCallback(
    (floor: number, options?: { fromFloor?: number }) => {
      if (!articleRef.current) return;
      setFloorPreview(null);
      const key = articleKeyRef.current;
      const pushes = mergedPushesRef.current;
      const targetIndex = pushes.findIndex((p) => p.floor === floor);
      if (targetIndex < 0) {
        notifyReader('err', `找不到 ${floor}F 留言`);
        return;
      }
      const targetPush = pushes[targetIndex];
      if (
        blockedSetRef.current.has(targetPush.userId.toLowerCase()) ||
        hiddenPushKeySetRef.current.has(`${key}:${targetPush.floor}`)
      ) {
        notifyReader('err', `${floor}F 來自已封鎖或隱藏的使用者`);
        return;
      }
      if (options?.fromFloor !== undefined && options.fromFloor !== floor) {
        const origin = options.fromFloor;
        const prev = floorJumpStackRef.current;
        if (prev[prev.length - 1] !== origin) {
          const next = [...prev.slice(-9), origin];
          floorJumpStackRef.current = next;
          setFloorJumpStack(next);
        }
      }
      if (liveModeRef.current) {
        liveFollowPinnedRef.current = false;
        programmaticLiveScrollUntilRef.current = 0;
        clearScrollToBottomTimers();
      }
      const needsFilterReset =
        pushFilterRef.current !== 'all' ||
        filterUserIdRef.current !== null ||
        filterIpRef.current !== null;
      if (needsFilterReset) {
        setPushFilter('all');
        setFilterUserId(null);
        setFilterIp(null);
      }
      const neededLimit = targetIndex + 20;
      const needsLimitExpansion = neededLimit > visiblePushLimitRef.current;
      if (needsLimitExpansion) {
        setVisiblePushLimit((cur) => Math.max(cur, neededLimit));
      }

      setHighlightedFloor(floor);
      if (highlightFloorTimerRef.current) clearTimeout(highlightFloorTimerRef.current);
      highlightFloorTimerRef.current = setTimeout(() => {
        highlightFloorTimerRef.current = null;
        if (mountedRef.current) setHighlightedFloor(null);
      }, 2400);

      scrollToAnchoredElement({
        elementId: `minptt-floor-${floor}`,
        articleKey: key,
        align: 'center',
        maxSettleMs: 1200,
        immediateIfPresent: !needsFilterReset && !needsLimitExpansion,
        fallbackScrollIntoView: { behavior: 'smooth', block: 'center' },
      });
    },
    [clearScrollToBottomTimers, notifyReader, scrollToAnchoredElement],
  );

  const handlePreviewFloorRef = useCallback(
    (targetFloor: number, fromFloor?: number, inInlineReply = false) => {
      if (fromFloor === undefined || fromFloor === targetFloor) {
        handleJumpToFloor(targetFloor);
        return;
      }
      if (!articleRef.current) return;
      const key = articleKeyRef.current;
      const targetPush = mergedPushesRef.current.find((p) => p.floor === targetFloor);
      if (!targetPush) {
        notifyReader('err', `找不到 ${targetFloor}F 留言`);
        return;
      }
      if (
        blockedSetRef.current.has(targetPush.userId.toLowerCase()) ||
        hiddenPushKeySetRef.current.has(`${key}:${targetPush.floor}`)
      ) {
        notifyReader('err', `${targetFloor}F 來自已封鎖或隱藏的使用者`);
        return;
      }
      setFloorPreview((prev) =>
        prev &&
        prev.fromFloor === fromFloor &&
        prev.targetFloor === targetFloor &&
        Boolean(prev.inInlineReply) === inInlineReply
          ? null
          : { fromFloor, targetFloor, inInlineReply },
      );
    },
    [handleJumpToFloor, notifyReader],
  );

  const handleJumpFromFloorPreview = useCallback(
    (targetFloor: number, fromFloor: number) => {
      setFloorPreview(null);
      handleJumpToFloor(targetFloor, { fromFloor });
    },
    [handleJumpToFloor],
  );

  const handleCloseFloorPreview = useCallback(() => {
    setFloorPreview(null);
  }, []);

  const handleReturnFromFloorJump = useCallback(() => {
    const prev = floorJumpStackRef.current;
    if (prev.length === 0) return;
    const target = prev[prev.length - 1];
    const next = prev.slice(0, -1);
    floorJumpStackRef.current = next;
    setFloorJumpStack(next);
    setFloorPreview(null);
    handleJumpToFloor(target);
  }, [handleJumpToFloor]);

  const showRatingFeedbackMessage = useCallback(
    (kind: 'ok' | 'err', text: string, autoHideMs = 4000) => {
      if (ratingFeedbackTimerRef.current) {
        clearTimeout(ratingFeedbackTimerRef.current);
      }
      setRatingFeedback({ kind, text });
      if (autoHideMs > 0) {
        ratingFeedbackTimerRef.current = setTimeout(() => {
          ratingFeedbackTimerRef.current = null;
          if (mountedRef.current) setRatingFeedback(null);
        }, autoHideMs);
      }
    },
    [],
  );

  const handleEditComment = useCallback(async (floor: number, newText: string) => {
    const curArticle = articleRef.current;
    if (!curArticle || !curArticle.aid) {
      throw new Error('此文章無法換算文章代碼，暫不支援編輯留言');
    }
    const reqKey = `${curArticle.board.toLowerCase()}:${curArticle.id}`;
    await pttBbsSession.editMyComment(curArticle.board, curArticle.aid, floor, newText);
    invalidateArticleCache?.(curArticle.board, curArticle.id);
    onNotifyRef.current?.('ok', '留言已更新');
    if (mountedRef.current && trackedArticleKeyRef.current === reqKey) {
      onRefreshRef.current();
    }
  }, []);

  const handleDeleteComment = useCallback(async (floor: number) => {
    const curArticle = articleRef.current;
    if (!curArticle || !curArticle.aid) {
      throw new Error('此文章無法換算文章代碼，暫不支援刪除留言');
    }
    const reqKey = `${curArticle.board.toLowerCase()}:${curArticle.id}`;
    await pttBbsSession.deleteMyComment(curArticle.board, curArticle.aid, floor);
    invalidateArticleCache?.(curArticle.board, curArticle.id);
    onNotifyRef.current?.('ok', '留言已刪除');
    if (mountedRef.current && trackedArticleKeyRef.current === reqKey) {
      onRefreshRef.current();
    }
  }, []);

  const handleCopyAid = async () => {
    if (!article?.aid) return;
    const key = articleKey;
    const formatted = `${article.aid} (${article.board})`;
    const copied = await copyTextNative(formatted);
    if (!mountedRef.current || trackedArticleKeyRef.current !== key) return;
    if (!copied) {
      setCopyFallbackText(formatted);
      return;
    }
    setCopiedAid(true);
    if (copiedAidTimerRef.current) clearTimeout(copiedAidTimerRef.current);
    copiedAidTimerRef.current = setTimeout(() => {
      copiedAidTimerRef.current = null;
      if (mountedRef.current) setCopiedAid(false);
    }, 1800);
  };

  const handleToggleBookmark = (notify = false) => {
    if (!article) return;
    const wasBookmarked = bookmarked;
    toggleBookmark({
      id: article.id,
      board: article.board,
      title: article.title,
      author: article.authorId || article.author,
      date: article.date,
    });
    if (notify) {
      onNotifyRef.current?.('ok', wasBookmarked ? '已取消收藏' : '已加入收藏');
    }
  };

  const handleShareArticle = async () => {
    if (!article) return;
    const key = articleKey;
    const res = await shareArticleNative({
      title: `${article.title} - ${article.board} | PTT`,
      text: `[${article.board}] ${article.title}${article.aid ? ` (${article.aid})` : ''}`,
      url: article.url,
    });
    if (!mountedRef.current || trackedArticleKeyRef.current !== key) return;
    if (res === 'copied') {
      setSharedToast(true);
      onNotifyRef.current?.('ok', '已複製文章連結');
      if (sharedToastTimerRef.current) clearTimeout(sharedToastTimerRef.current);
      sharedToastTimerRef.current = setTimeout(() => {
        sharedToastTimerRef.current = null;
        if (mountedRef.current) setSharedToast(false);
      }, 1800);
    }
  };

  const handleJumpToNewPushes = useCallback(() => {
    if (!articleRef.current) return;
    const key = articleKeyRef.current;
    if (liveModeRef.current) {
      liveFollowPinnedRef.current = false;
      programmaticLiveScrollUntilRef.current = 0;
      clearScrollToBottomTimers();
    }
    setPushFilter('all');
    setFilterUserId(null);
    setFilterIp(null);
    setVisiblePushLimit((cur) => Math.max(cur, baselineFloor + 100));
    scrollToAnchoredElement({
      elementId: 'minptt-new-pushes-divider',
      articleKey: key,
      align: 'top',
      topPaddingPx: SCROLL_ANCHOR_TOP_PADDING_PX,
      maxSettleMs: SCROLL_ANCHOR_MAX_SETTLE_MS,
      fallbackScrollIntoView: { block: 'start' },
    });
  }, [baselineFloor, clearScrollToBottomTimers, scrollToAnchoredElement]);

  const consumedJumpNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!initialJump || !article || !isVisible) return;
    if (consumedJumpNonceRef.current === initialJump.nonce) return;
    if (
      getTrackedThreadKey(initialJump.board, initialJump.articleId) !==
      getTrackedThreadKey(article.board, article.id)
    ) {
      return;
    }
    const targetReady =
      initialJump.kind === 'unread'
        ? initialJump.baselineFloor !== undefined &&
          initialJump.baselineFloor > 0 &&
          article.pushes.some((p) => p.floor > initialJump.baselineFloor!)
        : initialJump.kind === 'floor' &&
            initialJump.floor !== undefined &&
            initialJump.floor > 0
          ? article.pushes.some((p) => p.floor >= initialJump.floor!)
          : true;
    // Wait for an in-flight refresh when the currently mounted snapshot predates the target floor.
    if (loading && !targetReady) {
      return;
    }
    consumedJumpNonceRef.current = initialJump.nonce;
    onConsumeInitialJump?.(initialJump.nonce);
    if (initialJump.kind === 'unread') {
      const base = initialJump.baselineFloor ?? 0;
      if (base > 0 && article.pushes.some((p) => p.floor > base)) {
        setBaselineFloor(base);
        setPushFilter('all');
        setFilterUserId(null);
        setFilterIp(null);
        setVisiblePushLimit((cur) => Math.max(cur, base + 100));
        scrollToAnchoredElement({
          elementId: 'minptt-new-pushes-divider',
          articleKey,
          align: 'top',
          topPaddingPx: SCROLL_ANCHOR_TOP_PADDING_PX,
          maxSettleMs: SCROLL_ANCHOR_MAX_SETTLE_MS,
          fallbackScrollIntoView: { block: 'start' },
        });
      } else if (article.pushes.length > 0) {
        const fallbackFloor =
          base > 0 ? article.pushes[article.pushes.length - 1].floor : article.pushes[0].floor;
        handleJumpToFloor(fallbackFloor);
      }
      return;
    }
    if (initialJump.kind === 'floor' && initialJump.floor !== undefined && initialJump.floor > 0) {
      const targetFloor = initialJump.floor;
      const exact = article.pushes.find((p) => p.floor === targetFloor);
      if (exact) {
        handleJumpToFloor(targetFloor);
      } else if (article.pushes.length > 0) {
        const nearest =
          article.pushes.find((p) => p.floor > targetFloor) ??
          article.pushes[article.pushes.length - 1];
        handleJumpToFloor(nearest.floor);
      }
    }
  }, [
    initialJump,
    article,
    articleKey,
    isVisible,
    loading,
    onConsumeInitialJump,
    handleJumpToFloor,
    scrollToAnchoredElement,
  ]);

  const handleResumeLiveFollow = useCallback(() => {
    if (!articleRef.current) return;
    cancelActiveScrollAnchor();
    resetUserInteraction();
    setLivePausedNewCount(0);
    liveFollowPinnedRef.current = true;
    const needsExpansion = mergedPushesRef.current.length > visiblePushLimitRef.current;
    setVisiblePushLimit((cur) => Math.max(cur, mergedPushesRef.current.length + 10));
    scheduleScrollToBottom(articleKeyRef.current, {
      markLiveProgrammatic: true,
      allowInstant: true,
      forceInstant: needsExpansion,
      settle: true,
    });
  }, [cancelActiveScrollAnchor, resetUserInteraction, scheduleScrollToBottom]);

  const handleToggleLiveMode = useCallback(() => {
    const next = !liveModeRef.current;
    setLiveMode(next);
    if (next) {
      cancelActiveScrollAnchor();
      resetUserInteraction();
      setLivePausedNewCount(0);
      liveFollowPinnedRef.current = true;
      if (isDemoMode()) {
        showBottomFeedback('demo', '試用快照為每日定時更新');
      }
      if (articleRef.current) {
        const needsExpansion = mergedPushesRef.current.length > visiblePushLimitRef.current;
        setVisiblePushLimit((cur) => Math.max(cur, mergedPushesRef.current.length + 10));
        scheduleScrollToBottom(articleKeyRef.current, {
          markLiveProgrammatic: true,
          allowInstant: true,
          forceInstant: needsExpansion,
          settle: true,
        });
      }
    } else {
      liveFollowPinnedRef.current = false;
      programmaticLiveScrollUntilRef.current = 0;
      setLivePausedNewCount(0);
      clearScrollToBottomTimers();
    }
  }, [
    cancelActiveScrollAnchor,
    clearScrollToBottomTimers,
    resetUserInteraction,
    scheduleScrollToBottom,
    showBottomFeedback,
  ]);

  const syncScrollMetrics = useCallback((scroller: HTMLDivElement | null) => {
    if (!scroller) return;
    const pushEl = pushSectionRef.current;
    if (pushEl) {
      const scrollerRect = scroller.getBoundingClientRect();
      const pushRect = pushEl.getBoundingClientRect();
      const pushTop =
        scrollerRect.height > 0 || pushRect.top !== 0 || scrollerRect.top !== 0
          ? pushRect.top - scrollerRect.top + scroller.scrollTop
          : pushEl.offsetTop;
      const threshold = pushTop - scroller.clientHeight * 0.45;
      const nextInPush = scroller.scrollTop >= Math.max(120, threshold);
      setInPushZone((prev) => (prev === nextInPush ? prev : nextInPush));
    }
    const nextAtBottom = isScrolledNearBottom(
      scroller.scrollTop,
      scroller.clientHeight,
      scroller.scrollHeight,
      BOTTOM_NEAR_THRESHOLD_PX,
    );
    isAtBottomRef.current = nextAtBottom;
    setIsAtBottom((prev) => (prev === nextAtBottom ? prev : nextAtBottom));
    const nextIsLong =
      scroller.clientHeight > 0 && scroller.scrollHeight > scroller.clientHeight * 1.65;
    setIsLongArticle((prev) => (prev === nextIsLong ? prev : nextIsLong));
  }, []);

  const scheduleSyncScrollMetrics = useCallback(
    (scroller: HTMLDivElement) => {
      if (scrollMetricsRafRef.current === null) {
        scrollMetricsDirtyRef.current = false;
        syncScrollMetrics(scroller);
        scrollMetricsRafRef.current = requestAnimationFrame(() => {
          scrollMetricsRafRef.current = null;
          if (scrollMetricsDirtyRef.current && mountedRef.current) {
            scrollMetricsDirtyRef.current = false;
            syncScrollMetrics(scroller);
          }
        });
      } else {
        scrollMetricsDirtyRef.current = true;
      }
    },
    [syncScrollMetrics],
  );

  const handleScrollElScroll = useCallback(
    (scroller: HTMLDivElement) => {
      scheduleSyncScrollMetrics(scroller);
      const prevTop = lastScrollTopRef.current;
      const nextTop = scroller.scrollTop;
      lastScrollTopRef.current = nextTop;
      // Keep above-viewport scroll anchoring paused throughout iOS momentum gliding
      if (Math.abs(nextTop - prevTop) >= 1) {
        const now = Date.now();
        if (
          now >= programmaticLiveScrollUntilRef.current &&
          (userInteractingRef.current || now < momentumScrollUntilRef.current)
        ) {
          momentumScrollUntilRef.current = now + 220;
        }
      }
      if (!liveModeRef.current) return;
      const distanceFromBottom = scroller.scrollHeight - (nextTop + scroller.clientHeight);
      const scrolledUp = nextTop < prevTop - 2;
      if (
        distanceFromBottom > LIVE_UNPIN_DISTANCE_PX &&
        (Date.now() >= programmaticLiveScrollUntilRef.current ||
          userInteractingRef.current ||
          scrolledUp)
      ) {
        liveFollowPinnedRef.current = false;
        programmaticLiveScrollUntilRef.current = 0;
        clearScrollToBottomTimers();
      } else if (!scrolledUp && distanceFromBottom <= LIVE_REPIN_DISTANCE_PX) {
        liveFollowPinnedRef.current = true;
        setLivePausedNewCount((c) => (c === 0 ? c : 0));
      }
    },
    [clearScrollToBottomTimers, scheduleSyncScrollMetrics],
  );

  // Track active user touch/pointer/wheel interaction (+ 350ms cooldown) for strict user-priority
  // scroll anchoring and Live-mode unpinning. Touch and non-touch pointer lifecycles are tracked
  // separately so mobile native-scroll `pointercancel` never clears an active finger touch, and
  // window `blur` / `contextmenu` / document `pointerleave` prevent desktop stuck-true leaks.
  useEffect(() => {
    if (!scrollEl) return;

    const scheduleCooldown = () => {
      if (userInteractCooldownTimerRef.current) {
        clearTimeout(userInteractCooldownTimerRef.current);
      }
      userInteractCooldownTimerRef.current = setTimeout(() => {
        userInteractCooldownTimerRef.current = null;
        if (!touchActiveRef.current && !pointerActiveRef.current) {
          userInteractingRef.current = false;
        }
      }, USER_INTERACT_COOLDOWN_MS);
    };

    const handlePressInterrupt = () => {
      clearScrollToBottomTimers();
      if (liveModeRef.current) {
        programmaticLiveScrollUntilRef.current = 0;
        const distanceFromBottom =
          scrollEl.scrollHeight - (scrollEl.scrollTop + scrollEl.clientHeight);
        if (distanceFromBottom > LIVE_UNPIN_DISTANCE_PX) {
          liveFollowPinnedRef.current = false;
        }
      }
    };

    const onTouchStart = () => {
      if (userInteractCooldownTimerRef.current) {
        clearTimeout(userInteractCooldownTimerRef.current);
        userInteractCooldownTimerRef.current = null;
      }
      touchActiveRef.current = true;
      userInteractingRef.current = true;
      handlePressInterrupt();
    };

    const onTouchMove = () => {
      userInteractingRef.current = true;
      scheduleCooldown();
    };

    const onTouchEnd = (e: TouchEvent) => {
      const remainingTouches = e.touches?.length ?? 0;
      if (remainingTouches === 0) {
        touchActiveRef.current = false;
        scheduleCooldown();
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (userInteractCooldownTimerRef.current) {
        clearTimeout(userInteractCooldownTimerRef.current);
        userInteractCooldownTimerRef.current = null;
      }
      pointerActiveRef.current = true;
      userInteractingRef.current = true;
      handlePressInterrupt();
    };

    const onPointerEnd = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (!pointerActiveRef.current) return;
      pointerActiveRef.current = false;
      scheduleCooldown();
    };

    const onDocumentPointerLeave = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      if (e.buttons === 0 && pointerActiveRef.current) {
        pointerActiveRef.current = false;
        scheduleCooldown();
      }
    };

    const onBlurOrContextMenu = () => {
      resetUserInteraction();
    };

    const onWheel = (e: WheelEvent) => {
      userInteractingRef.current = true;
      scheduleCooldown();
      clearScrollToBottomTimers();
      if (liveModeRef.current) {
        const distanceFromBottom =
          scrollEl.scrollHeight - (scrollEl.scrollTop + scrollEl.clientHeight);
        if (e.deltaY < 0 || distanceFromBottom > LIVE_UNPIN_DISTANCE_PX) {
          liveFollowPinnedRef.current = false;
          programmaticLiveScrollUntilRef.current = 0;
        }
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const isUpwardKey =
        e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home' || e.key === 'k';
      if (isUpwardKey) {
        clearScrollToBottomTimers();
      }
      if (!liveModeRef.current) return;
      const distanceFromBottom =
        scrollEl.scrollHeight - (scrollEl.scrollTop + scrollEl.clientHeight);
      if (isUpwardKey || distanceFromBottom > LIVE_UNPIN_DISTANCE_PX) {
        liveFollowPinnedRef.current = false;
        programmaticLiveScrollUntilRef.current = 0;
        clearScrollToBottomTimers();
      }
    };

    const docEl = document.documentElement;
    scrollEl.addEventListener('touchstart', onTouchStart, { passive: true });
    scrollEl.addEventListener('touchmove', onTouchMove, { passive: true });
    scrollEl.addEventListener('touchend', onTouchEnd, { passive: true });
    scrollEl.addEventListener('touchcancel', onTouchEnd, { passive: true });
    scrollEl.addEventListener('pointerdown', onPointerDown, { passive: true });
    scrollEl.addEventListener('pointerup', onPointerEnd, { passive: true });
    scrollEl.addEventListener('pointercancel', onPointerEnd, { passive: true });
    scrollEl.addEventListener('wheel', onWheel, { passive: true });
    scrollEl.addEventListener('keydown', onKeyDown, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { passive: true });
    window.addEventListener('pointerup', onPointerEnd, { passive: true });
    window.addEventListener('pointercancel', onPointerEnd, { passive: true });
    window.addEventListener('blur', onBlurOrContextMenu);
    window.addEventListener('contextmenu', onBlurOrContextMenu, { passive: true });
    docEl?.addEventListener('pointerleave', onDocumentPointerLeave, { passive: true });

    return () => {
      scrollEl.removeEventListener('touchstart', onTouchStart);
      scrollEl.removeEventListener('touchmove', onTouchMove);
      scrollEl.removeEventListener('touchend', onTouchEnd);
      scrollEl.removeEventListener('touchcancel', onTouchEnd);
      scrollEl.removeEventListener('pointerdown', onPointerDown);
      scrollEl.removeEventListener('pointerup', onPointerEnd);
      scrollEl.removeEventListener('pointercancel', onPointerEnd);
      scrollEl.removeEventListener('wheel', onWheel);
      scrollEl.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      window.removeEventListener('blur', onBlurOrContextMenu);
      window.removeEventListener('contextmenu', onBlurOrContextMenu);
      docEl?.removeEventListener('pointerleave', onDocumentPointerLeave);
      resetUserInteraction();
    };
  }, [scrollEl, clearScrollToBottomTimers, resetUserInteraction]);

  // Keep `isAtBottom` and `inPushZone` accurate across content/viewport resizes without
  // tearing down ResizeObserver on every Live push update.
  const hasArticle = Boolean(article);
  useEffect(() => {
    if (!scrollEl || !hasArticle || typeof ResizeObserver === 'undefined' || !articleContentEl) {
      return;
    }
    prevScrollClientHeightRef.current = scrollEl.clientHeight;
    const handleResize = () => {
      const nextHeight = scrollEl.clientHeight;
      const prevHeight = prevScrollClientHeightRef.current;
      prevScrollClientHeightRef.current = nextHeight;
      // When the viewport shrinks (e.g. keyboard or QuickPushBar expanding), stay pinned to the bottom
      if (
        prevHeight !== null &&
        nextHeight > 0 &&
        nextHeight < prevHeight - 2 &&
        isAtBottomRef.current &&
        !userInteractingRef.current &&
        Date.now() >= momentumScrollUntilRef.current
      ) {
        const maxScrollTop = Math.max(0, scrollEl.scrollHeight - nextHeight);
        if (maxScrollTop > scrollEl.scrollTop) {
          scrollEl.scrollTop = maxScrollTop;
          lastScrollTopRef.current = maxScrollTop;
        }
      }
      syncScrollMetrics(scrollEl);
    };
    const observer = new ResizeObserver(handleResize);
    observer.observe(articleContentEl);
    observer.observe(scrollEl);
    return () => {
      observer.disconnect();
    };
  }, [scrollEl, articleContentEl, hasArticle, syncScrollMetrics]);

  useEffect(() => {
    if (!scrollEl || !hasArticle) return;
    const raf = requestAnimationFrame(() => {
      prevScrollClientHeightRef.current = scrollEl.clientHeight;
      syncScrollMetrics(scrollEl);
    });
    return () => cancelAnimationFrame(raf);
  }, [
    scrollEl,
    hasArticle,
    articleKey,
    filteredPushes.length,
    visiblePushLimit,
    boardMode,
    loading,
    syncScrollMetrics,
  ]);

  const hasMergedPushes = mergedPushes.length > 0;
  const mobileJump = useMemo<{ kind: 'top' | 'pushes' | 'latest'; label: string } | null>(() => {
    if (!isLongArticle) return null;
    if (isAtBottom) return { kind: 'top', label: '回到頂部' };
    if (!inPushZone && hasMergedPushes) return { kind: 'pushes', label: '跳至推文區' };
    return { kind: 'latest', label: hasMergedPushes ? '跳至最新推文' : '跳至底部' };
  }, [isLongArticle, isAtBottom, inPushZone, hasMergedPushes]);

  const handleToggleMoreMenu = useCallback(
    (anchor: 'bottom' | 'header' = 'header') => {
      if (showMoreMenu) {
        closeMoreMenu();
      } else {
        setConfirmDeleteArticle(false);
        setDeleteArticleError(null);
        setMoreMenuAnchor(anchor);
        setShowMoreMenu(true);
      }
    },
    [showMoreMenu, closeMoreMenu],
  );

  const handleToggleHeaderMoreMenu = useCallback(() => {
    handleToggleMoreMenu('header');
  }, [handleToggleMoreMenu]);

  const handleToggleBottomMoreMenu = useCallback(() => {
    handleToggleMoreMenu('bottom');
  }, [handleToggleMoreMenu]);

  const handleMobileRefresh = useCallback(() => {
    clearPostPushTimers();
    onRefresh();
  }, [clearPostPushTimers, onRefresh]);

  const handleScrollTop = useCallback(() => {
    cancelActiveScrollAnchor();
    clearScrollToBottomTimers();
    if (liveModeRef.current) {
      liveFollowPinnedRef.current = false;
      programmaticLiveScrollUntilRef.current = 0;
    }
    if (!scrollEl) return;
    const useInstant = shouldUseInstantJump(scrollEl, 0);
    programmaticScrollUntilRef.current = useInstant
      ? 0
      : Date.now() + PROGRAMMATIC_SCROLL_GUARD_MS;
    scrollEl.scrollTo({ top: 0, behavior: useInstant ? 'auto' : 'smooth' });
  }, [cancelActiveScrollAnchor, clearScrollToBottomTimers, scrollEl]);

  const handleScrollToPushes = useCallback(() => {
    cancelActiveScrollAnchor();
    clearScrollToBottomTimers();
    if (liveModeRef.current) {
      liveFollowPinnedRef.current = false;
      programmaticLiveScrollUntilRef.current = 0;
    }
    const pushEl = pushSectionRef.current;
    if (!pushEl) return;
    const scroller = scrollElRef.current;
    if (scroller) {
      const scrollerRect = scroller.getBoundingClientRect();
      const pushRect = pushEl.getBoundingClientRect();
      const pushTop =
        scrollerRect.height > 0 || pushRect.top !== 0 || scrollerRect.top !== 0
          ? pushRect.top - scrollerRect.top + scroller.scrollTop
          : pushEl.offsetTop;
      if (shouldUseInstantJump(scroller, pushTop)) {
        scrollToAnchoredElement({
          elementId: 'minptt-pushes',
          articleKey,
          align: 'top',
          topPaddingPx: 8,
          immediateIfPresent: true,
          fallbackScrollIntoView: { behavior: 'auto' },
        });
        return;
      }
      programmaticScrollUntilRef.current = Date.now() + PROGRAMMATIC_SCROLL_GUARD_MS;
    }
    pushEl.scrollIntoView({ behavior: 'smooth' });
  }, [articleKey, cancelActiveScrollAnchor, clearScrollToBottomTimers, scrollToAnchoredElement]);

  const handleScrollToLatestPushes = useCallback(() => {
    if (!articleRef.current) return;
    cancelActiveScrollAnchor();
    resetUserInteraction();
    if (liveModeRef.current) {
      liveFollowPinnedRef.current = true;
      setLivePausedNewCount(0);
    }
    const needsExpansion = mergedPushesRef.current.length > visiblePushLimitRef.current;
    setVisiblePushLimit((cur) => Math.max(cur, mergedPushesRef.current.length + 10));
    scheduleScrollToBottom(articleKey, {
      markLiveProgrammatic: liveModeRef.current,
      allowInstant: true,
      forceInstant: needsExpansion,
      settle: true,
    });
  }, [
    articleKey,
    cancelActiveScrollAnchor,
    resetUserInteraction,
    scheduleScrollToBottom,
  ]);

  const handlePushCommitted = useCallback(
    (payload: {
      articleKey: string;
      board: string;
      articleId: string;
      chunks: string[];
      primaryTag: PushTag;
      userId: string;
      isNest?: boolean;
    }) => {
      const isCurrentArticle = trackedArticleKeyRef.current === payload.articleKey;
      const nowStr = formatOptimisticPushTime();
      const baseCount = isCurrentArticle
        ? articlePushCountRef.current
        : (articlePushCountByKeyRef.current.get(payload.articleKey) ?? 0);
      const stamp = Date.now();
      const entries: OptimisticPushEntry[] = payload.isNest
        ? [
            {
              id: `opt-${stamp}-0`,
              tag: '→',
              userId: payload.userId || '你',
              content: payload.chunks.join('\n'),
              ipDatetime: nowStr,
              baseCount,
              mode: 'nest',
              commentLines: payload.chunks
                .join('\n')
                .split(/\r?\n/)
                .map((lineText) => ({
                  segments: lineText ? [{ type: 'text' as const, text: lineText }] : [],
                })),
            },
          ]
        : payload.chunks.map((chunk, idx) => ({
            id: `opt-${stamp}-${idx}`,
            tag: idx === 0 ? payload.primaryTag : '→',
            userId: payload.userId || '你',
            content: chunk,
            ipDatetime: nowStr,
            baseCount,
          }));

      // Always propagate committed pushes to parent even if the user switched away or closed the reader
      onPushCommittedRef.current?.(payload.board, payload.articleId, entries);

      if (!mountedRef.current || !isCurrentArticle) return;

      setPushFilter('all');
      setFilterUserId(null);
      setFilterIp(null);
      setOptimisticPushes((prev) => [...prev, ...entries]);
      const needsExpansion = baseCount + entries.length > visiblePushLimitRef.current;
      setVisiblePushLimit((cur) => Math.max(cur, baseCount + entries.length + 40));

      // Reconcile with real PTT pushes (now live-hydrated via /v1/longpoll + /poll)
      clearPostPushTimers();
      // Scroll immediately to the newly appended optimistic push (instant if far or expanding)
      scheduleScrollToBottom(payload.articleKey, {
        markLiveProgrammatic: liveModeRef.current,
        allowInstant: true,
        forceInstant: needsExpansion,
        settle: true,
      });
      const t1 = setTimeout(() => {
        if (trackedArticleKeyRef.current === payload.articleKey) {
          onRefreshRef.current();
        }
      }, 650);
      const t2 = setTimeout(() => {
        if (trackedArticleKeyRef.current === payload.articleKey) {
          onRefreshRef.current();
        }
      }, 2400);
      postPushTimersRef.current.push(t1, t2);
    },
    [scheduleScrollToBottom, clearPostPushTimers],
  );

  if (!article && !loading && !error && !requiresOver18) {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-[var(--bg-app)] p-8 text-center">
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-strong)]">
          <MessageSquare className="h-7 w-7" />
        </div>
        <h2 className="text-lg font-bold text-[var(--text-primary)]">選擇一篇文章開始閱讀</h2>
        <p className="mt-2 max-w-sm text-xs leading-relaxed text-[var(--text-secondary)]">
          MinPtt 專注純淨、零廣告的閱讀體驗。支援自動開圖、整篇相冊、只看原 PO、推文 ID 追蹤、同標題討論串與即時推文。
        </p>
        <div className="mt-5 hidden flex-wrap justify-center gap-2 text-[0.6875rem] text-[var(--text-muted)] lg:flex">
          <span className="rounded-lg bg-[var(--bg-surface)] px-2.5 py-1 ring-1 ring-[var(--border-subtle)]">
            j / k 切換文章
          </span>
          <span className="rounded-lg bg-[var(--bg-surface)] px-2.5 py-1 ring-1 ring-[var(--border-subtle)]">
            r 重新整理
          </span>
          <span className="rounded-lg bg-[var(--bg-surface)] px-2.5 py-1 ring-1 ring-[var(--border-subtle)]">
            g 跳至推文區
          </span>
        </div>
      </div>
    );
  }

  const bookmarked = article ? isBookmarked(article.board, article.id) : false;
  const articleOwnerId = article
    ? (article.authorId || article.author.split(/\s+/)[0] || '').trim()
    : '';
  const readerEffectiveUser = bbs.effectiveUsername || bbs.username || '';
  const signedInUserLower =
    readerAccountState !== 'logged_out' && readerEffectiveUser
      ? readerEffectiveUser.trim().toLowerCase()
      : '';
  const isOwnArticle = Boolean(
    article &&
      article.aid &&
      signedInUserLower &&
      articleOwnerId &&
      articleOwnerId.toLowerCase() === signedInUserLower,
  );
  const canManageCurrentArticle = Boolean(isOwnArticle && !isDemoMode());
  const isNestMode = article?.commentMode === 'nest';
  const showRatingBar = Boolean(article && (isNestMode || article.rating?.enabled));
  const baseRating = article?.rating;
  const activeRating =
    ratingOverride && ratingOverride.articleKey === articleKey
      ? ratingOverride
      : {
          upvotes: baseRating?.upvotes ?? 0,
          downvotes: baseRating?.downvotes ?? 0,
          score: baseRating?.score ?? (baseRating ? baseRating.upvotes - baseRating.downvotes : 0),
          myVote: baseRating?.myVote ?? rememberedMyVote ?? (0 as 1 | -1 | 0),
        };
  const canBbsTailSync = Boolean(
    article && onBbsTailSync && isReaderSignedIn && !isDemoMode() && !isNestMode,
  );

  const handleRateArticle = async (vote: 1 | -1) => {
    if (!article || ratingBusy) return;
    if (isDemoMode() || !isReaderSignedIn) {
      onOpenLogin();
      return;
    }
    if (!article.aid) {
      showRatingFeedbackMessage('err', '此文章無法換算文章代碼，暫不支援評分', 4500);
      return;
    }
    const targetVote: 1 | -1 | 0 = activeRating.myVote === vote ? 0 : vote;
    const reqKey = articleKey;
    const prevRating = activeRating;
    setRatingBusy(true);
    try {
      const res = await pttBbsSession.rateArticle(article.board, article.aid, targetVote);
      if (!mountedRef.current || trackedArticleKeyRef.current !== reqKey) return;
      const msg = (res.message || '').trim();
      const rejected =
        (Boolean(msg) && /未開放|不開放|不支援|無法|失敗|權限不足|已被鎖定/.test(msg)) ||
        res.vote !== targetVote;
      if (rejected) {
        showRatingFeedbackMessage('err', msg || '目前無法完成評分', 5000);
        return;
      }
      const alreadyRatedNoChange = /已評分過|未重覆計分|未重複計分/.test(msg);
      let nextUpvotes = prevRating.upvotes;
      let nextDownvotes = prevRating.downvotes;
      if (!alreadyRatedNoChange) {
        if (prevRating.myVote === 1) nextUpvotes = Math.max(0, nextUpvotes - 1);
        if (prevRating.myVote === -1) nextDownvotes = Math.max(0, nextDownvotes - 1);
        if (res.vote === 1) nextUpvotes += 1;
        if (res.vote === -1) nextDownvotes += 1;
      }
      ratingDetailsSeqRef.current++;
      ratingDetailsInFlightKeyRef.current = null;
      if (!alreadyRatedNoChange) {
        invalidateArticleCache?.(article.board, article.id);
      }
      onRatingChangedRef.current?.(article.board, article.id, res.vote);
      setRatingOverride({
        articleKey: reqKey,
        upvotes: nextUpvotes,
        downvotes: nextDownvotes,
        score: alreadyRatedNoChange ? prevRating.score : nextUpvotes - nextDownvotes,
        myVote: res.vote,
      });
      showRatingFeedbackMessage(
        'ok',
        msg || (res.vote === 1 ? '已給推' : res.vote === -1 ? '已給噓' : '已取消評分'),
        3000,
      );
    } catch (err) {
      if (!mountedRef.current || trackedArticleKeyRef.current !== reqKey) return;
      showRatingFeedbackMessage(
        'err',
        err instanceof Error ? err.message : '評分失敗，請稍後重試',
        5000,
      );
    } finally {
      if (mountedRef.current && trackedArticleKeyRef.current === reqKey) {
        setRatingBusy(false);
      }
    }
  };

  const handleOpenRatingDetails = async () => {
    if (!article) return;
    if (isDemoMode()) {
      setShowRatingDetails(true);
      setRatingDetailsLoading(false);
      setRatingDetailsData(null);
      setRatingDetailsError('網頁試用版不支援評分明細查詢');
      return;
    }
    if (!isReaderSignedIn) {
      onOpenLogin();
      return;
    }
    setShowRatingDetails(true);
    if (!article.aid) {
      setRatingDetailsLoading(false);
      setRatingDetailsData(null);
      setRatingDetailsError('此文章無法換算文章代碼，無法查詢評分明細');
      return;
    }
    const reqKey = articleKey;
    if (ratingDetailsInFlightKeyRef.current === reqKey) {
      return;
    }
    const reqBoard = article.board;
    const reqArticleId = article.id;
    const reqUserLower = signedInUserLower;
    const seq = ++ratingDetailsSeqRef.current;
    ratingDetailsInFlightKeyRef.current = reqKey;
    setRatingDetailsLoading(true);
    setRatingDetailsError(null);
    try {
      const details = await pttBbsSession.fetchArticleRatingDetails(reqBoard, article.aid);
      if (
        !mountedRef.current ||
        trackedArticleKeyRef.current !== reqKey ||
        ratingDetailsSeqRef.current !== seq
      ) {
        return;
      }
      setRatingDetailsData(details);
      let matchedVote: 1 | -1 | 0 | undefined;
      if (reqUserLower) {
        for (let i = details.items.length - 1; i >= 0; i--) {
          if (details.items[i].userId.trim().toLowerCase() === reqUserLower) {
            matchedVote = details.items[i].score;
            break;
          }
        }
      }
      const explicitVote = details.summary?.myVote ?? matchedVote;
      if (explicitVote !== undefined) {
        onRatingChangedRef.current?.(reqBoard, reqArticleId, explicitVote);
      }
      if (details.summary || explicitVote !== undefined) {
        setRatingOverride((prev) => {
          const fallbackRating = articleRef.current?.rating;
          const prevSame = prev && prev.articleKey === reqKey ? prev : null;
          const baseUp = prevSame?.upvotes ?? fallbackRating?.upvotes ?? 0;
          const baseDown = prevSame?.downvotes ?? fallbackRating?.downvotes ?? 0;
          const baseScore = prevSame?.score ?? fallbackRating?.score ?? baseUp - baseDown;
          const baseVote =
            prevSame?.myVote ?? fallbackRating?.myVote ?? rememberedMyVoteRef.current ?? 0;
          return {
            articleKey: reqKey,
            upvotes: details.summary ? details.summary.upvotes : baseUp,
            downvotes: details.summary ? details.summary.downvotes : baseDown,
            score: details.summary ? details.summary.score : baseScore,
            myVote: explicitVote ?? baseVote,
          };
        });
      }
    } catch (err) {
      if (
        !mountedRef.current ||
        trackedArticleKeyRef.current !== reqKey ||
        ratingDetailsSeqRef.current !== seq
      ) {
        return;
      }
      setRatingDetailsError(
        err instanceof Error ? err.message : '無法載入評分明細，請稍後重試',
      );
    } finally {
      if (ratingDetailsSeqRef.current === seq) {
        ratingDetailsInFlightKeyRef.current = null;
        if (mountedRef.current && trackedArticleKeyRef.current === reqKey) {
          setRatingDetailsLoading(false);
        }
      }
    }
  };

  const isBottomRefreshing =
    bottomRefreshing || bbsTailSyncing || loading || pullUp.state === 'refreshing';
  const isPullUpReady = !isBottomRefreshing && pullUp.state === 'ready';
  const isPullUpPulling = !isBottomRefreshing && !isPullUpReady && pullUp.pullDistance > 8;
  const pullUpOffset =
    !isBottomRefreshing && pullUp.pullDistance > 0
      ? Math.min(24, Math.round(pullUp.pullDistance * 0.32))
      : 0;
  const pullUpIconDeg = isPullUpReady
    ? 180
    : isPullUpPulling
      ? Math.round(Math.min(1, pullUp.pullDistance / PTR_THRESHOLD) * 180)
      : 0;

  const handleConfirmDeleteArticle = async () => {
    if (!article || !article.aid || deletingArticle) return;
    const reqKey = articleKey;
    const targetBoard = article.board;
    const targetId = article.id;
    setDeletingArticle(true);
    setDeleteArticleError(null);
    try {
      await pttBbsSession.deleteArticle(targetBoard, article.aid);
      if (mountedRef.current && trackedArticleKeyRef.current === reqKey) {
        setShowMoreMenu(false);
        setConfirmDeleteArticle(false);
        setDeleteArticleError(null);
      }
      onArticleDeleted?.(targetBoard, targetId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '刪除文章失敗，請稍後重試';
      if (mountedRef.current && trackedArticleKeyRef.current === reqKey) {
        setDeleteArticleError(msg);
      }
      onNotify?.('err', msg);
    } finally {
      if (mountedRef.current && trackedArticleKeyRef.current === reqKey) {
        setDeletingArticle(false);
      }
    }
  };

  return (
    <div ref={setReaderRootEl} className="relative h-full w-full overflow-hidden bg-[var(--bg-app)]">
      <div className="relative flex h-full flex-col bg-[var(--bg-app)]">
        {/* Sticky Top Reader Bar */}
        <div className="@container/reader relative z-30 flex items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-2.5 pt-[calc(max(var(--app-safe-top,env(safe-area-inset-top,0px)),var(--ios-duo-top-clearance,0px))+0.375rem)] pb-1.5 backdrop-blur-md sm:px-3 sm:pt-[calc(max(var(--app-safe-top,env(safe-area-inset-top,0px)),var(--ios-duo-top-clearance,0px))+0.5rem)] sm:pb-2">
          {/* Zero-shift hairline indeterminate progress bar during initial load & in-place refresh */}
          {!requiresOver18 && loading && <LoadingProgressBar label="載入文章中" />}
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            {showBackButton && (
              <button
                type="button"
                onClick={onBack}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-primary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
                title="返回列表"
                aria-label="返回列表"
              >
                <ArrowLeft className="h-4.5 w-4.5" />
              </button>
            )}
            {canToggleMasterPane && onToggleMasterPane && (
              <button
                type="button"
                data-testid="reader-toggle-master-pane"
                aria-pressed={masterPaneCollapsed}
                onClick={onToggleMasterPane}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                title={masterPaneCollapsed ? '展開文章列表' : '收合文章列表（專注閱讀）'}
                aria-label={masterPaneCollapsed ? '展開文章列表' : '收合文章列表'}
              >
                {masterPaneCollapsed ? (
                  <PanelLeftOpen className="h-4 w-4" />
                ) : (
                  <PanelLeftClose className="h-4 w-4" />
                )}
              </button>
            )}
            {article && (
              <>
                <button
                  type="button"
                  onClick={() => onSelectBoard?.(article.board)}
                  title={`前往 ${article.board} 看板`}
                  className="inline-flex min-h-[2.125rem] shrink-0 items-center rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-semibold text-[var(--accent-strong)] transition active:scale-95 hover:bg-[var(--accent-soft)]"
                >
                  {article.board}
                </button>
                {article.aid && (
                  <button
                    type="button"
                    onClick={handleCopyAid}
                    title="複製文章代碼 (#AID)"
                    className="font-mono-num hidden items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.6875rem] text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] @[30rem]/reader:inline-flex"
                  >
                    {copiedAid ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {article.aid}
                  </button>
                )}
                {/* Tap empty header bar space to jump to top */}
                <button
                  type="button"
                  aria-label="回到頂部"
                  onClick={handleScrollTop}
                  className="h-8 flex-1"
                />
              </>
            )}
            {!article && !requiresOver18 && (loading || error) && (
              preview?.board ? (
                <button
                  type="button"
                  onClick={() => onSelectBoard?.(preview.board)}
                  title={`前往 ${preview.board} 看板`}
                  className="inline-flex min-h-[2.125rem] shrink-0 items-center rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-semibold text-[var(--accent-strong)] transition active:scale-95 hover:bg-[var(--accent-soft)]"
                >
                  {preview.board}
                </button>
              ) : loading ? (
                <div
                  aria-hidden="true"
                  className="minptt-skeleton h-[2.125rem] w-24 rounded-lg"
                />
              ) : null
            )}
          </div>

          {article && (
            <div className="relative flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={(e) => {
                  if (!bookmarked) triggerIconPop(e.currentTarget);
                  handleToggleBookmark();
                }}
                title={bookmarked ? '取消收藏' : '收藏文章'}
                aria-label={bookmarked ? '取消收藏' : '收藏文章'}
                className={`flex h-9 w-9 items-center justify-center rounded-xl transition active:scale-95 hover:bg-[var(--bg-hover)] ${
                  bookmarked ? 'text-amber-400' : 'text-[var(--text-secondary)]'
                }`}
              >
                <Bookmark className={`h-4 w-4 ${bookmarked ? 'fill-current' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => void handleShareArticle()}
                title={sharedToast ? '已複製文章連結' : '分享文章'}
                aria-label="分享文章"
                className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
              >
                {sharedToast ? (
                  <Check className="h-4 w-4 text-emerald-400" />
                ) : (
                  <Share2 className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                data-testid="reader-header-more"
                onClick={handleToggleHeaderMoreMenu}
                title="更多功能"
                aria-label="更多功能"
                aria-haspopup="dialog"
                aria-expanded={showMoreMenu}
                className={`hidden h-9 w-9 items-center justify-center rounded-xl transition active:scale-95 hover:bg-[var(--bg-hover)] ${
                  preferCompactDock ? '' : '@[30rem]/reader:flex'
                } ${
                  showMoreMenu
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                <MoreHorizontal className="h-4.5 w-4.5" />
              </button>
            </div>
          )}
        </div>

        {/* Scrollable Content (Pull-to-Refresh for pushes) */}
        <ScrollAnchorContext.Provider value={scrollAnchorContextValue}>
        <div
          ref={setScrollEl}
          style={{ overflowAnchor: 'none' }}
          onScroll={(e) => handleScrollElScroll(e.currentTarget)}
          className="@container/reader flex-1 overflow-y-auto overscroll-y-contain"
        >
          <PullToRefreshIndicator
            pullDistance={ptr.pullDistance}
            state={ptr.state}
            isDragging={ptr.isDragging}
          />

          {requiresOver18 && (
            <div
              data-testid="reader-over18-gate"
              className="flex h-full items-center justify-center p-6"
            >
              <div className="max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center shadow-xl">
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400">
                  <ShieldAlert className="h-6 w-6" />
                </div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">
                  此文章包含十八歲以上內容
                </h2>
                <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                  依 PTT 看板分級規定，閱讀本篇文章需確認您已年滿十八歲。確認後 MinPtt 會儲存在本機設定中，下次不再重複詢問。
                </p>
                <div className="mt-5 flex flex-col gap-2">
                  <button
                    type="button"
                    onClick={onConfirmOver18}
                    className="w-full rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110"
                  >
                    我已年滿 18 歲，繼續閱讀
                  </button>
                  {showBackButton && onBack && (
                    <button
                      type="button"
                      onClick={onBack}
                      className="w-full rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      返回列表
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {!requiresOver18 && loading && !article && (
            <div className={`mx-auto ${readerWidthClass} px-4 pt-5 pb-8 @[30rem]/reader:px-6 @[30rem]/reader:pb-10`}>
              {preview?.title ? (
                <header
                  data-testid="reader-loading-preview"
                  className="border-b border-[var(--border-subtle)] pb-3"
                >
                  <div className="mb-2 flex min-h-[1.875rem] items-center">
                    {preview.category && (
                      <span className="inline-block rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--accent-strong)]">
                        {preview.category}
                      </span>
                    )}
                  </div>
                  <h1 className={ARTICLE_TITLE_FONT_CLASS}>
                    {stripCategoryPrefix(preview.title, preview.category)}
                  </h1>
                  {(preview.author || preview.date) &&
                    (() => {
                      const previewAuthor = parsePttAuthorDisplay(preview.author);
                      const previewDate = formatPttArticleDate(preview.date);
                      return (
                        <div className="mt-2 flex min-h-[2.25rem] items-center justify-between gap-2.5 text-xs text-[var(--text-secondary)]">
                          {previewAuthor.id ? (
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                              <User className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]" />
                              <span className="max-w-[11rem] shrink-0 truncate font-semibold text-[var(--text-primary)] @[30rem]/reader:max-w-none">
                                {previewAuthor.id}
                              </span>
                              {previewAuthor.nickname && (
                                <span className="min-w-0 truncate text-[var(--text-muted)]">
                                  {previewAuthor.nickname}
                                </span>
                              )}
                            </span>
                          ) : (
                            <span aria-hidden="true" />
                          )}
                          {previewDate.short && (
                            <span className="shrink-0 whitespace-nowrap text-[0.6875rem] tabular-nums text-[var(--text-muted)]">
                              {previewDate.short}
                            </span>
                          )}
                        </div>
                      );
                    })()}
                </header>
              ) : (
                <div
                  aria-hidden="true"
                  data-testid="reader-loading-header-skeleton"
                  className="border-b border-[var(--border-subtle)] pb-4"
                >
                  <div className="mb-2.5 flex min-h-[1.875rem] items-center">
                    <div className="minptt-skeleton h-5 w-12 rounded-md" />
                  </div>
                  <div className="space-y-2">
                    <div className="minptt-skeleton h-6 w-[86%] rounded-lg" />
                    <div className="minptt-skeleton h-6 w-[52%] rounded-lg" />
                  </div>
                  <div className="mt-3.5 flex items-center justify-between gap-2">
                    <div className="minptt-skeleton h-8 w-28 rounded-lg" />
                    <div className="minptt-skeleton h-3.5 w-14 rounded" />
                  </div>
                </div>
              )}

              <div className="relative mt-6 min-h-[26rem]">
                <div
                  aria-hidden="true"
                  className="minptt-skeleton-fade space-y-6 select-none"
                >
                  <div className="space-y-3">
                    {READER_SKELETON_PARAGRAPH_1.map((width, i) => (
                      <div
                        key={`p1-${i}`}
                        style={{ width }}
                        className="minptt-skeleton h-[0.875rem] rounded-md"
                      />
                    ))}
                  </div>
                  <div className="space-y-3">
                    {READER_SKELETON_PARAGRAPH_2.map((width, i) => (
                      <div
                        key={`p2-${i}`}
                        style={{ width }}
                        className="minptt-skeleton h-[0.875rem] rounded-md"
                      />
                    ))}
                  </div>
                  <div className="space-y-4 border-t border-[var(--border-subtle)]/70 pt-5">
                    <div className="minptt-skeleton h-3 w-16 rounded" />
                    {READER_SKELETON_PUSHES.map((width, i) => (
                      <div key={`push-${i}`} className="space-y-2">
                        <div className="flex items-center gap-2">
                          <div className="minptt-skeleton h-4 w-5 rounded" />
                          <div className="minptt-skeleton h-3 w-20 rounded" />
                          <div className="minptt-skeleton ml-auto h-3 w-16 rounded" />
                        </div>
                        <div
                          style={{ width }}
                          className="minptt-skeleton h-[0.8125rem] rounded-md"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="pointer-events-none absolute inset-x-0 top-14 z-10 flex justify-center px-2 @[30rem]/reader:top-20">
                  <ProgressiveLoadingCard
                    active
                    testId="reader-loading-status"
                    resetKey={preview ? `${preview.board}:${preview.id}` : ''}
                    label="載入文章中…"
                    onRetry={onRefresh}
                    onBack={showBackButton ? onBack : undefined}
                  />
                </div>
              </div>
            </div>
          )}

          {!requiresOver18 && error && !article && (
            <div className="mx-auto max-w-md p-6 text-center">
              <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-5 text-xs text-rose-300">
                <p className="font-medium">{error}</p>
                <button
                  type="button"
                  onClick={onRefresh}
                  className="mt-3 rounded-lg bg-rose-500/20 px-4 py-1.5 font-semibold hover:bg-rose-500/30"
                >
                  重新載入
                </button>
              </div>
            </div>
          )}

          {!requiresOver18 && article && isCurrentArticleHidden && (
            <div
              data-testid="reader-hidden-article-notice"
              className="flex h-full items-center justify-center p-6"
            >
              <div className="max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center shadow-xl">
                <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
                  <EyeOff className="h-6 w-6" />
                </div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">
                  已隱藏此篇文章
                </h2>
                <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                  您已將此文章標記為隱藏內容。隨時可點擊下方恢復顯示，或前往「設定 → 資料管理」管理已隱藏項目。
                </p>
                <div className="mt-5 flex flex-col gap-2">
                  {showBackButton && onBack && (
                    <button
                      type="button"
                      onClick={onBack}
                      className="w-full rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition active:scale-[0.98] hover:brightness-110"
                    >
                      返回文章列表
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => unhideArticle(article.board, article.id)}
                    className="w-full rounded-xl bg-[var(--bg-elevated)] py-2.5 text-xs font-semibold text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    暫時恢復顯示此文章
                  </button>
                </div>
              </div>
            </div>
          )}

          {!requiresOver18 && article && !isCurrentArticleHidden && (
            <article
              ref={setArticleContentEl}
              style={{
                ...(pullUpOffset > 0
                  ? { transform: `translate3d(0, -${pullUpOffset}px, 0)` }
                  : {}),
                transition: pullUp.isDragging
                  ? 'none'
                  : 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
              className={`mx-auto ${readerWidthClass} px-4 pt-5 pb-8 @[30rem]/reader:px-6 @[30rem]/reader:pb-10`}
            >
              {/* Inline error banner when a refresh or article switch fails while showing content */}
              {error && (
                <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-300">
                  <span>{error}</span>
                  <button
                    type="button"
                    onClick={onRefresh}
                    className="shrink-0 rounded-lg bg-rose-500/20 px-2.5 py-1 font-semibold hover:bg-rose-500/30"
                  >
                    重試
                  </button>
                </div>
              )}

              {/* New Pushes Jump Banner (when returning to an article with newly arrived pushes) */}
              {newPushCount > 0 && (
                <button
                  type="button"
                  onClick={handleJumpToNewPushes}
                  className="mb-4 flex w-full items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-left text-xs font-medium text-emerald-300 transition active:scale-[0.99] hover:bg-emerald-500/15"
                >
                  <span>
                    上次看到 {baselineFloor}F · 新增 <strong>{newPushCount}</strong> 則推文
                  </span>
                  <span className="shrink-0 font-bold text-emerald-400">跳至新推文 ↓</span>
                </button>
              )}

              {/* Article Header Card */}
              <header className="border-b border-[var(--border-subtle)] pb-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  {article.category ? (
                    <span className="inline-block rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--accent-strong)]">
                      {article.category}
                    </span>
                  ) : (
                    <span aria-hidden="true" />
                  )}
                  <div
                    role="group"
                    aria-label="閱讀模式切換"
                    data-testid="reader-mode-toggle"
                    className="no-touch-callout inline-flex shrink-0 select-none items-center rounded-lg bg-[var(--bg-segment-track)] p-0.5 text-xs font-medium ring-1 ring-[var(--border-subtle)]/70"
                  >
                    <button
                      type="button"
                      data-testid="reader-mode-reading"
                      aria-pressed={!boardMode}
                      onClick={() => {
                        if (boardMode) handleToggleBoardMode();
                      }}
                      className={`inline-flex min-h-[1.875rem] items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 transition ${
                        !boardMode
                          ? 'segment-active bg-[var(--bg-segment-active)] font-semibold text-[var(--accent-strong)] shadow-xs'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      閱讀
                    </button>
                    <button
                      type="button"
                      data-testid="reader-mode-board"
                      aria-pressed={boardMode}
                      onClick={() => {
                        if (!boardMode) handleToggleBoardMode();
                      }}
                      className={`inline-flex min-h-[1.875rem] items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 transition ${
                        boardMode
                          ? 'segment-active bg-[var(--bg-segment-active)] font-semibold text-[var(--accent-strong)] shadow-xs'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Monitor className="h-3 w-3 shrink-0" />
                      <span>看板</span>
                      {article.hasAnsiArt && !boardMode && (
                        <span
                          data-testid="reader-mode-ansi-dot"
                          title="偵測到 80 欄 ANSI 排版，建議切換看板模式"
                          className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-strong)]"
                        />
                      )}
                    </button>
                  </div>
                </div>
                <h1 className={ARTICLE_TITLE_FONT_CLASS}>
                  {stripCategoryPrefix(article.title || '(無標題)', article.category)}
                </h1>

                {(article.author || article.authorId || article.date) &&
                  (() => {
                    const authorMeta = parsePttAuthorDisplay(article.author, article.authorId);
                    const dateMeta = formatPttArticleDate(article.date);
                    return (
                      <div className="mt-2 flex items-center justify-between gap-2.5 text-xs text-[var(--text-secondary)]">
                        {authorMeta.id ? (
                          <button
                            type="button"
                            data-testid="article-author-button"
                            disabled={!article.authorId}
                            onClick={() => {
                              if (article.authorId) setShowAuthorMenu((v) => !v);
                            }}
                            aria-haspopup={article.authorId ? 'dialog' : undefined}
                            aria-expanded={article.authorId ? showAuthorMenu : undefined}
                            className="group -ml-1.5 inline-flex min-h-[2.25rem] min-w-0 max-w-full items-center gap-1.5 rounded-lg px-1.5 py-1 text-left transition hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)] disabled:cursor-default disabled:hover:bg-transparent"
                          >
                            <User className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]" />
                            <span className="max-w-[11rem] shrink-0 truncate font-semibold text-[var(--text-primary)] @[30rem]/reader:max-w-none">
                              {authorMeta.id}
                            </span>
                            {authorMeta.nickname && (
                              <span
                                data-testid="article-author-nickname"
                                className="min-w-0 truncate font-normal text-[var(--text-muted)]"
                              >
                                {authorMeta.nickname}
                              </span>
                            )}
                            {article.authorId && (
                              <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)] opacity-75 transition group-hover:text-[var(--text-primary)] group-hover:opacity-100" />
                            )}
                          </button>
                        ) : (
                          <span aria-hidden="true" />
                        )}

                        {dateMeta.short && (
                          <time
                            data-testid="article-date"
                            title={dateMeta.full}
                            className="shrink-0 whitespace-nowrap text-[0.6875rem] tabular-nums text-[var(--text-muted)]"
                          >
                            {dateMeta.short}
                          </time>
                        )}
                      </div>
                    );
                  })()}
              </header>

              {/* Memoized Article Body (Modern Reader / 80-col ANSI Board Mode) */}
              <ArticleBody
                lines={article.lines}
                articleUrl={article.url}
                truncatedWarning={article.truncatedWarning}
                boardMode={boardMode}
                boardModeZoomed={boardModeZoomed}
                autoLoadImages={settings.autoLoadImages}
                onToggleBoardZoom={handleToggleBoardZoom}
                onOpenLightbox={openLightboxByUrl}
                onJumpToFloor={handleJumpToFloor}
              />

              {/* Clean Push / Comment Section */}
              <section
                ref={pushSectionRef}
                id="minptt-pushes"
                className="mt-7"
              >
                {/* Decoupled Article Rating Bar (Nest mode / rating-enabled boards) */}
                {showRatingBar && (
                  <div
                    data-testid="article-rating-bar"
                    className="mb-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="rating-upvote-btn"
                          aria-pressed={activeRating.myVote === 1}
                          disabled={ratingBusy}
                          onClick={(e) => {
                            if (
                              !ratingBusy &&
                              article?.aid &&
                              !isDemoMode() &&
                              isReaderSignedIn &&
                              activeRating.myVote !== 1
                            ) {
                              triggerIconPop(e.currentTarget);
                            }
                            void handleRateArticle(1);
                          }}
                          className={`inline-flex min-h-[2.25rem] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition active:scale-95 disabled:opacity-55 ${
                            activeRating.myVote === 1
                              ? 'bg-emerald-500/20 text-emerald-400 ring-1 ring-emerald-500/45'
                              : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-emerald-500/12 hover:text-emerald-400'
                          }`}
                        >
                          <ThumbsUp className="h-3.5 w-3.5" />
                          <span>推</span>
                          <span className="font-mono-num">{activeRating.upvotes}</span>
                        </button>
                        <button
                          type="button"
                          data-testid="rating-downvote-btn"
                          aria-pressed={activeRating.myVote === -1}
                          disabled={ratingBusy}
                          onClick={(e) => {
                            if (
                              !ratingBusy &&
                              article?.aid &&
                              !isDemoMode() &&
                              isReaderSignedIn &&
                              activeRating.myVote !== -1
                            ) {
                              triggerIconPop(e.currentTarget);
                            }
                            void handleRateArticle(-1);
                          }}
                          className={`inline-flex min-h-[2.25rem] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition active:scale-95 disabled:opacity-55 ${
                            activeRating.myVote === -1
                              ? 'bg-rose-500/20 text-rose-400 ring-1 ring-rose-500/45'
                              : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-rose-500/12 hover:text-rose-400'
                          }`}
                        >
                          <ThumbsDown className="h-3.5 w-3.5" />
                          <span>噓</span>
                          <span className="font-mono-num">{activeRating.downvotes}</span>
                        </button>
                        <span
                          data-testid="rating-score"
                          className={`font-mono-num ml-1 rounded-lg px-2 py-1 text-xs font-semibold ${
                            activeRating.score > 0
                              ? 'text-emerald-400'
                              : activeRating.score < 0
                                ? 'text-rose-400'
                                : 'text-[var(--text-muted)]'
                          }`}
                        >
                          淨分 {activeRating.score > 0 ? `+${activeRating.score}` : activeRating.score}
                        </span>
                      </div>

                      <button
                        type="button"
                        data-testid="rating-details-btn"
                        onClick={() => void handleOpenRatingDetails()}
                        className="inline-flex min-h-[2.25rem] items-center gap-1.5 rounded-xl bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <BarChart3 className="h-3.5 w-3.5" />
                        <span>評分明細</span>
                      </button>
                    </div>

                    {ratingFeedback && (
                      <div
                        data-testid="rating-feedback"
                        role="status"
                        className={`mt-2 flex items-center justify-between gap-2 rounded-lg py-1 pr-1 pl-2.5 text-xs ${
                          ratingFeedback.kind === 'ok'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        <span>{ratingFeedback.text}</span>
                        <button
                          type="button"
                          aria-label="關閉評分提示"
                          onClick={() => setRatingFeedback(null)}
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition hover:bg-black/15"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Unified Seamless Push Surface (Plan A: single border + underline tabs) */}
                <div
                  data-testid="push-section-card"
                  className="-mx-4 rounded-none border-x-0 border-y border-[var(--border-subtle)] bg-[var(--bg-surface)] @[30rem]/reader:mx-0 @[30rem]/reader:overflow-clip @[30rem]/reader:rounded-2xl @[30rem]/reader:border"
                >
                  <div
                    className={`flex items-center justify-between gap-2 px-3 pt-3 @[30rem]/reader:px-3.5 ${
                      mergedPushes.length > 0
                        ? 'pb-1'
                        : 'border-b border-[var(--border-subtle)] pb-3'
                    }`}
                  >
                    <div className="flex min-w-0 items-baseline gap-2">
                      <h2 className="text-[0.9375rem] font-bold tracking-tight text-[var(--text-primary)]">
                        {isNestMode ? '留言' : '推文'}
                      </h2>
                      {mergedPushes.length > 0 && (
                        <span className="font-mono-num text-xs font-medium text-[var(--text-muted)]">
                          {mergedStats.total}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {filteredPushes.length > 0 && (
                        <button
                          type="button"
                          onClick={handleScrollToLatestPushes}
                          title="捲動至最新推文"
                          className="inline-flex min-h-[2rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 text-xs font-medium text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <ArrowDownToLine className="h-3.5 w-3.5" />
                          <span>到底</span>
                        </button>
                      )}
                      {/* Live 15s Auto-Refresh Toggle */}
                      <button
                        type="button"
                        onClick={handleToggleLiveMode}
                        aria-pressed={liveMode}
                        title="開啟後即時推播最新推文（適合 Live 賽事／盤中閒聊）"
                        className={`inline-flex min-h-[2rem] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-xs transition active:scale-95 ${
                          liveMode
                            ? 'border-emerald-500/35 bg-emerald-500/12 font-semibold text-emerald-400'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {liveMode ? (
                          <span className="relative flex h-2 w-2 shrink-0">
                            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                          </span>
                        ) : (
                          <Radio className="h-3.5 w-3.5 opacity-75" />
                        )}
                        <span>{liveMode ? 'Live 追文中' : 'Live'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Minimal Underline Filter Tabs (shown only when pushes exist) */}
                  {mergedPushes.length > 0 && (
                    <div
                      role="tablist"
                      aria-label="篩選推文"
                      className="no-scrollbar flex items-center gap-5 overflow-x-auto border-b border-[var(--border-subtle)] px-3 @[30rem]/reader:px-3.5"
                    >
                      {(
                        [
                          {
                            id: 'all',
                            label: '全部',
                            count: mergedStats.total,
                            activeText: 'text-[var(--text-primary)]',
                            activeCountTone: 'text-[var(--text-secondary)]',
                            countTone: 'text-[var(--text-muted)]',
                            indicatorTone: 'bg-[var(--accent)]',
                          },
                          ...(!isNestMode || mergedStats.push > 0 || mergedStats.boo > 0
                            ? ([
                                {
                                  id: 'push',
                                  label: '推',
                                  count: mergedStats.push,
                                  activeText: 'text-emerald-400',
                                  activeCountTone: 'text-emerald-400',
                                  countTone: 'text-emerald-400',
                                  indicatorTone: 'bg-emerald-400',
                                },
                                {
                                  id: 'boo',
                                  label: '噓',
                                  count: mergedStats.boo,
                                  activeText: 'text-rose-400',
                                  activeCountTone: 'text-rose-400',
                                  countTone: 'text-rose-400',
                                  indicatorTone: 'bg-rose-400',
                                },
                              ] as const)
                            : []),
                          {
                            id: 'op',
                            label: '原PO',
                            count: opPushCount > 0 ? opPushCount : null,
                            activeText: 'text-[var(--text-primary)]',
                            activeCountTone: 'text-[var(--text-secondary)]',
                            countTone: 'text-[var(--text-muted)]',
                            indicatorTone: 'bg-[var(--accent)]',
                          },
                          ...(mediaPushCount > 0
                            ? ([
                                {
                                  id: 'media',
                                  label: '有圖',
                                  count: mediaPushCount,
                                  activeText: 'text-sky-400',
                                  activeCountTone: 'text-sky-400',
                                  countTone: 'text-sky-400',
                                  indicatorTone: 'bg-sky-400',
                                },
                              ] as const)
                            : []),
                        ] as const
                      ).map((tab) => {
                        const isActive = pushFilter === tab.id && !filterUserId && !filterIp;
                        const isZero = tab.id !== 'all' && tab.count === 0;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={isActive}
                            onClick={() => {
                              setFilterUserId(null);
                              setFilterIp(null);
                              setPushFilter(tab.id);
                            }}
                            className={`relative inline-flex min-h-[2.5rem] shrink-0 items-center gap-1.5 whitespace-nowrap py-2 text-[0.8125rem] transition ${
                              isActive
                                ? `font-semibold ${tab.activeText}`
                                : isZero
                                  ? 'font-medium text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                                  : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <span>{tab.label}</span>
                            {tab.count !== null && (
                              <span
                                className={`font-mono-num text-[0.6875rem] ${
                                  isActive
                                    ? tab.activeCountTone
                                    : isZero
                                      ? 'opacity-65'
                                      : tab.countTone
                                }`}
                              >
                                {tab.count}
                              </span>
                            )}
                            {isActive && (
                              <span
                                aria-hidden="true"
                                className={`absolute inset-x-0 -bottom-px h-0.5 rounded-full ${tab.indicatorTone}`}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {(filterUserId || filterIp || hiddenBlockedPushCount > 0) && (
                    <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/30 px-3 py-2 text-xs @[30rem]/reader:px-3.5">
                      {filterUserId && (
                        <button
                          type="button"
                          onClick={() => setFilterUserId(null)}
                          className="inline-flex min-h-[1.75rem] items-center gap-1 rounded-lg bg-sky-500/20 px-2.5 py-1 text-xs font-semibold text-sky-300 transition active:scale-95"
                        >
                          <span>只看 {filterUserId}</span>
                          <X className="h-3 w-3" />
                        </button>
                      )}
                      {filterIp && (
                        <button
                          type="button"
                          data-testid="push-filter-ip-chip"
                          onClick={() => setFilterIp(null)}
                          className="font-mono-num inline-flex min-h-[1.75rem] items-center gap-1 rounded-lg bg-amber-500/15 px-2.5 py-1 text-xs font-semibold text-amber-300 transition active:scale-95"
                        >
                          <Globe className="h-3 w-3" aria-hidden="true" />
                          <span>只看 IP {filterIp}</span>
                          <X className="h-3 w-3" />
                        </button>
                      )}
                      {hiddenBlockedPushCount > 0 && (
                        <span className="text-[0.6875rem] text-[var(--text-muted)]">
                          已隱藏 {hiddenBlockedPushCount} 則黑名單推文
                        </span>
                      )}
                    </div>
                  )}

                  {highlightUserId && (
                    <div
                      role="status"
                      aria-live="polite"
                      data-testid="push-highlight-bar"
                      className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-[var(--accent)]/40 bg-[var(--bg-surface)]/95 px-3 py-2 text-xs shadow-sm backdrop-blur-md @[30rem]/reader:px-3.5"
                    >
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Highlighter
                          className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]"
                          aria-hidden="true"
                        />
                        <span className="truncate font-semibold text-[var(--text-primary)]">
                          {highlightUserId}
                        </span>
                        <span
                          data-testid="push-highlight-count"
                          className="font-mono-num shrink-0 rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[0.6875rem] font-semibold text-[var(--accent-strong)]"
                        >
                          {highlightCount > 0 ? `${safeHighlightCursor + 1} / ${highlightCount}` : '0 則'}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          data-testid="push-highlight-only-btn"
                          onClick={() => {
                            const uid = highlightUserId;
                            setHighlightUserId(null);
                            setHighlightCursor(0);
                            setFilterIp(null);
                            setFilterUserId(uid);
                          }}
                          title="切換為只看此 ID 推文"
                          className="inline-flex h-8 items-center rounded-lg px-2 text-[0.6875rem] font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                          只看
                        </button>
                        <button
                          type="button"
                          data-testid="push-highlight-prev"
                          disabled={highlightCount <= 1}
                          onClick={() => handleStepHighlight(-1)}
                          aria-label="上一則凸顯推文"
                          title="上一則凸顯推文"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-35"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          data-testid="push-highlight-next"
                          disabled={highlightCount <= 1}
                          onClick={() => handleStepHighlight(1)}
                          aria-label="下一則凸顯推文"
                          title="下一則凸顯推文"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-35"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          data-testid="push-highlight-clear"
                          onClick={() => {
                            setHighlightUserId(null);
                            setHighlightCursor(0);
                          }}
                          aria-label="清除凸顯"
                          title="清除凸顯"
                          className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Memoized, Incrementally Rendered Push Items */}
                  <div
                    data-testid="push-list-container"
                    className="divide-y divide-[var(--border-subtle)]"
                  >
                  {filteredPushes.length === 0 ? (
                    <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                      {mergedPushes.length === 0
                        ? '目前尚無推文，來搶頭香吧！'
                        : '此篩選條件下沒有符合的推文'}
                    </div>
                  ) : (
                    <>
                      {renderedPushes.map((p, idx) => {
                        const prev = idx > 0 ? renderedPushes[idx - 1] : null;
                        const sameAsPrev = Boolean(
                          !mergeConsecutivePushes &&
                            prev &&
                            prev.userId === p.userId &&
                            !(prev.inlineReplies?.length),
                        );
                        const isNew = newPushCount > 0 && p.floor > baselineFloor;
                        const isFirstNew =
                          canShowNewPushDivider &&
                          p.floor > baselineFloor &&
                          (!prev || prev.floor <= baselineFloor);
                        const mergeMeta = pushMergeLayout[idx];

                        const isSelfPush = Boolean(
                          signedInUserLower &&
                            !isDemoMode() &&
                            p.userId.toLowerCase() === signedInUserLower &&
                            !p.isDeleted &&
                            !p.isRemoved,
                        );
                        const sameIpGroupIndex = sameIpGroupByFloor?.get(p.floor) ?? null;
                        const canManageOwnComment = Boolean(
                          isNestMode &&
                            !isDemoMode() &&
                            !p.isOptimistic &&
                            signedInUserLower &&
                            p.userId.toLowerCase() === signedInUserLower &&
                            !p.isDeleted &&
                            !p.isRemoved,
                        );

                        const rowKey = `${articleKey}-${p.floor}`;
                        const isOpHighlighted = Boolean(
                          highlightUserId &&
                            article.authorId &&
                            highlightUserId.toLowerCase() === article.authorId.toLowerCase(),
                        );
                        const hasInlineReplies = Boolean(p.inlineReplies?.length);
                        const rowHighlighted = highlightedPushIndexSet.has(idx);
                        const rowHighlightActive = idx === activeHighlightedPushIndex;
                        return (
                          <PushRow
                            key={rowKey}
                            push={p}
                            pushIndex={idx}
                            pushKey={rowKey}
                            authorId={article.authorId}
                            commentMode={article.commentMode}
                            sameAsPrev={sameAsPrev}
                            mergedWithPrev={mergeMeta.mergedWithPrev}
                            mergedWithNext={mergeMeta.mergedWithNext}
                            groupEndFloor={mergeMeta.groupEndFloor}
                            groupTag={mergeMeta.groupTag}
                            groupVoteCount={mergeMeta.groupVoteCount}
                            isFirstNew={isFirstNew}
                            newCount={isFirstNew ? newPushCount : 0}
                            isNew={isNew}
                            isSelf={isSelfPush}
                            sameIpGroupIndex={sameIpGroupIndex}
                            isHighlighted={highlightedFloor === p.floor}
                            isUserHighlighted={rowHighlighted}
                            isUserHighlightActive={rowHighlightActive}
                            isOpInsertHighlighted={Boolean(
                              hasInlineReplies && isOpHighlighted && rowHighlighted,
                            )}
                            isOpInsertHighlightActive={Boolean(
                              hasInlineReplies && isOpHighlighted && rowHighlightActive,
                            )}
                            pushColorStyle={pushColorStyle}
                            canManageOwnComment={canManageOwnComment}
                            autoLoadImages={settings.autoLoadImages}
                            onSelectUser={handleSelectPushUser}
                            onFilterIp={handleToggleFilterIp}
                            onLongPressTouchEnd={handlePushLongPressTouchEnd}
                            onOpenLightbox={openLightboxByUrl}
                            onJumpToFloor={handlePreviewFloorRef}
                            onQuoteFloor={handleQuoteFloor}
                            floorPreviewTarget={
                              floorPreview?.fromFloor === p.floor ? floorPreviewTargetPush : null
                            }
                            floorPreviewInInlineReply={Boolean(
                              floorPreview?.fromFloor === p.floor && floorPreview?.inInlineReply,
                            )}
                            onJumpFromFloorPreview={handleJumpFromFloorPreview}
                            onCloseFloorPreview={handleCloseFloorPreview}
                            onEditComment={handleEditComment}
                            onDeleteComment={handleDeleteComment}
                          />
                        );
                      })}

                      {renderedPushes.length < filteredPushes.length && (
                        <div ref={pushMoreSentinelRef} className="p-3 text-center">
                          <button
                            type="button"
                            onClick={() => setVisiblePushLimit((n) => n + PUSH_BATCH_STEP)}
                            className="rounded-xl bg-[var(--bg-elevated)] px-4 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            載入更多推文（剩餘 {filteredPushes.length - renderedPushes.length} 則）
                          </button>
                        </div>
                      )}
                    </>
                  )}
                  </div>
                </div>

                {/* Single Unified Bottom Refresh & Live-Thread Card (tap or pull-up) */}
                <div
                  data-testid="live-bottom-footer"
                  data-pull-state={
                    isBottomRefreshing
                      ? 'refreshing'
                      : isPullUpReady
                        ? 'ready'
                        : isPullUpPulling
                          ? 'pulling'
                          : 'idle'
                  }
                  className={`no-touch-callout -mx-4 mt-3 flex select-none items-center justify-between gap-2 rounded-none border-x-0 border-y px-3 py-2 text-xs transition-colors duration-150 @[30rem]/reader:mx-0 @[30rem]/reader:rounded-xl @[30rem]/reader:border @[30rem]/reader:px-3.5 ${
                    isPullUpReady
                      ? 'border-emerald-500/45 bg-emerald-500/12 text-emerald-400'
                      : isPullUpPulling
                        ? 'border-emerald-500/30 bg-[var(--bg-surface)] text-[var(--text-primary)]'
                        : bbsSyncOfferActive
                          ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)]/30'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/80'
                  }`}
                >
                  <button
                    type="button"
                    onClick={handleFooterClick}
                    onPointerDown={handleFooterPointerDown}
                    onPointerMove={handleFooterPointerMove}
                    onPointerUp={handleFooterPointerEnd}
                    onPointerCancel={handleFooterPointerEnd}
                    onPointerLeave={handleFooterPointerEnd}
                    onContextMenu={(e) => {
                      if (canBbsTailSync) e.preventDefault();
                    }}
                    disabled={isBottomRefreshing}
                    aria-label="更新最新推文"
                    className="no-touch-callout flex min-h-[2.125rem] min-w-0 flex-1 select-none items-center gap-2 text-left transition active:scale-[0.99] disabled:opacity-75"
                  >
                    {bbsTailSyncing ? (
                      <>
                        <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-400" />
                        <span className="truncate font-medium text-[var(--text-secondary)]">
                          從 BBS 同步最新推文中…
                        </span>
                      </>
                    ) : isBottomRefreshing ? (
                      <>
                        <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-strong)]" />
                        <span className="truncate font-medium text-[var(--text-secondary)]">
                          更新推文中…
                        </span>
                      </>
                    ) : isPullUpReady ? (
                      <>
                        <RefreshCw
                          data-testid="bottom-refresh-icon"
                          style={{
                            transform: `rotate(${pullUpIconDeg}deg)`,
                            transition: pullUp.isDragging
                              ? 'none'
                              : 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
                          }}
                          className="h-3.5 w-3.5 shrink-0 text-emerald-400"
                        />
                        <span className="truncate font-semibold text-emerald-400">
                          放開載入最新推文
                        </span>
                      </>
                    ) : isPullUpPulling ? (
                      <>
                        <RefreshCw
                          data-testid="bottom-refresh-icon"
                          style={{
                            transform: `rotate(${pullUpIconDeg}deg)`,
                            transition: pullUp.isDragging
                              ? 'none'
                              : 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
                          }}
                          className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]"
                        />
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          繼續上拉更新推文
                        </span>
                      </>
                    ) : bbsSyncOfferActive ? (
                      <>
                        <RefreshCw
                          data-testid="bottom-refresh-icon"
                          className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]"
                        />
                        <span
                          data-testid="bbs-tail-sync-hint"
                          className="truncate font-medium text-[var(--accent-strong)]"
                        >
                          目前無新推文 · 再點或長按從 BBS 即時抓
                        </span>
                      </>
                    ) : bottomFeedback ? (
                      <>
                        {bottomFeedback.kind === 'new' ? (
                          <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                        ) : bottomFeedback.kind === 'error' ? (
                          <RefreshCw className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        )}
                        <span
                          className={`truncate ${
                            bottomFeedback.kind === 'new'
                              ? 'font-semibold text-emerald-400'
                              : bottomFeedback.kind === 'error'
                                ? 'font-medium text-rose-400'
                                : 'text-[var(--text-muted)]'
                          }`}
                        >
                          {bottomFeedback.text}
                        </span>
                      </>
                    ) : (
                      <>
                        <RefreshCw
                          data-testid="bottom-refresh-icon"
                          className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                        />
                        <span className="truncate text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                          點擊或上拉更新推文
                        </span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleToggleLiveMode();
                    }}
                    onTouchStart={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                    aria-pressed={liveMode}
                    aria-label={liveMode ? '關閉 Live 自動更新' : '開啟 Live 自動更新'}
                    title="開啟後即時推播最新推文"
                    className={`inline-flex min-h-[2.25rem] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-medium transition active:scale-95 ${
                      liveMode
                        ? 'bg-emerald-500/12 font-semibold text-emerald-400'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {liveMode ? (
                      <span className="relative flex h-2 w-2 shrink-0">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                      </span>
                    ) : (
                      <Radio className="h-3.5 w-3.5 opacity-75" />
                    )}
                    <span>Live</span>
                  </button>
                </div>
              </section>
            </article>
          )}
        </div>
        </ScrollAnchorContext.Provider>

        {/* Floating Pills above QuickPushBar (Floor Return + Live-Mode New Pushes) */}
        {!requiresOver18 &&
          article &&
          !isCurrentArticleHidden &&
          (floorJumpStack.length > 0 || (liveMode && livePausedNewCount > 0)) && (
            <div className="pointer-events-none relative z-20 flex justify-center">
              <div className="pointer-events-none absolute bottom-2.5 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center justify-center gap-2">
                {floorJumpStack.length > 0 && (
                  <div
                    data-testid="floor-return-pill"
                    className="minptt-pill-in pointer-events-auto inline-flex min-h-[2.25rem] items-center overflow-hidden rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)]/95 text-xs font-semibold text-[var(--text-primary)] shadow-lg backdrop-blur-md"
                  >
                    <button
                      type="button"
                      data-testid="floor-return-btn"
                      onClick={handleReturnFromFloorJump}
                      className="inline-flex min-h-[2.25rem] items-center gap-1.5 whitespace-nowrap pl-3 pr-2 py-1.5 transition active:scale-95 hover:bg-[var(--bg-hover)]"
                    >
                      <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-[var(--accent-strong)]" />
                      <span>返回 {floorJumpStack[floorJumpStack.length - 1]}F</span>
                    </button>
                    <button
                      type="button"
                      data-testid="floor-return-dismiss"
                      aria-label="關閉返回樓層提示"
                      onClick={() => {
                        floorJumpStackRef.current = [];
                        setFloorJumpStack([]);
                      }}
                      className="flex h-9 w-8 shrink-0 items-center justify-center border-l border-[var(--border-subtle)] text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}
                {liveMode && livePausedNewCount > 0 && (
                  <button
                    type="button"
                    data-testid="live-paused-new-pushes-pill"
                    onClick={handleResumeLiveFollow}
                    className="minptt-pill-in pointer-events-auto inline-flex min-h-[2.25rem] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-500/40 bg-[var(--bg-surface)]/95 px-3.5 py-1.5 text-xs font-semibold text-emerald-400 shadow-lg backdrop-blur-md transition active:scale-95 hover:bg-emerald-500/15"
                  >
                    <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
                      <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                      <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                    </span>
                    <span>↓ {livePausedNewCount} 則新推文</span>
                  </button>
                )}
              </div>
            </div>
          )}

        {/* Sticky Bottom Memoized Quick Push & Auto-Split Action Bar */}
        {!requiresOver18 && article && !isCurrentArticleHidden && (
          <QuickPushBar
            ref={quickPushRef}
            key={articleKey}
            board={article.board}
            articleId={article.id}
            aid={article.aid}
            articleKey={articleKey}
            authorId={article.authorId}
            commentMode={article.commentMode}
            pushColorStyle={pushColorStyle}
            readerDockSide={readerDockSide}
            readerWidthClass={readerWidthClass}
            preferCompactDock={preferCompactDock}
            isVisible={
              isVisible &&
              lightboxIdx === null &&
              !pushUserSheet &&
              !showMoreMenu &&
              !showAuthorMenu &&
              !showRatingDetails &&
              !reportTarget &&
              copyFallbackText === null
            }
            onOpenLogin={onOpenLogin}
            onScrollTop={handleScrollTop}
            onScrollToPushes={handleScrollToPushes}
            onScrollToLatest={handleScrollToLatestPushes}
            mobileRefreshLoading={loading || bottomRefreshing}
            mobileMoreOpen={showMoreMenu}
            mobileJump={mobileJump}
            onMobileRefresh={handleMobileRefresh}
            onMobileToggleMore={handleToggleBottomMoreMenu}
            onPushingChange={setIsPushing}
            onPushCommitted={handlePushCommitted}
          />
        )}
      </div>

      {/* Article More Actions Bottom Sheet (compact dock) / Anchored Popover Sheet (wide header) */}
      {article && showMoreMenu && (() => {
        const isPopover = moreMenuAnchor !== 'bottom';
        const moreItemDensity = isPopover
          ? 'min-h-[2.375rem] gap-2.5 py-2 text-xs'
          : 'min-h-[2.75rem] gap-3 py-2.5 text-sm';
        const moreDividerSpace = isPopover ? 'space-y-0.5' : 'space-y-1';
        return (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="文章更多功能"
          data-anchor={moreMenuAnchor}
          className={`fixed inset-x-0 top-0 keyboard-inset-overlay z-50 flex ${
            moreMenuAnchor === 'bottom'
              ? 'pt-safe pl-safe pr-safe items-end justify-center'
              : 'items-start justify-end pt-[calc(max(env(safe-area-inset-top,0px),var(--ios-duo-top-clearance,0px))+3.5rem)] pr-[calc(env(safe-area-inset-right,0px)+0.75rem)] pl-[max(0.75rem,env(safe-area-inset-left,0px))] pb-[max(0.75rem,var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))]'
          }`}
          onClick={closeMoreMenu}
        >
          <div
            aria-hidden="true"
            style={moreMenuSwipe.backdropStyle}
            className={`minptt-fade-in pointer-events-none absolute inset-0 ${
              moreMenuAnchor === 'bottom'
                ? 'bg-black/60 backdrop-blur-xs'
                : 'bg-black/15 backdrop-blur-none'
            }`}
          />
          <div
            ref={moreMenuSwipe.sheetRef}
            style={moreMenuSwipe.sheetStyle}
            onClick={(e) => e.stopPropagation()}
            className={`no-touch-callout minptt-sheet-up relative z-10 flex max-h-[85dvh] select-none flex-col border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl ${
              moreMenuAnchor === 'bottom'
                ? 'pb-sheet-safe w-full max-w-md rounded-t-3xl border-t px-4'
                : 'minptt-popover-desktop w-64 origin-top-right rounded-2xl border p-1.5'
            }`}
          >
            {moreMenuAnchor === 'bottom' && (
              <>
                <div
                  {...moreMenuSwipe.handleProps}
                  data-sheet-grabber="true"
                  className="-mx-4 flex shrink-0 cursor-grab items-center justify-center py-3 touch-none active:cursor-grabbing"
                >
                  <div className="h-1 w-10 rounded-full bg-[var(--border-strong)]" />
                </div>

                <div
                  {...moreMenuSwipe.handleProps}
                  className="flex shrink-0 cursor-grab items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5 select-none active:cursor-grabbing"
                >
                  <div className="min-w-0">
                    <h2 className="truncate text-sm font-bold text-[var(--text-primary)]">
                      更多功能
                    </h2>
                    <p className="truncate text-[0.75rem] text-[var(--text-muted)]">
                      {article.board}
                      {article.aid ? ` · ${article.aid}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={deletingArticle}
                    onClick={closeMoreMenu}
                    aria-label="關閉更多功能選單"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </>
            )}

            <div
              ref={moreMenuSwipe.scrollRef}
              className={
                moreMenuAnchor === 'bottom'
                  ? 'mt-2 flex-1 space-y-1 overflow-y-auto overscroll-contain pb-3'
                  : 'flex-1 space-y-0.5 overflow-y-auto overscroll-contain'
              }
            >
              {onComposeReply && article.aid && (
                <button
                  type="button"
                  disabled={deletingArticle}
                  onClick={() => {
                    closeMoreMenu();
                    onComposeReply(article);
                  }}
                  className={`flex w-full items-center rounded-xl px-3 text-left font-semibold text-[var(--accent-strong)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
                >
                  <Reply className="h-4 w-4 shrink-0" />
                  回覆此篇文章
                </button>
              )}
              {!article.id.startsWith('optimistic-') && (
                <button
                  type="button"
                  data-testid="reader-more-toggle-track"
                  disabled={deletingArticle}
                  onClick={() => {
                    const maxFloor = extractMaxPushFloor(article.pushes);
                    const myFloors = reconcileMyFloorsWithDetail(
                      [],
                      article.pushes,
                      trackedUserLower,
                    );
                    const res = trackedThreadsStore.toggleManual(trackedOwnerKey, {
                      board: article.board,
                      articleId: article.id,
                      title: article.title,
                      author: articleOwnerId || article.author,
                      date: article.date,
                      lastSeenFloor: maxFloor,
                      latestKnownFloor: maxFloor,
                      myFloors,
                    });
                    closeMoreMenu();
                    if (res.thread || !res.tracked) {
                      notifyReader('ok', res.tracked ? '已加入推文追蹤' : '已取消追蹤');
                    }
                  }}
                  className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
                >
                  {currentTrackedThread ? (
                    <>
                      <BellOff className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                      取消追蹤推文
                    </>
                  ) : (
                    <>
                      <Bell className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                      追蹤推文
                    </>
                  )}
                </button>
              )}
              {myLastFloor !== null && (
                <button
                  type="button"
                  data-testid="reader-more-jump-my-last"
                  disabled={deletingArticle}
                  onClick={() => {
                    const floor = myLastFloor;
                    closeMoreMenu();
                    handleJumpToFloor(floor);
                  }}
                  className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
                >
                  <MessageSquare className="h-4 w-4 shrink-0 text-sky-400" />
                  跳至我的最後留言 ({myLastFloor}F)
                </button>
              )}
              <button
                type="button"
                data-testid="reader-more-bookmark"
                disabled={deletingArticle}
                onClick={() => {
                  handleToggleBookmark(true);
                  closeMoreMenu();
                }}
                className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
              >
                <Bookmark
                  className={`h-4 w-4 shrink-0 ${
                    bookmarked ? 'fill-current text-amber-400' : 'text-[var(--text-secondary)]'
                  }`}
                />
                {bookmarked ? '取消收藏' : '收藏文章'}
              </button>
              <button
                type="button"
                data-testid="reader-more-share"
                disabled={deletingArticle}
                onClick={() => {
                  void handleShareArticle();
                  closeMoreMenu();
                }}
                className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
              >
                <Share2 className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                分享文章
              </button>
              {article.cleanTitle && (
                <button
                  type="button"
                  disabled={deletingArticle}
                  onClick={() => {
                    closeMoreMenu();
                    onSearchInBoard(`thread:${article.cleanTitle}`, article.board);
                  }}
                  className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
                >
                  <Layers className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                  搜尋同標題串
                </button>
              )}
              {article.media.length > 0 && (
                <button
                  type="button"
                  disabled={deletingArticle}
                  onClick={() => {
                    closeMoreMenu();
                    setLightboxIdx(0);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${isPopover ? 'min-h-[2.375rem] py-2 text-xs' : 'min-h-[2.75rem] py-2.5 text-sm'}`}
                >
                  <span className={`flex items-center ${isPopover ? 'gap-2.5' : 'gap-3'}`}>
                    <ImageIcon className="h-4 w-4 shrink-0 text-sky-400" />
                    整篇相冊
                  </span>
                  <span className="font-mono-num rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[0.6875rem] text-[var(--text-secondary)]">
                    {article.media.length}
                  </span>
                </button>
              )}
              <button
                type="button"
                disabled={deletingArticle}
                onClick={() => {
                  closeMoreMenu();
                  handleToggleBoardMode();
                }}
                className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
              >
                <Monitor className="h-4 w-4 shrink-0 text-emerald-400" />
                {boardMode ? '切換閱讀模式' : '切換看板模式（80 欄）'}
              </button>
              <button
                type="button"
                disabled={deletingArticle}
                onClick={() => {
                  closeMoreMenu();
                  clearPostPushTimers();
                  onRefresh();
                }}
                className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
              >
                <RefreshCw
                  className={`h-4 w-4 shrink-0 text-[var(--text-secondary)] ${loading ? 'animate-spin' : ''}`}
                />
                重新整理推文
              </button>
              <button
                type="button"
                disabled={deletingArticle}
                onClick={() => {
                  closeMoreMenu();
                  void openExternalUrl(article.url);
                }}
                className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
              >
                <ExternalLink className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                在瀏覽器開啟原文
              </button>
              {article.aid && (
                <button
                  type="button"
                  disabled={deletingArticle}
                  onClick={() => {
                    void handleCopyAid();
                    closeMoreMenu();
                  }}
                  className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
                >
                  <Copy className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                  複製代碼 ({article.aid})
                </button>
              )}
              {!canManageCurrentArticle && (
                <div className={`mt-1 border-t border-[var(--border-subtle)] pt-1 ${moreDividerSpace}`}>
                  {article.authorId &&
                    !(
                      signedInUserLower &&
                      article.authorId.toLowerCase() === signedInUserLower
                    ) && (
                      <button
                        type="button"
                        data-testid="reader-more-block-author"
                        disabled={deletingArticle}
                        onClick={() => {
                          const authorId = article.authorId;
                          closeMoreMenu();
                          if (isBlockedAuthor(authorId)) {
                            removeBlockedAuthor(authorId);
                          } else {
                            addBlockedAuthor(authorId);
                            const authorLower = authorId.toLowerCase();
                            if (filterUserId?.toLowerCase() === authorLower) setFilterUserId(null);
                            if (highlightUserId?.toLowerCase() === authorLower) {
                              setHighlightUserId(null);
                              setHighlightCursor(0);
                            }
                          }
                        }}
                        className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10 disabled:opacity-45 ${moreItemDensity}`}
                      >
                        <Ban className="h-4 w-4 shrink-0" />
                        {isBlockedAuthor(article.authorId)
                          ? `將 ${article.authorId} 移出黑名單`
                          : `封鎖作者 (${article.authorId})`}
                      </button>
                    )}
                  <button
                    type="button"
                    data-testid="reader-more-report"
                    disabled={deletingArticle}
                    onClick={() => {
                      closeMoreMenu();
                      setReportTarget({
                        kind: 'article',
                        board: article.board,
                        articleId: article.id,
                        aid: article.aid || undefined,
                        title: article.title,
                        authorId: article.authorId || undefined,
                        url: article.url,
                      });
                    }}
                    className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10 disabled:opacity-45 ${moreItemDensity}`}
                  >
                    <Flag className="h-4 w-4 shrink-0" />
                    檢舉／隱藏此文章
                  </button>
                </div>
              )}
              {canManageCurrentArticle && article.aid && (
                <div className={`mt-1 border-t border-[var(--border-subtle)] pt-1 ${moreDividerSpace}`}>
                  {!confirmDeleteArticle && (
                    <button
                      type="button"
                      disabled={deletingArticle}
                      onClick={() => {
                        closeMoreMenu();
                        onEditArticle?.(article);
                      }}
                      className={`flex w-full items-center rounded-xl px-3 text-left font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45 ${moreItemDensity}`}
                    >
                      <Pencil className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                      編輯文章
                    </button>
                  )}
                  {!confirmDeleteArticle ? (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteArticle(true);
                        setDeleteArticleError(null);
                      }}
                      className={`flex w-full items-center rounded-xl px-3 text-left font-semibold text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10 ${moreItemDensity}`}
                    >
                      <Trash2 className="h-4 w-4 shrink-0" />
                      刪除文章
                    </button>
                  ) : (
                    <div className={`rounded-xl border border-rose-500/30 bg-rose-500/10 ${isPopover ? 'p-2.5' : 'p-3'}`}>
                      <p className={`font-semibold text-rose-300 ${isPopover ? 'text-xs' : 'text-sm'}`}>
                        確定要永久刪除這篇文章？
                      </p>
                      {deleteArticleError && (
                        <p className={`mt-1 leading-snug text-rose-300 ${isPopover ? 'text-[0.6875rem]' : 'text-xs'}`}>
                          {deleteArticleError}
                        </p>
                      )}
                      <div className={`flex items-center ${isPopover ? 'mt-2 gap-1.5' : 'mt-2.5 gap-2'}`}>
                        <button
                          type="button"
                          disabled={deletingArticle}
                          onClick={() => {
                            setConfirmDeleteArticle(false);
                            setDeleteArticleError(null);
                          }}
                          className={`flex flex-1 items-center justify-center bg-[var(--bg-elevated)] px-2 font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-45 ${isPopover ? 'h-9 rounded-lg text-xs' : 'h-10 rounded-xl text-sm'}`}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={deletingArticle}
                          onClick={() => void handleConfirmDeleteArticle()}
                          className={`inline-flex flex-1 items-center justify-center gap-1 bg-rose-600 px-2 font-bold text-white transition active:scale-95 hover:brightness-110 disabled:opacity-60 ${isPopover ? 'h-9 rounded-lg text-xs' : 'h-10 rounded-xl text-sm'}`}
                        >
                          {deletingArticle ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              {!bbs.isAuthenticated ? '等待自動重連…' : '刪除文章中…'}
                            </>
                          ) : (
                            '確認刪除'
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
        );
      })()}

      {/* Author Action Bottom Sheet */}
      {article && showAuthorMenu && article.authorId && (
        <BottomSheet ariaLabel="作者快捷選單" onClose={closeAuthorMenu} swipe={authorMenuSwipe}>

            <div
              {...authorMenuSwipe.handleProps}
              className="flex shrink-0 cursor-grab items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 select-none active:cursor-grabbing"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-base font-bold text-[var(--text-primary)]">
                    {article.authorId}
                  </span>
                  <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[0.625rem] font-bold text-[var(--accent-strong)]">
                    原PO
                  </span>
                </div>
                {article.author && article.author !== article.authorId && (
                  <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">{article.author}</p>
                )}
              </div>
              <button
                type="button"
                onClick={closeAuthorMenu}
                aria-label="關閉作者選單"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div
              ref={authorMenuSwipe.scrollRef}
              className="mt-2.5 flex-1 space-y-1 overflow-y-auto overscroll-contain pb-3 sm:pb-0"
            >
              <button
                type="button"
                onClick={() => {
                  closeAuthorMenu();
                  onSearchInBoard(`author:${article.authorId}`, article.board);
                }}
                className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
              >
                <User className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                搜尋同作者在本板文章
              </button>
              <button
                type="button"
                onClick={() => {
                  closeAuthorMenu();
                  setFilterIp(null);
                  setFilterUserId(article.authorId);
                  setHighlightUserId(null);
                  setHighlightCursor(0);
                  handleScrollToPushes();
                }}
                className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
              >
                <MessageSquare className="h-4 w-4 shrink-0 text-sky-400" />
                只看原 PO 推文
              </button>
              {onSendMailToUser && (
                <button
                  type="button"
                  onClick={() => {
                    closeAuthorMenu();
                    onSendMailToUser(article.authorId, `Re: ${article.title}`);
                  }}
                  className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
                >
                  <Mail className="h-4 w-4 shrink-0 text-emerald-400" />
                  寄站內信給原 PO
                </button>
              )}
              {!(
                signedInUserLower &&
                article.authorId.toLowerCase() === signedInUserLower
              ) && (
                <button
                  type="button"
                  onClick={() => {
                    closeAuthorMenu();
                    if (isBlockedAuthor(article.authorId)) {
                      removeBlockedAuthor(article.authorId);
                    } else {
                      addBlockedAuthor(article.authorId);
                      const authorLower = article.authorId.toLowerCase();
                      if (filterUserId?.toLowerCase() === authorLower) setFilterUserId(null);
                      if (highlightUserId?.toLowerCase() === authorLower) {
                        setHighlightUserId(null);
                        setHighlightCursor(0);
                      }
                    }
                  }}
                  className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10"
                >
                  <Ban className="h-4 w-4 shrink-0" />
                  {isBlockedAuthor(article.authorId)
                    ? `將 ${article.authorId} 移出黑名單`
                    : `加入黑名單 (${article.authorId})`}
                </button>
              )}
            </div>
        </BottomSheet>
      )}

      {/* Push User Action Bottom Sheet */}
      {article && pushUserSheet && (
        <BottomSheet
          ariaLabel={`${pushUserSheet.userId} 操作選單`}
          onClose={closePushUserSheet}
          swipe={pushUserSwipe}
        >

            <div
              {...pushUserSwipe.handleProps}
              className="flex shrink-0 cursor-grab items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 select-none active:cursor-grabbing"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-base font-bold text-[var(--text-primary)]">
                    {pushUserSheet.userId}
                  </span>
                  {pushUserSheet.isOp && (
                    <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[0.625rem] font-bold text-[var(--accent-strong)]">
                      原PO
                    </span>
                  )}
                  {signedInUserLower &&
                    !isDemoMode() &&
                    pushUserSheet.userId.toLowerCase() === signedInUserLower && (
                      <span
                        data-testid="push-sheet-self-badge"
                        className={PUSH_SELF_BADGE_CLASS}
                      >
                        我
                      </span>
                    )}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.75rem] text-[var(--text-muted)]">
                  {pushUserSheet.pushFloor !== undefined && pushUserSheet.pushFloor > 0 && (
                    <span className="font-mono-num font-semibold text-[var(--text-secondary)]">
                      {pushUserSheet.pushFloor}F
                    </span>
                  )}
                  {pushUserStats && (
                    <span>
                      本篇 {pushUserStats.total} 則（推 {pushUserStats.push} · 噓 {pushUserStats.boo} · → {pushUserStats.arrow}）
                    </span>
                  )}
                  {pushUserSheet.ip && (
                    <span className="font-mono-num text-[var(--text-muted)]">{pushUserSheet.ip}</span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={closePushUserSheet}
                aria-label="關閉 ID 選單"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div
              ref={pushUserSwipe.scrollRef}
              className="mt-2.5 flex-1 space-y-1 overflow-y-auto overscroll-contain pb-3 sm:pb-0"
            >
              <button
                type="button"
                onClick={() => {
                  const target = pushUserSheet;
                  handleToggleHighlightUser(target);
                  closePushUserSheet();
                }}
                className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
              >
                <Highlighter className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                {highlightUserId === pushUserSheet.userId
                  ? '取消凸顯此 ID 推文'
                  : '凸顯此 ID 推文（保留上下文）'}
              </button>

              <button
                type="button"
                onClick={() => {
                  const next = filterUserId === pushUserSheet.userId ? null : pushUserSheet.userId;
                  setFilterIp(null);
                  setFilterUserId(next);
                  if (next) {
                    setHighlightUserId(null);
                    setHighlightCursor(0);
                  }
                  closePushUserSheet();
                  if (next) {
                    handleScrollToPushes();
                  }
                }}
                className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
              >
                <MessageSquare className="h-4 w-4 shrink-0 text-sky-400" />
                {filterUserId === pushUserSheet.userId
                  ? '取消篩選，顯示本篇全部推文'
                  : '只看此 ID 在本篇的所有推文'}
              </button>

              {(() => {
                const sheetIp = pushUserSheet.ip?.trim();
                const ipGroup =
                  sheetIp && sameIpGroups.size > 0
                    ? sameIpGroups.get(sheetIp.toLowerCase())
                    : undefined;
                if (!sheetIp || !ipGroup) return null;
                const peerIds = ipGroup.userIds.filter(
                  (id) => id.toLowerCase() !== pushUserSheet.userId.toLowerCase(),
                );
                const isFilteringThisIp = filterIp?.toLowerCase() === sheetIp.toLowerCase();
                return (
                  <>
                    <button
                      type="button"
                      data-testid="push-sheet-filter-ip"
                      onClick={() => {
                        const willFilter = !isFilteringThisIp;
                        handleToggleFilterIp(sheetIp);
                        closePushUserSheet();
                        if (willFilter) {
                          handleScrollToPushes();
                        }
                      }}
                      className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
                    >
                      <Globe className="h-4 w-4 shrink-0 text-amber-400" />
                      {isFilteringThisIp
                        ? '取消同 IP 篩選，顯示全部推文'
                        : `只看同 IP（IP#${ipGroup.index}）推文`}
                    </button>
                    {peerIds.length > 0 && (
                      <div
                        data-testid="push-sheet-same-ip-peers"
                        className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/45 px-3 py-2 text-[0.75rem]"
                      >
                        <div className="text-[0.6875rem] text-[var(--text-muted)]">
                          同 IP 的其他 ID（共用網路亦可能相同）
                        </div>
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {peerIds.map((peerId) => (
                            <button
                              key={peerId}
                              type="button"
                              onClick={() => {
                                const peerTarget = mergedPushes.find(
                                  (item) => item.userId.toLowerCase() === peerId.toLowerCase(),
                                );
                                closePushUserSheet();
                                if (peerTarget) {
                                  handleToggleHighlightUser({
                                    userId: peerTarget.userId,
                                    isOp: peerTarget.isOp,
                                    pushFloor: peerTarget.floor,
                                    pushIndex: -1,
                                    pushKey: `${articleKey}-${peerTarget.floor}`,
                                  });
                                }
                              }}
                              className="rounded-md bg-[var(--bg-surface)] px-2 py-0.5 text-[0.6875rem] font-semibold text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)] transition hover:ring-[var(--accent)]/50 active:scale-95"
                            >
                              {peerId}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}

              {pushUserSheet.pushContent !== undefined && pushUserMergedGroup ? (
                <>
                  <button
                    type="button"
                    data-testid="push-sheet-copy-group"
                    onClick={() => {
                      const items = pushUserMergedGroup.items;
                      closePushUserSheet();
                      void handleCopyPushGroup(items);
                    }}
                    className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
                  >
                    <Copy className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                    <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                      <span>複製整段推文</span>
                      <span className="font-mono-num shrink-0 text-xs text-[var(--text-muted)]">
                        {formatPushFloorLabel(
                          pushUserMergedGroup.startFloor,
                          pushUserMergedGroup.endFloor,
                        )}{' '}
                        · {pushUserMergedGroup.items.length} 則
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="push-sheet-copy-single"
                    onClick={() => {
                      const target = pushUserSheet;
                      closePushUserSheet();
                      void handleCopyPush(target);
                    }}
                    className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-secondary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Copy className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                    <span>
                      僅複製此行
                      {pushUserSheet.pushFloor !== undefined && pushUserSheet.pushFloor > 0
                        ? `（${pushUserSheet.pushFloor}F）`
                        : ''}
                    </span>
                  </button>
                </>
              ) : (
                pushUserSheet.pushContent !== undefined && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = pushUserSheet;
                      closePushUserSheet();
                      void handleCopyPush(target);
                    }}
                    className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
                  >
                    <Copy className="h-4 w-4 shrink-0 text-[var(--text-secondary)]" />
                    複製這則推文
                  </button>
                )
              )}

              {pushUserSheet.pushFloor !== undefined && pushUserSheet.pushFloor > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const floor = pushUserSheet.pushFloor!;
                    closePushUserSheet();
                    handleQuoteFloor(floor);
                  }}
                  className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
                >
                  <Reply className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                  引用 &gt;&gt;{pushUserSheet.pushFloor} 回覆
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  const uid = pushUserSheet.userId;
                  closePushUserSheet();
                  onSearchInBoard(`author:${uid}`, article.board);
                }}
                className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
              >
                <Search className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                搜尋此作者在 {article.board} 板的文章
              </button>

              {onSendMailToUser && (
                <button
                  type="button"
                  onClick={() => {
                    const uid = pushUserSheet.userId;
                    closePushUserSheet();
                    onSendMailToUser(uid, `Re: ${article.title}`);
                  }}
                  className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]"
                >
                  <Mail className="h-4 w-4 shrink-0 text-emerald-400" />
                  寄站內信給 {pushUserSheet.userId}
                </button>
              )}

              {!(
                signedInUserLower &&
                pushUserSheet.userId.toLowerCase() === signedInUserLower
              ) && (
                <>
                  {pushUserSheet.pushFloor !== undefined && pushUserSheet.pushFloor > 0 && (
                    <button
                      type="button"
                      data-testid="push-sheet-report"
                      onClick={() => {
                        const targetFloor = pushUserSheet.pushFloor!;
                        const targetUser = pushUserSheet.userId;
                        const targetSnippet = pushUserSheet.pushContent;
                        closePushUserSheet();
                        setReportTarget({
                          kind: 'push',
                          board: article.board,
                          articleId: article.id,
                          aid: article.aid || undefined,
                          title: article.title,
                          authorId: targetUser,
                          floor: targetFloor,
                          snippet: targetSnippet,
                          url: article.url,
                        });
                      }}
                      className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10"
                    >
                      <Flag className="h-4 w-4 shrink-0" />
                      檢舉／隱藏此推文
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const uid = pushUserSheet.userId;
                      if (isBlockedAuthor(uid)) {
                        removeBlockedAuthor(uid);
                      } else {
                        addBlockedAuthor(uid);
                        const uidLower = uid.toLowerCase();
                        if (filterUserId?.toLowerCase() === uidLower) setFilterUserId(null);
                        if (highlightUserId?.toLowerCase() === uidLower) {
                          setHighlightUserId(null);
                          setHighlightCursor(0);
                        }
                      }
                      closePushUserSheet();
                    }}
                    className="flex min-h-[2.75rem] w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10"
                  >
                    <Ban className="h-4 w-4 shrink-0" />
                    {isBlockedAuthor(pushUserSheet.userId)
                      ? `將 ${pushUserSheet.userId} 移出黑名單`
                      : `封鎖 ${pushUserSheet.userId}（隱藏其文章與推文）`}
                  </button>
                </>
              )}
            </div>
        </BottomSheet>
      )}

      {/* Article Rating Details Bottom Sheet / Modal */}
      {article && showRatingDetails && (
        <BottomSheet
          ariaLabel="評分明細"
          testId="rating-details-modal"
          onClose={closeRatingDetails}
          swipe={ratingDetailsSwipe}
        >

            <div
              {...ratingDetailsSwipe.handleProps}
              className="flex shrink-0 cursor-grab items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 select-none active:cursor-grabbing"
            >
              <div className="min-w-0">
                <h2 className="truncate text-base font-bold text-[var(--text-primary)]">
                  評分明細
                </h2>
                <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                  {article.board}
                  {article.aid ? ` · ${article.aid}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={closeRatingDetails}
                aria-label="關閉評分明細"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div
              ref={ratingDetailsSwipe.scrollRef}
              className="mt-3 flex-1 overflow-y-auto overscroll-contain pb-3 sm:pb-0"
            >
              {ratingDetailsLoading ? (
                <div className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--text-secondary)]">
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-strong)]" />
                  <span>載入評分明細中…</span>
                </div>
              ) : ratingDetailsError ? (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-center text-xs text-rose-300">
                  <p>{ratingDetailsError}</p>
                  <button
                    type="button"
                    onClick={() => void handleOpenRatingDetails()}
                    className="mt-3 rounded-lg bg-rose-500/20 px-3 py-1.5 font-semibold hover:bg-rose-500/30"
                  >
                    重試
                  </button>
                </div>
              ) : ratingDetailsData ? (
                (() => {
                  const summary = ratingDetailsData.summary ?? {
                    upvotes: ratingDetailsData.items.filter((i) => i.score > 0).length,
                    downvotes: ratingDetailsData.items.filter((i) => i.score < 0).length,
                    score: ratingDetailsData.items.reduce((acc, i) => acc + i.score, 0),
                  };
                  return (
                    <>
                      <div
                        data-testid="rating-details-summary"
                        className="mb-3 grid grid-cols-3 gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-2.5 text-center"
                      >
                        <div>
                          <div className="text-xs text-[var(--text-muted)]">推</div>
                          <div className="font-mono-num mt-0.5 text-sm font-bold text-emerald-400">
                            {summary.upvotes}
                          </div>
                        </div>
                        <div>
                          <div className="text-xs text-[var(--text-muted)]">噓</div>
                          <div className="font-mono-num mt-0.5 text-sm font-bold text-rose-400">
                            {summary.downvotes}
                          </div>
                        </div>
                        <div>
                          <div className="text-xs text-[var(--text-muted)]">淨分</div>
                          <div
                            className={`font-mono-num mt-0.5 text-sm font-bold ${
                              summary.score > 0
                                ? 'text-emerald-400'
                                : summary.score < 0
                                  ? 'text-rose-400'
                                  : 'text-[var(--text-primary)]'
                            }`}
                          >
                            {summary.score > 0 ? `+${summary.score}` : summary.score}
                          </div>
                        </div>
                      </div>

                      {ratingDetailsData.items.length === 0 ? (
                        <div className="py-8 text-center text-xs text-[var(--text-muted)]">
                          目前尚無評分紀錄
                        </div>
                      ) : (
                        <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)]">
                          {ratingDetailsData.items.map((item) => (
                            <div
                              key={`${item.index}-${item.userId}-${item.timestamp}`}
                              className="flex items-center gap-2 px-3 py-2 text-xs"
                            >
                              <span
                                className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[0.6875rem] font-bold ${
                                  item.score > 0
                                    ? 'bg-emerald-500/15 text-emerald-400'
                                    : item.score < 0
                                      ? 'bg-rose-500/15 text-rose-400'
                                      : 'bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                                }`}
                              >
                                {item.score > 0 ? '推' : item.score < 0 ? '噓' : '0'}
                              </span>
                              <span className="min-w-0 flex-1 truncate font-semibold text-[var(--text-primary)]">
                                {item.userId}
                              </span>
                              {item.ip && (
                                <span className="font-mono-num hidden text-[0.65625rem] text-[var(--text-muted)] sm:inline">
                                  {item.ip}
                                </span>
                              )}
                              <span className="font-mono-num shrink-0 text-[0.65625rem] text-[var(--text-muted)]">
                                {item.timestamp}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  );
                })()
              ) : null}
            </div>
        </BottomSheet>
      )}

      {/* Full-Screen Media Album Lightbox */}
      {!requiresOver18 && article && lightboxIdx !== null && article.media.length > 0 && (
        <ImageLightbox
          key={articleKey}
          media={article.media}
          initialIndex={lightboxIdx}
          onClose={() => setLightboxIdx(null)}
          onJumpToFloor={handleJumpToFloor}
        />
      )}

      {/* Report / Hide Objectionable Content Modal (App Store Guideline 1.2) */}
      <ReportContentModal
        target={isVisible ? reportTarget : null}
        canBlockAuthor={Boolean(
          reportTarget?.authorId &&
            !(
              signedInUserLower &&
              reportTarget.authorId.toLowerCase() === signedInUserLower
            ),
        )}
        authorAlreadyBlocked={Boolean(
          reportTarget?.authorId && isBlockedAuthor(reportTarget.authorId),
        )}
        onConfirm={({ alsoBlockAuthor }) => {
          if (!reportTarget) return;
          if (reportTarget.kind === 'push' && reportTarget.floor) {
            hidePush(reportTarget.board, reportTarget.articleId, reportTarget.floor);
          } else {
            hideArticle(reportTarget.board, reportTarget.articleId);
          }
          if (alsoBlockAuthor && reportTarget.authorId) {
            addBlockedAuthor(reportTarget.authorId);
            const authorLower = reportTarget.authorId.toLowerCase();
            if (filterUserId?.toLowerCase() === authorLower) setFilterUserId(null);
            if (highlightUserId?.toLowerCase() === authorLower) {
              setHighlightUserId(null);
              setHighlightCursor(0);
            }
          }
        }}
        onClose={() => setReportTarget(null)}
      />

      {/* Standalone toast fallback when rendered outside app-level ToastProvider */}
      <ToastHost standaloneScope={readerToastScope} />

      {/* Manual-copy fallback dialog for non-HTTPS / clipboard-restricted browsers */}
      {copyFallbackText !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="手動複製文字"
          className="fixed inset-x-0 top-0 keyboard-inset-overlay pt-safe pl-safe pr-safe pb-sheet-safe z-50 flex items-end justify-center bg-black/60 sm:items-center sm:pt-[max(1rem,env(safe-area-inset-top,0px))] sm:pb-[max(1rem,var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))] sm:pl-[max(1rem,env(safe-area-inset-left,0px))] sm:pr-[max(1rem,env(safe-area-inset-right,0px))]"
          onClick={() => setCopyFallbackText(null)}
        >
          <div
            className="mx-4 w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 shadow-2xl sm:mx-0"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-[0.9375rem] font-semibold text-[var(--text-primary)]">
              手動複製文字
            </h3>
            <p className="mt-1 text-[0.75rem] text-[var(--text-muted)]">
              目前環境不支援自動複製，請長按或全選下方文字複製。
            </p>
            <textarea
              readOnly
              rows={Math.min(8, Math.max(3, copyFallbackText.split('\n').length + 1))}
              value={copyFallbackText}
              onFocus={(e) => e.currentTarget.select()}
              className="mt-3 w-full select-text rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-2.5 text-[0.875rem] leading-relaxed text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
            <div className="mt-3 flex justify-end">
              <button
                type="button"
                onClick={() => setCopyFallbackText(null)}
                className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-[0.8125rem] font-medium text-[var(--accent-fg)]"
              >
                關閉
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

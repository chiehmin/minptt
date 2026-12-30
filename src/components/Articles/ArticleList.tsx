import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  Ban,
  Bell,
  BellOff,
  Bookmark,
  CheckCheck,
  ChevronDown,
  CornerDownRight,
  EyeOff,
  Flag,
  Flame,
  Layers,
  Loader2,
  Pencil,
  PenSquare,
  Pin,
  RefreshCw,
  Search,
  Share2,
  ShieldAlert,
  Star,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type {
  ArticleSummary,
  BoardInfo,
  HotArticleItem,
  HotArticlesMode,
  HotTimeWindow,
} from '../../../shared/types';
import { HOT_ARTICLES_BOARD } from '../../../shared/types';
import {
  articleIdToAid,
  isValidArticleId,
  parseArticleJumpTarget,
  parseArticleTimestamp,
} from '../../../shared/aid';
import { formatRelativeAge } from '../../../shared/hotRank';
import { getThumbCacheKey, hydrateHotThumbnails } from '../../lib/hotThumbnailHydrator';
import { isDemoMode } from '../../lib/demoMode';
import { useBackHandler } from '../../lib/backButton';
import { prefersReducedMotion, triggerIconPop, tryVibrate } from '../../lib/motion';
import {
  BOARD_PUSH_THRESHOLD_PRESETS,
  DEFAULT_BOARD_PUSH_THRESHOLD,
  MAX_BOARD_PUSH_THRESHOLD,
  MIN_BOARD_PUSH_THRESHOLD,
  useAppStore,
  type FontSizeScale,
  type HotFeedLayout,
  type ListDensity,
} from '../../store/useAppStore';
import { useBbsSession } from '../../hooks/useBbsSession';
import { BottomSheet } from '../UI/BottomSheet';
import { EASE_OUT_EXPO } from '../../lib/motion';
import { resolveBbsAccountState } from '../../lib/bbsAccountState';
import { clearWindowSelection, useGhostClickGuard } from '../../hooks/useGhostClickGuard';
import { pttBbsSession } from '../../bbs/session';
import { resolveTrackedOwnerKey } from '../../lib/trackedThreads';
import { trackedThreadsStore, useTrackedThreads } from '../../lib/trackedThreadsStore';
import { shareArticleNative } from '../../native/pttNative';
import {
  usePullToRefresh,
  usePullUpToRefresh,
  useSwipeBack,
  type SwipeBackHost,
} from '../../hooks/useMobileGestures';
import { useHorizontalSwipe, useTabSlideAnimation } from '../../hooks/useHorizontalSwipe';
import { useSheetSwipeDismiss } from '../../hooks/useSheetSwipeDismiss';
import { PullToRefreshIndicator } from '../Layout/PullToRefreshIndicator';
import { LoadingProgressBar, ProgressiveLoadingCard } from '../Layout/LoadingState';
import { ReportContentModal } from '../Moderation/ReportContentModal';
import type { ReportContentTarget } from '../../lib/legalLinks';

export const LONG_PRESS_DELAY_MS = 450;
export const LONG_PRESS_MOVE_THRESHOLD_PX = 10;
const HOT_GROUP_INITIAL_LIMIT = 4;
const LIST_SKELETON_ROWS: ReadonlyArray<readonly [string, string]> = [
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

const MAX_THUMB_CACHE_ENTRIES = 80;
const PULL_UP_OVERLAY_HEIGHT_PX = 44;

interface ReversedArticleAnchor {
  key: string;
  offsetTop: number;
}

function mergeBoundedRecord<V>(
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

function captureTopVisibleArticleAnchor(scrollEl: HTMLElement): ReversedArticleAnchor | null {
  const rows = scrollEl.querySelectorAll<HTMLElement>('[data-article-key]');
  if (rows.length === 0) return null;
  const scrollRect = scrollEl.getBoundingClientRect();
  let hasMeasurableLayout = scrollRect.height > 0 || scrollRect.top !== 0;
  let fallback: ReversedArticleAnchor | null = null;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const key = row.getAttribute('data-article-key');
    if (!key) continue;
    const rect = row.getBoundingClientRect();
    if (rect.height > 0 || rect.top !== 0) {
      hasMeasurableLayout = true;
    }
    if (!fallback) {
      fallback = { key, offsetTop: rect.top - scrollRect.top };
    }
    if (hasMeasurableLayout && rect.bottom > scrollRect.top) {
      return { key, offsetTop: rect.top - scrollRect.top };
    }
  }
  return hasMeasurableLayout ? fallback : null;
}

function findArticleRowByKey(scrollEl: HTMLElement, key: string): HTMLElement | null {
  const rows = scrollEl.querySelectorAll<HTMLElement>('[data-article-key]');
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].getAttribute('data-article-key') === key) {
      return rows[i];
    }
  }
  return null;
}

interface ArticleListProps {
  board: string;
  boardTitle?: string;
  articles: ArticleSummary[];
  pinnedArticles: ArticleSummary[];
  selectedArticleKey: string | null;
  loading: boolean;
  loadingMore: boolean;
  loadMoreError?: string | null;
  error: string | null;
  requiresOver18: boolean;
  activeQuery: string;
  hasMore: boolean;
  showBackButton?: boolean;
  isHotFeed?: boolean;
  hotMode?: HotArticlesMode;
  hotMeta?: HotFeedMeta | null;
  hotBoards?: BoardInfo[];
  hasPendingHotUpdate?: boolean;
  isVisible?: boolean;
  /** True while revealed underneath a sliding ArticleReader during interactive swipe-back. */
  isPeeking?: boolean;
  canSwipeBackToBoards?: boolean;
  /** Optional parent-owned swipe-back host so the whole board pane slides over BoardsPanel. */
  swipeBackHost?: SwipeBackHost;
  scrollToTopSignal?: number;
  onHotModeChange?: (mode: HotArticlesMode) => void;
  onApplyPendingHotUpdate?: () => void;
  onScrollTopChange?: (scrollTop: number) => void;
  onOpenBoard?: (board: string) => void;
  onOpenBoardsDrawer?: () => void;
  onSelectArticle: (article: ArticleSummary) => void;
  onRefresh: () => void;
  onLoadMore: () => void;
  onSearch: (q: string, targetBoard?: string) => void;
  onConfirmOver18: () => void;
  onComposePost?: (board: string) => void;
  onEditArticle?: (article: ArticleSummary) => void;
  onJumpToArticle?: (board: string, articleId: string) => void;
  onArticleDeleted?: (board: string, articleId: string) => void;
  onNotify?: (kind: 'ok' | 'err', message: string) => void;
}

interface ArticleFontScaleConfig {
  pushBadge: string;
  pushBadgeUltra: string;
  pushBadgeCjk: string;
  pushBadgeCjkUltra: string;
  stackedCategory: string;
  stackedCategoryUltra: string;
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

const SCALED_ARTICLE_FONT_CLASSES: ArticleFontScaleConfig = {
  pushBadge: 'text-[length:calc(0.875rem*var(--list-font-scale,1))]',
  pushBadgeUltra: 'text-[length:calc(0.78125rem*var(--list-font-scale,1))]',
  pushBadgeCjk: 'text-[length:calc(0.8125rem*var(--list-font-scale,1))]',
  pushBadgeCjkUltra: 'text-[length:calc(0.71875rem*var(--list-font-scale,1))]',
  stackedCategory: 'text-[length:calc(0.6875rem*var(--list-font-scale,1))]',
  stackedCategoryUltra: 'text-[length:calc(0.625rem*var(--list-font-scale,1))]',
  reBadge: 'text-[length:calc(0.625rem*var(--list-font-scale,1))]',
  categoryBadge: 'text-[length:calc(0.6875rem*var(--list-font-scale,1))]',
  meta: 'text-[length:calc(0.71875rem*var(--list-font-scale,1))]',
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

const ARTICLE_FONT_SCALE_CLASSES: Record<FontSizeScale, ArticleFontScaleConfig> = {
  sm: SCALED_ARTICLE_FONT_CLASSES,
  md: SCALED_ARTICLE_FONT_CLASSES,
  lg: SCALED_ARTICLE_FONT_CLASSES,
  xl: SCALED_ARTICLE_FONT_CLASSES,
};

function getArticleFontScale(fontSize: FontSizeScale): ArticleFontScaleConfig {
  return ARTICLE_FONT_SCALE_CLASSES[fontSize] ?? ARTICLE_FONT_SCALE_CLASSES.md;
}

/**
 * Stack standard PTT categories (<= 4 display columns: up to 2 CJK or 4 ASCII chars)
 * above the push count in the fixed-width left gutter. Wider custom bracket tags
 * (e.g. `賣/台北/皆可`, `極好雷`, `iPhone`) stay inline in the title without truncation.
 */
function canStackCategoryInGutter(category: string | null): category is string {
  if (!category) return false;
  let cols = 0;
  for (const ch of category) {
    const cp = ch.codePointAt(0) ?? 0;
    cols += cp > 0x7f ? 2 : 1;
    if (cols > 4) return false;
  }
  return cols > 0;
}

function getPushCountStyle(pushRaw: string, score: number): string {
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

function useRowLongPress(
  article: ArticleSummary,
  onSelect: (article: ArticleSummary) => void,
  onOpenActions: (article: ArticleSummary, source: 'touch' | 'contextmenu') => void,
  onLongPressTouchEnd: () => void,
) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = useRef(false);
  const suppressClickUntilRef = useRef(0);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      if (article.isDeleted || e.touches.length !== 1) {
        clearTimer();
        startPosRef.current = null;
        return;
      }
      const touch = e.touches[0];
      startPosRef.current = { x: touch.clientX, y: touch.clientY };
      longPressFiredRef.current = false;
      clearTimer();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        longPressFiredRef.current = true;
        suppressClickUntilRef.current = Date.now() + 700;
        tryVibrate(12);
        onOpenActions(article, 'touch');
      }, LONG_PRESS_DELAY_MS);
    },
    [article, clearTimer, onOpenActions],
  );

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (!timerRef.current || !startPosRef.current) return;
      if (e.touches.length !== 1) {
        clearTimer();
        startPosRef.current = null;
        return;
      }
      const dx = e.touches[0].clientX - startPosRef.current.x;
      const dy = e.touches[0].clientY - startPosRef.current.y;
      if (dx * dx + dy * dy > LONG_PRESS_MOVE_THRESHOLD_PX * LONG_PRESS_MOVE_THRESHOLD_PX) {
        clearTimer();
        startPosRef.current = null;
      }
    },
    [clearTimer],
  );

  const onTouchEndOrCancel = useCallback(
    (e: React.TouchEvent) => {
      clearTimer();
      startPosRef.current = null;
      if (longPressFiredRef.current) {
        if (e.cancelable) {
          e.preventDefault();
        }
        suppressClickUntilRef.current = Date.now() + 500;
        longPressFiredRef.current = false;
        onLongPressTouchEnd();
      }
    },
    [clearTimer, onLongPressTouchEnd],
  );

  const onClick = useCallback(
    (e: React.MouseEvent) => {
      if (longPressFiredRef.current || Date.now() < suppressClickUntilRef.current) {
        e.preventDefault();
        e.stopPropagation();
        longPressFiredRef.current = false;
        suppressClickUntilRef.current = 0;
        return;
      }
      onSelect(article);
    },
    [article, onSelect],
  );

  const onContextMenu = useCallback(
    (e: React.MouseEvent) => {
      if (article.isDeleted) return;
      e.preventDefault();
      clearTimer();
      startPosRef.current = null;
      if (longPressFiredRef.current || Date.now() < suppressClickUntilRef.current) {
        return;
      }
      onOpenActions(article, 'contextmenu');
    },
    [article, clearTimer, onOpenActions],
  );

  return {
    onTouchStart,
    onTouchMove,
    onTouchEnd: onTouchEndOrCancel,
    onTouchCancel: onTouchEndOrCancel,
    onClick,
    onContextMenu,
  };
}

interface ArticleRowProps {
  article: ArticleSummary;
  selected: boolean;
  read: boolean;
  bookmarked?: boolean;
  isHotFeed: boolean;
  showBoardBadge?: boolean;
  disableContentVisibility?: boolean;
  listDensity: ListDensity;
  fontSize: FontSizeScale;
  thumbKey: string;
  thumbUrl?: string;
  onSelect: (article: ArticleSummary) => void;
  onOpenActions: (article: ArticleSummary, source: 'touch' | 'contextmenu') => void;
  onLongPressTouchEnd: () => void;
  onThumbError: (thumbKey: string) => void;
}

const ArticleRow = React.memo(function ArticleRow({
  article: art,
  selected,
  read,
  bookmarked = false,
  isHotFeed,
  showBoardBadge = true,
  disableContentVisibility = false,
  listDensity,
  fontSize,
  thumbKey,
  thumbUrl,
  onSelect,
  onOpenActions,
  onLongPressTouchEnd,
  onThumbError,
}: ArticleRowProps) {
  const trimmedCategory = art.category?.trim() || null;
  const stackedCategory = canStackCategoryInGutter(trimmedCategory) ? trimmedCategory : null;
  const inlineCategory = trimmedCategory && !stackedCategory ? trimmedCategory : null;
  const titleWithoutCat = trimmedCategory
    ? art.title.replace(/^(?:(?:Re|Fw|R):\s*)?\[[^\]]+\]\s*/i, '')
    : art.isReply
      ? art.title.replace(/^(?:Re|R):\s*/i, '')
      : art.title;
  const pushRaw = art.pushRaw?.trim() || '';
  const isWidePushGlyph = pushRaw.length > 0 && /[^\x20-\x7e·]/.test(pushRaw);
  const hotItem = isHotFeed ? (art as HotArticleItem) : null;
  const fontScale = getArticleFontScale(fontSize);
  const isUltra = listDensity === 'ultra';
  const isCompact = listDensity === 'compact';
  const pressHandlers = useRowLongPress(art, onSelect, onOpenActions, onLongPressTouchEnd);
  const [thumbLoaded, setThumbLoaded] = useState(false);
  const thumbImgRef = useRef<HTMLImageElement | null>(null);

  useLayoutEffect(() => {
    const img = thumbImgRef.current;
    if (thumbUrl && img?.complete && img.naturalWidth > 0) {
      setThumbLoaded(true);
    } else {
      setThumbLoaded(false);
    }
  }, [thumbUrl]);

  return (
    <button
      type="button"
      disabled={art.isDeleted}
      data-article-key={`${art.board}:${art.id}`}
      data-density={listDensity}
      data-read={read ? 'true' : 'false'}
      {...pressHandlers}
      style={{
        ...(disableContentVisibility
          ? undefined
          : {
              contentVisibility: 'auto',
              containIntrinsicSize: isUltra
                ? thumbUrl
                  ? 'auto 52px'
                  : 'auto 42px'
                : isHotFeed
                  ? 'auto 78px'
                  : isCompact
                    ? 'auto 58px'
                    : 'auto 74px',
            }),
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
        userSelect: 'none',
      }}
      className={`group no-touch-callout flex w-full select-none items-center text-left transition-[background-color,opacity] ${
        isUltra
          ? 'gap-1.5 py-1 pl-2 pr-2.5'
          : `gap-2 pl-2.5 pr-3 ${isHotFeed ? 'min-h-[4.875rem] py-2' : isCompact ? 'py-2' : 'py-3'}`
      } ${
        art.isDeleted
          ? 'cursor-default opacity-45'
          : selected
            ? 'bg-[var(--bg-active)]'
            : 'active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]'
      }`}
    >
      {/* Stacked Category + Push Count Gutter (keeps a single crisp title axis even without a category) */}
      <div
        data-testid="article-row-gutter"
        className={`flex shrink-0 flex-col items-center justify-center text-center ${
          isUltra
            ? 'w-[calc(2rem*var(--list-font-scale,1))] gap-0.5'
            : 'w-[calc(2.25rem*var(--list-font-scale,1))] gap-[0.1875rem]'
        }`}
      >
        {stackedCategory && (
          <span
            data-testid="article-row-category"
            className={`max-w-full truncate font-medium text-[var(--accent-strong)] ${
              isUltra
                ? `leading-none ${fontScale.stackedCategoryUltra}`
                : `leading-tight ${fontScale.stackedCategory}`
            }`}
          >
            {stackedCategory}
          </span>
        )}
        <span
          data-testid="article-row-push-count"
          className={`font-mono-num whitespace-nowrap leading-none ${
            isUltra
              ? isWidePushGlyph
                ? fontScale.pushBadgeCjkUltra
                : fontScale.pushBadgeUltra
              : isWidePushGlyph
                ? fontScale.pushBadgeCjk
                : fontScale.pushBadge
          } ${getPushCountStyle(pushRaw, art.pushScore)}`}
        >
          {pushRaw || '–'}
        </span>
      </div>

      {/* Title + Meta */}
      <div className="min-w-0 flex-1">
        <div
          className={`${
            isUltra
              ? 'truncate leading-tight'
              : `leading-snug ${isHotFeed ? 'line-clamp-2' : ''}`
          } ${
            isCompact || isUltra
              ? 'text-[length:calc(0.84375rem*var(--list-font-scale,1))]'
              : 'text-[length:calc(0.90625rem*var(--list-font-scale,1))]'
          } ${
            read && !selected
              ? 'font-normal text-[var(--text-read)]'
              : 'font-medium text-[var(--text-primary)]'
          }`}
        >
          {art.isReply && (
            <span
              className={`mr-1 inline-block rounded bg-[var(--bg-elevated)] px-1 align-middle font-semibold text-[var(--text-muted)] ${
                isUltra ? 'py-0' : 'py-0.5'
              } ${fontScale.reBadge}`}
            >
              Re
            </span>
          )}
          {inlineCategory && (
            <span
              data-testid="article-row-category-inline"
              className={`inline-block rounded bg-[var(--accent-soft)] align-middle font-semibold text-[var(--accent-strong)] ${
                isUltra ? 'mr-1 px-1 py-0' : 'mr-1.5 px-1.5 py-0.5'
              } ${fontScale.categoryBadge}`}
            >
              {inlineCategory}
            </span>
          )}
          <span className={`align-middle ${isUltra ? '' : 'break-words'}`}>{titleWithoutCat}</span>
        </div>

        <div
          className={`flex items-center text-[var(--text-muted)] ${
            isUltra ? 'mt-0.5 gap-1 leading-tight' : 'mt-1 gap-1.5'
          } ${fontScale.meta}`}
        >
          {isHotFeed && showBoardBadge && (
            <span
              data-testid="article-row-board-badge"
              className={`shrink-0 rounded bg-[var(--bg-elevated)] font-semibold text-[var(--accent-strong)] ${
                isUltra ? 'px-1 py-0' : 'px-1.5 py-0.5'
              } ${fontScale.boardBadge}`}
            >
              {art.board}
            </span>
          )}
          <span className="truncate font-medium text-[var(--text-secondary)]">{art.author}</span>
          {(() => {
            const dateLabel = hotItem?.createdAt ? formatRelativeAge(hotItem.createdAt) : art.date;
            const showAid = Boolean(art.aid && !thumbUrl && !(isHotFeed && !showBoardBadge));
            // Board rows without thumbnails align date flush right (Issue #70); if board
            // thumbnails are added later, gate this on a list-level flag so rows stay aligned.
            if (!isHotFeed) {
              return (
                <>
                  {bookmarked && (
                    <Bookmark
                      aria-label="已收藏"
                      className="h-3 w-3 shrink-0 fill-current text-amber-400"
                    />
                  )}
                  {(showAid || dateLabel) && (
                    <span
                      data-testid="article-row-meta-trail"
                      className={`ml-auto inline-flex shrink-0 items-center ${
                        isUltra ? 'gap-1.5' : 'gap-2'
                      }`}
                    >
                      {showAid && (
                        <span className="font-mono-num hidden text-[var(--text-muted)] group-hover:inline sm:inline">
                          {art.aid}
                        </span>
                      )}
                      {dateLabel && (
                        <span
                          data-testid="article-row-date"
                          className="font-mono-num shrink-0 text-right"
                        >
                          {dateLabel}
                        </span>
                      )}
                    </span>
                  )}
                </>
              );
            }
            return (
              <>
                <span aria-hidden="true" className="shrink-0 opacity-50">
                  ·
                </span>
                <span data-testid="article-row-date" className="font-mono-num shrink-0">
                  {dateLabel}
                </span>
                {bookmarked && (
                  <Bookmark
                    aria-label="已收藏"
                    className="h-3 w-3 shrink-0 fill-current text-amber-400"
                  />
                )}
                {showAid && (
                  <span className="font-mono-num ml-auto hidden text-[var(--text-muted)] group-hover:inline sm:inline">
                    {art.aid}
                  </span>
                )}
              </>
            );
          })()}
        </div>
      </div>

      {/* Right-side thumbnail preview for Hot Articles */}
      {thumbUrl && (
        <div
          className={`shrink-0 overflow-hidden rounded-lg transition-opacity duration-200 ${
            isUltra ? 'h-10 w-14' : 'h-12 w-16'
          } ${
            thumbLoaded
              ? 'border border-[var(--border-subtle)] bg-[var(--bg-elevated)] opacity-100'
              : 'opacity-0'
          }`}
        >
          <img
            ref={thumbImgRef}
            src={thumbUrl}
            alt=""
            draggable={false}
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={() => setThumbLoaded(true)}
            onError={() => onThumbError(thumbKey)}
            className="no-touch-callout h-full w-full select-none object-cover"
          />
        </div>
      )}
    </button>
  );
});

interface HotBoardGroup {
  key: string;
  board: string;
  title?: string;
  articles: ArticleSummary[];
  maxHotScore: number;
}

interface HotGroupedSectionProps {
  group: HotBoardGroup;
  isExpanded: boolean;
  selectedArticleKey: string | null;
  isRead: (board: string, id: string) => boolean;
  isBookmarked: (board: string, id: string) => boolean;
  listDensity: ListDensity;
  fontSize: FontSizeScale;
  autoLoadImages: boolean;
  hotThumbs: Record<string, string>;
  brokenThumbs: Record<string, true>;
  onOpenBoard: (board: string) => void;
  onToggleExpand: (groupKey: string) => void;
  onSelect: (article: ArticleSummary) => void;
  onOpenActions: (article: ArticleSummary, source: 'touch' | 'contextmenu') => void;
  onLongPressTouchEnd: () => void;
  onThumbError: (thumbKey: string) => void;
}

export function areHotGroupedSectionPropsEqual(
  prev: HotGroupedSectionProps,
  next: HotGroupedSectionProps,
): boolean {
  if (
    prev.group !== next.group ||
    prev.isExpanded !== next.isExpanded ||
    prev.selectedArticleKey !== next.selectedArticleKey ||
    prev.listDensity !== next.listDensity ||
    prev.fontSize !== next.fontSize ||
    prev.autoLoadImages !== next.autoLoadImages ||
    prev.onOpenBoard !== next.onOpenBoard ||
    prev.onToggleExpand !== next.onToggleExpand ||
    prev.onSelect !== next.onSelect ||
    prev.onOpenActions !== next.onOpenActions ||
    prev.onLongPressTouchEnd !== next.onLongPressTouchEnd ||
    prev.onThumbError !== next.onThumbError
  ) {
    return false;
  }
  if (prev.isRead !== next.isRead || prev.isBookmarked !== next.isBookmarked) {
    for (let i = 0; i < next.group.articles.length; i++) {
      const art = next.group.articles[i];
      if (
        prev.isRead(art.board, art.id) !== next.isRead(art.board, art.id) ||
        prev.isBookmarked(art.board, art.id) !== next.isBookmarked(art.board, art.id)
      ) {
        return false;
      }
    }
  }
  if (prev.autoLoadImages && (prev.hotThumbs !== next.hotThumbs || prev.brokenThumbs !== next.brokenThumbs)) {
    const limit = next.isExpanded
      ? next.group.articles.length
      : Math.min(HOT_GROUP_INITIAL_LIMIT, next.group.articles.length);
    for (let i = 0; i < limit; i++) {
      const art = next.group.articles[i];
      const thumbKey = getThumbCacheKey(art.board, art.id);
      if (
        prev.hotThumbs[thumbKey] !== next.hotThumbs[thumbKey] ||
        prev.brokenThumbs[thumbKey] !== next.brokenThumbs[thumbKey]
      ) {
        return false;
      }
    }
  }
  return true;
}

const HotGroupedSection = React.memo(function HotGroupedSection({
  group,
  isExpanded,
  selectedArticleKey,
  isRead,
  isBookmarked,
  listDensity,
  fontSize,
  autoLoadImages,
  hotThumbs,
  brokenThumbs,
  onOpenBoard,
  onToggleExpand,
  onSelect,
  onOpenActions,
  onLongPressTouchEnd,
  onThumbError,
}: HotGroupedSectionProps) {
  const fontScale = getArticleFontScale(fontSize);
  const isUltra = listDensity === 'ultra';
  const remainingCount = group.articles.length - HOT_GROUP_INITIAL_LIMIT;
  const initialArticles =
    remainingCount > 0 ? group.articles.slice(0, HOT_GROUP_INITIAL_LIMIT) : group.articles;
  const extraArticles =
    remainingCount > 0 ? group.articles.slice(HOT_GROUP_INITIAL_LIMIT) : [];
  const extraWrapRef = useRef<HTMLDivElement | null>(null);
  const extraInnerRef = useRef<HTMLDivElement | null>(null);
  const prevExpandedRef = useRef(isExpanded);

  useLayoutEffect(() => {
    const wasExpanded = prevExpandedRef.current;
    prevExpandedRef.current = isExpanded;
    if (!isExpanded || wasExpanded || remainingCount <= 0 || prefersReducedMotion()) return;
    const wrap = extraWrapRef.current;
    const inner = extraInnerRef.current;
    if (!wrap || !inner) return;

    const targetHeight = inner.scrollHeight;
    if (targetHeight <= 0) return;

    const durationMs = Math.min(260, Math.max(190, Math.round(170 + targetHeight * 0.12)));
    const easing = EASE_OUT_EXPO;
    wrap.style.overflow = 'hidden';
    wrap.style.height = '0px';
    wrap.style.opacity = '0';
    wrap.style.transition = 'none';
    inner.style.transform = 'translate3d(0, -6px, 0)';
    inner.style.transition = 'none';

    wrap.getBoundingClientRect();

    wrap.style.transition = `height ${durationMs}ms ${easing}, opacity ${Math.min(180, durationMs)}ms ease-out`;
    wrap.style.height = `${targetHeight}px`;
    wrap.style.opacity = '1';
    inner.style.transition = `transform ${durationMs}ms ${easing}`;
    inner.style.transform = 'translate3d(0, 0, 0)';

    let finished = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (finished) return;
      finished = true;
      wrap.removeEventListener('transitionend', onEnd);
      wrap.removeEventListener('transitioncancel', onEnd);
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      wrap.style.overflow = '';
      wrap.style.height = '';
      wrap.style.opacity = '';
      wrap.style.transition = '';
      inner.style.transform = '';
      inner.style.transition = '';
    };
    const onEnd = (ev: TransitionEvent) => {
      if (ev.target === wrap && ev.propertyName === 'height') {
        cleanup();
      }
    };
    wrap.addEventListener('transitionend', onEnd);
    wrap.addEventListener('transitioncancel', onEnd);
    timer = setTimeout(cleanup, durationMs + 60);
    return cleanup;
  }, [isExpanded, remainingCount]);

  const renderGroupRow = (art: ArticleSummary, disableContentVisibility = false) => {
    const rowKey = `${art.board}:${art.id}`;
    const selected = selectedArticleKey === rowKey;
    const read = isRead(art.board, art.id);
    const bookmarked = isBookmarked(art.board, art.id);
    const thumbKey = getThumbCacheKey(art.board, art.id);
    const thumbUrl = autoLoadImages && !brokenThumbs[thumbKey] ? hotThumbs[thumbKey] : undefined;

    return (
      <ArticleRow
        key={rowKey}
        article={art}
        selected={selected}
        read={read}
        bookmarked={bookmarked}
        isHotFeed={true}
        showBoardBadge={false}
        disableContentVisibility={disableContentVisibility}
        listDensity={listDensity}
        fontSize={fontSize}
        thumbKey={thumbKey}
        thumbUrl={thumbUrl}
        onSelect={onSelect}
        onOpenActions={onOpenActions}
        onLongPressTouchEnd={onLongPressTouchEnd}
        onThumbError={onThumbError}
      />
    );
  };

  return (
    <section
      data-testid={`hot-board-section-${group.board}`}
      className="no-touch-callout select-none overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/85 shadow-xs"
    >
      <div
        className={`flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/60 bg-[var(--bg-elevated)]/35 ${
          isUltra ? 'px-2.5 py-1' : 'px-3.5 py-2'
        }`}
      >
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <h2
            className={`shrink-0 font-bold tracking-tight text-[var(--text-primary)] ${fontScale.groupHeaderTitle}`}
          >
            {group.board}
          </h2>
          {group.title && (
            <span className={`min-w-0 truncate text-[var(--text-muted)] ${fontScale.groupHeaderSubtitle}`}>
              {group.title}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => onOpenBoard(group.board)}
          className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-lg px-2 font-medium text-[var(--accent-strong)] transition active:scale-95 hover:bg-[var(--accent-soft)] ${
            isUltra ? 'min-h-[1.75rem] py-0.5' : 'min-h-[2.25rem] py-1'
          } ${fontScale.groupHeaderAction}`}
        >
          進入看板 →
        </button>
      </div>

      <div className="divide-y divide-[var(--border-subtle)]/50">
        {initialArticles.map((art) => renderGroupRow(art))}
      </div>

      {isExpanded && remainingCount > 0 && (
        <div ref={extraWrapRef} data-testid={`hot-board-extra-${group.board}`}>
          <div
            ref={extraInnerRef}
            className="divide-y divide-[var(--border-subtle)]/50 border-t border-[var(--border-subtle)]/50"
          >
            {extraArticles.map((art) => renderGroupRow(art, true))}
          </div>
        </div>
      )}

      {remainingCount > 0 && (
        <button
          type="button"
          aria-expanded={isExpanded}
          onClick={() => onToggleExpand(group.key)}
          className={`flex w-full items-center justify-center gap-1 border-t border-[var(--border-subtle)]/60 bg-[var(--bg-elevated)]/25 px-3 font-medium text-[var(--text-secondary)] transition-[background-color,color] active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${
            isUltra ? 'min-h-[2rem] py-1' : 'min-h-[2.5rem] py-2'
          } ${fontScale.groupToggle}`}
        >
          <span>{isExpanded ? '收合' : `展開更多（還有 ${remainingCount} 篇）`}</span>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 transition-transform duration-200 ${
              isExpanded ? 'rotate-180' : ''
            }`}
          />
        </button>
      )}
    </section>
  );
}, areHotGroupedSectionPropsEqual);

const PinnedArticleRow = React.memo(function PinnedArticleRow({
  article: art,
  selected,
  read,
  listDensity,
  fontSize,
  onSelect,
  onOpenActions,
  onLongPressTouchEnd,
}: {
  article: ArticleSummary;
  selected: boolean;
  read: boolean;
  listDensity: ListDensity;
  fontSize: FontSizeScale;
  onSelect: (article: ArticleSummary) => void;
  onOpenActions: (article: ArticleSummary, source: 'touch' | 'contextmenu') => void;
  onLongPressTouchEnd: () => void;
}) {
  const fontScale = getArticleFontScale(fontSize);
  const isUltra = listDensity === 'ultra';
  const pressHandlers = useRowLongPress(art, onSelect, onOpenActions, onLongPressTouchEnd);

  return (
    <button
      type="button"
      disabled={art.isDeleted}
      data-density={listDensity}
      data-read={read ? 'true' : 'false'}
      {...pressHandlers}
      style={{
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
        userSelect: 'none',
      }}
      className={`no-touch-callout flex w-full select-none items-center text-left transition-[background-color] hover:bg-[var(--bg-hover)] ${
        isUltra ? 'gap-2 px-2.5 py-1' : `gap-2.5 px-3.5 ${fontScale.pinnedPadding}`
      } ${selected ? 'bg-[var(--bg-active)]' : ''}`}
    >
      <span
        className={`shrink-0 rounded bg-amber-500/15 font-bold text-amber-400 ${
          isUltra ? 'px-1 py-0' : 'px-1.5 py-0.5'
        } ${fontScale.pinnedBadge}`}
      >
        置底
      </span>
      <span
        className={`truncate ${
          read && !selected
            ? 'font-normal text-[var(--text-read)]'
            : 'font-medium text-[var(--text-primary)]'
        } ${fontScale.pinnedTitle}`}
      >
        {art.title}
      </span>
      <span className={`ml-auto shrink-0 text-[var(--text-muted)] ${fontScale.pinnedMeta}`}>
        {art.author}
      </span>
    </button>
  );
});

interface ArticleActionSheetProps {
  article: ArticleSummary;
  isHotFeed: boolean;
  isReversedBoardList?: boolean;
  isVisible: boolean;
  bookmarked: boolean;
  isBlockedAuthor: (author: string) => boolean;
  onToggleBookmark: (item: {
    id: string;
    board: string;
    title: string;
    author: string;
    date: string;
  }) => void;
  onMarkReadUpTo?: (article: ArticleSummary) => void;
  onAddBlockedAuthor: (author: string) => void;
  onRemoveBlockedAuthor: (author: string) => void;
  onReportArticle: (article: ArticleSummary) => void;
  onSearch: (query: string, board?: string) => void;
  onEditArticle?: (article: ArticleSummary) => void;
  onArticleDeleted?: (board: string, articleId: string) => void;
  onNotify: (kind: 'ok' | 'err', text: string) => void;
  onClose: () => void;
}

function ArticleActionSheet({
  article: art,
  isHotFeed,
  isReversedBoardList = false,
  isVisible,
  bookmarked,
  isBlockedAuthor,
  onToggleBookmark,
  onMarkReadUpTo,
  onAddBlockedAuthor,
  onRemoveBlockedAuthor,
  onReportArticle,
  onSearch,
  onEditArticle,
  onArticleDeleted,
  onNotify,
  onClose,
}: ArticleActionSheetProps) {
  const { getLastReadFloor } = useAppStore();
  const bbs = useBbsSession();
  const trackedOwnerKey = resolveTrackedOwnerKey(bbs);
  useTrackedThreads(trackedOwnerKey);
  const isArticleTracked =
    !art.id.startsWith('optimistic-') &&
    trackedThreadsStore.isTracked(trackedOwnerKey, art.board, art.id);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deletingArticle, setDeletingArticle] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const safeClose = useCallback(() => {
    if (deletingArticle) return;
    setConfirmDelete(false);
    setDeleteError(null);
    onClose();
  }, [deletingArticle, onClose]);

  const articleActionSwipe = useSheetSwipeDismiss({
    enabled: isVisible && !deletingArticle,
    onClose: safeClose,
  });

  // LIFO priority: Android back dismisses Article Action Bottom Sheet before other overlays
  useBackHandler(isVisible, () => {
    if (deletingArticle) return;
    if (confirmDelete) {
      setConfirmDelete(false);
      setDeleteError(null);
    } else {
      onClose();
    }
  });

  useEffect(() => {
    if (!isVisible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deletingArticle) {
        safeClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isVisible, deletingArticle, safeClose]);

  const authorClean = art.author.trim();
  const accountState = resolveBbsAccountState(bbs);
  const effectiveUser = bbs.effectiveUsername || bbs.username || null;
  const isSignedIn = accountState !== 'logged_out';
  const currentUserLower =
    isSignedIn && effectiveUser ? effectiveUser.trim().toLowerCase() : '';
  const isSelfAuthor = Boolean(
    currentUserLower && authorClean && authorClean.toLowerCase() === currentUserLower,
  );
  const canBlockAuthor = Boolean(authorClean && authorClean !== '-' && !isSelfAuthor);
  const authorBlocked = canBlockAuthor && isBlockedAuthor(authorClean);
  const resolvedAid = art.aid?.trim() || articleIdToAid(art.id);
  const deletableAid = resolveDeletableArticleAid(art, isSignedIn, effectiveUser);
  const canManageOwnArticle = Boolean(deletableAid && !isDemoMode());
  const shareUrl =
    art.url ||
    (isValidArticleId(art.id)
      ? `https://www.ptt.cc/bbs/${encodeURIComponent(art.board)}/${encodeURIComponent(art.id)}.html`
      : '');

  const handleConfirmDelete = async () => {
    if (!deletableAid || deletingArticle) return;
    setDeletingArticle(true);
    setDeleteError(null);
    try {
      await pttBbsSession.deleteArticle(art.board, deletableAid);
      setConfirmDelete(false);
      setDeleteError(null);
      onClose();
      if (onArticleDeleted) {
        onArticleDeleted(art.board, art.id);
      } else {
        onNotify('ok', '已刪除文章');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '刪除文章失敗，請稍後重試';
      setDeleteError(msg);
      onNotify('err', msg);
    } finally {
      setDeletingArticle(false);
    }
  };

  return (
    <BottomSheet
      ariaLabel="文章快捷選單"
      onClose={safeClose}
      swipe={articleActionSwipe}
      overlayClassName="no-touch-callout select-none"
      grabberClassName="no-touch-callout select-none"
      onContextMenu={(e) => e.preventDefault()}
    >

        <div
          {...articleActionSwipe.handleProps}
          className="no-touch-callout flex shrink-0 cursor-grab select-none items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-3 active:cursor-grabbing"
        >
          <div className="no-touch-callout min-w-0 flex-1 select-none">
            <h2 className="no-touch-callout line-clamp-2 select-none text-sm font-bold leading-snug text-[var(--text-primary)]">
              {art.title}
            </h2>
            <div className="no-touch-callout mt-1 flex select-none flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.75rem] text-[var(--text-muted)]">
              <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[0.6875rem] font-semibold text-[var(--accent-strong)]">
                {art.board}
              </span>
              {authorClean && (
                <span className="truncate font-medium text-[var(--text-secondary)]">
                  {authorClean}
                </span>
              )}
              {art.date && <span className="font-mono-num shrink-0">{art.date}</span>}
              {resolvedAid && (
                <span className="font-mono-num shrink-0 text-[var(--text-muted)]">{resolvedAid}</span>
              )}
            </div>
          </div>
          <button
            type="button"
            disabled={deletingArticle}
            onClick={safeClose}
            aria-label="關閉文章選單"
            className="no-touch-callout flex h-10 w-10 shrink-0 select-none items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          ref={articleActionSwipe.scrollRef}
          className="no-touch-callout mt-2.5 flex-1 select-none space-y-1 overflow-y-auto overscroll-contain pb-3 sm:pb-0"
        >
          {!art.id.startsWith('optimistic-') && (
            <button
              type="button"
              disabled={deletingArticle}
              onClick={() => {
                onToggleBookmark({
                  id: art.id,
                  board: art.board,
                  title: art.title,
                  author: art.author,
                  date: art.date,
                });
                safeClose();
                onNotify('ok', bookmarked ? '已取消收藏' : '已收藏文章');
              }}
              className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              <Bookmark
                className={`h-4 w-4 shrink-0 ${
                  bookmarked ? 'fill-current text-amber-400' : 'text-amber-400'
                }`}
              />
              {bookmarked ? '取消收藏' : '收藏文章'}
            </button>
          )}

          {!art.id.startsWith('optimistic-') && !art.isDeleted && (
            <button
              type="button"
              data-testid="article-action-toggle-track"
              disabled={deletingArticle}
              onClick={() => {
                const seenFloor = getLastReadFloor(art.board, art.id);
                const res = trackedThreadsStore.toggleManual(trackedOwnerKey, {
                  board: art.board,
                  articleId: art.id,
                  title: art.title,
                  author: art.author,
                  date: art.date,
                  lastSeenFloor: seenFloor,
                  latestKnownFloor: seenFloor,
                });
                safeClose();
                if (res.thread || !res.tracked) {
                  onNotify('ok', res.tracked ? '已加入推文追蹤' : '已取消追蹤');
                }
              }}
              className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              {isArticleTracked ? (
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

          {art.cleanTitle && (
            <button
              type="button"
              disabled={deletingArticle}
              onClick={() => {
                safeClose();
                onSearch(`thread:${art.cleanTitle}`, isHotFeed ? art.board : undefined);
              }}
              className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              <Layers className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
              {isHotFeed ? `在 ${art.board} 搜尋同標題討論串` : '搜尋同標題討論串'}
            </button>
          )}

          {authorClean && authorClean !== '-' && (
            <button
              type="button"
              disabled={deletingArticle}
              onClick={() => {
                safeClose();
                onSearch(`author:${authorClean}`, isHotFeed ? art.board : undefined);
              }}
              className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              <User className="h-4 w-4 shrink-0 text-sky-400" />
              {isHotFeed
                ? `在 ${art.board} 搜尋 ${authorClean} 的文章`
                : `搜尋作者文章 (${authorClean})`}
            </button>
          )}

          {shareUrl && (
            <button
              type="button"
              disabled={deletingArticle}
              onClick={async () => {
                safeClose();
                const res = await shareArticleNative({
                  title: `${art.title} - ${art.board} | PTT`,
                  text: `[${art.board}] ${art.title}${resolvedAid ? ` (${resolvedAid})` : ''}`,
                  url: shareUrl,
                });
                if (res === 'copied') {
                  onNotify('ok', '已複製文章連結');
                }
              }}
              className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              <Share2 className="h-4 w-4 shrink-0 text-emerald-400" />
              分享／複製文章網址
            </button>
          )}

          {onMarkReadUpTo && (
            <button
              type="button"
              data-testid="article-action-mark-read-up-to"
              disabled={deletingArticle}
              onClick={() => {
                onMarkReadUpTo(art);
                safeClose();
              }}
              className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2 text-left transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              <CheckCheck className="h-4 w-4 shrink-0 text-amber-400" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium leading-tight text-[var(--text-primary)]">
                  標記看到這裡
                </span>
                <span className="mt-0.5 block text-[0.6875rem] leading-tight text-[var(--text-muted)]">
                  {isReversedBoardList ? '含這篇以上已讀，以下改未讀' : '含這篇以下已讀，以上改未讀'}
                </span>
              </span>
            </button>
          )}

          {canBlockAuthor && (
            <button
              type="button"
              disabled={deletingArticle}
              onClick={() => {
                if (authorBlocked) {
                  onRemoveBlockedAuthor(authorClean);
                  onNotify('ok', `已將 ${authorClean} 移出黑名單`);
                } else {
                  onAddBlockedAuthor(authorClean);
                  onNotify('ok', `已封鎖作者 ${authorClean}`);
                }
                safeClose();
              }}
              className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10 disabled:opacity-45"
            >
              <Ban className="h-4 w-4 shrink-0" />
              {authorBlocked
                ? `將 ${authorClean} 移出黑名單`
                : `封鎖作者 (${authorClean})`}
            </button>
          )}

          {!isSelfAuthor && !art.isDeleted && (
            <button
              type="button"
              data-testid="article-action-report"
              disabled={deletingArticle}
              onClick={() => {
                safeClose();
                onReportArticle(art);
              }}
              className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10 disabled:opacity-45"
            >
              <Flag className="h-4 w-4 shrink-0" />
              檢舉／隱藏此文章
            </button>
          )}

          {canManageOwnArticle && (
            <div className="mt-1.5 space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
              {!confirmDelete && (
                <button
                  type="button"
                  disabled={deletingArticle}
                  onClick={() => {
                    safeClose();
                    onEditArticle?.(art);
                  }}
                  className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-[var(--text-primary)] transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45"
                >
                  <Pencil className="h-4 w-4 shrink-0 text-[var(--accent-strong)]" />
                  編輯文章
                </button>
              )}
              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDelete(true);
                    setDeleteError(null);
                  }}
                  className="no-touch-callout flex min-h-[2.75rem] w-full select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-semibold text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10"
                >
                  <Trash2 className="h-4 w-4 shrink-0" />
                  刪除文章
                </button>
              ) : (
                <div className="no-touch-callout select-none rounded-2xl border border-rose-500/30 bg-rose-500/10 p-3">
                  <p className="text-sm font-semibold text-rose-300">
                    確定要永久刪除這篇文章？
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
                    刪除後無法復原（{art.board} · {deletableAid}）
                  </p>
                  {deleteError && (
                    <p className="mt-2 rounded-lg bg-rose-500/15 px-2.5 py-1.5 text-xs text-rose-300">
                      {deleteError}
                    </p>
                  )}
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={deletingArticle}
                      onClick={() => {
                        setConfirmDelete(false);
                        setDeleteError(null);
                      }}
                      className="no-touch-callout flex h-10 flex-1 select-none items-center justify-center rounded-xl bg-[var(--bg-elevated)] px-3 text-sm font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] disabled:opacity-45"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={deletingArticle}
                      onClick={() => void handleConfirmDelete()}
                      className="no-touch-callout inline-flex h-10 flex-1 select-none items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-3 text-sm font-bold text-white transition active:scale-[0.98] hover:brightness-110 disabled:opacity-60"
                    >
                      {deletingArticle ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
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
    </BottomSheet>
  );
}

export function ArticleList({
  board,
  boardTitle,
  articles,
  pinnedArticles,
  selectedArticleKey,
  loading,
  loadingMore,
  loadMoreError = null,
  error,
  requiresOver18,
  activeQuery,
  hasMore,
  showBackButton,
  isHotFeed = false,
  hotMode = 'favorites',
  hotMeta = null,
  hotBoards = [],
  hasPendingHotUpdate = false,
  isVisible = true,
  isPeeking = false,
  canSwipeBackToBoards,
  swipeBackHost,
  scrollToTopSignal = 0,
  onHotModeChange,
  onApplyPendingHotUpdate,
  onScrollTopChange,
  onOpenBoard,
  onOpenBoardsDrawer,
  onSelectArticle,
  onRefresh,
  onLoadMore,
  onSearch,
  onConfirmOver18,
  onComposePost,
  onEditArticle,
  onJumpToArticle,
  onArticleDeleted,
  onNotify,
}: ArticleListProps) {
  const {
    favorites,
    isFavorite,
    toggleFavorite,
    isBookmarked,
    toggleBookmark,
    isRead,
    markBoardReadUpTo,
    restoreBoardReadSnapshot,
    blockedAuthors,
    blockedKeywords,
    hiddenArticleKeys,
    addBlockedAuthor,
    removeBlockedAuthor,
    isBlockedAuthor,
    hideArticle,
    settings,
    updateSettings,
  } = useAppStore();
  const [searchOpen, setSearchOpen] = useState(Boolean(activeQuery));
  const [searchInput, setSearchInput] = useState(activeQuery);
  const [localHotFilter, setLocalHotFilter] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('__all__');
  const [hotTimeWindow, setHotTimeWindow] = useState<HotTimeWindow>('24h');
  const [expandedHotGroups, setExpandedHotGroups] = useState<Record<string, boolean>>({});
  const [showPinned, setShowPinned] = useState(false);
  const [hotThumbs, setHotThumbs] = useState<Record<string, string>>({});
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, true>>({});
  const [actionSheetArticle, setActionSheetArticle] = useState<ArticleSummary | null>(null);
  const [pushThresholdSheetOpen, setPushThresholdSheetOpen] = useState(false);
  const [reportTarget, setReportTarget] = useState<ReportContentTarget | null>(null);
  const [localToast, setLocalToast] = useState<{
    kind: 'ok' | 'err';
    text: string;
    actionLabel?: string;
    onAction?: () => void;
  } | null>(null);
  const [ptrRefreshing, setPtrRefreshing] = useState(false);
  const [pullUpRefreshing, setPullUpRefreshing] = useState(false);

  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const rootElRef = useRef<HTMLDivElement | null>(null);
  rootElRef.current = rootEl;
  const fallbackSwipeBackHost = useMemo<SwipeBackHost>(
    () => ({ getSurface: () => rootElRef.current }),
    [],
  );
  const [feedScrollEl, setFeedScrollEl] = useState<HTMLDivElement | null>(null);
  const feedScrollElRef = useRef<HTMLDivElement | null>(null);
  feedScrollElRef.current = feedScrollEl;
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const topLoadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const pinnedBottomSectionRef = useRef<HTMLDivElement | null>(null);
  const prevShowPinnedRef = useRef(false);
  const reversedAnchorRef = useRef<ReversedArticleAnchor | null>(null);
  const reversedAnchorRafRef = useRef<number | null>(null);
  const reversedAnchorDirtyRef = useRef(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollPosMapRef = useRef<Map<string, number>>(new Map());
  const setScrollPos = useCallback((key: string, top: number) => {
    const map = scrollPosMapRef.current;
    map.delete(key);
    map.set(key, top);
    while (map.size > 100) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }, []);
  const localToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const actionSheetArticleRef = useRef<ArticleSummary | null>(null);
  actionSheetArticleRef.current = actionSheetArticle;
  const { arm: armGhostClickGuard } = useGhostClickGuard();
  const hasFavorites = favorites.length > 0;
  const effectiveHotMode: HotArticlesMode = hasFavorites ? hotMode : 'all';
  const isReversedBoardList = !isHotFeed && Boolean(settings.reverseArticleList);
  const feedKey = `${board}:${effectiveHotMode}:${activeQuery}`;
  const scrollKey = `${feedKey}:${isReversedBoardList ? 'rev' : 'norm'}`;
  useEffect(() => {
    return () => {
      if (reversedAnchorRafRef.current !== null) {
        cancelAnimationFrame(reversedAnchorRafRef.current);
        reversedAnchorRafRef.current = null;
      }
      reversedAnchorDirtyRef.current = false;
    };
  }, [scrollKey]);
  const scrollKeyRef = useRef(scrollKey);
  scrollKeyRef.current = scrollKey;
  const reversedInitialSettledKeyRef = useRef<string | null>(null);
  const reversedAutoLoadTokenRef = useRef<string | null>(null);
  const autoFillCountRef = useRef<{
    scrollKey: string;
    count: number;
    lastAttemptVisibleCount: number;
  }>({
    scrollKey: '',
    count: 0,
    lastAttemptVisibleCount: -1,
  });
  const pendingPrependScrollHeightRef = useRef<number | null>(null);
  const pendingAutoFillAnchorRef = useRef<{
    scrollKey: string;
    seenLoadingMore: boolean;
  } | null>(null);
  const pendingPullUpAnchorRef = useRef<{
    scrollKey: string;
    seenLoading: boolean;
  } | null>(null);
  const normalScrollStateRef = useRef<{
    scrollKey: string;
    wasVisible: boolean;
  } | null>(null);
  const reversedLayoutSnapshotRef = useRef<{
    scrollKey: string;
    selectedCategory: string;
    count: number;
    firstId: string;
    lastId: string;
    scrollHeight: number;
    wasVisible: boolean;
  } | null>(null);
  const activeQueryRef = useRef(activeQuery);
  activeQueryRef.current = activeQuery;
  const onSelectArticleRef = useRef(onSelectArticle);
  onSelectArticleRef.current = onSelectArticle;

  useEffect(() => {
    return () => {
      if (localToastTimerRef.current) clearTimeout(localToastTimerRef.current);
    };
  }, []);

  const notify = useCallback(
    (kind: 'ok' | 'err', text: string) => {
      if (onNotify) {
        onNotify(kind, text);
        return;
      }
      setLocalToast({ kind, text });
      if (localToastTimerRef.current) clearTimeout(localToastTimerRef.current);
      localToastTimerRef.current = setTimeout(() => {
        setLocalToast((cur) => (cur?.text === text ? null : cur));
      }, 3000);
    },
    [onNotify],
  );

  const showActionToast = useCallback(
    (text: string, actionLabel: string, onAction: () => void, durationMs = 5000) => {
      setLocalToast({ kind: 'ok', text, actionLabel, onAction });
      if (localToastTimerRef.current) clearTimeout(localToastTimerRef.current);
      localToastTimerRef.current = setTimeout(() => {
        setLocalToast((cur) => (cur?.text === text && cur.actionLabel === actionLabel ? null : cur));
        localToastTimerRef.current = null;
      }, durationMs);
    },
    [],
  );

  const handleMarkReadUpTo = useCallback(
    (art: ArticleSummary) => {
      const snapshot = markBoardReadUpTo(art.board, art.id);
      if (!snapshot) return;
      showActionToast('已標記看到這裡', '復原', () => {
        restoreBoardReadSnapshot(snapshot);
        setLocalToast(null);
        if (localToastTimerRef.current) {
          clearTimeout(localToastTimerRef.current);
          localToastTimerRef.current = null;
        }
        notify('ok', '已復原');
      });
    },
    [markBoardReadUpTo, restoreBoardReadSnapshot, showActionToast, notify],
  );

  const handleSelectRow = useCallback((art: ArticleSummary) => {
    pendingPullUpAnchorRef.current = null;
    pendingAutoFillAnchorRef.current = null;
    if (feedScrollElRef.current) {
      setScrollPos(scrollKeyRef.current, feedScrollElRef.current.scrollTop);
    }
    onSelectArticleRef.current(art);
  }, []);

  const handleOpenActions = useCallback(
    (art: ArticleSummary, source: 'touch' | 'contextmenu') => {
      if (art.isDeleted) return;
      clearWindowSelection();
      if (source === 'touch') {
        armGhostClickGuard(2_000);
      }
      const cur = actionSheetArticleRef.current;
      if (cur && cur.board === art.board && cur.id === art.id) return;
      setActionSheetArticle(art);
    },
    [armGhostClickGuard],
  );

  const handleLongPressTouchEnd = useCallback(() => {
    clearWindowSelection();
    armGhostClickGuard(500);
  }, [armGhostClickGuard]);

  // Defense-in-depth: clear any accidental WKWebView/browser text selection whenever the sheet opens
  useEffect(() => {
    if (actionSheetArticle !== null) {
      clearWindowSelection();
    }
  }, [actionSheetArticle]);

  const closeActionSheet = useCallback(() => {
    setActionSheetArticle(null);
  }, []);

  const handleThumbError = useCallback((thumbKey: string) => {
    setBrokenThumbs((prev) =>
      mergeBoundedRecord(prev, { [thumbKey]: true }, MAX_THUMB_CACHE_ENTRIES),
    );
  }, []);

  const handlePtrRefresh = useCallback(() => {
    setPtrRefreshing(true);
    onRefresh();
  }, [onRefresh]);

  useEffect(() => {
    if (!ptrRefreshing) return;
    if (!loading) {
      const t = setTimeout(() => setPtrRefreshing(false), 120);
      return () => clearTimeout(t);
    }
  }, [ptrRefreshing, loading]);

  const ptr = usePullToRefresh({
    target: feedScrollEl,
    onRefresh: handlePtrRefresh,
    refreshing: ptrRefreshing && loading,
    enabled:
      isVisible &&
      !requiresOver18 &&
      actionSheetArticle === null &&
      reportTarget === null &&
      !pushThresholdSheetOpen &&
      !isReversedBoardList,
  });

  const handleBoardRefresh = useCallback(() => {
    if (isReversedBoardList) {
      pendingPrependScrollHeightRef.current = null;
      reversedAnchorRef.current = null;
      pendingAutoFillAnchorRef.current = null;
      autoFillCountRef.current = {
        scrollKey: scrollKeyRef.current,
        count: 0,
        lastAttemptVisibleCount: -1,
      };
      pendingPullUpAnchorRef.current = {
        scrollKey: scrollKeyRef.current,
        seenLoading: false,
      };
    }
    onRefresh();
  }, [isReversedBoardList, onRefresh]);

  const handlePullUpRefresh = useCallback(() => {
    if (loading) return;
    setPullUpRefreshing(true);
    handleBoardRefresh();
  }, [loading, handleBoardRefresh]);

  useEffect(() => {
    if (!pullUpRefreshing) return;
    if (!loading) {
      const t = setTimeout(() => {
        setPullUpRefreshing(false);
        if (pendingPullUpAnchorRef.current && !pendingPullUpAnchorRef.current.seenLoading) {
          pendingPullUpAnchorRef.current = null;
        }
      }, 120);
      return () => clearTimeout(t);
    }
  }, [pullUpRefreshing, loading]);

  const pullUp = usePullUpToRefresh({
    target: feedScrollEl,
    onRefresh: handlePullUpRefresh,
    refreshing: pullUpRefreshing && loading,
    enabled:
      isVisible &&
      isReversedBoardList &&
      !requiresOver18 &&
      actionSheetArticle === null &&
      reportTarget === null &&
      !pushThresholdSheetOpen,
  });

  const isPullUpRefreshing =
    isReversedBoardList && (pullUp.state === 'refreshing' || (pullUpRefreshing && loading));
  const isPullUpReady = isReversedBoardList && !isPullUpRefreshing && pullUp.state === 'ready';
  const isPullUpPulling =
    isReversedBoardList && !isPullUpRefreshing && !isPullUpReady && pullUp.state === 'pulling';
  const pullUpEffectiveState: 'idle' | 'pulling' | 'ready' | 'refreshing' = isPullUpRefreshing
    ? 'refreshing'
    : isPullUpReady
      ? 'ready'
      : isPullUpPulling
        ? 'pulling'
        : 'idle';
  const isPullUpIndicatorVisible =
    isReversedBoardList &&
    (isPullUpRefreshing || isPullUpReady || isPullUpPulling || pullUp.pullDistance > 2);
  const pullUpIndicatorHeight = isPullUpIndicatorVisible
    ? Math.max(pullUp.pullDistance, isPullUpRefreshing ? PULL_UP_OVERLAY_HEIGHT_PX : 0)
    : 0;
  const pullUpOffset = isReversedBoardList
    ? isPullUpRefreshing
      ? PULL_UP_OVERLAY_HEIGHT_PX
      : pullUp.pullDistance > 0
        ? Math.min(PULL_UP_OVERLAY_HEIGHT_PX, Math.round(pullUp.pullDistance * 0.6))
        : 0
    : 0;

  // Tab order: [0] 我的最愛 | [1] 全站
  const hotModeIndex = effectiveHotMode === 'favorites' ? 0 : 1;

  const handleSwipeHotLeft = useCallback(() => {
    if (effectiveHotMode === 'favorites') {
      onHotModeChange?.('all');
    }
  }, [effectiveHotMode, onHotModeChange]);

  const handleSwipeHotRight = useCallback(() => {
    if (effectiveHotMode === 'all' && hasFavorites) {
      onHotModeChange?.('favorites');
    }
  }, [effectiveHotMode, hasFavorites, onHotModeChange]);

  const hotSwipe = useHorizontalSwipe({
    target: feedScrollEl,
    onSwipeLeft: handleSwipeHotLeft,
    onSwipeRight: handleSwipeHotRight,
    canSwipeLeft: effectiveHotMode === 'favorites',
    canSwipeRight: effectiveHotMode === 'all' && hasFavorites,
    enabled:
      isVisible &&
      isHotFeed &&
      Boolean(onHotModeChange) &&
      !requiresOver18 &&
      actionSheetArticle === null &&
      reportTarget === null &&
      !pushThresholdSheetOpen,
  });

  const isMobileViewportDefault =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? !window.matchMedia('(min-width: 768px)').matches
      : true;
  const effectiveCanSwipeBackToBoards = canSwipeBackToBoards ?? isMobileViewportDefault;
  const boardBackSwipeEnabled =
    isVisible &&
    !isHotFeed &&
    Boolean(onOpenBoardsDrawer) &&
    effectiveCanSwipeBackToBoards &&
    actionSheetArticle === null &&
    reportTarget === null &&
    !pushThresholdSheetOpen;

  const handleBoardBackSwipeRight = useCallback(() => {
    onOpenBoardsDrawer?.();
  }, [onOpenBoardsDrawer]);

  useSwipeBack({
    target: rootEl,
    onBack: handleBoardBackSwipeRight,
    enabled: boardBackSwipeEnabled,
    edgeOnly: false,
    mobileOnly: false,
    host: swipeBackHost ?? fallbackSwipeBackHost,
  });

  const hotTabSlide = useTabSlideAnimation(hotModeIndex, isHotFeed);
  const hotTabSlideElRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = hotTabSlideElRef.current;
    if (!el || !isHotFeed || hotTabSlide.slideKey === 0 || !hotTabSlide.className) return;
    // Replay CSS slide animation without remounting list subtree / flashing thumbnails
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';
  }, [isHotFeed, hotTabSlide.slideKey, hotTabSlide.className]);

  // Android back closes open search bar & clears active search query instead of leaving the board
  useBackHandler(isVisible && searchOpen, () => {
    setSearchOpen(false);
    if (isHotFeed) {
      setLocalHotFilter('');
    } else {
      setSearchInput('');
      if (activeQuery) onSearch('');
    }
  });

  // Release hidden search input focus when navigating away from the list on mobile
  useEffect(() => {
    if (!isVisible) {
      searchInputRef.current?.blur();
    }
  }, [isVisible]);

  const handleTriggerLoadMore = useCallback(() => {
    if (loadingMore) return;
    if (isReversedBoardList && feedScrollElRef.current) {
      pendingPrependScrollHeightRef.current = feedScrollElRef.current.scrollHeight;
      reversedAnchorRef.current = captureTopVisibleArticleAnchor(feedScrollElRef.current);
    }
    onLoadMore();
  }, [isReversedBoardList, loadingMore, onLoadMore]);

  // Smooth scroll to newest end when tapping active mobile nav tab or after publishing a post
  useEffect(() => {
    if (scrollToTopSignal > 0 && feedScrollEl) {
      const targetTop = isReversedBoardList ? feedScrollEl.scrollHeight : 0;
      setScrollPos(scrollKeyRef.current, targetTop);
      onScrollTopChange?.(targetTop);
      if (typeof feedScrollEl.scrollTo === 'function') {
        feedScrollEl.scrollTo({ top: targetTop, behavior: 'smooth' });
      } else {
        feedScrollEl.scrollTop = targetTop;
      }
    }
  }, [scrollToTopSignal, feedScrollEl, isReversedBoardList, onScrollTopChange]);

  // Infinite scroll (normal order): automatically load older pages when approaching bottom
  useEffect(() => {
    if (isReversedBoardList) return;
    const sentinel = loadMoreSentinelRef.current;
    if (
      !sentinel ||
      !feedScrollEl ||
      !hasMore ||
      loadingMore ||
      loading ||
      requiresOver18 ||
      Boolean(loadMoreError)
    ) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          onLoadMore();
        }
      },
      { root: feedScrollEl, rootMargin: '260px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    isReversedBoardList,
    hasMore,
    loadingMore,
    loading,
    requiresOver18,
    loadMoreError,
    onLoadMore,
    articles.length,
    feedScrollEl,
  ]);

  const visiblePinnedArticles = useMemo(() => {
    if (pinnedArticles.length === 0) return pinnedArticles;
    const blockedAuthorSet = new Set(blockedAuthors.map((a) => a.toLowerCase()));
    const hiddenArticleKeySet = new Set(hiddenArticleKeys);
    const lowerKeywords = blockedKeywords.map((k) => k.toLowerCase());
    return pinnedArticles.filter((a) => {
      if (hiddenArticleKeySet.has(`${a.board.toLowerCase()}:${a.id}`)) return false;
      if (blockedAuthorSet.has(a.author.toLowerCase())) return false;
      if (lowerKeywords.some((kw) => a.title.toLowerCase().includes(kw))) return false;
      return true;
    });
  }, [pinnedArticles, blockedAuthors, blockedKeywords, hiddenArticleKeys]);

  // Keep local input synced if external search (like "同標題串") triggered
  React.useEffect(() => {
    setSearchInput(activeQuery);
    if (activeQuery) setSearchOpen(true);
  }, [activeQuery]);

  // Reset filters & transient UI state when switching board or hot scope
  React.useEffect(() => {
    setSelectedCategory('__all__');
    setLocalHotFilter('');
    setExpandedHotGroups({});
    setShowPinned(false);
    setActionSheetArticle(null);
    setReportTarget(null);
    setPushThresholdSheetOpen(false);
    if (localToastTimerRef.current) {
      clearTimeout(localToastTimerRef.current);
      localToastTimerRef.current = null;
    }
    setLocalToast(null);
    if (board === HOT_ARTICLES_BOARD || !activeQueryRef.current) {
      setSearchOpen(false);
      setSearchInput('');
    }
  }, [board, hotMode]);

  const favoriteBoardSet = useMemo(
    () => new Set(favorites.map((b) => b.trim().toLowerCase()).filter(Boolean)),
    [favorites],
  );

  const boardTitleLookup = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of hotBoards) {
      if (b.name && b.title) {
        map.set(b.name.toLowerCase(), b.title);
      }
    }
    return map;
  }, [hotBoards]);

  const boardNuserLookup = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of hotBoards) {
      const key = b.name?.trim().toLowerCase();
      if (!key || typeof b.nuser !== 'number' || !Number.isFinite(b.nuser)) continue;
      const prev = map.get(key);
      if (prev === undefined || b.nuser > prev) {
        map.set(key, b.nuser);
      }
    }
    return map;
  }, [hotBoards]);

  // Extract top categories present in loaded articles for instant category pills
  // Always keep an actively selected category chip visible even if it falls outside the top 6.
  const topCategories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of articles) {
      if (!a.isDeleted && a.category) {
        counts.set(a.category, (counts.get(a.category) || 0) + 1);
      }
    }
    const top = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([cat]) => cat);
    if (
      selectedCategory !== '__all__' &&
      selectedCategory !== '__boom__' &&
      selectedCategory !== '__hot30__' &&
      !top.includes(selectedCategory)
    ) {
      return [...top, selectedCategory];
    }
    return top;
  }, [articles, selectedCategory]);

  // Filter hot articles by selected time window (6h / 24h / 72h) instantaneously with 0 extra fetches
  const timeFilteredArticles = useMemo(() => {
    if (!isHotFeed) return articles;
    const maxHours = hotTimeWindow === '6h' ? 6 : hotTimeWindow === '24h' ? 24 : 72;
    return articles.filter((a) => {
      const age = (a as HotArticleItem).ageHours;
      return typeof age === 'number' ? age <= maxHours : true;
    });
  }, [articles, isHotFeed, hotTimeWindow]);

  const hasWiderFavoriteArticles = useMemo(() => {
    if (!isHotFeed || hotTimeWindow === '72h') return false;
    const hasCurrentFav = timeFilteredArticles.some((a) =>
      favoriteBoardSet.has(a.board.toLowerCase()),
    );
    if (hasCurrentFav) return false;
    return articles.some((a) => favoriteBoardSet.has(a.board.toLowerCase()));
  }, [isHotFeed, hotTimeWindow, timeFilteredArticles, favoriteBoardSet, articles]);

  const boardLower = board.trim().toLowerCase();
  const pushThreshold = isHotFeed
    ? DEFAULT_BOARD_PUSH_THRESHOLD
    : (settings.boardPushThresholds?.[boardLower] ?? DEFAULT_BOARD_PUSH_THRESHOLD);

  const handleSavePushThreshold = useCallback(
    (nextThreshold: number, activateFilter = true) => {
      if (isHotFeed || !boardLower) return;
      const clamped = Math.max(
        MIN_BOARD_PUSH_THRESHOLD,
        Math.min(MAX_BOARD_PUSH_THRESHOLD, Math.round(nextThreshold)),
      );
      const nextMap = { ...(settings.boardPushThresholds ?? {}) };
      if (clamped === DEFAULT_BOARD_PUSH_THRESHOLD) {
        delete nextMap[boardLower];
      } else {
        nextMap[boardLower] = clamped;
      }
      updateSettings({ boardPushThresholds: nextMap });
      if (activateFilter) {
        setSelectedCategory('__hot30__');
      }
      setPushThresholdSheetOpen(false);
    },
    [isHotFeed, boardLower, settings.boardPushThresholds, updateSettings],
  );

  const { visibleArticles, hiddenCount } = useMemo(() => {
    let hidden = 0;
    const blockedAuthorSet = new Set(blockedAuthors.map((a) => a.toLowerCase()));
    const hiddenArticleKeySet = new Set(hiddenArticleKeys);
    const lowerKeywords = blockedKeywords.map((k) => k.toLowerCase());
    const hotFilterLower = localHotFilter.trim().toLowerCase();
    const source = isHotFeed ? timeFilteredArticles : articles;

    const list = source.filter((a) => {
      if (isHotFeed && effectiveHotMode === 'favorites' && !favoriteBoardSet.has(a.board.toLowerCase())) {
        return false;
      }
      if (hiddenArticleKeySet.has(`${a.board.toLowerCase()}:${a.id}`)) {
        hidden++;
        return false;
      }
      if (blockedAuthorSet.has(a.author.toLowerCase())) {
        hidden++;
        return false;
      }
      if (lowerKeywords.some((kw) => a.title.toLowerCase().includes(kw))) {
        hidden++;
        return false;
      }
      if (isHotFeed) {
        if (
          hotFilterLower &&
          !a.title.toLowerCase().includes(hotFilterLower) &&
          !a.board.toLowerCase().includes(hotFilterLower) &&
          !a.author.toLowerCase().includes(hotFilterLower)
        ) {
          return false;
        }
        return true;
      }
      if (selectedCategory === '__boom__') {
        return a.pushScore >= 100 || a.pushRaw === '爆';
      }
      if (selectedCategory === '__hot30__') {
        return a.pushScore >= pushThreshold;
      }
      if (selectedCategory !== '__all__') {
        return a.category === selectedCategory;
      }
      return true;
    });
    return { visibleArticles: list, hiddenCount: hidden };
  }, [
    articles,
    timeFilteredArticles,
    blockedAuthors,
    blockedKeywords,
    hiddenArticleKeys,
    selectedCategory,
    pushThreshold,
    isHotFeed,
    effectiveHotMode,
    favoriteBoardSet,
    localHotFilter,
  ]);

  const displayedArticles = useMemo(
    () => (isReversedBoardList ? [...visibleArticles].reverse() : visibleArticles),
    [isReversedBoardList, visibleArticles],
  );

  // Reset top auto-load guard once loadingMore finishes or article count / board / error changes
  useEffect(() => {
    if (!loadingMore) {
      reversedAutoLoadTokenRef.current = null;
    }
  }, [loadingMore, loadMoreError, scrollKey, visibleArticles.length]);

  // Auto-fill short initial pages in reversed mode (e.g. newly rolled-over index page with 2 articles)
  useEffect(() => {
    if (!isReversedBoardList || loading) {
      if (autoFillCountRef.current.scrollKey !== scrollKey || loading) {
        autoFillCountRef.current = {
          scrollKey,
          count: 0,
          lastAttemptVisibleCount: -1,
        };
      }
      return;
    }
    if (autoFillCountRef.current.scrollKey !== scrollKey) {
      autoFillCountRef.current = {
        scrollKey,
        count: 0,
        lastAttemptVisibleCount: -1,
      };
    }
    if (
      !isVisible ||
      requiresOver18 ||
      !feedScrollEl ||
      !hasMore ||
      loadingMore ||
      Boolean(loadMoreError) ||
      visibleArticles.length === 0 ||
      reversedInitialSettledKeyRef.current !== scrollKey
    ) {
      return;
    }
    const needsFill =
      (feedScrollEl.clientHeight > 0 &&
        feedScrollEl.scrollHeight <= feedScrollEl.clientHeight + 160) ||
      visibleArticles.length < 12;
    if (!needsFill) return;
    if (autoFillCountRef.current.count >= 3) return;
    if (autoFillCountRef.current.lastAttemptVisibleCount === visibleArticles.length) return;
    const token = `${scrollKey}:${visibleArticles.length}`;
    if (reversedAutoLoadTokenRef.current === token) return;
    reversedAutoLoadTokenRef.current = token;
    autoFillCountRef.current = {
      scrollKey,
      count: autoFillCountRef.current.count + 1,
      lastAttemptVisibleCount: visibleArticles.length,
    };
    pendingAutoFillAnchorRef.current = {
      scrollKey,
      seenLoadingMore: false,
    };
    handleTriggerLoadMore();
  }, [
    isReversedBoardList,
    isVisible,
    requiresOver18,
    feedScrollEl,
    hasMore,
    loading,
    loadingMore,
    loadMoreError,
    scrollKey,
    visibleArticles.length,
    handleTriggerLoadMore,
  ]);

  // Infinite scroll (reversed order): seamlessly load older pages as user approaches the top
  useEffect(() => {
    if (
      !isReversedBoardList ||
      !isVisible ||
      !hasMore ||
      loadingMore ||
      loading ||
      requiresOver18 ||
      Boolean(loadMoreError) ||
      visibleArticles.length === 0 ||
      !feedScrollEl ||
      reversedInitialSettledKeyRef.current !== scrollKey
    ) {
      return;
    }
    const sentinel = topLoadMoreSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        if (reversedInitialSettledKeyRef.current !== scrollKey) return;
        const isUnfilledViewport =
          (feedScrollEl.clientHeight > 0 &&
            feedScrollEl.scrollHeight <= feedScrollEl.clientHeight + 160) ||
          (feedScrollEl.clientHeight === 0 && visibleArticles.length < 12);
        if (
          isUnfilledViewport &&
          autoFillCountRef.current.scrollKey === scrollKey &&
          autoFillCountRef.current.count >= 3
        ) {
          return;
        }
        const token = `${scrollKey}:${visibleArticles.length}`;
        if (reversedAutoLoadTokenRef.current === token) return;
        reversedAutoLoadTokenRef.current = token;
        if (isUnfilledViewport) {
          const prevCount =
            autoFillCountRef.current.scrollKey === scrollKey
              ? autoFillCountRef.current.count
              : 0;
          autoFillCountRef.current = {
            scrollKey,
            count: prevCount + 1,
            lastAttemptVisibleCount: visibleArticles.length,
          };
          pendingAutoFillAnchorRef.current = {
            scrollKey,
            seenLoadingMore: false,
          };
        }
        handleTriggerLoadMore();
      },
      { root: feedScrollEl, rootMargin: '220px 0px 0px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [
    isReversedBoardList,
    isVisible,
    hasMore,
    loadingMore,
    loading,
    requiresOver18,
    loadMoreError,
    scrollKey,
    articles.length,
    visibleArticles.length,
    feedScrollEl,
    handleTriggerLoadMore,
  ]);

  // Restore saved scrollTop when briefly revealed under a sliding ArticleReader on mobile
  useLayoutEffect(() => {
    if (!isPeeking || isVisible || !feedScrollEl || requiresOver18) return;
    const saved = scrollPosMapRef.current.get(scrollKey);
    if (saved !== undefined) {
      feedScrollEl.scrollTop = saved;
    } else if (isReversedBoardList) {
      feedScrollEl.scrollTop = feedScrollEl.scrollHeight;
    }
  }, [isPeeking, isVisible, feedScrollEl, requiresOver18, scrollKey, isReversedBoardList]);

  // Manage scroll restoration, reversed initial scroll-to-bottom, and prepend scroll preservation
  useLayoutEffect(() => {
    if (!isVisible) {
      if (reversedLayoutSnapshotRef.current) {
        reversedLayoutSnapshotRef.current.wasVisible = false;
      }
      if (normalScrollStateRef.current) {
        normalScrollStateRef.current.wasVisible = false;
      }
      return;
    }
    if (!feedScrollEl || requiresOver18) return;

    if (!isReversedBoardList) {
      reversedInitialSettledKeyRef.current = null;
      reversedLayoutSnapshotRef.current = null;
      reversedAnchorRef.current = null;
      pendingPrependScrollHeightRef.current = null;
      pendingAutoFillAnchorRef.current = null;
      pendingPullUpAnchorRef.current = null;
      const prevNormal = normalScrollStateRef.current;
      const saved = scrollPosMapRef.current.get(scrollKey);
      if (prevNormal?.scrollKey !== scrollKey) {
        feedScrollEl.scrollTop = saved ?? 0;
      } else if (!prevNormal.wasVisible && saved !== undefined) {
        feedScrollEl.scrollTop = saved;
      }
      normalScrollStateRef.current = {
        scrollKey,
        wasVisible: true,
      };
      return;
    }

    normalScrollStateRef.current = null;

    const pendingAnchor = pendingPullUpAnchorRef.current;
    if (pendingAnchor && pendingAnchor.scrollKey !== scrollKey) {
      pendingPullUpAnchorRef.current = null;
    } else if (pendingAnchor && loading) {
      pendingAnchor.seenLoading = true;
    }

    const pendingAutoFill = pendingAutoFillAnchorRef.current;
    if (pendingAutoFill && pendingAutoFill.scrollKey !== scrollKey) {
      pendingAutoFillAnchorRef.current = null;
    } else if (pendingAutoFill && loadingMore) {
      pendingAutoFill.seenLoadingMore = true;
    }

    if (displayedArticles.length === 0) {
      return;
    }

    const firstId = `${displayedArticles[0].board}:${displayedArticles[0].id}`;
    const lastId = `${displayedArticles[displayedArticles.length - 1].board}:${displayedArticles[displayedArticles.length - 1].id}`;
    const prev = reversedLayoutSnapshotRef.current;

    // 0. Bottom pull-up refresh completion: keep user anchored cleanly at bottom showing fresh articles
    const activeAnchor = pendingPullUpAnchorRef.current;
    if (activeAnchor && activeAnchor.scrollKey === scrollKey && !loading) {
      const articlesChanged =
        !prev ||
        prev.scrollKey !== scrollKey ||
        prev.selectedCategory !== selectedCategory ||
        displayedArticles.length !== prev.count ||
        firstId !== prev.firstId ||
        lastId !== prev.lastId;
      if (activeAnchor.seenLoading || articlesChanged) {
        feedScrollEl.scrollTop = feedScrollEl.scrollHeight;
        setScrollPos(scrollKey, feedScrollEl.scrollTop);
        pendingPullUpAnchorRef.current = null;
        pendingAutoFillAnchorRef.current = null;
        pendingPrependScrollHeightRef.current = null;
        reversedInitialSettledKeyRef.current = scrollKey;
        reversedLayoutSnapshotRef.current = {
          scrollKey,
          selectedCategory,
          count: displayedArticles.length,
          firstId,
          lastId,
          scrollHeight: feedScrollEl.scrollHeight,
          wasVisible: true,
        };
        return;
      }
    }

    // 1. Prepend preservation: older articles prepended at TOP while reading in reversed mode
    if (
      prev &&
      prev.scrollKey === scrollKey &&
      prev.selectedCategory === selectedCategory &&
      displayedArticles.length > prev.count &&
      firstId !== prev.firstId
    ) {
      if (pendingAutoFillAnchorRef.current?.scrollKey === scrollKey) {
        feedScrollEl.scrollTop = feedScrollEl.scrollHeight;
        setScrollPos(scrollKey, feedScrollEl.scrollTop);
        pendingAutoFillAnchorRef.current = null;
      } else {
        const anchor = reversedAnchorRef.current;
        const anchorEl = anchor ? findArticleRowByKey(feedScrollEl, anchor.key) : null;
        if (anchor && anchorEl) {
          const scrollRect = feedScrollEl.getBoundingClientRect();
          const nextRect = anchorEl.getBoundingClientRect();
          const delta = nextRect.top - scrollRect.top - anchor.offsetTop;
          const nextScrollTop = Math.max(0, Math.round(feedScrollEl.scrollTop + delta));
          if (delta !== 0 || !prev.wasVisible) {
            feedScrollEl.scrollTop = nextScrollTop;
            setScrollPos(scrollKey, feedScrollEl.scrollTop);
          }
        } else {
          const baseScrollHeight = pendingPrependScrollHeightRef.current ?? prev.scrollHeight;
          const delta = feedScrollEl.scrollHeight - baseScrollHeight;
          const baseScrollTop = !prev.wasVisible
            ? (scrollPosMapRef.current.get(scrollKey) ?? feedScrollEl.scrollTop)
            : feedScrollEl.scrollTop;
          const nextScrollTop = delta > 0 ? baseScrollTop + delta : baseScrollTop;
          if (delta > 0 || !prev.wasVisible) {
            feedScrollEl.scrollTop = nextScrollTop;
            setScrollPos(scrollKey, feedScrollEl.scrollTop);
          }
        }
      }
      pendingPrependScrollHeightRef.current = null;
      reversedInitialSettledKeyRef.current = scrollKey;
      reversedAnchorRef.current = captureTopVisibleArticleAnchor(feedScrollEl);
      reversedLayoutSnapshotRef.current = {
        scrollKey,
        selectedCategory,
        count: displayedArticles.length,
        firstId,
        lastId,
        scrollHeight: feedScrollEl.scrollHeight,
        wasVisible: true,
      };
      return;
    }

    // 2. Initial entry (auto-scroll to newest articles at bottom) or returning to saved position
    if (reversedInitialSettledKeyRef.current !== scrollKey || prev?.scrollKey !== scrollKey) {
      const saved = scrollPosMapRef.current.get(scrollKey);
      if (saved !== undefined) {
        feedScrollEl.scrollTop = saved;
      } else {
        feedScrollEl.scrollTop = feedScrollEl.scrollHeight;
      }
      reversedInitialSettledKeyRef.current = scrollKey;
    } else if (prev && prev.scrollKey === scrollKey && prev.selectedCategory !== selectedCategory) {
      feedScrollEl.scrollTop = feedScrollEl.scrollHeight;
      setScrollPos(scrollKey, feedScrollEl.scrollTop);
    } else if (prev && !prev.wasVisible) {
      const saved = scrollPosMapRef.current.get(scrollKey);
      if (saved !== undefined) {
        feedScrollEl.scrollTop = saved;
      }
    }

    if (!loadingMore) {
      pendingPrependScrollHeightRef.current = null;
      if (pendingAutoFillAnchorRef.current?.seenLoadingMore) {
        pendingAutoFillAnchorRef.current = null;
      }
    }
    reversedAnchorRef.current = captureTopVisibleArticleAnchor(feedScrollEl);
    reversedLayoutSnapshotRef.current = {
      scrollKey,
      selectedCategory,
      count: displayedArticles.length,
      firstId,
      lastId,
      scrollHeight: feedScrollEl.scrollHeight,
      wasVisible: true,
    };
  }, [
    isVisible,
    isReversedBoardList,
    scrollKey,
    feedScrollEl,
    requiresOver18,
    selectedCategory,
    displayedArticles,
    loading,
    loadingMore,
  ]);

  // Scroll newly expanded bottom pinned announcements into view in reversed mode
  useEffect(() => {
    const wasShown = prevShowPinnedRef.current;
    prevShowPinnedRef.current = showPinned;
    if (isReversedBoardList && showPinned && !wasShown) {
      const el = pinnedBottomSectionRef.current;
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  }, [isReversedBoardList, showPinned]);

  const isGroupedHotView = isHotFeed && settings.hotFeedLayout === 'by-board';

  const hotBoardGroups = useMemo(() => {
    if (!isGroupedHotView || visibleArticles.length === 0) return [];
    const byKey = new Map<
      string,
      {
        key: string;
        board: string;
        title?: string;
        articles: ArticleSummary[];
        maxHotScore: number;
      }
    >();
    const hotGroupSort = settings.hotGroupSort;
    const favoriteOrderMap = new Map<string, number>();
    if (hotGroupSort === 'favorites' && effectiveHotMode === 'favorites') {
      favorites.forEach((favBoard, idx) => {
        const k = favBoard.trim().toLowerCase();
        if (k && !favoriteOrderMap.has(k)) {
          favoriteOrderMap.set(k, idx);
        }
      });
    }

    for (const art of visibleArticles) {
      const key = art.board.toLowerCase();
      const score = (art as HotArticleItem).hotScore ?? art.pushScore;
      const existing = byKey.get(key);
      if (existing) {
        existing.articles.push(art);
        if (score > existing.maxHotScore) existing.maxHotScore = score;
      } else {
        byKey.set(key, {
          key,
          board: art.board,
          title: boardTitleLookup.get(key),
          articles: [art],
          maxHotScore: score,
        });
      }
    }

    const groups = Array.from(byKey.values());
    groups.sort((a, b) => {
      if (hotGroupSort === 'favorites' && effectiveHotMode === 'favorites') {
        const idxA = favoriteOrderMap.get(a.key);
        const idxB = favoriteOrderMap.get(b.key);
        if (idxA !== undefined && idxB !== undefined && idxA !== idxB) return idxA - idxB;
        if (idxA !== undefined && idxB === undefined) return -1;
        if (idxB !== undefined && idxA === undefined) return 1;
      } else if (hotGroupSort === 'popularity') {
        const nuserA = boardNuserLookup.get(a.key) ?? -1;
        const nuserB = boardNuserLookup.get(b.key) ?? -1;
        if (nuserB !== nuserA) return nuserB - nuserA;
      }
      if (b.maxHotScore !== a.maxHotScore) return b.maxHotScore - a.maxHotScore;
      return b.articles.length - a.articles.length;
    });

    return groups;
  }, [
    isGroupedHotView,
    visibleArticles,
    favorites,
    boardTitleLookup,
    boardNuserLookup,
    effectiveHotMode,
    settings.hotGroupSort,
  ]);

  const displayedHotArticles = useMemo(() => {
    if (!isHotFeed) return [] as ArticleSummary[];
    if (!isGroupedHotView) return visibleArticles;
    const out: ArticleSummary[] = [];
    for (const group of hotBoardGroups) {
      const limit = expandedHotGroups[group.key]
        ? group.articles.length
        : HOT_GROUP_INITIAL_LIMIT;
      for (let i = 0; i < Math.min(limit, group.articles.length); i++) {
        out.push(group.articles[i]);
      }
    }
    return out;
  }, [isHotFeed, isGroupedHotView, visibleArticles, hotBoardGroups, expandedHotGroups]);

  const topVisibleHotKey = useMemo(() => {
    if (!isHotFeed) return '';
    return displayedHotArticles
      .slice(0, 14)
      .map((a) => `${a.board}:${a.id}`)
      .join('|');
  }, [isHotFeed, displayedHotArticles]);

  const topVisibleHotArticlesRef = useRef<ArticleSummary[]>([]);
  topVisibleHotArticlesRef.current = isHotFeed ? displayedHotArticles.slice(0, 14) : [];

  const showHotThumbnails =
    settings.autoLoadImages &&
    !(settings.listDensity === 'ultra' && settings.hideHotThumbnailsInUltra);

  // Politely hydrate right-side image thumbnails for the currently visible top Hot Articles (48KB capped on native)
  useEffect(() => {
    if (!isHotFeed || !showHotThumbnails || !topVisibleHotKey) return;
    return hydrateHotThumbnails({
      articles: topVisibleHotArticlesRef.current,
      over18: settings.over18Confirmed,
      maxArticles: 14,
      concurrency: 3,
      onBatch: (updates) => {
        setHotThumbs((prev) => mergeBoundedRecord(prev, updates, MAX_THUMB_CACHE_ENTRIES));
      },
    });
  }, [isHotFeed, topVisibleHotKey, showHotThumbnails, settings.over18Confirmed]);

  const parsedSearchJump = useMemo(
    () =>
      parseArticleJumpTarget(
        isHotFeed ? localHotFilter : searchInput,
        isHotFeed ? null : board,
      ),
    [isHotFeed, localHotFilter, searchInput, board],
  );

  const handleSubmitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    searchInputRef.current?.blur();
    if (parsedSearchJump && parsedSearchJump.board && onJumpToArticle) {
      onJumpToArticle(parsedSearchJump.board, parsedSearchJump.articleId);
      setSearchInput('');
      setLocalHotFilter('');
      setSearchOpen(false);
      return;
    }
    if (isHotFeed) return;
    onSearch(searchInput.trim());
  };

  const handleClearSearch = useCallback(() => {
    if (isHotFeed) {
      setLocalHotFilter('');
      setSearchOpen(false);
      return;
    }
    setSearchInput('');
    if (activeQueryRef.current) {
      onSearch('');
    }
    setSearchOpen(false);
  }, [isHotFeed, onSearch]);

  // Escape closes open search input & clears transient filter
  useEffect(() => {
    if (!isVisible || !searchOpen || actionSheetArticle !== null || reportTarget !== null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      handleClearSearch();
      searchInputRef.current?.blur();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isVisible, searchOpen, actionSheetArticle, reportTarget, handleClearSearch]);

  const handleOpenHotGroupBoard = useCallback(
    (targetBoard: string) => {
      if (onOpenBoard) {
        onOpenBoard(targetBoard);
      } else {
        onSearch('', targetBoard);
      }
    },
    [onOpenBoard, onSearch],
  );

  const handleToggleHotGroupExpand = useCallback((groupKey: string) => {
    setExpandedHotGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  }, []);

  const fav = !isHotFeed && isFavorite(board);
  const hotTimeWindowLabel = hotTimeWindow === '6h' ? '6h' : hotTimeWindow === '24h' ? '24h' : '3天';
  const hotSubtitle = useMemo(() => {
    if (!isHotFeed) return boardTitle;
    if (loading && articles.length === 0) return '正在直連 PTT 即時彙整…';
    if (hotMeta && hotMeta.scannedCount > 0) {
      const updated = formatRelativeAge(Math.floor(hotMeta.updatedAt / 1000));
      return `已掃描 ${hotMeta.scannedCount} 看板 · ${updated}更新`;
    }
    return '即時彙整 PTT 熱門看板高推文';
  }, [isHotFeed, boardTitle, loading, articles.length, hotMeta]);

  return (
    <div
      ref={setRootEl}
      className="relative flex h-full w-full min-w-0 flex-col overflow-hidden bg-[var(--bg-app)]"
    >
      {/* Sticky Top Header */}
      <div className="pt-safe @container relative border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-md">
        <div
          className={`flex items-center justify-between gap-x-2 gap-y-1.5 px-3 py-2 ${
            isHotFeed ? '@max-[21.5rem]:flex-wrap' : ''
          }`}
        >
          <div className="order-1 flex min-w-0 flex-1 items-center gap-2">
            {showBackButton && !isHotFeed && (
              <button
                type="button"
                onClick={onOpenBoardsDrawer}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-primary)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
                title="返回看板列表"
                aria-label="返回看板列表"
              >
                <ArrowLeft className="h-4.5 w-4.5" />
              </button>
            )}
            <div className="min-w-0 flex-1 text-left">
              <h1 className="m-0 min-w-0 text-base font-bold tracking-tight text-[var(--text-primary)]">
                <button
                  type="button"
                  onClick={() => {
                    if (!feedScrollEl) return;
                    const targetTop = isReversedBoardList ? feedScrollEl.scrollHeight : 0;
                    if (typeof feedScrollEl.scrollTo === 'function') {
                      feedScrollEl.scrollTo({ top: targetTop, behavior: 'smooth' });
                    } else {
                      feedScrollEl.scrollTop = targetTop;
                    }
                  }}
                  className="flex min-w-0 max-w-full items-center gap-1.5 text-left"
                  title={isReversedBoardList ? '點擊回到最新文章' : '點擊回到頂部'}
                >
                  {isHotFeed && <Flame className="h-4 w-4 shrink-0 text-rose-400" />}
                  <span className="truncate">{isHotFeed ? '熱門文章' : board}</span>
                  {!isHotFeed && activeQuery && (
                    <span className="max-w-[140px] truncate rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[0.625rem] font-medium text-[var(--accent-strong)]">
                      搜: {activeQuery}
                    </span>
                  )}
                </button>
              </h1>
              {hotSubtitle && (
                <p className="truncate text-[0.6875rem] text-[var(--text-muted)]">{hotSubtitle}</p>
              )}
            </div>
          </div>

          {isHotFeed && (
            <div
              role="group"
              aria-label="時間範圍篩選"
              className="relative order-2 inline-grid shrink-0 grid-cols-3 items-center rounded-xl bg-[var(--bg-segment-track)] p-0.5 text-[0.6875rem] font-medium @max-[21.5rem]:order-3 @max-[21.5rem]:grid @max-[21.5rem]:w-full"
            >
              <span
                aria-hidden="true"
                className="segment-active minptt-segment-indicator pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%-0.25rem)/3)] rounded-lg bg-[var(--bg-segment-active)] shadow-xs"
                style={{
                  transform: `translate3d(${
                    (hotTimeWindow === '6h' ? 0 : hotTimeWindow === '24h' ? 1 : 2) * 100
                  }%, 0, 0)`,
                }}
              />
              {(
                [
                  { id: '6h', label: '6h' },
                  { id: '24h', label: '24h' },
                  { id: '72h', label: '3天' },
                ] as const
              ).map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => setHotTimeWindow(w.id)}
                  className={`relative z-10 flex min-h-[2rem] min-w-[2.125rem] items-center justify-center whitespace-nowrap rounded-lg px-2 py-1.5 transition-colors ${
                    hotTimeWindow === w.id
                      ? 'font-semibold text-[var(--accent-strong)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {w.label}
                </button>
              ))}
            </div>
          )}

          <div className="order-3 flex shrink-0 items-center gap-0.5 @max-[21.5rem]:order-2">
            {!isHotFeed && onComposePost && (
              <button
                type="button"
                onClick={() => onComposePost(board)}
                title={`在 ${board} 板發表文章`}
                aria-label="發表文章"
                className="flex h-9 w-9 items-center justify-center rounded-xl text-[var(--accent-strong)] transition active:scale-95 hover:bg-[var(--bg-hover)]"
              >
                <PenSquare className="h-4 w-4" />
              </button>
            )}
            {!isHotFeed && (
              <button
                type="button"
                onClick={(e) => {
                  if (!fav) triggerIconPop(e.currentTarget);
                  toggleFavorite(board);
                }}
                title={fav ? '從最愛移除' : '加入最愛'}
                aria-label={fav ? '從最愛移除' : '加入最愛'}
                className={`flex h-9 w-9 items-center justify-center rounded-xl transition active:scale-95 hover:bg-[var(--bg-hover)] ${
                  fav ? 'text-amber-400' : 'text-[var(--text-secondary)]'
                }`}
              >
                <Star className={`h-4 w-4 ${fav ? 'fill-current' : ''}`} />
              </button>
            )}
            <button
              type="button"
              onClick={() => setSearchOpen((v) => !v)}
              title={isHotFeed ? '過濾熱門文章標題或看板' : '搜尋看板文章'}
              aria-label={isHotFeed ? '過濾熱門文章' : '搜尋看板文章'}
              className={`flex h-9 w-9 items-center justify-center rounded-xl transition active:scale-95 hover:bg-[var(--bg-hover)] ${
                searchOpen || activeQuery || localHotFilter
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-strong)]'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              <Search className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleBoardRefresh}
              title="重新整理文章列表 (r)"
              aria-label="重新整理文章列表"
              className={`${
                isReversedBoardList ? 'flex' : 'hidden sm:flex'
              } h-9 w-9 items-center justify-center rounded-xl text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)]`}
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Row 2: Clean Single-Row Hot Feed Bar (Left: Scope Pills | Right: 分區 / 混搭) */}
        {isHotFeed && (
          <div
            data-testid="hot-filter-strip"
            className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/60 px-3 py-2 text-xs @max-[20.5rem]:gap-1.5 @max-[20.5rem]:text-[0.71875rem]"
          >
            <div className="flex min-w-0 items-center gap-1.5 @max-[20.5rem]:gap-1">
              {hasFavorites && (
                <button
                  type="button"
                  aria-pressed={effectiveHotMode === 'favorites'}
                  onClick={() => onHotModeChange?.('favorites')}
                  className={`inline-flex min-h-[2rem] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 py-1 transition active:scale-95 @max-[20.5rem]:px-2.5 ${
                    effectiveHotMode === 'favorites'
                      ? 'bg-[var(--accent)] font-semibold text-[var(--accent-fg)] shadow-xs'
                      : 'bg-[var(--bg-elevated)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Star
                    className={`h-3 w-3 shrink-0 ${
                      effectiveHotMode === 'favorites' ? 'fill-current' : 'text-amber-400'
                    }`}
                  />
                  <span>我的最愛</span>
                </button>
              )}

              <button
                type="button"
                aria-pressed={effectiveHotMode === 'all'}
                onClick={() => onHotModeChange?.('all')}
                className={`inline-flex min-h-[2rem] shrink-0 items-center whitespace-nowrap rounded-full px-3 py-1 transition active:scale-95 @max-[20.5rem]:px-2.5 ${
                  effectiveHotMode === 'all'
                    ? 'bg-[var(--accent)] font-semibold text-[var(--accent-fg)] shadow-xs'
                    : 'bg-[var(--bg-elevated)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                全站
              </button>
            </div>

            <div
              role="group"
              aria-label="熱門文章排版"
              data-testid="hot-layout-toggle"
              className="relative inline-grid shrink-0 grid-cols-2 items-center rounded-full bg-[var(--bg-segment-track)] p-0.5 text-xs font-medium @max-[20.5rem]:text-[0.71875rem]"
            >
              <span
                aria-hidden="true"
                className="segment-active minptt-segment-indicator pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%-0.25rem)/2)] rounded-full bg-[var(--bg-segment-active)] shadow-xs"
                style={{
                  transform: `translate3d(${(settings.hotFeedLayout === 'mixed' ? 1 : 0) * 100}%, 0, 0)`,
                }}
              />
              {(
                [
                  { id: 'by-board', label: '分區' },
                  { id: 'mixed', label: '混搭' },
                ] as Array<{ id: HotFeedLayout; label: string }>
              ).map((opt) => {
                const active = settings.hotFeedLayout === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => updateSettings({ hotFeedLayout: opt.id })}
                    className={`relative z-10 flex min-h-[1.875rem] items-center justify-center whitespace-nowrap rounded-full px-2.5 py-1 transition-colors @max-[20.5rem]:px-2 ${
                      active
                        ? 'font-semibold text-[var(--accent-strong)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Collapsible Native PTT Search Bar (or Instant Local Filter in Hot Feed) */}
        {searchOpen && (
          <form onSubmit={handleSubmitSearch} className="minptt-preview-in border-t border-[var(--border-subtle)] px-3 py-2">
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={isHotFeed ? localHotFilter : searchInput}
                  onChange={(e) =>
                    isHotFeed ? setLocalHotFilter(e.target.value) : setSearchInput(e.target.value)
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      handleClearSearch();
                      searchInputRef.current?.blur();
                    }
                  }}
                  placeholder={
                    isHotFeed
                      ? '篩選熱門文章，或貼上 #AID (看板) / 網址...'
                      : '搜尋標題、author:ID、#AID 或網址...'
                  }
                  autoFocus={isVisible && !activeQuery}
                  className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] py-1.5 pr-9 pl-8 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
                />
                {(isHotFeed ? localHotFilter : searchInput) && (
                  <button
                    type="button"
                    onClick={handleClearSearch}
                    aria-label="清除搜尋"
                    className="absolute right-0.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {!isHotFeed && (
                <button
                  type="submit"
                  className="shrink-0 rounded-xl bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-fg)] transition hover:brightness-110"
                >
                  搜尋
                </button>
              )}
            </div>
            {parsedSearchJump && parsedSearchJump.board && onJumpToArticle && (
              <button
                type="submit"
                className="mt-2 flex w-full items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-[var(--accent-soft)] px-3 py-2 text-left text-xs font-semibold text-[var(--accent-strong)] transition active:scale-[0.99] hover:brightness-110"
              >
                <span className="flex min-w-0 items-center gap-1.5 truncate">
                  <CornerDownRight className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    直達文章：{parsedSearchJump.board} · {parsedSearchJump.aid}
                  </span>
                </span>
                <span className="font-mono-num shrink-0 text-[0.6875rem] opacity-80">開啟 ↵</span>
              </button>
            )}
            {!isHotFeed && (
              <div className="mt-1.5 flex flex-wrap gap-1.5 text-[0.6875rem]">
                {[
                  { label: '爆文 (100+)', q: 'recommend:100' },
                  { label: '推文 50+', q: 'recommend:50' },
                  { label: '推文 20+', q: 'recommend:20' },
                  { label: '依作者搜', q: 'author:' },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => {
                      setSearchInput(preset.q);
                      if (!preset.q.endsWith(':')) {
                        onSearch(preset.q);
                      }
                    }}
                    className="min-h-[2rem] rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1 text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}
          </form>
        )}

        {/* Instant Category & Popularity Filter Chips (Regular Board) */}
        {!isHotFeed && !requiresOver18 && articles.length > 0 && (
          <div
            data-testid="board-category-strip"
            className="no-scrollbar flex items-center gap-1.5 overflow-x-auto px-3 py-2 text-[0.6875rem]"
          >
            <button
              type="button"
              onClick={() => setSelectedCategory('__all__')}
              className={`inline-flex min-h-[2.125rem] shrink-0 items-center rounded-full px-3 py-1.5 font-medium transition ${
                selectedCategory === '__all__'
                  ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                  : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              全部
            </button>
            <button
              type="button"
              onClick={() => setSelectedCategory('__boom__')}
              className={`inline-flex min-h-[2.125rem] shrink-0 items-center gap-0.5 rounded-full px-3 py-1.5 font-medium transition ${
                selectedCategory === '__boom__'
                  ? 'bg-rose-600 text-white'
                  : 'bg-[var(--bg-elevated)] text-rose-400 hover:bg-rose-500/15'
              }`}
            >
              <Flame className="h-3 w-3" />
              爆
            </button>
            <div
              className={`inline-flex min-h-[2.125rem] shrink-0 items-center overflow-hidden rounded-full transition ${
                selectedCategory === '__hot30__'
                  ? 'bg-amber-500 text-[var(--accent-fg)]'
                  : 'bg-[var(--bg-elevated)] text-amber-400'
              }`}
            >
              <button
                type="button"
                data-testid="board-push-threshold-pill"
                aria-pressed={selectedCategory === '__hot30__'}
                onClick={() =>
                  setSelectedCategory(selectedCategory === '__hot30__' ? '__all__' : '__hot30__')
                }
                onContextMenu={(e) => {
                  e.preventDefault();
                  setPushThresholdSheetOpen(true);
                }}
                className={`inline-flex min-h-[2.125rem] items-center py-1.5 pl-3 pr-1.5 font-medium transition ${
                  selectedCategory === '__hot30__' ? 'hover:brightness-95' : 'hover:bg-amber-500/15'
                }`}
              >
                {pushThreshold}推+
              </button>
              <button
                type="button"
                data-testid="board-push-threshold-trigger"
                aria-label={`調整 ${board} 推數篩選門檻`}
                aria-haspopup="dialog"
                title="自訂此板推數門檻"
                onClick={() => setPushThresholdSheetOpen(true)}
                className={`inline-flex min-h-[2.125rem] items-center justify-center border-l py-1.5 pl-1 pr-2 transition ${
                  selectedCategory === '__hot30__'
                    ? 'border-current/20 hover:brightness-95'
                    : 'border-amber-500/20 hover:bg-amber-500/15'
                }`}
              >
                <ChevronDown className="h-3 w-3 opacity-80" aria-hidden="true" />
              </button>
            </div>
            {topCategories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat === selectedCategory ? '__all__' : cat)}
                className={`inline-flex min-h-[2.125rem] shrink-0 items-center rounded-full px-3 py-1.5 font-medium transition ${
                  selectedCategory === cat
                    ? 'bg-[var(--text-primary)] text-[var(--bg-app)]'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        )}

        {/* Zero-shift hairline indeterminate progress bar during initial load & background refresh */}
        {!requiresOver18 && loading && (
          <LoadingProgressBar label={articles.length > 0 ? '正在更新列表' : '載入文章列表中'} />
        )}
      </div>

      {/* Main Scrollable Feed (Pull-to-Refresh + Scroll Preservation + Infinite Scroll) */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {isHotFeed && hasPendingHotUpdate && onApplyPendingHotUpdate && (
          <div className="pointer-events-none absolute inset-x-0 top-2.5 z-20 flex justify-center px-3">
            <button
              type="button"
              onClick={onApplyPendingHotUpdate}
              className="minptt-fade-in pointer-events-auto inline-flex min-h-[2.25rem] items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-xs font-bold text-[var(--accent-fg)] shadow-lg transition active:scale-95 hover:brightness-110"
            >
              <ArrowUp className="h-3.5 w-3.5 shrink-0" />
              <span>有最新熱門文章 · 點擊更新</span>
            </button>
          </div>
        )}
        <div
          ref={setFeedScrollEl}
          data-testid="article-list-scroll"
          style={{ overflowAnchor: isReversedBoardList ? 'none' : 'auto' }}
          onScroll={(e) => {
            const el = e.currentTarget;
            const st = el.scrollTop;
            if (
              isVisible &&
              (!isReversedBoardList || reversedInitialSettledKeyRef.current === scrollKey)
            ) {
              setScrollPos(scrollKey, st);
              if (isReversedBoardList) {
                if (st <= 280 || reversedAnchorRafRef.current === null) {
                  if (reversedAnchorRafRef.current !== null) {
                    cancelAnimationFrame(reversedAnchorRafRef.current);
                  }
                  reversedAnchorDirtyRef.current = false;
                  reversedAnchorRef.current = captureTopVisibleArticleAnchor(el);
                  reversedAnchorRafRef.current = requestAnimationFrame(() => {
                    reversedAnchorRafRef.current = null;
                    if (reversedAnchorDirtyRef.current) {
                      reversedAnchorDirtyRef.current = false;
                      reversedAnchorRef.current = captureTopVisibleArticleAnchor(el);
                    }
                  });
                } else {
                  reversedAnchorDirtyRef.current = true;
                }
                if (pendingPrependScrollHeightRef.current !== null) {
                  pendingPrependScrollHeightRef.current = el.scrollHeight;
                }
              }
            }
            if (
              (pendingPullUpAnchorRef.current || pendingAutoFillAnchorRef.current) &&
              el.clientHeight > 0 &&
              el.scrollHeight - st - el.clientHeight > 120
            ) {
              pendingPullUpAnchorRef.current = null;
              pendingAutoFillAnchorRef.current = null;
            }
            onScrollTopChange?.(st);
            if (
              isReversedBoardList &&
              isVisible &&
              hasMore &&
              !loadingMore &&
              !loading &&
              !requiresOver18 &&
              !loadMoreError &&
              visibleArticles.length > 0 &&
              reversedInitialSettledKeyRef.current === scrollKey &&
              st <= 240
            ) {
              const isUnfilledViewport =
                (el.clientHeight > 0 && el.scrollHeight <= el.clientHeight + 160) ||
                (el.clientHeight === 0 && visibleArticles.length < 12);
              if (
                isUnfilledViewport &&
                autoFillCountRef.current.scrollKey === scrollKey &&
                autoFillCountRef.current.count >= 3
              ) {
                return;
              }
              const token = `${scrollKey}:${visibleArticles.length}`;
              if (reversedAutoLoadTokenRef.current !== token) {
                reversedAutoLoadTokenRef.current = token;
                if (isUnfilledViewport) {
                  const prevCount =
                    autoFillCountRef.current.scrollKey === scrollKey
                      ? autoFillCountRef.current.count
                      : 0;
                  autoFillCountRef.current = {
                    scrollKey,
                    count: prevCount + 1,
                    lastAttemptVisibleCount: visibleArticles.length,
                  };
                  pendingAutoFillAnchorRef.current = {
                    scrollKey,
                    seenLoadingMore: false,
                  };
                }
                handleTriggerLoadMore();
              }
            }
          }}
          className="flex-1 overflow-x-hidden overflow-y-auto overscroll-y-contain"
        >
        {!isReversedBoardList && (
          <PullToRefreshIndicator
            pullDistance={ptr.pullDistance}
            state={ptr.state}
            isDragging={ptr.isDragging}
          />
        )}
        {/* 18+ Verification Gate */}
        {requiresOver18 && (
          <div className="flex h-full items-center justify-center p-6">
            <div className="max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center shadow-xl">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-400">
                <ShieldAlert className="h-6 w-6" />
              </div>
              <h2 className="text-base font-bold text-[var(--text-primary)]">
                看板「{board}」包含十八歲以上內容
              </h2>
              <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                依 PTT 看板分級規定，進入本看板需確認您已年滿十八歲。確認後 MinPtt 會儲存在本機設定中，下次不再重複詢問。
              </p>
              <button
                type="button"
                onClick={onConfirmOver18}
                className="mt-5 w-full rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-[var(--accent-fg)] transition hover:brightness-110"
              >
                我已年滿 18 歲，進入看板
              </button>
            </div>
          </div>
        )}

        {/* Swipeable + Directional Slide Feed Content (Hot: 我的最愛 ⇄ 全站) */}
        {!requiresOver18 && (
        <div
          data-swipe-drag-container={isHotFeed ? 'true' : undefined}
          style={isHotFeed ? hotSwipe.swipeStyle : undefined}
        >
          <div
            ref={hotTabSlideElRef}
            data-hot-tab-slide={isHotFeed ? hotTabSlide.direction ?? 'none' : undefined}
            data-pullup-offset={isReversedBoardList ? pullUpOffset : undefined}
            style={
              isReversedBoardList
                ? {
                    ...(pullUpOffset > 0
                      ? { transform: `translate3d(0, -${pullUpOffset}px, 0)` }
                      : {}),
                    transition: pullUp.isDragging
                      ? 'none'
                      : `transform 200ms ${EASE_OUT_EXPO}`,
                  }
                : undefined
            }
            className={isHotFeed && hotTabSlide.className ? hotTabSlide.className : undefined}
          >
        {/* Error Box (TOP in normal mode) */}
        {!isReversedBoardList && error && (
          <div
            data-testid="article-list-error"
            className="m-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-center text-xs text-rose-300"
          >
            <p>{error}</p>
            <button
              type="button"
              onClick={handleBoardRefresh}
              className="mt-2 min-h-[2.25rem] rounded-lg bg-rose-500/20 px-3.5 py-1.5 font-medium text-rose-200 hover:bg-rose-500/30"
            >
              重試
            </button>
          </div>
        )}

        {/* Loading Skeleton */}
        {!requiresOver18 && loading && articles.length === 0 && (
          <div className="relative min-h-[26rem]">
            <div
              aria-hidden="true"
              className="minptt-skeleton-fade divide-y divide-[var(--border-subtle)] select-none"
            >
              {LIST_SKELETON_ROWS.map(([titleWidth, metaWidth], i) => (
                <div key={i} className="flex items-center gap-2 py-3 pl-2.5 pr-3">
                  <div className="flex w-[calc(2.25rem*var(--list-font-scale,1))] shrink-0 flex-col items-center gap-1">
                    <div className="minptt-skeleton h-2.5 w-6 rounded-sm" />
                    <div className="minptt-skeleton h-3.5 w-5 rounded-sm" />
                  </div>
                  <div className="flex-1 space-y-2">
                    <div
                      style={{ width: titleWidth }}
                      className="minptt-skeleton h-4 rounded"
                    />
                    <div className="flex items-center gap-2">
                      <div
                        style={{ width: metaWidth }}
                        className="minptt-skeleton h-3 rounded"
                      />
                      {!isHotFeed && (
                        <div className="minptt-skeleton ml-auto h-3 w-9 shrink-0 rounded" />
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="pointer-events-none absolute inset-x-0 top-24 z-10 flex justify-center px-4">
              <ProgressiveLoadingCard
                active
                testId="article-list-loading-status"
                resetKey={isHotFeed ? `${board}:${effectiveHotMode}` : `${board}:${activeQuery}`}
                label={isHotFeed ? '載入熱門文章中…' : '載入看板文章中…'}
                onRetry={handleBoardRefresh}
                onBack={showBackButton && !isHotFeed ? onOpenBoardsDrawer : undefined}
                backLabel="返回看板"
              />
            </div>
          </div>
        )}

        {/* Top Infinite-Scroll Sentinel & Lightweight Loading/Error Status (TOP in reversed mode, reserved height to prevent jump) */}
        {isReversedBoardList && hasMore && articles.length > 0 && (
          <div
            ref={topLoadMoreSentinelRef}
            data-testid="article-list-load-more"
            aria-live="polite"
            className="flex min-h-[2.25rem] w-full items-center justify-center gap-2 px-3 py-1.5 text-[0.71875rem] font-medium text-[var(--text-muted)]"
          >
            {loadingMore ? (
              <>
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-strong)]" />
                <span>載入更舊文章中…</span>
              </>
            ) : loadMoreError ? (
              <>
                <span className="min-w-0 truncate text-rose-300">{loadMoreError}</span>
                <button
                  type="button"
                  data-testid="article-list-load-more-retry"
                  onClick={handleTriggerLoadMore}
                  className="shrink-0 rounded-lg bg-rose-500/20 px-2.5 py-1 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/30 active:scale-95"
                >
                  重試
                </button>
              </>
            ) : !loading &&
              (visibleArticles.length === 0 ||
                (autoFillCountRef.current.scrollKey === scrollKey &&
                  autoFillCountRef.current.count >= 3 &&
                  ((feedScrollEl?.clientHeight ?? 0) > 0
                    ? (feedScrollEl?.scrollHeight ?? 0) <= (feedScrollEl?.clientHeight ?? 0) + 160
                    : visibleArticles.length < 12))) ? (
              <button
                type="button"
                data-testid="article-list-load-more-manual"
                onClick={handleTriggerLoadMore}
                className="min-h-[2rem] rounded-lg bg-[var(--bg-elevated)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                載入更舊文章
              </button>
            ) : null}
          </div>
        )}

        {/* Collapsible Pinned Announcements (TOP in normal mode) */}
        {!isReversedBoardList && !requiresOver18 && visiblePinnedArticles.length > 0 && !activeQuery && (
          <div
            data-testid="pinned-articles-section"
            className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/60"
          >
            <button
              type="button"
              onClick={() => setShowPinned((v) => !v)}
              className="flex min-h-[2.5rem] w-full items-center justify-between px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <span className="flex items-center gap-1.5">
                <Pin className="h-3.5 w-3.5 text-amber-400" />
                置底公告（{visiblePinnedArticles.length}）
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform duration-200 ${
                  showPinned ? 'rotate-180' : ''
                }`}
              />
            </button>
            {showPinned && (
              <div className="minptt-preview-in divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                {visiblePinnedArticles.map((art) => (
                  <PinnedArticleRow
                    key={`${art.board}:${art.id}`}
                    article={art}
                    selected={selectedArticleKey === `${art.board}:${art.id}`}
                    read={isRead(art.board, art.id)}
                    listDensity={settings.listDensity}
                    fontSize={settings.fontSize}
                    onSelect={handleSelectRow}
                    onOpenActions={handleOpenActions}
                    onLongPressTouchEnd={handleLongPressTouchEnd}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* Skipped 18+ Boards Banner in Hot Feed */}
        {isHotFeed && hotMeta && hotMeta.skippedOver18Boards.length > 0 && (
          <div className="flex items-center justify-between gap-2 border-b border-amber-500/20 bg-amber-500/10 px-3.5 py-2 text-[0.6875rem] text-amber-200">
            <span className="min-w-0 truncate">
              已略過 {hotMeta.skippedOver18Boards.slice(0, 2).join('、')}
              {hotMeta.skippedOver18Boards.length > 2
                ? ` 等 ${hotMeta.skippedOver18Boards.length} 個`
                : ''}{' '}
              18+ 看板
            </span>
            <button
              type="button"
              onClick={onConfirmOver18}
              className="shrink-0 rounded-lg bg-amber-400 px-2.5 py-1 text-[0.6875rem] font-bold text-[var(--accent-fg)] transition hover:brightness-110"
            >
              滿 18 歲並納入
            </button>
          </div>
        )}

        {/* Hidden Blacklist Notice */}
        {hiddenCount > 0 && (
          <div className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-[0.6875rem] text-[var(--text-muted)]">
            <EyeOff className="h-3 w-3" />
            已依黑名單隱藏 {hiddenCount} 篇文章
          </div>
        )}

        {/* Article Rows (Mixed Flat List or Grouped-by-Board Sections) */}
        {!requiresOver18 && visibleArticles.length > 0 && (
          isGroupedHotView ? (
            <div
              className={`no-touch-callout select-none ${
                settings.listDensity === 'ultra' ? 'space-y-2 px-2.5 py-2' : 'space-y-3.5 px-3 py-3'
              }`}
            >
              {hotBoardGroups.map((group) => (
                <HotGroupedSection
                  key={group.key}
                  group={group}
                  isExpanded={Boolean(expandedHotGroups[group.key])}
                  selectedArticleKey={
                    selectedArticleKey &&
                    selectedArticleKey.toLowerCase().startsWith(`${group.key}:`)
                      ? selectedArticleKey
                      : null
                  }
                  isRead={isRead}
                  isBookmarked={isBookmarked}
                  listDensity={settings.listDensity}
                  fontSize={settings.fontSize}
                  autoLoadImages={showHotThumbnails}
                  hotThumbs={hotThumbs}
                  brokenThumbs={brokenThumbs}
                  onOpenBoard={handleOpenHotGroupBoard}
                  onToggleExpand={handleToggleHotGroupExpand}
                  onSelect={handleSelectRow}
                  onOpenActions={handleOpenActions}
                  onLongPressTouchEnd={handleLongPressTouchEnd}
                  onThumbError={handleThumbError}
                />
              ))}
            </div>
          ) : (
            <div
              data-testid="article-list-items"
              className="no-touch-callout select-none divide-y divide-[var(--border-subtle)]"
            >
              {displayedArticles.map((art) => {
                const rowKey = `${art.board}:${art.id}`;
                const selected = selectedArticleKey === rowKey;
                const read = isRead(art.board, art.id);
                const bookmarked = isBookmarked(art.board, art.id);
                const thumbKey = isHotFeed ? getThumbCacheKey(art.board, art.id) : '';
                const thumbUrl =
                  isHotFeed && showHotThumbnails && !brokenThumbs[thumbKey]
                    ? hotThumbs[thumbKey]
                    : undefined;

                return (
                  <ArticleRow
                    key={rowKey}
                    article={art}
                    selected={selected}
                    read={read}
                    bookmarked={bookmarked}
                    isHotFeed={isHotFeed}
                    disableContentVisibility={isReversedBoardList}
                    listDensity={settings.listDensity}
                    fontSize={settings.fontSize}
                    thumbKey={thumbKey}
                    thumbUrl={thumbUrl}
                    onSelect={handleSelectRow}
                    onOpenActions={handleOpenActions}
                    onLongPressTouchEnd={handleLongPressTouchEnd}
                    onThumbError={handleThumbError}
                  />
                );
              })}
            </div>
          )
        )}

        {/* Empty Filter Result */}
        {!requiresOver18 && !loading && articles.length > 0 && visibleArticles.length === 0 && (
          <div className="px-4 py-12 text-center text-xs text-[var(--text-muted)]">
            {isHotFeed ? (
              <div className="space-y-3">
                <p>
                  {effectiveHotMode === 'favorites'
                    ? hasWiderFavoriteArticles
                      ? `近 ${hotTimeWindowLabel} 內最愛看板沒有熱門文章。`
                      : '目前最愛看板在近期沒有符合的熱門文章。'
                    : hotTimeWindow === '6h'
                      ? '近 6 小時內沒有符合的熱門文章，可切換到 24h 或 3天 查看。'
                      : '目前篩選條件下沒有文章，試著清除關鍵字或切換時間範圍。'}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {hotTimeWindow !== '72h' && (
                    <button
                      type="button"
                      onClick={() => setHotTimeWindow('72h')}
                      className="rounded-full bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                    >
                      切換到 3天
                    </button>
                  )}
                  {effectiveHotMode === 'favorites' && onHotModeChange && (
                    <button
                      type="button"
                      onClick={() => onHotModeChange('all')}
                      className="rounded-full bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-fg)] transition hover:brightness-110"
                    >
                      改看全站熱門
                    </button>
                  )}
                </div>
              </div>
            ) : (
              '目前篩選條件下沒有文章，試著切回「全部」或清除關鍵字。'
            )}
          </div>
        )}

        {!requiresOver18 && !loading && !error && articles.length === 0 && (
          <div className="px-4 py-12 text-center text-xs text-[var(--text-muted)]">
            {isHotFeed
              ? '目前沒有可顯示的熱門文章，下拉重新整理再試一次。'
              : activeQuery
                ? `找不到符合「${activeQuery}」的文章`
                : '目前沒有可顯示的文章'}
          </div>
        )}

        {/* Collapsible Pinned Announcements (BOTTOM in reversed mode — classic PTT 置底公告) */}
        {isReversedBoardList && !requiresOver18 && visiblePinnedArticles.length > 0 && !activeQuery && (
          <div
            ref={pinnedBottomSectionRef}
            data-testid="pinned-articles-section"
            className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/60"
          >
            <button
              type="button"
              onClick={() => setShowPinned((v) => !v)}
              className="flex min-h-[2.5rem] w-full items-center justify-between px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              <span className="flex items-center gap-1.5">
                <Pin className="h-3.5 w-3.5 text-amber-400" />
                置底公告（{visiblePinnedArticles.length}）
              </span>
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform duration-200 ${
                  showPinned ? 'rotate-180' : ''
                }`}
              />
            </button>
            {showPinned && (
              <div className="minptt-preview-in divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                {visiblePinnedArticles.map((art) => (
                  <PinnedArticleRow
                    key={`${art.board}:${art.id}`}
                    article={art}
                    selected={selectedArticleKey === `${art.board}:${art.id}`}
                    read={isRead(art.board, art.id)}
                    listDensity={settings.listDensity}
                    fontSize={settings.fontSize}
                    onSelect={handleSelectRow}
                    onOpenActions={handleOpenActions}
                    onLongPressTouchEnd={handleLongPressTouchEnd}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* Error Box (BOTTOM in reversed mode so it stays visible near newest articles) */}
        {isReversedBoardList && error && (
          <div
            data-testid="article-list-error"
            className="m-3 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-center text-xs text-rose-300"
          >
            <p>{error}</p>
            <button
              type="button"
              onClick={handleBoardRefresh}
              className="mt-2 min-h-[2.25rem] rounded-lg bg-rose-500/20 px-3.5 py-1.5 font-medium text-rose-200 hover:bg-rose-500/30"
            >
              重試
            </button>
          </div>
        )}

        {/* Load Older Pagination Button + Infinite Scroll Sentinel (BOTTOM in normal mode) */}
        {!isReversedBoardList && hasMore && articles.length > 0 && (
          <div
            ref={loadMoreSentinelRef}
            data-testid="article-list-load-more"
            className="p-4 text-center"
          >
            {loadMoreError && !loadingMore ? (
              <div className="mx-auto flex max-w-xs flex-col items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
                <p>{loadMoreError}</p>
                <button
                  type="button"
                  data-testid="article-list-load-more-retry"
                  onClick={handleTriggerLoadMore}
                  className="min-h-[2.25rem] rounded-lg bg-rose-500/20 px-3.5 py-1.5 font-semibold text-rose-200 transition hover:bg-rose-500/30 active:scale-95"
                >
                  重試
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleTriggerLoadMore}
                disabled={loadingMore}
                className="w-full max-w-xs rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-xs font-semibold text-[var(--text-primary)] transition active:scale-[0.98] hover:bg-[var(--bg-elevated)] disabled:opacity-50"
              >
                {loadingMore ? '正在載入更舊文章…' : '載入更舊文章'}
              </button>
            )}
          </div>
        )}
          </div>
        </div>
        )}
        </div>
        {/* Bottom Pull-Up Indicator overlay (uses transform so scrollport never shrinks or clips newest row) */}
        {isReversedBoardList && !requiresOver18 && (
          <div
            data-testid="reversed-pullup-overlay"
            aria-hidden={!isPullUpIndicatorVisible}
            style={{
              height: `${PULL_UP_OVERLAY_HEIGHT_PX}px`,
              transform: `translate3d(0, ${
                isPullUpIndicatorVisible
                  ? Math.max(0, PULL_UP_OVERLAY_HEIGHT_PX - pullUpIndicatorHeight)
                  : PULL_UP_OVERLAY_HEIGHT_PX
              }px, 0)`,
              transition: pullUp.isDragging
                ? 'none'
                : `transform 200ms ${EASE_OUT_EXPO}`,
            }}
            className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-center justify-center overflow-hidden bg-[var(--bg-app)]/95 backdrop-blur-xs"
          >
            {isPullUpIndicatorVisible && (
              <div
                data-testid="reversed-pullup-indicator"
                data-pull-state={pullUpEffectiveState}
                className="flex items-center gap-1.5 text-[0.71875rem] font-medium text-[var(--text-secondary)]"
              >
                {isPullUpRefreshing ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-strong)]" />
                    <span>正在更新最新文章…</span>
                  </>
                ) : (
                  <>
                    <ArrowUp
                      className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${
                        isPullUpReady
                          ? 'rotate-180 text-[var(--accent-strong)]'
                          : 'text-[var(--text-muted)]'
                      }`}
                    />
                    <span className={isPullUpReady ? 'text-[var(--accent-strong)]' : ''}>
                      {isPullUpReady ? '放開載入最新文章' : '繼續上拉更新文章'}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Standalone / Actionable Toast Feedback Banner */}
      {localToast && (
        <div
          role="status"
          className={`minptt-fade-in fixed bottom-[calc(var(--safe-area-bottom,env(safe-area-inset-bottom,0px))+var(--keyboard-height,0px)+5rem)] md:bottom-[calc(var(--safe-area-bottom,env(safe-area-inset-bottom,0px))+1.5rem)] left-1/2 z-[60] inline-flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2.5 whitespace-nowrap rounded-full border bg-[var(--bg-surface)]/95 px-4 py-2 text-xs font-semibold shadow-2xl backdrop-blur-md ${
            localToast.onAction ? 'pointer-events-auto' : 'pointer-events-none'
          } ${
            localToast.kind === 'err'
              ? 'border-rose-500/30 text-rose-300'
              : 'border-emerald-500/35 text-emerald-300'
          }`}
        >
          <span>{localToast.text}</span>
          {localToast.actionLabel && localToast.onAction && (
            <>
              <span aria-hidden="true" className="h-3.5 w-px bg-[var(--border-strong)]" />
              <button
                type="button"
                data-testid="article-list-toast-action"
                onClick={localToast.onAction}
                className="-my-1 -mr-1.5 min-h-[1.75rem] rounded-full px-1.5 font-bold text-[var(--accent-strong)] transition hover:brightness-110 active:scale-95"
              >
                {localToast.actionLabel}
              </button>
            </>
          )}
        </div>
      )}

      {/* Per-Board Custom Push Threshold Sheet (#56) */}
      {!isHotFeed && pushThresholdSheetOpen && (
        <PushThresholdSheet
          key={boardLower}
          board={board}
          value={pushThreshold}
          isVisible={isVisible}
          onApply={(next) => handleSavePushThreshold(next, true)}
          onReset={() => handleSavePushThreshold(DEFAULT_BOARD_PUSH_THRESHOLD, false)}
          onClose={() => setPushThresholdSheetOpen(false)}
        />
      )}

      {/* Long-Press / Right-Click Article Action Bottom Sheet (isolated useBbsSession) */}
      {actionSheetArticle && (
        <ArticleActionSheet
          key={`${actionSheetArticle.board}:${actionSheetArticle.id}`}
          article={actionSheetArticle}
          isHotFeed={isHotFeed}
          isReversedBoardList={isReversedBoardList}
          isVisible={isVisible}
          bookmarked={isBookmarked(actionSheetArticle.board, actionSheetArticle.id)}
          isBlockedAuthor={isBlockedAuthor}
          onToggleBookmark={toggleBookmark}
          onMarkReadUpTo={
            !isHotFeed &&
            !activeQuery &&
            !actionSheetArticle.isDeleted &&
            parseArticleTimestamp(actionSheetArticle.id) !== null &&
            !pinnedArticles.some(
              (p) =>
                p.board.toLowerCase() === actionSheetArticle.board.toLowerCase() &&
                p.id === actionSheetArticle.id,
            )
              ? handleMarkReadUpTo
              : undefined
          }
          onAddBlockedAuthor={addBlockedAuthor}
          onRemoveBlockedAuthor={removeBlockedAuthor}
          onReportArticle={(art) => {
            const shareUrl =
              art.url ||
              (isValidArticleId(art.id)
                ? `https://www.ptt.cc/bbs/${encodeURIComponent(art.board)}/${encodeURIComponent(art.id)}.html`
                : undefined);
            setReportTarget({
              kind: 'article',
              board: art.board,
              articleId: art.id,
              aid: art.aid?.trim() || articleIdToAid(art.id) || undefined,
              title: art.title,
              authorId: art.author && art.author !== '-' ? art.author.trim() : undefined,
              url: shareUrl,
            });
          }}
          onSearch={onSearch}
          onEditArticle={onEditArticle}
          onArticleDeleted={onArticleDeleted}
          onNotify={notify}
          onClose={closeActionSheet}
        />
      )}
      {/* Report / Hide Objectionable Content Modal (App Store Guideline 1.2) */}
      <ReportContentModal
        target={reportTarget}
        canBlockAuthor={Boolean(reportTarget?.authorId)}
        authorAlreadyBlocked={Boolean(
          reportTarget?.authorId && isBlockedAuthor(reportTarget.authorId),
        )}
        onConfirm={({ alsoBlockAuthor }) => {
          if (!reportTarget) return;
          hideArticle(reportTarget.board, reportTarget.articleId);
          if (alsoBlockAuthor && reportTarget.authorId) {
            addBlockedAuthor(reportTarget.authorId);
            notify('ok', `已隱藏文章並封鎖作者 ${reportTarget.authorId}`);
          } else {
            notify('ok', '已隱藏此篇文章');
          }
        }}
        onClose={() => setReportTarget(null)}
      />
    </div>
  );
}

interface PushThresholdSheetProps {
  board: string;
  value: number;
  isVisible: boolean;
  onApply: (threshold: number) => void;
  onReset: () => void;
  onClose: () => void;
}

function PushThresholdSheet({
  board,
  value,
  isVisible,
  onApply,
  onReset,
  onClose,
}: PushThresholdSheetProps) {
  const [draft, setDraft] = useState(String(value));
  const sheetSwipe = useSheetSwipeDismiss({
    enabled: isVisible,
    onClose,
  });

  useBackHandler(isVisible, onClose);

  useEffect(() => {
    if (!isVisible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isVisible, onClose]);

  const trimmedDraft = draft.trim();
  const parsed = /^\d+$/.test(trimmedDraft) ? Number.parseInt(trimmedDraft, 10) : Number.NaN;
  const isDraftValid =
    Number.isFinite(parsed) &&
    parsed >= MIN_BOARD_PUSH_THRESHOLD &&
    parsed <= MAX_BOARD_PUSH_THRESHOLD;
  const isCustomized = value !== DEFAULT_BOARD_PUSH_THRESHOLD;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isDraftValid) return;
    onApply(parsed);
  };

  return (
    <BottomSheet
      testId="push-threshold-sheet"
      ariaLabel={`自訂 ${board} 推數篩選門檻`}
      onClose={onClose}
      swipe={sheetSwipe}
      maxWidthClass="sm:max-w-xs"
      backdropClassName="bg-black/55"
    >

        <div
          {...sheetSwipe.handleProps}
          className="flex items-center justify-between gap-2 pb-3"
        >
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="truncate text-sm font-bold text-[var(--text-primary)]">
              推數篩選門檻
            </h2>
            <span className="shrink-0 rounded-md bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[0.6875rem] font-semibold text-amber-400">
              {board}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉推數門檻設定"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2">
          {BOARD_PUSH_THRESHOLD_PRESETS.map((preset) => {
            const active = value === preset;
            return (
              <button
                key={preset}
                type="button"
                data-testid={`push-threshold-preset-${preset}`}
                aria-pressed={active}
                onClick={() => onApply(preset)}
                className={`font-mono-num flex min-h-[2.625rem] items-center justify-center rounded-xl text-xs font-semibold transition active:scale-95 ${
                  active
                    ? 'bg-amber-500 text-[var(--accent-fg)] shadow-xs'
                    : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {preset}推+
              </button>
            );
          })}
        </div>

        <form onSubmit={handleSubmit} className="mt-3 flex items-center gap-2">
          <div className="relative flex-1">
            <input
              type="number"
              inputMode="numeric"
              min={MIN_BOARD_PUSH_THRESHOLD}
              max={MAX_BOARD_PUSH_THRESHOLD}
              step={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              aria-label="自訂推數"
              placeholder={`${MIN_BOARD_PUSH_THRESHOLD}–${MAX_BOARD_PUSH_THRESHOLD}`}
              className="font-mono-num h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] pl-3 pr-10 text-[0.9375rem] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-sm"
            />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[var(--text-muted)]">
              推+
            </span>
          </div>
          <button
            type="submit"
            disabled={!isDraftValid}
            className="h-10 shrink-0 rounded-xl bg-[var(--accent)] px-4 text-xs font-bold text-[var(--accent-fg)] transition hover:brightness-110 active:scale-95 disabled:opacity-40"
          >
            套用
          </button>
        </form>

        {isCustomized && (
          <button
            type="button"
            data-testid="push-threshold-reset"
            onClick={onReset}
            className="mt-2.5 flex min-h-[2.375rem] w-full items-center justify-center rounded-xl text-xs font-medium text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            恢復此板預設（{DEFAULT_BOARD_PUSH_THRESHOLD}推+）
          </button>
        )}
    </BottomSheet>
  );
}

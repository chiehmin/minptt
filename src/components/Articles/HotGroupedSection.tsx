import React, { useLayoutEffect, useRef } from 'react';
import { ChevronDown } from 'lucide-react';
import type { ArticleSummary } from '../../../shared/types';
import { getThumbCacheKey } from '../../lib/hotThumbnailHydrator';
import { EASE_OUT_EXPO, prefersReducedMotion } from '../../lib/motion';
import { ARTICLE_NEW_PUSH_BADGE_CLASS } from '../../lib/pushColorClasses';
import {
  formatArticleNewPushSrLabel,
  makeArticleKey,
  normalizeArticleKey,
} from '../../store/appStorePersistence';
import type { FontSizeScale } from '../../store/useAppStore';
import { ArticleRow } from './ArticleRow';
import {
  getArticleFontScale,
  getSameThreadRole,
  HOT_GROUP_INITIAL_LIMIT,
  useRowLongPress,
} from './articleListUtils';

export interface HotBoardGroup {
  key: string;
  board: string;
  title?: string;
  articles: ArticleSummary[];
  maxHotScore: number;
}

export interface HotGroupedSectionProps {
  group: HotBoardGroup;
  isExpanded: boolean;
  selectedArticleKey: string | null;
  lastVisitedArticleKey?: string | null;
  activeThreadKey?: string | null;
  isRead: (board: string, id: string) => boolean;
  isBookmarked: (board: string, id: string) => boolean;
  getNewPushBadge?: (article: ArticleSummary, read: boolean, selected: boolean) => string | undefined;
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
    prev.lastVisitedArticleKey !== next.lastVisitedArticleKey ||
    prev.activeThreadKey !== next.activeThreadKey ||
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
  if (
    prev.isRead !== next.isRead ||
    prev.isBookmarked !== next.isBookmarked ||
    prev.getNewPushBadge !== next.getNewPushBadge
  ) {
    const normalizedSelectedKey = next.selectedArticleKey
      ? normalizeArticleKey(next.selectedArticleKey)
      : null;
    for (let i = 0; i < next.group.articles.length; i++) {
      const art = next.group.articles[i];
      const prevRead = prev.isRead(art.board, art.id);
      const nextRead = next.isRead(art.board, art.id);
      const selected =
        normalizedSelectedKey !== null &&
        makeArticleKey(art.board, art.id) === normalizedSelectedKey;
      if (
        prevRead !== nextRead ||
        prev.isBookmarked(art.board, art.id) !== next.isBookmarked(art.board, art.id) ||
        prev.getNewPushBadge?.(art, prevRead, selected) !==
          next.getNewPushBadge?.(art, nextRead, selected)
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

export const HotGroupedSection = React.memo(function HotGroupedSection({
  group,
  isExpanded,
  selectedArticleKey,
  lastVisitedArticleKey = null,
  activeThreadKey = null,
  isRead,
  isBookmarked,
  getNewPushBadge,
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

  const normalizedSelectedKey = selectedArticleKey ? normalizeArticleKey(selectedArticleKey) : null;
  const normalizedLastVisitedKey = lastVisitedArticleKey
    ? normalizeArticleKey(lastVisitedArticleKey)
    : null;

  const renderGroupRow = (art: ArticleSummary, disableContentVisibility = false) => {
    const rowKey = `${art.board}:${art.id}`;
    const canonicalKey = makeArticleKey(art.board, art.id);
    const selected = normalizedSelectedKey !== null && canonicalKey === normalizedSelectedKey;
    const lastVisited =
      !selected && normalizedLastVisitedKey !== null && canonicalKey === normalizedLastVisitedKey;
    const sameThreadRole = getSameThreadRole(art, selected, activeThreadKey);
    const read = isRead(art.board, art.id);
    const bookmarked = isBookmarked(art.board, art.id);
    const thumbKey = getThumbCacheKey(art.board, art.id);
    const thumbUrl = autoLoadImages && !brokenThumbs[thumbKey] ? hotThumbs[thumbKey] : undefined;

    return (
      <ArticleRow
        key={rowKey}
        article={art}
        selected={selected}
        lastVisited={lastVisited}
        sameThreadRole={sameThreadRole}
        read={read}
        newPushBadge={getNewPushBadge?.(art, read, selected)}
        bookmarked={bookmarked}
        isHotFeed={true}
        showBoardBadge={false}
        disableContentVisibility={disableContentVisibility}
        reserveThumbHeight={autoLoadImages}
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
      className="no-touch-callout select-none overflow-hidden rounded-[12px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]/85 shadow-xs"
    >
      <div className="flex items-center justify-between gap-[6px] border-b border-[var(--border-subtle)]/60 bg-[var(--bg-elevated)]/35 py-[6px] pl-[10px] pr-[8px]">
        <div className="flex min-w-0 flex-1 items-baseline gap-[6px]">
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
          aria-label={`進入 ${group.board} 看板`}
          onClick={() => onOpenBoard(group.board)}
          className={`-mr-1.5 inline-flex min-h-[2.125rem] shrink-0 items-center whitespace-nowrap rounded-lg px-1.5 py-1 font-medium text-[var(--accent-strong)] transition active:scale-95 hover:bg-[var(--accent-soft)] ${fontScale.groupHeaderAction}`}
        >
          進入 ›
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
          className={`flex min-h-[2.125rem] w-full items-center justify-center gap-1 border-t border-[var(--border-subtle)]/60 bg-[var(--bg-elevated)]/25 px-3 py-[6px] font-medium text-[var(--text-secondary)] transition-[background-color,color] active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${fontScale.groupToggle}`}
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

export const PinnedArticleRow = React.memo(function PinnedArticleRow({
  article: art,
  selected,
  lastVisited = false,
  read,
  newPushBadge,
  fontSize,
  onSelect,
  onOpenActions,
  onLongPressTouchEnd,
}: {
  article: ArticleSummary;
  selected: boolean;
  lastVisited?: boolean;
  read: boolean;
  newPushBadge?: string;
  fontSize: FontSizeScale;
  onSelect: (article: ArticleSummary) => void;
  onOpenActions: (article: ArticleSummary, source: 'touch' | 'contextmenu') => void;
  onLongPressTouchEnd: () => void;
}) {
  const fontScale = getArticleFontScale(fontSize);
  const pressHandlers = useRowLongPress(art, onSelect, onOpenActions, onLongPressTouchEnd);
  const showLastVisited = lastVisited && !selected && !art.isDeleted;
  const visibleNewPushBadge = read && !selected && !art.isDeleted && newPushBadge ? newPushBadge : undefined;

  return (
    <button
      type="button"
      disabled={art.isDeleted}
      data-read={read ? 'true' : 'false'}
      data-new-push={visibleNewPushBadge}
      data-last-visited={showLastVisited ? 'true' : undefined}
      {...pressHandlers}
      style={{
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
        userSelect: 'none',
      }}
      className={`no-touch-callout relative flex w-full select-none items-center gap-2.5 px-3.5 text-left transition-[background-color] hover:bg-[var(--bg-hover)] ${fontScale.pinnedPadding} ${
        selected ? 'bg-[var(--bg-active)]' : showLastVisited ? 'bg-[var(--last-visited-row-bg)]' : ''
      }`}
    >
      {!art.isDeleted && (
        <span className="sr-only" data-testid="article-row-read-status">
          {read
            ? visibleNewPushBadge
              ? `已讀，${formatArticleNewPushSrLabel(visibleNewPushBadge)}，`
              : '已讀，'
            : '未讀，'}
        </span>
      )}
      {showLastVisited && (
        <span
          aria-hidden="true"
          data-testid="article-row-last-visited-bar"
          className="pointer-events-none absolute left-0 top-1/2 h-[60%] min-h-[0.875rem] max-h-[1.5rem] w-[3px] -translate-y-1/2 rounded-r-full bg-[var(--last-visited-bar)]"
        />
      )}
      <span
        className={`shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 font-bold text-amber-400 ${fontScale.pinnedBadge}`}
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
      <span className="ml-auto inline-flex shrink-0 items-center gap-1.5">
        {visibleNewPushBadge && (
          <span
            aria-hidden="true"
            data-testid="article-row-new-push"
            className={ARTICLE_NEW_PUSH_BADGE_CLASS}
          >
            {visibleNewPushBadge}
          </span>
        )}
        <span className={`shrink-0 text-[var(--text-muted)] ${fontScale.pinnedMeta}`}>
          {art.author}
        </span>
      </span>
    </button>
  );
});

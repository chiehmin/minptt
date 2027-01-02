import React, { useLayoutEffect, useRef, useState } from 'react';
import { Bookmark } from 'lucide-react';
import type { ArticleSummary, HotArticleItem } from '../../../shared/types';
import { formatRelativeAge } from '../../../shared/hotRank';
import { getImageReferrerPolicy } from '../../../shared/pttParserCore';
import { useNearViewportForCorsBlob, useResolvedImageSrc } from '../../lib/corsImageBlob';
import type { FontSizeScale } from '../../store/useAppStore';
import { formatArticleNewPushSrLabel } from '../../store/appStorePersistence';
import {
  ARTICLE_NEW_PUSH_BADGE_CLASS,
  ARTICLE_RE_BADGE_CLASS,
  LIST_TITLE_FONT_CLASS,
} from '../../lib/pushColorClasses';
import {
  canStackCategoryInGutter,
  getArticleFontScale,
  getPushCountStyle,
  type SameThreadRole,
  useRowLongPress,
} from './articleListUtils';

export interface ArticleRowProps {
  article: ArticleSummary;
  selected: boolean;
  lastVisited?: boolean;
  read: boolean;
  newPushBadge?: string;
  sameThreadRole?: SameThreadRole | null;
  bookmarked?: boolean;
  isHotFeed: boolean;
  showBoardBadge?: boolean;
  disableContentVisibility?: boolean;
  reserveThumbHeight?: boolean;
  fontSize: FontSizeScale;
  thumbKey: string;
  thumbUrl?: string;
  onSelect: (article: ArticleSummary) => void;
  onOpenActions: (article: ArticleSummary, source: 'touch' | 'contextmenu') => void;
  onLongPressTouchEnd: () => void;
  onThumbError: (thumbKey: string) => void;
}

export const ArticleRow = React.memo(function ArticleRow({
  article: art,
  selected,
  lastVisited = false,
  read,
  newPushBadge,
  sameThreadRole = null,
  bookmarked = false,
  isHotFeed,
  showBoardBadge = true,
  disableContentVisibility = false,
  reserveThumbHeight = isHotFeed,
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
  const isGroupedHot = isHotFeed && !showBoardBadge;
  const keepThumbHeight = isHotFeed && reserveThumbHeight;
  const pressHandlers = useRowLongPress(art, onSelect, onOpenActions, onLongPressTouchEnd);
  const [thumbLoaded, setThumbLoaded] = useState(false);
  const thumbContainerRef = useRef<HTMLDivElement | null>(null);
  const thumbImgRef = useRef<HTMLImageElement | null>(null);
  const thumbNearViewport = useNearViewportForCorsBlob(thumbContainerRef, thumbUrl, {
    enabled: Boolean(thumbUrl),
    rootMargin: '400px',
  });
  const { src: displayThumbSrc, triggerCorsFallback } = useResolvedImageSrc(thumbUrl, {
    enabled: Boolean(thumbUrl) && thumbNearViewport,
    onCorsError: () => onThumbError(thumbKey),
  });

  useLayoutEffect(() => {
    const img = thumbImgRef.current;
    if (thumbUrl && displayThumbSrc && img?.complete && img.naturalWidth > 0) {
      setThumbLoaded(true);
    } else {
      setThumbLoaded(false);
    }
  }, [thumbUrl, displayThumbSrc]);

  const showLastVisited = lastVisited && !selected && !art.isDeleted;
  const visibleNewPushBadge = read && !selected && !art.isDeleted && newPushBadge ? newPushBadge : undefined;

  return (
    <button
      type="button"
      disabled={art.isDeleted}
      data-article-key={`${art.board}:${art.id}`}
      data-read={read ? 'true' : 'false'}
      data-new-push={visibleNewPushBadge}
      data-same-thread={sameThreadRole ?? undefined}
      data-last-visited={showLastVisited ? 'true' : undefined}
      {...pressHandlers}
      style={{
        ...(disableContentVisibility
          ? undefined
          : {
              contentVisibility: 'auto',
              containIntrinsicSize: keepThumbHeight ? 'auto 72px' : 'auto 64px',
            }),
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
        userSelect: 'none',
      }}
      className={`group no-touch-callout relative flex w-full select-none items-center gap-[6px] pl-[5px] pr-[8px] text-left transition-[background-color,opacity] ${
        keepThumbHeight ? 'min-h-[4rem] py-2' : 'py-2.5'
      } ${
        art.isDeleted
          ? 'cursor-default opacity-45'
          : selected
            ? 'bg-[var(--bg-active)]'
            : sameThreadRole === 'root'
              ? 'bg-[var(--thread-row-bg)] shadow-[inset_2px_0_0_var(--thread-root-bar)] active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]'
              : sameThreadRole === 'reply'
                ? 'bg-[var(--thread-row-bg)] shadow-[inset_2px_0_0_var(--thread-reply-bar)] active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]'
                : showLastVisited
                  ? 'bg-[var(--last-visited-row-bg)] active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]'
                  : 'active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)]'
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
          className="pointer-events-none absolute left-0 top-1/2 h-[60%] min-h-[1rem] max-h-[1.75rem] w-[3px] -translate-y-1/2 rounded-r-full bg-[var(--last-visited-bar)]"
        />
      )}
      {/* Stacked Category + Push Count Gutter (keeps a single crisp title axis even without a category) */}
      <div
        data-testid="article-row-gutter"
        className="flex w-[calc(2rem*var(--list-font-scale,1))] shrink-0 flex-col items-center justify-center gap-[0.15rem] text-center"
      >
        {stackedCategory && (
          <span
            data-testid="article-row-category"
            className={`max-w-full truncate font-medium leading-tight tracking-tight text-[var(--accent-strong)] ${fontScale.stackedCategory}`}
          >
            {stackedCategory}
          </span>
        )}
        <span
          data-testid="article-row-push-count"
          className={`font-mono-num whitespace-nowrap leading-none ${
            isWidePushGlyph ? fontScale.pushBadgeCjk : fontScale.pushBadge
          } ${getPushCountStyle(pushRaw, art.pushScore)}`}
        >
          {pushRaw || '–'}
        </span>
      </div>

      {/* Title + Meta */}
      <div className="min-w-0 flex-1">
        <div
          className={`leading-snug ${isHotFeed ? 'line-clamp-2' : ''} ${LIST_TITLE_FONT_CLASS} ${
            selected
              ? 'font-medium text-[var(--text-primary)]'
              : sameThreadRole === 'root'
                ? read
                  ? 'font-medium text-[var(--thread-root-title-read)]'
                  : 'font-semibold text-[var(--thread-root-title)]'
                : sameThreadRole === 'reply'
                  ? read
                    ? 'font-normal text-[var(--thread-reply-title-read)]'
                    : 'font-medium text-[var(--thread-reply-title)]'
                  : read
                    ? 'font-normal text-[var(--text-read)]'
                    : 'font-medium text-[var(--text-primary)]'
          }`}
        >
          {art.isReply && (
            <span
              data-testid="article-row-re-badge"
              className={`mr-1 px-1.5 py-0.5 ${ARTICLE_RE_BADGE_CLASS} ${
                read && !selected ? 'opacity-75' : ''
              } ${fontScale.reBadge}`}
            >
              Re
            </span>
          )}
          {inlineCategory && (
            <span
              data-testid="article-row-category-inline"
              className={`mr-1.5 inline-block rounded bg-[var(--accent-soft)] px-1.5 py-0.5 align-middle font-semibold text-[var(--accent-strong)] ${fontScale.categoryBadge}`}
            >
              {inlineCategory}
            </span>
          )}
          <span className="align-middle break-words">{titleWithoutCat}</span>
        </div>

        <div className={`mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[var(--text-muted)] ${fontScale.meta}`}>
          {isHotFeed && showBoardBadge && (
            <span
              data-testid="article-row-board-badge"
              className={`shrink-0 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-semibold text-[var(--accent-strong)] ${fontScale.boardBadge}`}
            >
              {art.board}
            </span>
          )}
          <span className="truncate font-medium text-[var(--text-secondary)]">{art.author}</span>
          {(() => {
            const dateLabel = hotItem?.createdAt ? formatRelativeAge(hotItem.createdAt) : art.date;
            const showAid = Boolean(art.aid && !thumbUrl && !isGroupedHot);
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
                  {(showAid || visibleNewPushBadge || dateLabel) && (
                    <span
                      data-testid="article-row-meta-trail"
                      className="ml-auto inline-flex shrink-0 items-center gap-1.5 sm:gap-2"
                    >
                      {showAid && (
                        <span className="font-mono-num hidden text-[var(--text-muted)] sm:@[22rem]/list:inline">
                          {art.aid}
                        </span>
                      )}
                      {visibleNewPushBadge && (
                        <span
                          aria-hidden="true"
                          data-testid="article-row-new-push"
                          className={ARTICLE_NEW_PUSH_BADGE_CLASS}
                        >
                          {visibleNewPushBadge}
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
                {visibleNewPushBadge && (
                  <span
                    aria-hidden="true"
                    data-testid="article-row-new-push"
                    className={ARTICLE_NEW_PUSH_BADGE_CLASS}
                  >
                    {visibleNewPushBadge}
                  </span>
                )}
                {bookmarked && (
                  <Bookmark
                    aria-label="已收藏"
                    className="h-3 w-3 shrink-0 fill-current text-amber-400"
                  />
                )}
                {showAid && (
                  <span className="font-mono-num ml-auto hidden text-[var(--text-muted)] sm:@[22rem]/list:inline">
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
          ref={thumbContainerRef}
          className={`h-12 w-16 shrink-0 overflow-hidden rounded-lg transition-opacity duration-200 ${
            thumbLoaded
              ? 'border border-[var(--border-subtle)] bg-[var(--bg-elevated)] opacity-100'
              : 'opacity-0'
          }`}
        >
          {displayThumbSrc && (
            <img
              ref={thumbImgRef}
              src={displayThumbSrc}
              alt=""
              draggable={false}
              decoding="async"
              referrerPolicy={getImageReferrerPolicy(thumbUrl)}
              onLoad={() => setThumbLoaded(true)}
              onError={() => {
                if (triggerCorsFallback()) return;
                onThumbError(thumbKey);
              }}
              className="no-touch-callout h-full w-full select-none object-cover"
            />
          )}
        </div>
      )}
    </button>
  );
});

import React, { useLayoutEffect, useRef, useState } from 'react';
import { Bookmark } from 'lucide-react';
import type { ArticleSummary, HotArticleItem } from '../../../shared/types';
import { formatRelativeAge } from '../../../shared/hotRank';
import { getImageReferrerPolicy } from '../../../shared/pttParserCore';
import { useNearViewportForCorsBlob, useResolvedImageSrc } from '../../lib/corsImageBlob';
import type { FontSizeScale, ListDensity } from '../../store/useAppStore';
import { ARTICLE_RE_BADGE_CLASS, LIST_TITLE_FONT_CLASS } from '../../lib/pushColorClasses';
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
  sameThreadRole?: SameThreadRole | null;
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

export const ArticleRow = React.memo(function ArticleRow({
  article: art,
  selected,
  lastVisited = false,
  read,
  sameThreadRole = null,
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
  const isGroupedHot = isHotFeed && !showBoardBadge;
  const isTightGroupedHot = isGroupedHot && !isUltra;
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

  return (
    <button
      type="button"
      disabled={art.isDeleted}
      data-article-key={`${art.board}:${art.id}`}
      data-density={listDensity}
      data-read={read ? 'true' : 'false'}
      data-same-thread={sameThreadRole ?? undefined}
      data-last-visited={showLastVisited ? 'true' : undefined}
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
                : isTightGroupedHot
                  ? 'auto 72px'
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
      className={`group no-touch-callout relative flex w-full select-none items-center text-left transition-[background-color,opacity] ${
        isUltra
          ? 'gap-1.5 py-1 pl-2 pr-2.5'
          : isTightGroupedHot
            ? 'min-h-[4rem] gap-[6px] py-2 pl-[5px] pr-[8px]'
            : `gap-2 pl-2.5 pr-3 ${isHotFeed ? 'min-h-[4.875rem] py-2' : isCompact ? 'py-2' : 'py-3'}`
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
      {showLastVisited && (
        <span
          aria-hidden="true"
          data-testid="article-row-last-visited-bar"
          className={`pointer-events-none absolute top-1/2 w-[3px] -translate-y-1/2 bg-[var(--last-visited-bar)] ${
            isUltra && isGroupedHot
              ? 'left-0.5 h-[52%] min-h-[0.75rem] max-h-[1rem] rounded-full'
              : isUltra
                ? 'left-0 h-[68%] min-h-[0.875rem] max-h-[1.375rem] rounded-r-full'
                : 'left-0 h-[60%] min-h-[1rem] max-h-[1.75rem] rounded-r-full'
          }`}
        />
      )}
      {/* Stacked Category + Push Count Gutter (keeps a single crisp title axis even without a category) */}
      <div
        data-testid="article-row-gutter"
        className={`flex shrink-0 flex-col items-center justify-center text-center ${
          isUltra
            ? 'w-[calc(2rem*var(--list-font-scale,1))] gap-0.5'
            : isTightGroupedHot
              ? 'w-[calc(2rem*var(--list-font-scale,1))] gap-[0.15rem]'
              : 'w-[calc(2.25rem*var(--list-font-scale,1))] gap-[0.1875rem]'
        }`}
      >
        {stackedCategory && (
          <span
            data-testid="article-row-category"
            className={`max-w-full truncate font-medium text-[var(--accent-strong)] ${
              isUltra
                ? `leading-none ${fontScale.stackedCategoryUltra}`
                : isTightGroupedHot
                  ? `leading-tight tracking-tight ${fontScale.stackedCategory}`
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
              : LIST_TITLE_FONT_CLASS
          } ${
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
              className={`mr-1 ${ARTICLE_RE_BADGE_CLASS} ${
                isUltra ? 'px-1 py-0' : 'px-1.5 py-0.5'
              } ${read && !selected ? 'opacity-75' : ''} ${fontScale.reBadge}`}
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
          ref={thumbContainerRef}
          className={`shrink-0 overflow-hidden rounded-lg transition-opacity duration-200 ${
            isUltra ? 'h-10 w-14' : 'h-12 w-16'
          } ${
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

import React, { useMemo } from 'react';
import { Monitor, ZoomIn, ZoomOut } from 'lucide-react';
import type { ArticleLine, RichSegment } from '../../../shared/types';
import { openExternalUrl } from '../../native/pttNative';
import { ARTICLE_BODY_FONT_CLASS } from '../../lib/pushColorClasses';
import { safeHttpUrl } from '../../lib/safeUrl';
import { AutoImage, LinkPreviewCard, YouTubeCard } from './MediaWidgets';
import { handleBoardModeCopy, renderBoardModeText } from './boardModeCells';
import { ansiClassToCss, collectArticleLinkPreviews } from './readerUtils';

export function renderRichSegments(
  segments: RichSegment[],
  autoLoadImages: boolean,
  onOpenLightbox: (url: string) => void,
  compactImages = false,
  onJumpToFloor?: (floor: number) => void,
  onOpenLink?: (url: string) => void,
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
            if (onOpenLink) onOpenLink(safeUrl);
            else void openExternalUrl(safeUrl);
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

export function renderBoardModeSegments(
  segments: RichSegment[],
  onOpenLightbox: (url: string) => void,
  onOpenLink?: (url: string) => void,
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
            if (onOpenLink) onOpenLink(safeUrl);
            else void openExternalUrl(safeUrl);
          }}
        >
          {renderBoardModeText(seg.label)}
        </a>
      );
    }
    return null;
  });
}

export interface ArticleBodyProps {
  lines: ArticleLine[];
  articleUrl?: string;
  truncatedWarning?: string;
  boardMode: boolean;
  boardModeZoomed: boolean;
  autoLoadImages: boolean;
  showLinkPreviews?: boolean;
  onToggleBoardZoom: () => void;
  onOpenLightbox: (url: string) => void;
  onJumpToFloor?: (floor: number) => void;
  onOpenLink?: (url: string) => void;
}

export const ArticleBody = React.memo(function ArticleBody({
  lines,
  articleUrl,
  truncatedWarning,
  boardMode,
  boardModeZoomed,
  autoLoadImages,
  showLinkPreviews = true,
  onToggleBoardZoom,
  onOpenLightbox,
  onJumpToFloor,
  onOpenLink,
}: ArticleBodyProps) {
  // Memoize 80-col Board Mode line rendering independently of `boardModeZoomed` so
  // toggling 1x zoom never re-runs `renderBoardModeText` across thousands of cells.
  const boardModeLines = useMemo(() => {
    if (!boardMode) return null;
    return lines.map((line, idx) => (
      <div key={idx} className="ptt-board-mode-line">
        {line.segments.length > 0
          ? renderBoardModeSegments(line.segments, onOpenLightbox, onOpenLink)
          : '\u00A0'}
      </div>
    ));
  }, [boardMode, lines, onOpenLightbox, onOpenLink]);

  const previewUrlsByLine = useMemo(
    () =>
      boardMode
        ? new Map<number, string[]>()
        : collectArticleLinkPreviews(lines, articleUrl, showLinkPreviews),
    [lines, articleUrl, showLinkPreviews, boardMode],
  );

  if (boardMode) {
    return (
      <>
        <div
          data-surface="dark"
          className="-mx-3 mt-4 overflow-hidden rounded-none border-y border-x-0 border-slate-800 bg-black shadow-lg @[30rem]/reader:mx-0 @[30rem]/reader:rounded-xl @[30rem]/reader:border-x"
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
                {renderRichSegments(line.segments, autoLoadImages, onOpenLightbox, false, onJumpToFloor, onOpenLink)}
              </div>
            );
          }
          if (line.isSignature) {
            return (
              <div
                key={idx}
                className="text-xs leading-relaxed text-[var(--text-muted)]"
              >
                {renderRichSegments(line.segments, autoLoadImages, onOpenLightbox, false, onJumpToFloor, onOpenLink)}
              </div>
            );
          }
          if (line.isQuote) {
            return (
              <div
                key={idx}
                className="border-l-2 border-emerald-500/40 pl-3 text-[0.94em] text-[var(--text-secondary)]"
              >
                {renderRichSegments(line.segments, autoLoadImages, onOpenLightbox, false, onJumpToFloor, onOpenLink)}
              </div>
            );
          }
          const linePreviews = previewUrlsByLine.get(idx);
          if (linePreviews && linePreviews.length > 0) {
            return (
              <React.Fragment key={idx}>
                <div className="min-h-[1.3em]">
                  {renderRichSegments(line.segments, autoLoadImages, onOpenLightbox, false, onJumpToFloor, onOpenLink)}
                </div>
                {linePreviews.map((previewUrl) => (
                  <LinkPreviewCard
                    key={previewUrl}
                    url={previewUrl}
                    autoLoad={showLinkPreviews}
                    autoLoadImages={autoLoadImages}
                    onOpenLightbox={onOpenLightbox}
                    onOpenLink={onOpenLink}
                  />
                ))}
              </React.Fragment>
            );
          }
          return (
            <div key={idx} className="min-h-[1.3em]">
              {renderRichSegments(line.segments, autoLoadImages, onOpenLightbox, false, onJumpToFloor, onOpenLink)}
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

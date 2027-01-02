import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  Loader2,
  Play,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { MediaItem } from '../../../shared/types';
import { isPreviewableUrl, type LinkPreviewData } from '../../../shared/linkPreview';
import {
  getImageFallbackCandidates,
  getImageReferrerPolicy,
  upgradeKnownHttpsImageUrl,
} from '../../../shared/pttParserCore';
import { fetchLinkPreview, getCachedLinkPreview } from '../../api/linkPreview';
import { isNativeApp, openExternalUrl, saveImageNative } from '../../native/pttNative';
import { getScrollBehavior, prefersReducedMotion } from '../../lib/motion';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useLongPress } from '../../hooks/useLongPress';
import {
  SHEET_DISMISS_OUT_MS,
  SHEET_SNAP_BACK_MS,
  SHEET_SNAP_EASING,
  computeRecentVelocity,
  computeSheetBackdropOpacity,
  shouldDismissSheet,
  type VelocitySample,
} from '../../hooks/useSheetSwipeDismiss';

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const MAX_MEDIA_CACHE_ENTRIES = 300;
export const LIGHTBOX_FADE_OUT_MS = 140;
export const LIGHTBOX_ZOOM_MS = 240;
const LIGHTBOX_MIN_SCALE = 1;
const LIGHTBOX_MAX_SCALE = 4;
const DOUBLE_TAP_MAX_DELAY_MS = 300;
const DOUBLE_TAP_MAX_DIST_PX = 36;
const TAP_MAX_MOVE_PX = 10;
const TAP_DRAG_ZOOM_SLOP_PX = 8;
const TAP_DRAG_ZOOM_PX_PER_OCTAVE = 140;

const imageAspectCache = new Map<string, { ratio: number; width: number }>();
const resolvedImageUrlCache = new Map<string, string>();

function setBoundedMapEntry<V>(map: Map<string, V>, key: string, value: V): void {
  if (!key) return;
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_MEDIA_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function makeImageCacheKey(url: string, originalUrl: string): string {
  return `${url}|${originalUrl}`;
}

function orderCandidatesWithCache(cacheKey: string, candidates: string[]): string[] {
  const cached = resolvedImageUrlCache.get(cacheKey);
  if (!cached) return candidates;
  const idx = candidates.indexOf(cached);
  if (idx <= 0) return candidates;
  return [cached, ...candidates.slice(0, idx), ...candidates.slice(idx + 1)];
}

function recordResolvedImage(
  cacheKey: string,
  resolvedUrl: string,
  img?: HTMLImageElement | null,
): void {
  setBoundedMapEntry(resolvedImageUrlCache, cacheKey, resolvedUrl);
  if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
    const ratio = img.naturalWidth / img.naturalHeight;
    if (Number.isFinite(ratio) && ratio > 0.05 && ratio < 20) {
      const dims = { ratio, width: img.naturalWidth };
      setBoundedMapEntry(imageAspectCache, cacheKey, dims);
      setBoundedMapEntry(imageAspectCache, resolvedUrl, dims);
    }
  }
}

export function clearMediaWidgetCachesForTests(): void {
  imageAspectCache.clear();
  resolvedImageUrlCache.clear();
  clearCorsImageBlobCacheForTests();
}

export interface ScrollAnchorContextValue {
  getScrollEl: () => HTMLDivElement | null;
  isUserInteracting: () => boolean;
  /** True while an intentional programmatic scroll or anchor/bottom settle is active. */
  isProgrammaticScrolling?: () => boolean;
  /** Adjusts `scrollTop` by `delta` while updating the reader's programmatic-scroll/Live-pin tracking. */
  adjustScrollTop?: (delta: number) => void;
}

export const ScrollAnchorContext = createContext<ScrollAnchorContextValue | null>(null);

function measureElementHeight(el: HTMLElement | null): number {
  if (!el) return 0;
  let base = el.offsetHeight;
  if (base <= 0) {
    const rectH = el.getBoundingClientRect().height;
    base = Number.isFinite(rectH) && rectH > 0 ? rectH : 0;
  }
  if (base <= 0) return 0;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const cs = window.getComputedStyle(el);
    const mt = Number.parseFloat(cs.marginTop);
    const mb = Number.parseFloat(cs.marginBottom);
    if (Number.isFinite(mt)) base += mt;
    if (Number.isFinite(mb)) base += mb;
  }
  return base;
}

/**
 * Timeout-free above-viewport scroll compensation for media/preview cards:
 * when a card sitting strictly above the scroll container's top edge changes height
 * (e.g., image finishes decoding or link preview expands from 0px -> ~240px),
 * synchronously adjusts `scrollTop += delta` before paint — unless the user is
 * currently interacting (touch/pointer/wheel or within cooldown), in which case
 * we NEVER touch `scrollTop`.
 */
function useAboveViewportScrollAnchor(anchorKey: string) {
  const scrollAnchor = useContext(ScrollAnchorContext);
  const wrapperRef = useRef<HTMLElement | null>(null);
  const hasMeasuredRef = useRef(false);
  const prevHeightRef = useRef(0);
  const lastKeyRef = useRef(anchorKey);

  useLayoutEffect(() => {
    if (lastKeyRef.current !== anchorKey) {
      lastKeyRef.current = anchorKey;
      hasMeasuredRef.current = false;
      prevHeightRef.current = 0;
    }
  }, [anchorKey]);

  const compensateHeightChange = useCallback(() => {
    if (!scrollAnchor) return;
    if (lastKeyRef.current !== anchorKey) {
      lastKeyRef.current = anchorKey;
      hasMeasuredRef.current = false;
      prevHeightRef.current = 0;
    }
    const el = wrapperRef.current;
    const nextHeight = measureElementHeight(el);
    if (!hasMeasuredRef.current) {
      hasMeasuredRef.current = true;
      prevHeightRef.current = nextHeight;
      return;
    }
    const prevHeight = prevHeightRef.current;
    const delta = nextHeight - prevHeight;
    prevHeightRef.current = nextHeight;
    if (!el || delta === 0) return;
    if (scrollAnchor.isUserInteracting() || scrollAnchor.isProgrammaticScrolling?.()) return;
    const scroller = scrollAnchor.getScrollEl();
    if (!scroller || scroller.scrollTop <= 0) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const wrapperRect = el.getBoundingClientRect();
    if (wrapperRect.bottom - delta <= scrollerRect.top + 8) {
      if (scrollAnchor.adjustScrollTop) {
        scrollAnchor.adjustScrollTop(delta);
      } else {
        scroller.scrollTop = Math.max(0, scroller.scrollTop + delta);
      }
    }
  }, [anchorKey, scrollAnchor]);

  return { wrapperRef, compensateHeightChange, scrollAnchor };
}

import {
  clearCorsImageBlobCacheForTests,
  useNearViewportForCorsBlob,
  useResolvedImageSrc,
} from '../../lib/corsImageBlob';
/**
 * Defense-in-depth URL validator for `<a href>` / `<img src>` attributes:
 * allows only `http:` or `https:` URLs so crafted schemes (`javascript:`, `data:`, etc.)
 * can never be rendered into raw anchor/image attributes.
 */
import { safeHttpUrl } from '../../lib/safeUrl';
export { safeHttpUrl };

export function isValidYouTubeVideoId(videoId: string | null | undefined): boolean {
  return typeof videoId === 'string' && YOUTUBE_VIDEO_ID_RE.test(videoId);
}

/**
 * Formats a collapsed image's source URL so users can inspect the real host/path before
 * tapping to expand. Omits `https://` for compactness while preserving `http://` and
 * stripping any URL userinfo (`user@host`) so misleading hosts cannot be spoofed.
 */
export function formatCollapsedImageSource(originalUrl: string): string {
  const trimmed = originalUrl.trim();
  const safe = safeHttpUrl(trimmed);
  if (!safe) return trimmed;
  try {
    const parsed = new URL(safe);
    const prefix = parsed.protocol === 'http:' ? 'http://' : '';
    const suffix =
      parsed.pathname === '/' && !parsed.search ? '' : `${parsed.pathname}${parsed.search}`;
    return `${prefix}${parsed.host}${suffix}`;
  } catch {
    return trimmed;
  }
}

export interface ImageExpandObserverValue {
  /** Monotonic token (`articleKey:resetSeq`) used to clear manual expansions on article switch/refresh/collapse. */
  resetKey: string;
  onManualExpandChange: ((instanceId: string, expanded: boolean) => void) | null;
  /** Non-null when >= 2 unexpanded images remain so long-press / right-click expands all temporarily. */
  onExpandAll: ((source: 'touch' | 'contextmenu', touchHost?: HTMLElement | null) => void) | null;
  onExpandAllTouchEnd?: () => void;
  isGhostClickSuppressed?: () => boolean;
}

/**
 * Optional observer letting `ArticleReader` track and reset manually expanded inline `AutoImage`
 * instances when `autoLoadImages === false`, without threading callbacks through memoized rows.
 */
export const ImageExpandObserverContext = createContext<ImageExpandObserverValue | null>(null);

/**
 * Dedicated child owning `useLongPress` strictly while collapsed so unmounting when images
 * expand discards all gesture refs (no stale `longPressFiredRef` after collapse) and skips
 * gesture hooks completely on expanded/auto-loaded images.
 */
function CollapsedAutoImageButton({
  sourceLabel,
  canExpandAll,
  onExpand,
  onExpandAll,
  onExpandAllTouchEnd,
  isGhostClickSuppressed,
  onMountRef,
}: {
  sourceLabel: string;
  canExpandAll: boolean;
  onExpand: () => void;
  onExpandAll: ((source: 'touch' | 'contextmenu', touchHost?: HTMLElement | null) => void) | null;
  onExpandAllTouchEnd: (() => void) | null;
  isGhostClickSuppressed: (() => boolean) | null;
  onMountRef: (node: HTMLElement | null) => void;
}) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const onExpandAllRef = useRef(onExpandAll);
  onExpandAllRef.current = onExpandAll;
  const onExpandAllTouchEndRef = useRef(onExpandAllTouchEnd);
  onExpandAllTouchEndRef.current = onExpandAllTouchEnd;
  const isGhostSuppressedRef = useRef(isGhostClickSuppressed);
  isGhostSuppressedRef.current = isGhostClickSuppressed;
  const handleLongPressExpandAll = useCallback((source: 'touch' | 'contextmenu') => {
    onExpandAllRef.current?.(source, btnRef.current);
  }, []);
  const handleLongPressTouchEnd = useCallback(() => {
    onExpandAllTouchEndRef.current?.();
  }, []);
  const checkExternalGhost = useCallback(
    () => Boolean(isGhostSuppressedRef.current?.()),
    [],
  );
  const { consumeSuppressedClick, ...longPressDomProps } = useLongPress({
    disabled: !canExpandAll,
    resetSuppressOnTouchStart: true,
    handleTouchContextMenu: false,
    isExternalGhostClickSuppressed: checkExternalGhost,
    onOpen: handleLongPressExpandAll,
    onLongPressTouchEnd: handleLongPressTouchEnd,
  });
  const setButtonRef = useCallback(
    (node: HTMLButtonElement | null) => {
      btnRef.current = node;
      onMountRef(node);
    },
    [onMountRef],
  );

  return (
    <button
      ref={setButtonRef}
      type="button"
      data-testid="auto-image-expand-btn"
      data-no-long-press="true"
      {...longPressDomProps}
      onClick={(e) => {
        if (consumeSuppressedClick() || isGhostSuppressedRef.current?.()) {
          e.preventDefault();
          return;
        }
        onExpand();
      }}
      aria-label={canExpandAll ? '點擊展開圖片，長按或右鍵展開本篇全部圖片' : '點擊展開圖片'}
      title={
        canExpandAll
          ? sourceLabel
            ? `${sourceLabel}（長按或右鍵展開本篇全部圖片）`
            : '長按或右鍵展開本篇全部圖片'
          : sourceLabel || undefined
      }
      className="no-touch-callout my-1.5 flex min-h-[2.75rem] w-full max-w-full select-none items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-left text-xs font-medium text-[var(--text-primary)] transition-[border-color,color,background-color] hover:border-[var(--accent)] active:scale-[0.99] @[30rem]/reader:w-auto @[30rem]/reader:min-w-[16rem]"
    >
      <span
        aria-hidden="true"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent-strong)]"
      >
        <ImageIcon className="h-3.5 w-3.5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline justify-between gap-x-2">
          <span className="font-semibold leading-tight text-[var(--text-primary)]">
            點擊展開圖片
          </span>
          {canExpandAll && (
            <span
              data-testid="auto-image-expand-all-hint"
              className="shrink-0 whitespace-nowrap text-[0.6875rem] font-medium leading-tight text-[var(--text-muted)]"
            >
              長按全開
            </span>
          )}
        </span>
        {sourceLabel && (
          <span
            data-testid="auto-image-source-url"
            className="mt-0.5 block truncate text-[0.6875rem] font-normal leading-tight text-[var(--text-muted)]"
          >
            {sourceLabel}
          </span>
        )}
      </span>
    </button>
  );
}

interface AutoImageProps {
  url: string;
  originalUrl: string;
  autoLoad: boolean;
  onOpenLightbox: (url: string) => void;
  compact?: boolean;
  /** Set `false` for short-URL `LinkPreviewCard` direct-image fallbacks so they don't skew `seg.type === 'image'` counts. */
  countForBulkExpand?: boolean;
}

export function AutoImage({
  url,
  originalUrl,
  autoLoad,
  onOpenLightbox,
  compact = false,
  countForBulkExpand = true,
}: AutoImageProps) {
  const expandCtx = useContext(ImageExpandObserverContext);
  const resetKey = expandCtx?.resetKey ?? '';
  const cacheKey = makeImageCacheKey(url, originalUrl);
  const stateKey = `${cacheKey}\0${autoLoad ? '1' : '0'}\0${resetKey}`;
  const [imgState, setImgState] = useState(() => ({
    key: stateKey,
    expanded: autoLoad,
    candidateIdx: 0,
    failed: false,
    loaded: false,
  }));
  if (imgState.key !== stateKey) {
    setImgState({
      key: stateKey,
      expanded: autoLoad,
      candidateIdx: 0,
      failed: false,
      loaded: false,
    });
  }
  const activeState =
    imgState.key === stateKey
      ? imgState
      : { key: stateKey, expanded: autoLoad, candidateIdx: 0, failed: false, loaded: false };
  const { expanded, candidateIdx, failed, loaded } = activeState;
  const instanceId = useId();
  const expandObserverRef = useRef(expandCtx?.onManualExpandChange ?? null);
  expandObserverRef.current = expandCtx?.onManualExpandChange ?? null;
  const reportedExpandedRef = useRef(false);
  const shouldReportManual = Boolean(expanded && !autoLoad && countForBulkExpand);
  useEffect(() => {
    if (shouldReportManual && !reportedExpandedRef.current) {
      reportedExpandedRef.current = true;
      expandObserverRef.current?.(instanceId, true);
    } else if (!shouldReportManual && reportedExpandedRef.current) {
      reportedExpandedRef.current = false;
      expandObserverRef.current?.(instanceId, false);
    }
  }, [shouldReportManual, instanceId]);
  useEffect(() => {
    return () => {
      if (reportedExpandedRef.current) {
        reportedExpandedRef.current = false;
        expandObserverRef.current?.(instanceId, false);
      }
    };
  }, [instanceId]);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const setExpanded = useCallback(
    (next: boolean) =>
      setImgState((prev) => {
        const base =
          prev.key === stateKey
            ? prev
            : { key: stateKey, expanded: autoLoad, candidateIdx: 0, failed: false, loaded: false };
        return base.expanded === next ? prev : { ...base, expanded: next };
      }),
    [stateKey, autoLoad],
  );
  const setLoaded = useCallback(
    (next: boolean) =>
      setImgState((prev) => {
        const base =
          prev.key === stateKey
            ? prev
            : { key: stateKey, expanded: autoLoad, candidateIdx: 0, failed: false, loaded: false };
        return base.loaded === next ? prev : { ...base, loaded: next };
      }),
    [stateKey, autoLoad],
  );
  const setFailed = useCallback(
    (next: boolean) =>
      setImgState((prev) => {
        const base =
          prev.key === stateKey
            ? prev
            : { key: stateKey, expanded: autoLoad, candidateIdx: 0, failed: false, loaded: false };
        return base.failed === next ? prev : { ...base, failed: next };
      }),
    [stateKey, autoLoad],
  );
  const setCandidateIdx = useCallback(
    (updater: number | ((prev: number) => number)) =>
      setImgState((prev) => {
        const base =
          prev.key === stateKey
            ? prev
            : { key: stateKey, expanded: autoLoad, candidateIdx: 0, failed: false, loaded: false };
        const next = typeof updater === 'function' ? updater(base.candidateIdx) : updater;
        return base.candidateIdx === next ? prev : { ...base, candidateIdx: next };
      }),
    [stateKey, autoLoad],
  );
  const { wrapperRef, compensateHeightChange } = useAboveViewportScrollAnchor(cacheKey);
  const setWrapperEl = useCallback(
    (node: HTMLElement | null) => {
      wrapperRef.current = node;
    },
    [wrapperRef],
  );

  const candidates = useMemo(
    () => orderCandidatesWithCache(cacheKey, getImageFallbackCandidates(url, originalUrl)),
    [cacheKey, url, originalUrl],
  );
  const activeImgUrl = !failed && candidateIdx < candidates.length ? candidates[candidateIdx] : undefined;
  const handleAutoImageError = useCallback(() => {
    if (activeImgUrl && resolvedImageUrlCache.get(cacheKey) === activeImgUrl) {
      resolvedImageUrlCache.delete(cacheKey);
    }
    if (candidateIdx + 1 < candidates.length) {
      setLoaded(false);
      setCandidateIdx((prev) => prev + 1);
    } else {
      setFailed(true);
    }
  }, [activeImgUrl, cacheKey, candidateIdx, candidates.length, setLoaded, setCandidateIdx, setFailed]);
  const autoImageNearViewport = useNearViewportForCorsBlob(wrapperRef, activeImgUrl, {
    enabled: expanded && !failed,
    rootMargin: '600px',
  });
  const { src: displayImgSrc, triggerCorsFallback } = useResolvedImageSrc(activeImgUrl, {
    enabled: expanded && !failed && autoImageNearViewport,
    onCorsError: handleAutoImageError,
  });
  const safeOriginalUrl = safeHttpUrl(originalUrl);
  const cachedDims =
    (activeImgUrl ? imageAspectCache.get(activeImgUrl) : undefined) ??
    imageAspectCache.get(cacheKey);
  const cachedAspect = cachedDims?.ratio;

  useLayoutEffect(() => {
    if (
      expanded &&
      !failed &&
      !loaded &&
      activeImgUrl &&
      displayImgSrc &&
      imgRef.current?.complete &&
      imgRef.current.naturalWidth > 0
    ) {
      recordResolvedImage(cacheKey, activeImgUrl, imgRef.current);
      setLoaded(true);
    }
  }, [expanded, failed, loaded, activeImgUrl, displayImgSrc, cacheKey, setLoaded]);

  useLayoutEffect(() => {
    compensateHeightChange();
  }, [expanded, failed, loaded, activeImgUrl, compensateHeightChange]);

  if (failed || !activeImgUrl) {
    if (!safeOriginalUrl) {
      return (
        <span
          ref={setWrapperEl}
          className="my-1 inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-xs text-[var(--text-muted)]"
        >
          <span className="truncate">{originalUrl}</span>
        </span>
      );
    }
    return (
      <a
        ref={setWrapperEl}
        href={safeOriginalUrl}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          e.preventDefault();
          void openExternalUrl(safeOriginalUrl);
        }}
        className="my-1 inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-xs text-sky-400 hover:underline"
      >
        <ExternalLink className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{originalUrl}</span>
      </a>
    );
  }

  if (!expanded) {
    const sourceLabel = formatCollapsedImageSource(
      safeOriginalUrl ? originalUrl : activeImgUrl || originalUrl,
    );
    const canExpandAll = Boolean(!autoLoad && countForBulkExpand && expandCtx?.onExpandAll);
    return (
      <CollapsedAutoImageButton
        sourceLabel={sourceLabel}
        canExpandAll={canExpandAll}
        onExpand={() => setExpanded(true)}
        onExpandAll={canExpandAll ? (expandCtx?.onExpandAll ?? null) : null}
        onExpandAllTouchEnd={expandCtx?.onExpandAllTouchEnd ?? null}
        isGhostClickSuppressed={expandCtx?.isGhostClickSuppressed ?? null}
        onMountRef={setWrapperEl}
      />
    );
  }

  return (
    <div ref={setWrapperEl} className={`my-2 w-full ${compact ? 'sm:max-w-md' : 'max-w-full'}`}>
      <button
        type="button"
        aria-label="檢視圖片"
        onClick={() => onOpenLightbox(activeImgUrl)}
        style={
          !loaded && cachedDims
            ? { aspectRatio: `${cachedDims.ratio}`, maxWidth: `${cachedDims.width}px` }
            : undefined
        }
        className={`group relative block max-w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-left ${
          compact ? 'mx-auto sm:mx-0' : 'mx-auto'
        } ${
          !loaded
            ? compact
              ? cachedAspect
                ? 'min-h-[8rem] max-h-[min(55dvh,24rem)] w-full'
                : 'min-h-[8rem] max-h-[min(55dvh,24rem)] w-full max-w-[18rem]'
              : cachedAspect
                ? 'min-h-[10rem] max-h-[min(75dvh,44rem)] w-full'
                : 'min-h-[10rem] max-h-[min(75dvh,44rem)] w-full max-w-[22rem]'
            : ''
        }`}
      >
        {!loaded && (
          <div
            aria-hidden="true"
            className="absolute inset-0 flex animate-pulse items-center justify-center bg-[var(--bg-elevated)] text-xs text-[var(--text-muted)] motion-reduce:animate-none"
          >
            載入圖片中…
          </div>
        )}
        {displayImgSrc && (
          <img
            ref={imgRef}
            src={displayImgSrc}
            alt=""
            loading="lazy"
            referrerPolicy={getImageReferrerPolicy(activeImgUrl)}
            onLoad={(e) => {
              recordResolvedImage(cacheKey, activeImgUrl, e.currentTarget);
              if (loaded) {
                compensateHeightChange();
              } else {
                setLoaded(true);
              }
            }}
            onError={() => {
              if (triggerCorsFallback()) return;
              handleAutoImageError();
            }}
            className={`block h-auto object-contain transition-opacity duration-200 group-hover:brightness-105 ${
              loaded ? 'opacity-100' : 'opacity-0'
            } ${
              compact
                ? 'max-h-[min(55dvh,24rem)] max-w-full'
                : 'max-h-[min(75dvh,44rem)] max-w-full'
            }`}
          />
        )}
      </button>
    </div>
  );
}

export function YouTubeCard({
  videoId,
  url,
  compact = false,
}: {
  videoId: string;
  url: string;
  compact?: boolean;
}) {
  const [playingVideoId, setPlayingVideoId] = useState<string | null>(null);
  const validVideoId = isValidYouTubeVideoId(videoId);
  const safeUrl = safeHttpUrl(url);
  const playing = validVideoId && playingVideoId === videoId;

  if (!validVideoId) {
    if (!safeUrl) {
      return (
        <span className="my-1 inline-flex max-w-full items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-xs text-[var(--text-muted)]">
          <span className="truncate">{url}</span>
        </span>
      );
    }
    return (
      <a
        href={safeUrl}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          e.preventDefault();
          void openExternalUrl(safeUrl);
        }}
        className="my-1 inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2.5 py-1 text-xs text-sky-400 hover:underline"
      >
        <ExternalLink className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{url}</span>
      </a>
    );
  }

  if (playing) {
    return (
      <div
        className={`my-2.5 aspect-video w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-black ${
          compact ? 'mx-auto max-w-md sm:mx-0' : 'mx-auto max-w-xl'
        }`}
      >
        <iframe
          src={`https://www.youtube.com/embed/${videoId}?autoplay=1`}
          title="YouTube video"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
          className="h-full w-full border-0"
        />
      </div>
    );
  }

  return (
    <div
      className={`my-2.5 w-full max-w-md overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] ${
        compact ? 'mx-auto sm:mx-0' : 'mx-auto'
      }`}
    >
      <button
        type="button"
        onClick={() => setPlayingVideoId(videoId)}
        className="group relative block aspect-video w-full overflow-hidden bg-black"
      >
        <img
          src={`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`}
          alt="YouTube thumbnail"
          loading="lazy"
          referrerPolicy="no-referrer"
          className="h-full w-full object-cover opacity-85 transition group-hover:scale-105 group-hover:opacity-100"
        />
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-rose-600/95 text-white shadow-lg transition group-hover:scale-110">
            <Play className="ml-0.5 h-5 w-5 fill-current" />
          </div>
        </div>
      </button>
      <div className="flex items-center justify-between px-3 py-2 text-xs">
        <span className="truncate text-[var(--text-secondary)]">YouTube 影片 · {videoId}</span>
        {safeUrl && (
          <a
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => {
              e.preventDefault();
              void openExternalUrl(safeUrl);
            }}
            className="ml-2 inline-flex min-h-[2rem] shrink-0 items-center rounded-md px-2 text-sky-400 hover:underline"
          >
            另開
          </a>
        )}
      </div>
    </div>
  );
}

export interface LinkPreviewCardProps {
  url: string;
  autoLoad: boolean;
  autoLoadImages?: boolean;
  compact?: boolean;
  onOpenLink?: (url: string) => void;
}

export function LinkPreviewCard({
  url,
  autoLoad,
  autoLoadImages = true,
  compact = false,
  onOpenLink,
}: LinkPreviewCardProps) {
  const safeTargetUrl = safeHttpUrl(url);
  const eligible = Boolean(autoLoad && safeTargetUrl && isPreviewableUrl(url));

  const [previewState, setPreviewState] = useState<{
    url: string;
    data: LinkPreviewData | null | undefined;
  }>(() => ({
    url,
    data: eligible ? getCachedLinkPreview(url) : undefined,
  }));
  const [imgFallback, setImgFallback] = useState<{ src: string; idx: number }>({
    src: '',
    idx: 0,
  });
  const [loadedImgUrl, setLoadedImgUrl] = useState('');
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const deferredUrlRef = useRef<string | null>(null);
  const { wrapperRef, compensateHeightChange, scrollAnchor } = useAboveViewportScrollAnchor(url);
  const setSentinelEl = useCallback(
    (node: HTMLDivElement | null) => {
      sentinelRef.current = node;
      wrapperRef.current = node;
    },
    [wrapperRef],
  );
  const setCardEl = useCallback(
    (node: HTMLAnchorElement | null) => {
      wrapperRef.current = node;
    },
    [wrapperRef],
  );

  const cachedSync =
    eligible && deferredUrlRef.current !== url ? getCachedLinkPreview(url) : undefined;
  const preview =
    previewState.url === url && previewState.data !== undefined
      ? previewState.data
      : cachedSync;

  const previewImgKey = preview?.image ?? '';
  const imgCandidates = useMemo(() => {
    if (!previewImgKey) return [];
    return getImageFallbackCandidates(upgradeKnownHttpsImageUrl(previewImgKey));
  }, [previewImgKey]);

  const openPreviewTarget = useCallback(() => {
    if (!safeTargetUrl) return;
    if (onOpenLink) onOpenLink(safeTargetUrl);
    else void openExternalUrl(safeTargetUrl);
  }, [onOpenLink, safeTargetUrl]);

  useEffect(() => {
    if (!eligible) return;

    const cached = getCachedLinkPreview(url);
    if (cached !== undefined) {
      setPreviewState((prev) =>
        prev.url === url && prev.data === cached ? prev : { url, data: cached },
      );
      return;
    }

    let cancelled = false;
    let started = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    let observer: IntersectionObserver | null = null;

    const clearRetryTimer = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const isStrictlyAboveViewport = (): boolean => {
      const node = sentinelRef.current;
      const scroller = scrollAnchor?.getScrollEl();
      if (!node || !scroller || scroller.scrollTop <= 0) return false;
      const sRect = node.getBoundingClientRect();
      const rRect = scroller.getBoundingClientRect();
      return sRect.width > 0 && rRect.height > 0 && sRect.bottom <= rRect.top + 8;
    };

    const isWithinPrefetchBand = (): boolean => {
      const node = sentinelRef.current;
      if (!node) return false;
      const scroller = scrollAnchor?.getScrollEl();
      if (scroller && scroller.contains(node)) {
        const sRect = node.getBoundingClientRect();
        const rRect = scroller.getBoundingClientRect();
        if (rRect.height <= 0) return true;
        return sRect.bottom >= rRect.top && sRect.top <= rRect.bottom + 240;
      }
      return true;
    };

    const commitPreview = (data: LinkPreviewData | null) => {
      if (cancelled) return;
      if (data && scrollAnchor?.isUserInteracting() && isStrictlyAboveViewport()) {
        deferredUrlRef.current = url;
        clearRetryTimer();
        retryTimer = setTimeout(() => {
          retryTimer = null;
          commitPreview(data);
        }, 160);
        return;
      }
      if (deferredUrlRef.current === url) {
        deferredUrlRef.current = null;
      }
      setPreviewState({ url, data });
    };

    const startFetch = () => {
      if (started || cancelled) return;
      started = true;
      clearRetryTimer();
      observer?.disconnect();
      observer = null;
      void fetchLinkPreview(url, controller.signal)
        .then((result) => {
          commitPreview(result ?? null);
        })
        .catch(() => {
          if (cancelled) return;
          setPreviewState({ url, data: null });
        });
    };

    const scheduleStartAfterProgrammaticScroll = () => {
      if (started || cancelled || retryTimer !== null) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (started || cancelled) return;
        if (scrollAnchor?.isProgrammaticScrolling?.()) {
          scheduleStartAfterProgrammaticScroll();
          return;
        }
        if (isWithinPrefetchBand()) {
          startFetch();
        }
      }, 180);
    };

    const sentinel = sentinelRef.current;
    if (typeof IntersectionObserver !== 'undefined' && sentinel) {
      const scroller = scrollAnchor?.getScrollEl();
      const root = scroller && scroller.contains(sentinel) ? scroller : null;
      observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          if (scrollAnchor?.isProgrammaticScrolling?.()) {
            scheduleStartAfterProgrammaticScroll();
            return;
          }
          startFetch();
        },
        { root, rootMargin: '0px 0px 240px 0px' },
      );
      observer.observe(sentinel);
    } else {
      startFetch();
    }

    return () => {
      cancelled = true;
      if (deferredUrlRef.current === url) {
        deferredUrlRef.current = null;
      }
      clearRetryTimer();
      observer?.disconnect();
      controller.abort();
    };
  }, [url, eligible, scrollAnchor]);

  const activeImgIdx = imgFallback.src === previewImgKey ? imgFallback.idx : 0;
  const activeImgUrl =
    activeImgIdx < imgCandidates.length ? imgCandidates[activeImgIdx] : undefined;
  const isDirectImageOnly = Boolean(
    preview && !preview.title && !preview.description && activeImgUrl,
  );
  const shouldCollapseDirectImage = Boolean(isDirectImageOnly && !autoLoadImages);
  const advancePreviewImg = useCallback(() => {
    setImgFallback({
      src: previewImgKey,
      idx: activeImgIdx + 1,
    });
  }, [previewImgKey, activeImgIdx]);
  const { src: displayPreviewImgSrc, triggerCorsFallback: triggerPreviewCorsFallback } =
    useResolvedImageSrc(activeImgUrl, {
      enabled: Boolean(eligible && preview && activeImgUrl && !shouldCollapseDirectImage),
      onCorsError: advancePreviewImg,
    });
  const showImage = Boolean(activeImgUrl);

  useLayoutEffect(() => {
    compensateHeightChange();
  }, [eligible, preview, showImage, activeImgUrl, loadedImgUrl, compensateHeightChange]);

  if (!eligible || !safeTargetUrl) {
    return null;
  }

  if (preview === undefined) {
    return <div ref={setSentinelEl} aria-hidden="true" className="h-0 w-full overflow-hidden" />;
  }

  if (!preview) {
    return null;
  }

  if (shouldCollapseDirectImage && activeImgUrl) {
    return (
      <AutoImage
        url={activeImgUrl}
        originalUrl={activeImgUrl}
        autoLoad={false}
        onOpenLightbox={openPreviewTarget}
        compact={compact}
        countForBulkExpand={false}
      />
    );
  }

  const hasContent = Boolean(preview.title || preview.description || showImage);
  if (!hasContent) {
    return null;
  }

  return (
    <a
      ref={setCardEl}
      href={safeTargetUrl}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="link-preview-card"
      onClick={(e) => {
        e.preventDefault();
        if (onOpenLink) onOpenLink(safeTargetUrl);
        else void openExternalUrl(safeTargetUrl);
      }}
      className={`my-2 flex w-full items-stretch ${
        compact ? 'max-w-md' : 'max-w-xl'
      } overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/90 text-left whitespace-normal no-underline transition hover:border-[var(--accent)]/60`}
    >
      <div className={`flex min-w-0 flex-1 flex-col justify-center ${compact ? 'px-3 py-2' : 'px-3.5 py-2.5'}`}>
        {preview.title && (
          <div className="line-clamp-2 text-[0.8125rem] font-semibold leading-snug text-[var(--text-primary)]">
            {preview.title}
          </div>
        )}
        {preview.description && (
          <div className={`mt-0.5 ${compact ? 'line-clamp-1' : 'line-clamp-2'} text-xs leading-relaxed text-[var(--text-secondary)]`}>
            {preview.description}
          </div>
        )}
        <div
          className={`${
            preview.title || preview.description ? 'mt-1' : ''
          } flex items-center gap-1 text-[0.6875rem] text-[var(--text-muted)]`}
        >
          <Globe className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span className="truncate">{preview.url || safeTargetUrl}</span>
        </div>
      </div>
      {showImage && activeImgUrl && (
        <div
          className={`relative ${
            compact ? 'w-20 min-h-[5rem]' : 'w-24 min-h-[5.5rem] sm:w-28'
          } shrink-0 overflow-hidden border-l border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]`}
        >
          {displayPreviewImgSrc && (
            <img
              src={displayPreviewImgSrc}
              alt=""
              loading="lazy"
              referrerPolicy={getImageReferrerPolicy(activeImgUrl)}
              onLoad={() => {
                if (loadedImgUrl === activeImgUrl) {
                  compensateHeightChange();
                } else {
                  setLoadedImgUrl(activeImgUrl);
                }
              }}
              onError={() => {
                if (triggerPreviewCorsFallback()) return;
                advancePreviewImg();
              }}
              className="absolute inset-0 h-full w-full object-cover"
            />
          )}
        </div>
      )}
    </a>
  );
}

function LightboxThumbImage({ url, originalUrl }: { url: string; originalUrl: string }) {
  const cacheKey = makeImageCacheKey(url, originalUrl);
  const candidates = useMemo(
    () => orderCandidatesWithCache(cacheKey, getImageFallbackCandidates(url, originalUrl)),
    [cacheKey, url, originalUrl],
  );
  const [idxState, setIdxState] = useState(() => ({ key: cacheKey, idx: 0 }));
  const idx = idxState.key === cacheKey ? idxState.idx : 0;

  const activeUrl = idx < candidates.length ? candidates[idx] : undefined;
  const advanceThumb = useCallback(() => {
    if (activeUrl && resolvedImageUrlCache.get(cacheKey) === activeUrl) {
      resolvedImageUrlCache.delete(cacheKey);
    }
    setIdxState((prev) => ({ key: cacheKey, idx: (prev.key === cacheKey ? prev.idx : 0) + 1 }));
  }, [activeUrl, cacheKey]);
  const thumbPlaceholderRef = useRef<HTMLDivElement | null>(null);
  const thumbNearViewport = useNearViewportForCorsBlob(thumbPlaceholderRef, activeUrl, {
    enabled: Boolean(activeUrl),
    rootMargin: '300px',
  });
  const { src: displayThumbSrc, triggerCorsFallback: triggerThumbCorsFallback } =
    useResolvedImageSrc(activeUrl, {
      enabled: Boolean(activeUrl) && thumbNearViewport,
      onCorsError: advanceThumb,
    });
  if (!activeUrl) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-white/10 text-slate-400">
        <ImageIcon className="h-4 w-4" />
      </div>
    );
  }
  if (!displayThumbSrc) {
    return <div ref={thumbPlaceholderRef} className="h-full w-full animate-pulse bg-white/10 motion-reduce:animate-none" />;
  }

  return (
    <img
      src={displayThumbSrc}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy={getImageReferrerPolicy(activeUrl)}
      onError={() => {
        if (triggerThumbCorsFallback()) return;
        advanceThumb();
      }}
      className="h-full w-full object-cover"
    />
  );
}

interface ImageLightboxProps {
  media: MediaItem[];
  initialIndex: number;
  onClose: () => void;
  onJumpToFloor?: (floor: number) => void;
}

function getTouchDistance(a: Touch, b: Touch): number {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

export function ImageLightbox({
  media,
  initialIndex,
  onClose,
  onJumpToFloor,
}: ImageLightboxProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(dialogRef, media.length > 0);
  const [index, setIndex] = useState(Math.max(0, Math.min(initialIndex, media.length - 1)));
  const [zoomScale, setZoomScale] = useState(LIGHTBOX_MIN_SCALE);
  const [zoomWidth, setZoomWidth] = useState<number | null>(null);
  const [slideLoadState, setSlideLoadState] = useState({
    key: '',
    candidateIdx: 0,
    imgFailed: false,
    imgLoaded: false,
  });
  const [isPanning, setIsPanning] = useState(false);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [isSnappingBack, setIsSnappingBack] = useState(false);
  const [isDismissing, setIsDismissing] = useState(false);
  const [isFadeDismissing, setIsFadeDismissing] = useState(false);
  const [enterDone, setEnterDone] = useState(false);
  const [saveState, setSaveState] = useState<{
    key: string;
    status: 'idle' | 'saving' | 'saved';
  }>({ key: '', status: 'idle' });
  const [saveToast, setSaveToast] = useState<{
    kind: 'ok' | 'info' | 'err';
    message: string;
  } | null>(null);
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const stageElRef = useRef<HTMLDivElement | null>(null);
  stageElRef.current = stageEl;
  const imgRef = useRef<HTMLImageElement | null>(null);
  const thumbRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const suppressClickUntilRef = useRef(0);
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveSeqRef = useRef(0);
  const saveResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isDismissingRef = useRef(false);
  const zoomed = zoomScale > 1.01;
  const zoomScaleRef = useRef(zoomScale);
  zoomScaleRef.current = zoomScale;
  const zoomedRef = useRef(zoomed);
  zoomedRef.current = zoomed;
  const mediaLengthRef = useRef(media.length);
  mediaLengthRef.current = media.length;
  const imgFailedRef = useRef(false);
  const imgLoadedRef = useRef(false);
  const baseWidthRef = useRef<number | null>(null);
  const pendingFocalScrollRef = useRef<{
    ratioX: number;
    ratioY: number;
    viewX: number;
    viewY: number;
  } | null>(null);
  const pendingZoomFlipRef = useRef<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const zoomAnimCleanupRef = useRef<(() => void) | null>(null);

  const cancelZoomAnimation = useCallback(() => {
    pendingZoomFlipRef.current = null;
    const cleanup = zoomAnimCleanupRef.current;
    if (cleanup) {
      zoomAnimCleanupRef.current = null;
      cleanup();
    }
  }, []);

  const clearDismissTimer = useCallback(() => {
    if (dismissTimerRef.current !== null) {
      clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
  }, []);

  const closeImmediately = useCallback(() => {
    cancelZoomAnimation();
    clearDismissTimer();
    isDismissingRef.current = false;
    setIsDismissing(false);
    setIsFadeDismissing(false);
    setDragOffset({ x: 0, y: 0 });
    onCloseRef.current();
  }, [cancelZoomAnimation, clearDismissTimer]);

  const closeAnimated = useCallback(() => {
    if (isDismissingRef.current || prefersReducedMotion()) {
      closeImmediately();
      return;
    }
    cancelZoomAnimation();
    clearDismissTimer();
    isDismissingRef.current = true;
    setEnterDone(true);
    setIsFadeDismissing(true);
    setIsDismissing(true);
    dismissTimerRef.current = setTimeout(() => {
      dismissTimerRef.current = null;
      closeImmediately();
    }, LIGHTBOX_FADE_OUT_MS);
  }, [cancelZoomAnimation, clearDismissTimer, closeImmediately]);

  useEffect(() => {
    if (isDragging || isDismissing || zoomed) {
      setEnterDone(true);
    }
  }, [isDragging, isDismissing, zoomed]);

  useEffect(
    () => () => {
      saveSeqRef.current += 1;
      if (saveResetTimerRef.current !== null) {
        clearTimeout(saveResetTimerRef.current);
        saveResetTimerRef.current = null;
      }
      if (saveToastTimerRef.current !== null) {
        clearTimeout(saveToastTimerRef.current);
        saveToastTimerRef.current = null;
      }
      cancelZoomAnimation();
      clearDismissTimer();
      isDismissingRef.current = false;
    },
    [cancelZoomAnimation, clearDismissTimer],
  );

  const safeIndex = media.length > 0 ? Math.max(0, Math.min(index, media.length - 1)) : 0;
  const current = media[safeIndex];
  const currentCacheKey = current ? makeImageCacheKey(current.url, current.originalUrl) : '';
  const slideKey = `${safeIndex}\0${current?.url ?? ''}\0${current?.originalUrl ?? ''}`;
  const activeSlideState =
    slideLoadState.key === slideKey
      ? slideLoadState
      : { key: slideKey, candidateIdx: 0, imgFailed: false, imgLoaded: false };
  const { candidateIdx, imgFailed, imgLoaded } = activeSlideState;
  const setImgLoaded = useCallback(
    (next: boolean) =>
      setSlideLoadState((prev) => {
        const base =
          prev.key === slideKey
            ? prev
            : { key: slideKey, candidateIdx: 0, imgFailed: false, imgLoaded: false };
        return prev.key === slideKey && base.imgLoaded === next ? prev : { ...base, imgLoaded: next };
      }),
    [slideKey],
  );
  const setImgFailed = useCallback(
    (next: boolean) =>
      setSlideLoadState((prev) => {
        const base =
          prev.key === slideKey
            ? prev
            : { key: slideKey, candidateIdx: 0, imgFailed: false, imgLoaded: false };
        return prev.key === slideKey && base.imgFailed === next ? prev : { ...base, imgFailed: next };
      }),
    [slideKey],
  );
  const setCandidateIdx = useCallback(
    (updater: number | ((prev: number) => number)) =>
      setSlideLoadState((prev) => {
        const base =
          prev.key === slideKey
            ? prev
            : { key: slideKey, candidateIdx: 0, imgFailed: false, imgLoaded: false };
        const next = typeof updater === 'function' ? updater(base.candidateIdx) : updater;
        return prev.key === slideKey && base.candidateIdx === next
          ? prev
          : { ...base, candidateIdx: next };
      }),
    [slideKey],
  );
  const currentCandidates = useMemo(
    () =>
      current
        ? orderCandidatesWithCache(
            currentCacheKey,
            getImageFallbackCandidates(current.url, current.originalUrl),
          )
        : [],
    [current, currentCacheKey],
  );
  const activeCurrentUrlForLoad =
    !imgFailed && candidateIdx < currentCandidates.length
      ? currentCandidates[candidateIdx]
      : undefined;
  imgFailedRef.current = imgFailed || !activeCurrentUrlForLoad;
  imgLoadedRef.current = imgLoaded;
  const { src: displayCurrentSrc, triggerCorsFallback: triggerCurrentCorsFallback } =
    useResolvedImageSrc(activeCurrentUrlForLoad, {
      enabled: Boolean(current && activeCurrentUrlForLoad),
      onCorsError: () => {
        if (currentCacheKey && resolvedImageUrlCache.get(currentCacheKey) === activeCurrentUrlForLoad) {
          resolvedImageUrlCache.delete(currentCacheKey);
        }
        if (candidateIdx + 1 < currentCandidates.length) {
          setImgLoaded(false);
          setCandidateIdx((prev) => prev + 1);
        } else {
          resetZoom();
          setImgFailed(true);
        }
      },
    });

  const computeFittedBaseWidth = useCallback((img: HTMLImageElement): number | null => {
    const stage = stageElRef.current;
    if (!stage || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
    const maxW = Math.max(0, stage.clientWidth - 32);
    const maxH = Math.round((typeof window !== 'undefined' ? window.innerHeight : 800) * 0.82);
    if (maxW <= 0 || maxH <= 0) return null;
    const fitted = Math.min(img.naturalWidth, maxW, (maxH * img.naturalWidth) / img.naturalHeight);
    return fitted > 0 ? fitted : null;
  }, []);

  useEffect(() => {
    if (media.length === 0) {
      closeImmediately();
      return;
    }
    setIndex((prev) => {
      const clamped = Math.max(0, Math.min(prev, media.length - 1));
      return clamped === prev ? prev : clamped;
    });
  }, [media.length, closeImmediately]);

  const resetZoom = useCallback(() => {
    cancelZoomAnimation();
    zoomScaleRef.current = LIGHTBOX_MIN_SCALE;
    zoomedRef.current = false;
    baseWidthRef.current = null;
    pendingFocalScrollRef.current = null;
    setZoomScale(LIGHTBOX_MIN_SCALE);
    setZoomWidth(null);
    setIsPanning(false);
  }, [cancelZoomAnimation]);

  const prevSlideKeyRef = useRef(slideKey);
  useEffect(() => {
    if (prevSlideKeyRef.current !== slideKey) {
      prevSlideKeyRef.current = slideKey;
      saveSeqRef.current += 1;
      if (saveResetTimerRef.current !== null) {
        clearTimeout(saveResetTimerRef.current);
        saveResetTimerRef.current = null;
      }
      resetZoom();
      if (!isDismissingRef.current) {
        setIsDragging(false);
        setIsSnappingBack(false);
        setDragOffset({ x: 0, y: 0 });
      }
    }
    const activeThumb = thumbRefs.current[safeIndex];
    if (activeThumb && typeof activeThumb.scrollIntoView === 'function') {
      activeThumb.scrollIntoView({ inline: 'center', block: 'nearest', behavior: getScrollBehavior() });
    }
  }, [slideKey, safeIndex, resetZoom]);

  useLayoutEffect(() => {
    if (!activeCurrentUrlForLoad || !displayCurrentSrc) return;
    const img = imgRef.current;
    if (img?.complete && img.naturalWidth > 0) {
      if (currentCacheKey) {
        recordResolvedImage(currentCacheKey, activeCurrentUrlForLoad, img);
      }
      if (zoomedRef.current && !baseWidthRef.current) {
        const fitted = computeFittedBaseWidth(img);
        if (fitted) {
          baseWidthRef.current = fitted;
          setZoomWidth(Math.round(fitted * zoomScaleRef.current));
        }
      }
      if (!imgLoaded) {
        setImgLoaded(true);
      }
    }
  }, [activeCurrentUrlForLoad, displayCurrentSrc, currentCacheKey, imgLoaded, setImgLoaded, computeFittedBaseWidth]);

  useLayoutEffect(() => {
    const focal = pendingFocalScrollRef.current;
    if (focal && stageEl && zoomed) {
      pendingFocalScrollRef.current = null;
      const maxLeft = Math.max(0, stageEl.scrollWidth - stageEl.clientWidth);
      const maxTop = Math.max(0, stageEl.scrollHeight - stageEl.clientHeight);
      stageEl.scrollLeft = Math.max(
        0,
        Math.min(maxLeft, focal.ratioX * stageEl.scrollWidth - focal.viewX),
      );
      stageEl.scrollTop = Math.max(
        0,
        Math.min(maxTop, focal.ratioY * stageEl.scrollHeight - focal.viewY),
      );
    }

    const firstRect = pendingZoomFlipRef.current;
    if (!firstRect) return;
    pendingZoomFlipRef.current = null;
    const img = imgRef.current;
    if (
      !img ||
      !stageEl ||
      !imgLoadedRef.current ||
      isDismissingRef.current ||
      prefersReducedMotion()
    ) {
      return;
    }

    const lastRect = img.getBoundingClientRect();
    if (lastRect.width <= 0 || lastRect.height <= 0) return;

    const sx = firstRect.width / lastRect.width;
    const sy = firstRect.height / lastRect.height;
    const dx = firstRect.left + firstRect.width / 2 - (lastRect.left + lastRect.width / 2);
    const dy = firstRect.top + firstRect.height / 2 - (lastRect.top + lastRect.height / 2);
    if (
      !Number.isFinite(sx) ||
      !Number.isFinite(sy) ||
      (Math.abs(sx - 1) < 0.01 &&
        Math.abs(sy - 1) < 0.01 &&
        Math.abs(dx) < 0.5 &&
        Math.abs(dy) < 0.5)
    ) {
      return;
    }

    img.style.transition = 'none';
    img.style.transformOrigin = '50% 50%';
    img.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
    img.style.willChange = 'transform';

    // Commit the inverted frame before starting the GPU transform transition.
    img.getBoundingClientRect();

    img.style.transition = `transform ${LIGHTBOX_ZOOM_MS}ms ${SHEET_SNAP_EASING}`;
    img.style.transform = 'translate3d(0, 0, 0) scale(1, 1)';

    let finished = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (finished) return;
      finished = true;
      img.removeEventListener('transitionend', onEnd);
      img.removeEventListener('transitioncancel', onEnd);
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (zoomAnimCleanupRef.current === cleanup) {
        zoomAnimCleanupRef.current = null;
      }
      img.style.transformOrigin = '';
      if (!isDismissingRef.current) {
        img.style.transform = '';
        img.style.transition = '';
        img.style.willChange = '';
      }
    };
    const onEnd = (ev: TransitionEvent) => {
      if (ev.target === img && ev.propertyName === 'transform') {
        cleanup();
      }
    };
    zoomAnimCleanupRef.current = cleanup;
    img.addEventListener('transitionend', onEnd);
    img.addEventListener('transitioncancel', onEnd);
    timer = setTimeout(cleanup, LIGHTBOX_ZOOM_MS + 60);
  }, [stageEl, zoomed, zoomWidth, zoomScale]);

  useEffect(() => {
    if (zoomed) {
      if (!isDismissingRef.current) {
        setDragOffset({ x: 0, y: 0 });
      }
      setIsDragging(false);
      setIsSnappingBack(false);
    } else {
      setIsPanning(false);
    }
  }, [zoomed]);

  const toggleZoom = useCallback(
    (fromImageClick = false, focalClientX?: number, focalClientY?: number) => {
      if (isDismissingRef.current) return;
      if (fromImageClick && Date.now() < suppressClickUntilRef.current) return;
      if (imgFailedRef.current) return;
      const img = imgRef.current;
      const stage = stageElRef.current;
      let firstRect: { left: number; top: number; width: number; height: number } | null = null;
      if (img && imgLoadedRef.current && !prefersReducedMotion()) {
        const r = img.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          firstRect = { left: r.left, top: r.top, width: r.width, height: r.height };
        }
      }
      cancelZoomAnimation();
      setEnterDone(true);
      if (stage?.classList.contains('minptt-lightbox-in')) {
        stage.classList.remove('minptt-lightbox-in');
      }
      if (zoomedRef.current) {
        resetZoom();
        pendingZoomFlipRef.current = firstRect;
        return;
      }
      if (stage && stage.scrollWidth > 0 && stage.scrollHeight > 0) {
        if (typeof focalClientX === 'number' && typeof focalClientY === 'number') {
          const stageRect = stage.getBoundingClientRect();
          const viewX = focalClientX - stageRect.left;
          const viewY = focalClientY - stageRect.top;
          pendingFocalScrollRef.current = {
            ratioX: (stage.scrollLeft + viewX) / stage.scrollWidth,
            ratioY: (stage.scrollTop + viewY) / stage.scrollHeight,
            viewX,
            viewY,
          };
        } else {
          pendingFocalScrollRef.current = {
            ratioX: 0.5,
            ratioY: 0.5,
            viewX: stage.clientWidth / 2,
            viewY: stage.clientHeight / 2,
          };
        }
      }
      let targetScale = 1.75;
      if (img) {
        const rect = img.getBoundingClientRect();
        const baseW = rect.width;
        const naturalW = img.naturalWidth;
        if (baseW > 0) {
          baseWidthRef.current = baseW;
          targetScale = Math.max(1.75, Math.min(naturalW ? naturalW / baseW : 1.75, 2.5));
          setZoomWidth(Math.round(baseW * targetScale));
        } else {
          baseWidthRef.current = null;
          setZoomWidth(null);
        }
      }
      pendingZoomFlipRef.current = firstRect;
      zoomScaleRef.current = targetScale;
      zoomedRef.current = true;
      setIsDragging(false);
      setIsSnappingBack(false);
      setDragOffset({ x: 0, y: 0 });
      setZoomScale(targetScale);
    },
    [cancelZoomAnimation, resetZoom],
  );

  const goPrev = useCallback(() => {
    const len = mediaLengthRef.current;
    if (isDismissingRef.current || len === 0) return;
    resetZoom();
    setIndex((i) => (i - 1 + len) % len);
  }, [resetZoom]);

  const goNext = useCallback(() => {
    const len = mediaLengthRef.current;
    if (isDismissingRef.current || len === 0) return;
    resetZoom();
    setIndex((i) => (i + 1) % len);
  }, [resetZoom]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        closeImmediately();
      } else if (e.key === 'ArrowRight' && media.length > 1) {
        goNext();
      } else if (e.key === 'ArrowLeft' && media.length > 1) {
        goPrev();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [media.length, goNext, goPrev, closeImmediately]);

  // Unified non-passive touch & mouse gestures (reads zoom via refs so pinching/tap-drag never tears down listeners):
  // - zoom <= 1: single-finger/mouse swipe-down-to-close and horizontal album swipe
  // - double-tap on image: toggle focal zoom (single tap does not zoom, preventing accidental triggers)
  // - double-tap + hold & vertical drag on image: smooth continuous one-handed zoom (down = zoom in, up = zoom out)
  // - two-finger pinch: continuous focal zoom at any scale (works even when WebView pinch is locked)
  // - zoom > 1: native touch scroll panning + desktop mouse drag-to-pan
  useEffect(() => {
    if (!stageEl) return;

    let mode: 'idle' | 'touch' | 'pinch' | 'tap-drag-zoom' | 'mouse' | 'pan' = 'idle';
    let axis: 'none' | 'x' | 'y' = 'none';
    let startX = 0;
    let startY = 0;
    let lastDx = 0;
    let lastDy = 0;
    let panStartScrollLeft = 0;
    let panStartScrollTop = 0;
    let didPan = false;
    let pinchStartDist = 0;
    let pinchStartScale = LIGHTBOX_MIN_SCALE;
    let pinchFocalRatioX = 0.5;
    let pinchFocalRatioY = 0.5;
    let tapDragStartX = 0;
    let tapDragStartY = 0;
    let tapDragStartScale = LIGHTBOX_MIN_SCALE;
    let tapDragFocalRatioX = 0.5;
    let tapDragFocalRatioY = 0.5;
    let tapDragViewX = 0;
    let tapDragViewY = 0;
    let tapDragMoved = false;
    let pendingTap: { time: number; x: number; y: number; src: string } | null = null;
    let lastTap: { time: number; x: number; y: number; src: string } | null = null;
    let samplesY: VelocitySample[] = [];
    let samplesX: VelocitySample[] = [];
    let lastTouchTime = 0;
    let snapBackTimer: ReturnType<typeof setTimeout> | null = null;
    let mouseCleanup: (() => void) | null = null;

    const clearTimers = () => {
      if (snapBackTimer !== null) {
        clearTimeout(snapBackTimer);
        snapBackTimer = null;
      }
    };

    const detachMouse = () => {
      if (mouseCleanup) {
        mouseCleanup();
        mouseCleanup = null;
      }
    };

    const resetSession = () => {
      mode = 'idle';
      axis = 'none';
      lastDx = 0;
      lastDy = 0;
      didPan = false;
      pinchStartDist = 0;
      tapDragMoved = false;
      samplesY = [];
      samplesX = [];
      detachMouse();
    };

    const triggerSnapBack = () => {
      if (snapBackTimer !== null) clearTimeout(snapBackTimer);
      setIsSnappingBack(true);
      snapBackTimer = setTimeout(() => {
        snapBackTimer = null;
        setIsSnappingBack(false);
      }, SHEET_SNAP_BACK_MS);
    };

    const reducedMotion = prefersReducedMotion;

    const finishGesture = (cancelled: boolean) => {
      const finalAxis = axis;
      const finalDx = lastDx;
      const finalDy = lastDy;
      const now = Date.now();
      const velY = cancelled ? 0 : computeRecentVelocity(samplesY, now);
      const velX = cancelled ? 0 : computeRecentVelocity(samplesX, now);
      resetSession();

      if (finalAxis === 'none' || isDismissingRef.current) return;

      suppressClickUntilRef.current = now + 350;

      if (!cancelled && finalAxis === 'y' && shouldDismissSheet(finalDy, velY)) {
        isDismissingRef.current = true;
        setIsDragging(false);
        setIsSnappingBack(false);
        const dur = reducedMotion() ? 0 : SHEET_DISMISS_OUT_MS;
        if (dur <= 0) {
          closeImmediately();
          return;
        }
        setIsDismissing(true);
        setDragOffset({ x: 0, y: Math.max(finalDy + 120, 220) });
        clearDismissTimer();
        dismissTimerRef.current = setTimeout(() => {
          dismissTimerRef.current = null;
          isDismissingRef.current = false;
          setIsDismissing(false);
          setDragOffset({ x: 0, y: 0 });
          onCloseRef.current();
        }, dur);
        return;
      }

      if (!cancelled && finalAxis === 'x' && mediaLengthRef.current > 1) {
        const fastLeft = finalDx <= -28 && velX <= -0.4;
        const fastRight = finalDx >= 28 && velX >= 0.4;
        setIsDragging(false);
        setDragOffset({ x: 0, y: 0 });
        if (finalDx <= -54 || fastLeft) {
          goNext();
          return;
        }
        if (finalDx >= 54 || fastRight) {
          goPrev();
          return;
        }
        triggerSnapBack();
        return;
      }

      setIsDragging(false);
      setDragOffset({ x: 0, y: 0 });
      if (finalDx !== 0 || finalDy !== 0) {
        triggerSnapBack();
      }
    };

    const handleMove = (clientX: number, clientY: number, ev: Event) => {
      const dx = clientX - startX;
      const dy = clientY - startY;

      if (axis === 'none') {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        if (Math.abs(dx) > Math.abs(dy)) {
          if (mediaLengthRef.current <= 1) {
            resetSession();
            return;
          }
          axis = 'x';
        } else if (dy > 0) {
          axis = 'y';
        } else {
          resetSession();
          return;
        }
        cancelZoomAnimation();
        setIsDragging(true);
      }

      if (ev.cancelable) ev.preventDefault();
      const now = Date.now();

      if (axis === 'x') {
        const clampedX = Math.max(-200, Math.min(200, Math.round(dx)));
        lastDx = clampedX;
        samplesX.push({ y: clientX, t: now });
        if (samplesX.length > 10) samplesX.shift();
        setDragOffset({ x: clampedX, y: 0 });
      } else {
        const clampedY = Math.max(0, Math.round(dy));
        lastDy = clampedY;
        samplesY.push({ y: clientY, t: now });
        if (samplesY.length > 10) samplesY.shift();
        setDragOffset({ x: 0, y: clampedY });
      }
    };

    const beginPinch = (t0: Touch, t1: Touch) => {
      if (isDismissingRef.current) return;
      cancelZoomAnimation();
      if (imgFailedRef.current) {
        pendingTap = null;
        lastTap = null;
        if (mode === 'touch' && axis !== 'none') finishGesture(true);
        else resetSession();
        return;
      }
      if (mode === 'touch' && axis !== 'none') {
        setIsDragging(false);
        setDragOffset({ x: 0, y: 0 });
      }
      if (snapBackTimer !== null) {
        clearTimeout(snapBackTimer);
        snapBackTimer = null;
        setIsSnappingBack(false);
      }
      detachMouse();
      pendingTap = null;
      lastTap = null;
      const dist = getTouchDistance(t0, t1);
      if (dist <= 0) {
        resetSession();
        return;
      }
      mode = 'pinch';
      axis = 'none';
      pinchStartDist = dist;
      pinchStartScale = zoomScaleRef.current;
      const img = imgRef.current;
      if (img && (!baseWidthRef.current || !zoomedRef.current)) {
        if (!zoomedRef.current) {
          const w = img.getBoundingClientRect().width;
          if (w > 0) baseWidthRef.current = w;
        } else {
          const fitted = computeFittedBaseWidth(img);
          if (fitted) baseWidthRef.current = fitted;
        }
      }
      const stageRect = stageEl.getBoundingClientRect();
      const midX = (t0.clientX + t1.clientX) / 2 - stageRect.left;
      const midY = (t0.clientY + t1.clientY) / 2 - stageRect.top;
      pinchFocalRatioX =
        stageEl.scrollWidth > 0 ? (stageEl.scrollLeft + midX) / stageEl.scrollWidth : 0.5;
      pinchFocalRatioY =
        stageEl.scrollHeight > 0 ? (stageEl.scrollTop + midY) / stageEl.scrollHeight : 0.5;
    };

    const endPinch = () => {
      resetSession();
      suppressClickUntilRef.current = Date.now() + 300;
      if (zoomScaleRef.current < 1.05) {
        resetZoom();
      }
    };

    const endTapDragZoom = (cancelled: boolean) => {
      const didDrag = tapDragMoved;
      const fx = tapDragStartX;
      const fy = tapDragStartY;
      resetSession();
      pendingTap = null;
      lastTap = null;
      suppressClickUntilRef.current = Date.now() + 400;
      if (didDrag) {
        if (zoomScaleRef.current < 1.05) {
          resetZoom();
        }
      } else if (!cancelled) {
        toggleZoom(false, fx, fy);
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      const now = Date.now();
      lastTouchTime = now;
      if (isDismissingRef.current) return;
      if (e.touches.length === 2) {
        beginPinch(e.touches[0], e.touches[1]);
        return;
      }
      if (e.touches.length !== 1) {
        pendingTap = null;
        lastTap = null;
        if (mode === 'pinch') endPinch();
        else if (mode === 'tap-drag-zoom') endTapDragZoom(true);
        else if (mode === 'touch' && axis !== 'none') finishGesture(true);
        else resetSession();
        return;
      }

      const touch = e.touches[0];
      const isOnImage = e.target instanceof Element && e.target.tagName === 'IMG';
      const currentSrc = imgRef.current?.currentSrc || imgRef.current?.getAttribute('src') || '';

      if (
        isOnImage &&
        !imgFailedRef.current &&
        lastTap &&
        lastTap.src === currentSrc &&
        now - lastTap.time <= DOUBLE_TAP_MAX_DELAY_MS &&
        Math.hypot(touch.clientX - lastTap.x, touch.clientY - lastTap.y) <= DOUBLE_TAP_MAX_DIST_PX
      ) {
        if (snapBackTimer !== null) {
          clearTimeout(snapBackTimer);
          snapBackTimer = null;
          setIsSnappingBack(false);
        }
        detachMouse();
        pendingTap = null;
        lastTap = null;
        mode = 'tap-drag-zoom';
        axis = 'none';
        tapDragMoved = false;
        tapDragStartX = touch.clientX;
        tapDragStartY = touch.clientY;
        tapDragStartScale = zoomScaleRef.current;
        const img = imgRef.current;
        if (img && (!baseWidthRef.current || !zoomedRef.current)) {
          if (!zoomedRef.current) {
            const w = zoomAnimCleanupRef.current
              ? computeFittedBaseWidth(img) ?? 0
              : img.getBoundingClientRect().width;
            if (w > 0) baseWidthRef.current = w;
          } else {
            const fitted = computeFittedBaseWidth(img);
            if (fitted) baseWidthRef.current = fitted;
          }
        }
        const stageRect = stageEl.getBoundingClientRect();
        tapDragViewX = touch.clientX - stageRect.left;
        tapDragViewY = touch.clientY - stageRect.top;
        tapDragFocalRatioX =
          stageEl.scrollWidth > 0 ? (stageEl.scrollLeft + tapDragViewX) / stageEl.scrollWidth : 0.5;
        tapDragFocalRatioY =
          stageEl.scrollHeight > 0 ? (stageEl.scrollTop + tapDragViewY) / stageEl.scrollHeight : 0.5;
        return;
      }

      pendingTap = isOnImage && !imgFailedRef.current
        ? { time: now, x: touch.clientX, y: touch.clientY, src: currentSrc }
        : null;

      if (zoomedRef.current) {
        resetSession();
        return;
      }
      if (snapBackTimer !== null) {
        clearTimeout(snapBackTimer);
        snapBackTimer = null;
        setIsSnappingBack(false);
      }
      mode = 'touch';
      axis = 'none';
      startX = touch.clientX;
      startY = touch.clientY;
      lastDx = 0;
      lastDy = 0;
      samplesY = [{ y: touch.clientY, t: now }];
      samplesX = [{ y: touch.clientX, t: now }];
    };

    const onTouchMove = (e: TouchEvent) => {
      if (isDismissingRef.current) return;
      if (e.touches.length === 2) {
        if (mode !== 'pinch') {
          beginPinch(e.touches[0], e.touches[1]);
        }
        if (mode !== 'pinch' || pinchStartDist <= 0) return;
        if (e.cancelable) e.preventDefault();
        const dist = getTouchDistance(e.touches[0], e.touches[1]);
        const nextScale = Math.max(
          LIGHTBOX_MIN_SCALE,
          Math.min(LIGHTBOX_MAX_SCALE, pinchStartScale * (dist / pinchStartDist)),
        );
        const stageRect = stageEl.getBoundingClientRect();
        pendingFocalScrollRef.current = {
          ratioX: pinchFocalRatioX,
          ratioY: pinchFocalRatioY,
          viewX: (e.touches[0].clientX + e.touches[1].clientX) / 2 - stageRect.left,
          viewY: (e.touches[0].clientY + e.touches[1].clientY) / 2 - stageRect.top,
        };
        zoomScaleRef.current = nextScale;
        zoomedRef.current = nextScale > 1.01;
        setZoomScale(nextScale);
        if (nextScale > 1.01 && baseWidthRef.current && baseWidthRef.current > 0) {
          setZoomWidth(Math.round(baseWidthRef.current * nextScale));
        } else if (nextScale <= 1.01) {
          setZoomWidth(null);
        }
        return;
      }
      if (mode === 'pinch') {
        endPinch();
        return;
      }
      if (mode === 'tap-drag-zoom') {
        if (e.touches.length !== 1) {
          endTapDragZoom(true);
          return;
        }
        if (e.cancelable) e.preventDefault();
        const dy = e.touches[0].clientY - tapDragStartY;
        if (!tapDragMoved && Math.abs(dy) >= TAP_DRAG_ZOOM_SLOP_PX) {
          tapDragMoved = true;
          cancelZoomAnimation();
          const img = imgRef.current;
          if (img && !zoomedRef.current) {
            const w = img.getBoundingClientRect().width;
            if (w > 0) baseWidthRef.current = w;
          }
        }
        if (!tapDragMoved) return;
        // Standard one-handed gesture (Maps / Photos / Telegram): drag down = zoom in, drag up = zoom out
        const effectiveDy = dy > 0 ? dy - TAP_DRAG_ZOOM_SLOP_PX : dy + TAP_DRAG_ZOOM_SLOP_PX;
        const nextScale = Math.max(
          LIGHTBOX_MIN_SCALE,
          Math.min(
            LIGHTBOX_MAX_SCALE,
            tapDragStartScale * Math.pow(2, effectiveDy / TAP_DRAG_ZOOM_PX_PER_OCTAVE),
          ),
        );
        pendingFocalScrollRef.current = {
          ratioX: tapDragFocalRatioX,
          ratioY: tapDragFocalRatioY,
          viewX: tapDragViewX,
          viewY: tapDragViewY,
        };
        zoomScaleRef.current = nextScale;
        zoomedRef.current = nextScale > 1.01;
        setZoomScale(nextScale);
        if (nextScale > 1.01 && baseWidthRef.current && baseWidthRef.current > 0) {
          setZoomWidth(Math.round(baseWidthRef.current * nextScale));
        } else if (nextScale <= 1.01) {
          setZoomWidth(null);
        }
        return;
      }
      if (pendingTap && e.touches.length === 1) {
        if (
          Math.hypot(e.touches[0].clientX - pendingTap.x, e.touches[0].clientY - pendingTap.y) >
          TAP_MAX_MOVE_PX
        ) {
          pendingTap = null;
          cancelZoomAnimation();
        }
      }
      if (mode !== 'touch' || zoomedRef.current) return;
      if (e.touches.length !== 1) {
        if (axis !== 'none') finishGesture(true);
        else resetSession();
        return;
      }
      handleMove(e.touches[0].clientX, e.touches[0].clientY, e);
    };

    const onTouchEnd = (e: TouchEvent) => {
      const now = Date.now();
      lastTouchTime = now;
      if (mode === 'pinch') {
        if (e.touches.length < 2) endPinch();
        return;
      }
      if (mode === 'tap-drag-zoom') {
        if (e.touches.length === 0) endTapDragZoom(false);
        return;
      }
      const hadSwipe = mode === 'touch' && axis !== 'none';
      if (mode === 'touch') {
        finishGesture(e.touches.length > 0);
      }
      if (e.touches.length === 0) {
        if (!hadSwipe && pendingTap && now - pendingTap.time <= DOUBLE_TAP_MAX_DELAY_MS) {
          lastTap = { time: now, x: pendingTap.x, y: pendingTap.y, src: pendingTap.src };
        } else {
          lastTap = null;
        }
        pendingTap = null;
      }
    };

    const onTouchCancel = () => {
      lastTouchTime = Date.now();
      pendingTap = null;
      lastTap = null;
      if (mode === 'pinch') {
        endPinch();
        return;
      }
      if (mode === 'tap-drag-zoom') {
        endTapDragZoom(true);
        return;
      }
      if (mode !== 'touch') return;
      finishGesture(true);
    };

    const onMouseDown = (e: MouseEvent) => {
      if (isDismissingRef.current || e.button !== 0) return;
      if (Date.now() - lastTouchTime < 600) return;
      if (e.target instanceof Element && e.target.closest('button, a')) return;

      if (zoomedRef.current) {
        mode = 'pan';
        startX = e.clientX;
        startY = e.clientY;
        panStartScrollLeft = stageEl.scrollLeft;
        panStartScrollTop = stageEl.scrollTop;
        didPan = false;

        const onWinMove = (mv: MouseEvent) => {
          if (mode !== 'pan' || isDismissingRef.current) return;
          const dx = mv.clientX - startX;
          const dy = mv.clientY - startY;
          if (!didPan && Math.hypot(dx, dy) >= 5) {
            didPan = true;
            cancelZoomAnimation();
            setIsPanning(true);
          }
          if (didPan) {
            if (mv.cancelable) mv.preventDefault();
            stageEl.scrollLeft = panStartScrollLeft - dx;
            stageEl.scrollTop = panStartScrollTop - dy;
          }
        };
        const finishPan = () => {
          if (mode !== 'pan') return;
          const panned = didPan;
          resetSession();
          setIsPanning(false);
          if (panned) {
            suppressClickUntilRef.current = Date.now() + 350;
          }
        };

        window.addEventListener('mousemove', onWinMove, { passive: false });
        window.addEventListener('mouseup', finishPan);
        window.addEventListener('blur', finishPan);
        mouseCleanup = () => {
          window.removeEventListener('mousemove', onWinMove);
          window.removeEventListener('mouseup', finishPan);
          window.removeEventListener('blur', finishPan);
        };
        return;
      }

      if (snapBackTimer !== null) {
        clearTimeout(snapBackTimer);
        snapBackTimer = null;
        setIsSnappingBack(false);
      }

      mode = 'mouse';
      axis = 'none';
      startX = e.clientX;
      startY = e.clientY;
      lastDx = 0;
      lastDy = 0;
      samplesY = [{ y: e.clientY, t: Date.now() }];
      samplesX = [{ y: e.clientX, t: Date.now() }];

      const onWinMove = (mv: MouseEvent) => {
        if (mode !== 'mouse' || isDismissingRef.current) return;
        handleMove(mv.clientX, mv.clientY, mv);
      };
      const onWinUp = () => {
        if (mode !== 'mouse') return;
        finishGesture(false);
      };
      const onWinBlur = () => {
        if (mode !== 'mouse') return;
        finishGesture(true);
      };

      window.addEventListener('mousemove', onWinMove, { passive: false });
      window.addEventListener('mouseup', onWinUp);
      window.addEventListener('blur', onWinBlur);
      mouseCleanup = () => {
        window.removeEventListener('mousemove', onWinMove);
        window.removeEventListener('mouseup', onWinUp);
        window.removeEventListener('blur', onWinBlur);
      };
    };

    const onWheel = () => {
      if (zoomAnimCleanupRef.current) {
        cancelZoomAnimation();
      }
    };

    stageEl.addEventListener('touchstart', onTouchStart, { passive: true });
    stageEl.addEventListener('touchmove', onTouchMove, { passive: false });
    stageEl.addEventListener('touchend', onTouchEnd, { passive: true });
    stageEl.addEventListener('touchcancel', onTouchCancel, { passive: true });
    stageEl.addEventListener('mousedown', onMouseDown);
    stageEl.addEventListener('wheel', onWheel, { passive: true });

    return () => {
      stageEl.removeEventListener('touchstart', onTouchStart);
      stageEl.removeEventListener('touchmove', onTouchMove);
      stageEl.removeEventListener('touchend', onTouchEnd);
      stageEl.removeEventListener('touchcancel', onTouchCancel);
      stageEl.removeEventListener('mousedown', onMouseDown);
      stageEl.removeEventListener('wheel', onWheel);
      clearTimers();
      setIsPanning(false);
      resetSession();
      if (!isDismissingRef.current) {
        setIsDragging(false);
        setIsSnappingBack(false);
        setDragOffset({ x: 0, y: 0 });
        if (zoomScaleRef.current > 1.01 && zoomScaleRef.current < 1.05) {
          resetZoom();
        }
      }
    };
  }, [stageEl, goNext, goPrev, resetZoom, toggleZoom, cancelZoomAnimation, clearDismissTimer, closeImmediately, computeFittedBaseWidth]);

  const showSaveToast = useCallback(
    (kind: 'ok' | 'info' | 'err', message: string, durationMs: number) => {
      if (saveToastTimerRef.current !== null) {
        clearTimeout(saveToastTimerRef.current);
      }
      setSaveToast({ kind, message });
      saveToastTimerRef.current = setTimeout(() => {
        saveToastTimerRef.current = null;
        setSaveToast(null);
      }, durationMs);
    },
    [],
  );

  if (!current) return null;

  const activeCurrentUrl =
    !imgFailed && candidateIdx < currentCandidates.length
      ? currentCandidates[candidateIdx]
      : undefined;
  const safeCurrentOriginalUrl = safeHttpUrl(current.originalUrl);
  const downloadTargetUrl = safeHttpUrl(activeCurrentUrl ?? '') ?? safeCurrentOriginalUrl;
  const effectiveImgFailed = imgFailed || !activeCurrentUrl;
  const currentSaveStatus = saveState.key === slideKey ? saveState.status : 'idle';
  const isSavingImage = currentSaveStatus === 'saving';
  const isSavedImage = currentSaveStatus === 'saved';

  const handleDownloadImage = async () => {
    if (!downloadTargetUrl || effectiveImgFailed || isDismissingRef.current || isSavingImage) return;
    const seq = ++saveSeqRef.current;
    const keyForSave = slideKey;
    if (saveResetTimerRef.current !== null) {
      clearTimeout(saveResetTimerRef.current);
      saveResetTimerRef.current = null;
    }
    setSaveState({ key: keyForSave, status: 'saving' });
    const result = await saveImageNative(downloadTargetUrl);
    if (saveSeqRef.current !== seq) return;
    if (result.status === 'saved') {
      setSaveState({ key: keyForSave, status: 'saved' });
      showSaveToast('ok', isNativeApp() ? '已儲存至相簿' : '已開始下載圖片', 2200);
      saveResetTimerRef.current = setTimeout(() => {
        saveResetTimerRef.current = null;
        if (saveSeqRef.current === seq) {
          setSaveState((prev) =>
            prev.key === keyForSave && prev.status === 'saved'
              ? { key: keyForSave, status: 'idle' }
              : prev,
          );
        }
      }, 1800);
    } else if (result.status === 'opened') {
      setSaveState({ key: keyForSave, status: 'idle' });
      showSaveToast('info', result.message || '已於新分頁開啟原圖', 2600);
    } else if (result.status === 'cancelled') {
      setSaveState({ key: keyForSave, status: 'idle' });
    } else {
      setSaveState({ key: keyForSave, status: 'idle' });
      showSaveToast('err', result.message || '儲存圖片失敗，請稍後再試', 3000);
    }
  };

  const refHeight = typeof window !== 'undefined' ? Math.max(360, window.innerHeight * 0.6) : 480;
  const playEnter = !enterDone && !isDragging && !isSnappingBack && !isDismissing;
  const dismissDurationMs = isFadeDismissing ? LIGHTBOX_FADE_OUT_MS : SHEET_DISMISS_OUT_MS;
  const backdropOpacity = isDismissing
    ? 0
    : isDragging && dragOffset.y > 0
      ? computeSheetBackdropOpacity(dragOffset.y, refHeight)
      : 1;

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      data-surface="dark"
      className="fixed inset-0 z-50 flex flex-col text-white focus:outline-none"
      role="dialog"
      aria-modal="true"
      aria-label="圖片檢視器"
    >
      <div
        aria-hidden="true"
        onAnimationEnd={() => setEnterDone(true)}
        style={{
          opacity: backdropOpacity,
          transition: isDragging
            ? 'none'
            : isDismissing
              ? `opacity ${dismissDurationMs}ms ease-out`
              : `opacity ${SHEET_SNAP_BACK_MS}ms ease-out`,
        }}
        className={`${playEnter ? 'minptt-fade-in ' : ''}pointer-events-none absolute inset-0 bg-black/95 backdrop-blur-sm`}
      />

      {/* Top Bar */}
      <div
        style={{
          opacity: isDismissing ? 0 : dragOffset.y > 0 ? Math.max(0, 1 - dragOffset.y / 140) : 1,
          transition: isDragging
            ? 'none'
            : `opacity ${isDismissing ? dismissDurationMs : 160}ms ease-out`,
        }}
        className={`${playEnter ? 'minptt-fade-in ' : ''}relative z-10 flex shrink-0 items-center justify-between gap-1.5 border-b border-white/10 pl-[calc(env(safe-area-inset-left,0px)+0.75rem)] pr-[calc(env(safe-area-inset-right,0px)+0.75rem)] pt-[calc(env(safe-area-inset-top,0px)+0.625rem)] pb-2.5 sm:pl-[calc(env(safe-area-inset-left,0px)+1rem)] sm:pr-[calc(env(safe-area-inset-right,0px)+1rem)]`}
      >
        <div className="flex min-w-0 flex-1 items-center overflow-hidden pr-1 text-xs">
          <span className="font-mono-num shrink-0 font-bold text-emerald-400">
            {safeIndex + 1} / {media.length}
          </span>
          <span className="ml-1.5 min-w-0 truncate text-slate-300 sm:ml-2">
            {current.source === 'body'
              ? `內文圖片${current.author ? ` · ${current.author}` : ''}`
              : `${current.floor}F 推文圖片 · ${current.author || ''}`}
          </span>
          {current.source === 'push' &&
            typeof current.floor === 'number' &&
            current.floor > 0 &&
            onJumpToFloor && (
              <button
                type="button"
                data-testid="lightbox-jump-floor"
                disabled={isDismissing}
                onClick={() => {
                  const targetFloor = current.floor!;
                  closeImmediately();
                  onJumpToFloor(targetFloor);
                }}
                className="ml-1.5 inline-flex min-h-[1.75rem] shrink-0 items-center rounded-lg bg-emerald-500/20 px-2 py-1 text-[0.6875rem] font-semibold text-emerald-300 ring-1 ring-emerald-400/30 transition active:scale-95 hover:bg-emerald-500/30 disabled:opacity-40 sm:ml-2 sm:px-2.5"
                title={`前往 ${current.floor}F 推文`}
              >
                跳至 {current.floor}F
              </button>
            )}
        </div>

        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          <button
            type="button"
            disabled={effectiveImgFailed || isDismissing}
            onClick={() => toggleZoom(false)}
            aria-label={zoomed ? '縮小圖片' : '放大圖片'}
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 transition active:scale-95 hover:bg-white/20 disabled:opacity-40 sm:h-10 sm:w-10"
            title={zoomed ? '縮小' : '放大'}
          >
            {zoomed ? <ZoomOut className="h-4 w-4" /> : <ZoomIn className="h-4 w-4" />}
          </button>
          {downloadTargetUrl && (
            <button
              type="button"
              data-testid="lightbox-download"
              disabled={effectiveImgFailed || isDismissing || isSavingImage}
              onClick={() => {
                void handleDownloadImage();
              }}
              aria-label={isSavingImage ? '下載中' : isSavedImage ? '已儲存圖片' : '下載圖片'}
              className={`flex h-9 w-9 items-center justify-center rounded-xl transition active:scale-95 disabled:opacity-40 sm:h-10 sm:w-10 ${
                isSavedImage
                  ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/35'
                  : 'bg-white/10 hover:bg-white/20'
              }`}
              title={isSavingImage ? '下載中…' : isSavedImage ? '已儲存' : '下載圖片'}
            >
              {isSavingImage ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : isSavedImage ? (
                <Check className="h-4 w-4" />
              ) : (
                <Download className="h-4 w-4" />
              )}
            </button>
          )}
          {safeCurrentOriginalUrl && (
            <a
              href={safeCurrentOriginalUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.preventDefault();
                if (isDismissingRef.current) return;
                void openExternalUrl(safeCurrentOriginalUrl);
              }}
              aria-label="開啟原圖"
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 transition active:scale-95 hover:bg-white/20 sm:h-10 sm:w-10"
              title="開啟原圖"
            >
              <ExternalLink className="h-4 w-4" />
            </a>
          )}
          <button
            type="button"
            onClick={closeAnimated}
            aria-label="關閉圖片檢視器"
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 transition active:scale-95 hover:bg-white/20 sm:h-10 sm:w-10"
            title="關閉 (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Main Image Stage (supports swipe left/right between photos & swipe down to close) */}
      <div className="relative z-10 flex min-h-0 flex-1 overflow-hidden">
        {!effectiveImgFailed && !imgLoaded && (
          <div
            data-testid="lightbox-loading"
            aria-label="圖片載入中"
            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center"
          >
            <Loader2 className="h-7 w-7 animate-spin text-white/70" aria-hidden="true" />
          </div>
        )}
        {media.length > 1 && (
          <button
            type="button"
            disabled={isDismissing}
            onClick={goPrev}
            aria-label="上一張圖片"
            style={{
              opacity: isDismissing ? 0 : dragOffset.y > 0 ? Math.max(0, 1 - dragOffset.y / 140) : 1,
              pointerEvents: isDismissing ? 'none' : undefined,
              transition: isDragging
                ? 'none'
                : `opacity ${isDismissing ? dismissDurationMs : 160}ms ease-out`,
            }}
            className={`${playEnter ? 'minptt-fade-in ' : ''}absolute left-[calc(env(safe-area-inset-left,0px)+0.75rem)] top-1/2 z-10 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80 sm:flex`}
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
        )}

        <div
          ref={setStageEl}
          data-testid="lightbox-stage"
          onClick={(e) => {
            if (
              e.target === e.currentTarget &&
              !zoomed &&
              !isDismissingRef.current &&
              Date.now() >= suppressClickUntilRef.current
            ) {
              closeAnimated();
            }
          }}
          style={{ touchAction: zoomed ? 'pan-x pan-y' : 'none' }}
          className={`${playEnter ? 'minptt-lightbox-in ' : ''}relative flex h-full w-full ${zoomed ? 'overflow-auto' : 'overflow-hidden'} overscroll-contain p-4`}
        >
          {effectiveImgFailed ? (
            <div
              style={
                isFadeDismissing
                  ? {
                      opacity: 0,
                      transform: 'scale(0.96)',
                      transition: `transform ${LIGHTBOX_FADE_OUT_MS}ms ${SHEET_SNAP_EASING}, opacity ${LIGHTBOX_FADE_OUT_MS}ms ease-out`,
                    }
                  : undefined
              }
              className="m-auto flex max-w-xs flex-col items-center gap-3 rounded-2xl border border-white/15 bg-white/5 px-6 py-5 text-center"
            >
              <ImageIcon className="h-8 w-8 text-slate-400" />
              <p className="text-sm font-semibold text-white">圖片無法載入</p>
              {safeCurrentOriginalUrl && (
                <a
                  href={safeCurrentOriginalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => {
                    e.preventDefault();
                    if (isDismissingRef.current) return;
                    void openExternalUrl(safeCurrentOriginalUrl);
                  }}
                  className="inline-flex min-h-[2.25rem] items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 transition active:scale-95 hover:brightness-110"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  開啟原圖
                </a>
              )}
            </div>
          ) : displayCurrentSrc ? (
              <img
                key={activeCurrentUrl}
                ref={imgRef}
                src={displayCurrentSrc}
                alt=""
                draggable={false}
                referrerPolicy={getImageReferrerPolicy(activeCurrentUrl)}
                data-zoom-scale={zoomScale.toFixed(2)}
                onDoubleClick={(e) => toggleZoom(true, e.clientX, e.clientY)}
                onLoad={(e) => {
                  if (currentCacheKey && activeCurrentUrl) {
                    recordResolvedImage(currentCacheKey, activeCurrentUrl, e.currentTarget);
                  }
                  if (zoomedRef.current && !baseWidthRef.current) {
                    const fitted = computeFittedBaseWidth(e.currentTarget);
                    if (fitted) {
                      baseWidthRef.current = fitted;
                      setZoomWidth(Math.round(fitted * zoomScaleRef.current));
                    }
                  }
                  setImgLoaded(true);
                }}
                onError={() => {
                  if (triggerCurrentCorsFallback()) return;
                  if (currentCacheKey && resolvedImageUrlCache.get(currentCacheKey) === activeCurrentUrl) {
                    resolvedImageUrlCache.delete(currentCacheKey);
                  }
                  if (candidateIdx + 1 < currentCandidates.length) {
                    setImgLoaded(false);
                    setCandidateIdx((prev) => prev + 1);
                  } else {
                    resetZoom();
                    setImgFailed(true);
                  }
                }}
                style={{
                  ...(zoomed && zoomWidth
                    ? { width: `${zoomWidth}px`, height: 'auto' }
                    : zoomed
                      ? { width: `${Math.round(zoomScale * 100)}%`, height: 'auto' }
                      : undefined),
                  ...(isDragging || isSnappingBack || isDismissing
                    ? {
                        transform: isFadeDismissing
                          ? 'scale(0.96)'
                          : `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)`,
                        opacity: isDismissing
                          ? 0
                          : !imgLoaded
                            ? 0
                            : dragOffset.y > 0
                              ? Math.max(0.45, 1 - dragOffset.y / 320)
                              : 1,
                        transition: isDragging
                          ? 'none'
                          : isDismissing
                            ? `transform ${dismissDurationMs}ms ${SHEET_SNAP_EASING}, opacity ${dismissDurationMs}ms ease-out`
                            : `transform ${SHEET_SNAP_BACK_MS}ms ${SHEET_SNAP_EASING}, opacity ${SHEET_SNAP_BACK_MS}ms ease-out`,
                        willChange: 'transform',
                      }
                    : undefined),
                }}
                className={`m-auto shrink-0 select-none rounded-lg transition-opacity duration-150 ${
                  imgLoaded ? 'opacity-100' : 'opacity-0'
                } ${
                  zoomed
                    ? `max-h-none max-w-none ${isPanning ? 'cursor-grabbing' : 'cursor-grab'}`
                    : 'max-h-[82dvh] max-w-full cursor-default object-contain'
                }`}
              />
          ) : null}
        </div>

        {media.length > 1 && (
          <button
            type="button"
            disabled={isDismissing}
            onClick={goNext}
            aria-label="下一張圖片"
            style={{
              opacity: isDismissing ? 0 : dragOffset.y > 0 ? Math.max(0, 1 - dragOffset.y / 140) : 1,
              pointerEvents: isDismissing ? 'none' : undefined,
              transition: isDragging
                ? 'none'
                : `opacity ${isDismissing ? dismissDurationMs : 160}ms ease-out`,
            }}
            className={`${playEnter ? 'minptt-fade-in ' : ''}absolute right-[calc(env(safe-area-inset-right,0px)+0.75rem)] top-1/2 z-10 hidden h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white hover:bg-black/80 sm:flex`}
          >
            <ChevronRight className="h-6 w-6" />
          </button>
        )}
      </div>

      {/* Thumbnail Strip */}
      {saveToast && !isDismissing && (
        <div
          role="status"
          aria-live="polite"
          data-testid="lightbox-save-toast"
          className={`minptt-fade-in pointer-events-none fixed inset-x-4 z-20 flex justify-center ${
            media.length > 1
              ? 'bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)]'
              : 'bottom-[calc(env(safe-area-inset-bottom,0px)+1.5rem)]'
          }`}
        >
          <span
            className={`inline-flex max-w-full items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium shadow-lg backdrop-blur-md ring-1 ${
              saveToast.kind === 'ok'
                ? 'bg-slate-900/92 text-emerald-200 ring-emerald-400/35'
                : saveToast.kind === 'err'
                  ? 'bg-slate-900/92 text-rose-200 ring-rose-400/40'
                  : 'bg-slate-900/92 text-slate-100 ring-white/20'
            }`}
          >
            {saveToast.kind === 'ok' && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
            <span className="truncate">{saveToast.message}</span>
          </span>
        </div>
      )}
      {media.length > 1 && (
        <div
          data-testid="lightbox-thumb-strip"
          style={{
            opacity: isDismissing ? 0 : dragOffset.y > 0 ? Math.max(0, 1 - dragOffset.y / 140) : 1,
            pointerEvents: isDismissing ? 'none' : undefined,
            transition: isDragging
              ? 'none'
              : `opacity ${isDismissing ? dismissDurationMs : 160}ms ease-out`,
          }}
          className={`${playEnter ? 'minptt-fade-in ' : ''}pb-safe relative z-10 shrink-0 overflow-x-auto overscroll-x-contain border-t border-white/10`}
        >
          <div className="mx-auto flex w-max items-center gap-2 pl-[calc(env(safe-area-inset-left,0px)+1rem)] pr-[calc(env(safe-area-inset-right,0px)+1rem)] py-2.5">
            {media.map((m, idx) => (
                <button
                  key={m.id}
                  ref={(el) => {
                    thumbRefs.current[idx] = el;
                  }}
                  type="button"
                  disabled={isDismissing}
                  aria-label={`切換至第 ${idx + 1} 張圖片`}
                  aria-current={idx === safeIndex ? 'true' : undefined}
                  onClick={() => {
                    if (isDismissingRef.current) return;
                    resetZoom();
                    setIndex(idx);
                  }}
                  className={`h-12 w-12 shrink-0 overflow-hidden rounded-lg border-2 transition ${
                    idx === safeIndex
                      ? 'border-emerald-400 opacity-100'
                      : 'border-transparent opacity-50 hover:opacity-80'
                  }`}
                >
                  <LightboxThumbImage url={m.url} originalUrl={m.originalUrl} />
                </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

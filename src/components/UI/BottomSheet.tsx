import { useLayoutEffect, useRef, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { resolveTargetElement } from '../../hooks/gestureTargets';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { clearWindowSelection } from '../../hooks/useGhostClickGuard';
import type { UseSheetSwipeDismissResult } from '../../hooks/useSheetSwipeDismiss';

export interface BottomSheetProps {
  ariaLabel: string;
  onClose: () => void;
  swipe?: Pick<UseSheetSwipeDismissResult, 'sheetRef' | 'sheetStyle' | 'backdropStyle' | 'handleProps'>;
  children: ReactNode;
  testId?: string;
  maxWidthClass?: string;
  maxHeightClass?: string;
  backdropClassName?: string;
  overlayClassName?: string;
  panelClassName?: string;
  grabberClassName?: string;
  flush?: boolean;
  showGrabber?: boolean;
  /** Render the overlay via `createPortal(..., document.body)` to avoid parent transform/overflow clipping. */
  portal?: boolean;
  /**
   * `'inset'` (default): anchors the overlay via `bottom: var(--keyboard-height, 0px)` and
   * switches to a centered modal at `sm:` (`>= 640px`).
   * `'lift'`: stays docked flush to the bottom edge across `sm:` viewports (preserving safe-area
   * insets and the drag grabber). On native iOS (`data-native-keyboard="ios"`), keeps a
   * full-screen `bottom: 0` backdrop and lifts the panel via GPU
   * `translate3d(0, calc(-1 * var(--keyboard-height, 0px)), 0)` with a solid surface skirt
   * underneath so iOS keyboard pop-up never snaps the sheet above a blank void. All other
   * platforms keep plain `keyboard-inset-overlay` (`bottom: var(--keyboard-height, 0px)`) with no
   * `transform` / `will-change` to avoid Chromium WebView stale-clip bugs.
   */
  keyboardMode?: 'inset' | 'lift';
  onContextMenu?: (e: MouseEvent<HTMLDivElement>) => void;
}

const SELECTABLE_IN_SHEET_SELECTOR =
  'input, textarea, .select-text, [contenteditable="true"], [contenteditable=""]';

const NO_CALLOUT_INLINE_STYLE: CSSProperties = {
  WebkitTouchCallout: 'none',
  WebkitUserSelect: 'none',
  userSelect: 'none',
};

/**
 * Canonical popup / BottomSheet chrome and list-density tokens (single source of truth).
 * Calibrated for iOS's `1rem = 18.5px` root font size alongside Android/Web `16px`.
 * Always reuse these instead of hand-coding one-off padding or row heights; see `docs/ui-guidelines.md`.
 */
export const SHEET_HEADER_CLASS =
  'flex shrink-0 cursor-grab select-none items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5 active:cursor-grabbing';

export const SHEET_HEADER_START_CLASS =
  'flex shrink-0 cursor-grab select-none items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5 active:cursor-grabbing';

export const SHEET_FLUSH_HEADER_CLASS =
  'flex shrink-0 cursor-grab select-none items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 pt-0.5 pb-2.5 active:cursor-grabbing sm:py-3';

export const SHEET_FLUSH_BODY_CLASS =
  'flex-1 overflow-y-auto overscroll-contain px-4 py-3.5 sm:p-4';

export const SHEET_CONTENT_BODY_CLASS =
  'mt-2.5 flex-1 overflow-y-auto overscroll-contain pb-2.5 sm:pb-0';

export const SHEET_TITLE_CLASS = 'text-sm font-bold text-[var(--text-primary)]';

export const SHEET_SUBTITLE_CLASS = 'text-[0.75rem] text-[var(--text-muted)]';

export const SHEET_CLOSE_BTN_CLASS =
  'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--text-muted)] transition active:scale-95 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:pointer-events-none disabled:opacity-40';

export const SHEET_ACTION_LIST_CLASS =
  'mt-1.5 flex-1 space-y-0.5 overflow-y-auto overscroll-contain pb-2 sm:pb-0';

export const SHEET_ACTION_ROW_CLASS =
  'flex min-h-[2.375rem] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition active:bg-[var(--bg-active)] hover:bg-[var(--bg-hover)] disabled:opacity-45';

export const SHEET_ACTION_ROW_DANGER_CLASS =
  'flex min-h-[2.375rem] w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm font-medium text-rose-400 transition active:bg-rose-500/15 hover:bg-rose-500/10 disabled:opacity-50';

export const SHEET_ACTION_DIVIDER_CLASS =
  'mt-1 space-y-0.5 border-t border-[var(--border-subtle)] pt-1';

let openSheetCount = 0;

function isSelectableNode(target: EventTarget | null): boolean {
  const el = resolveTargetElement(target);
  return Boolean(el && ((el as HTMLElement).isContentEditable || el.closest(SELECTABLE_IN_SHEET_SELECTOR)));
}

function clearNonEditableSelection(): void {
  if (typeof document === 'undefined') return;
  if (isSelectableNode(document.activeElement)) return;
  try {
    const sel = typeof window !== 'undefined' ? window.getSelection() : null;
    if (sel && sel.anchorNode && isSelectableNode(sel.anchorNode)) return;
  } catch {
    // ignore
  }
  clearWindowSelection();
}

/**
 * Shared mobile bottom-sheet / desktop centered-modal shell enforcing
 * `keyboard-inset-overlay`, explicit safe-area padding (`pt-safe pl-safe pr-safe`
 * and `sm:` `max(1rem, env(safe-area-inset-*))`), `pb-sheet-safe`, swipe-dismiss
 * backdrop/grabber wiring, and `minptt-sheet-up minptt-popover-desktop`.
 */
export function BottomSheet({
  ariaLabel,
  onClose,
  swipe,
  children,
  testId,
  maxWidthClass = 'max-w-md',
  maxHeightClass = 'max-h-[min(85dvh,100%)]',
  backdropClassName = 'bg-black/60 backdrop-blur-xs',
  overlayClassName = '',
  panelClassName = '',
  grabberClassName = '',
  flush = false,
  showGrabber = Boolean(swipe),
  portal = false,
  keyboardMode = 'inset',
  onContextMenu,
}: BottomSheetProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(dialogRef, true);

  useLayoutEffect(() => {
    if (typeof document === 'undefined') return;
    openSheetCount++;
    document.documentElement.dataset.sheetOpen = 'true';
    clearNonEditableSelection();

    const onSelectStart = (ev: Event) => {
      if (isSelectableNode(ev.target)) return;
      ev.preventDefault();
    };
    document.addEventListener('selectstart', onSelectStart, true);

    // iOS WKWebView's native long-press selection (~500ms) can fire right after a 450ms
    // long-press handler mounts this sheet while the finger is still pressed on the backdrop.
    const rafId =
      typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame(clearNonEditableSelection)
        : null;
    const timerId = setTimeout(clearNonEditableSelection, 120);

    return () => {
      document.removeEventListener('selectstart', onSelectStart, true);
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      clearTimeout(timerId);
      openSheetCount = Math.max(0, openSheetCount - 1);
      if (openSheetCount === 0) {
        delete document.documentElement.dataset.sheetOpen;
      }
    };
  }, []);

  const isLift = keyboardMode === 'lift';
  const panelNode = (
    <div
      ref={swipe?.sheetRef}
      style={swipe?.sheetStyle}
      onClick={(e) => e.stopPropagation()}
      className={`no-touch-callout ${
        isLift
          ? 'board-search-sheet-panel minptt-fade-in min-h-0 max-h-full'
          : `minptt-sheet-up minptt-popover-desktop ${maxHeightClass} sm:origin-center sm:rounded-2xl sm:border`
      } pb-sheet-safe relative z-10 flex w-full ${maxWidthClass} select-none flex-col rounded-t-3xl border-t border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl ${
        flush
          ? isLift
            ? 'overflow-hidden'
            : 'overflow-hidden sm:pb-0'
          : isLift
            ? 'px-4'
            : 'px-4 sm:pt-3.5 sm:pb-4'
      } ${panelClassName}`.trim()}
    >
      {showGrabber && (
        <div
          {...(swipe?.handleProps ?? {})}
          data-sheet-grabber="true"
          className={`${flush ? '' : '-mx-4 '}flex shrink-0 cursor-grab items-center justify-center pt-2.5 pb-1.5 touch-none active:cursor-grabbing ${
            isLift ? '' : 'sm:hidden'
          } ${grabberClassName}`.trim()}
        >
          <div className="h-1 w-10 rounded-full bg-[var(--border-strong)]" />
        </div>
      )}
      {children}
      {isLift && <div aria-hidden="true" className="board-search-sheet-skirt" />}
    </div>
  );

  const overlayNode = (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      data-testid={testId}
      data-no-swipe="true"
      style={NO_CALLOUT_INLINE_STYLE}
      className={`no-touch-callout fixed inset-x-0 top-0 keyboard-inset-overlay focus:outline-none ${
        isLift
          ? 'board-search-sheet-overlay'
          : 'sm:items-center sm:pt-[max(1rem,env(safe-area-inset-top,0px))] sm:pr-[max(1rem,env(safe-area-inset-right,0px))] sm:pl-[max(1rem,env(safe-area-inset-left,0px))] sm:pb-[max(1rem,var(--safe-area-bottom,env(safe-area-inset-bottom,0px)))]'
      } pt-safe pl-safe pr-safe z-50 flex select-none items-end justify-center ${overlayClassName}`.trim()}
      onClick={onClose}
      onContextMenu={(e) => {
        if (onContextMenu) {
          onContextMenu(e);
        } else {
          e.preventDefault();
        }
      }}
    >
      <div
        aria-hidden="true"
        style={{ ...NO_CALLOUT_INLINE_STYLE, ...(swipe?.backdropStyle ?? {}) }}
        className={`no-touch-callout minptt-fade-in pointer-events-none absolute inset-0 select-none ${backdropClassName}`.trim()}
      />
      {isLift ? (
        <div className={`board-search-sheet-lift ${maxHeightClass}`.trim()}>{panelNode}</div>
      ) : (
        panelNode
      )}
    </div>
  );

  if (portal && typeof document !== 'undefined' && document.body) {
    return createPortal(overlayNode, document.body);
  }
  return overlayNode;
}

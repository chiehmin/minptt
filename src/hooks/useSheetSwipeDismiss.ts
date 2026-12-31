import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { EASE_OUT_EXPO, prefersReducedMotion } from '../lib/motion';
import { isInteractiveControl, resolveTargetElement } from './gestureTargets';

export const SHEET_DISMISS_THRESHOLD_PX = 84;
export const SHEET_DISMISS_FLICK_MIN_PX = 32;
export const SHEET_DISMISS_VELOCITY_THRESHOLD = 0.45; // px/ms
export const SHEET_SWIPE_LOCK_DY = 6;
export const SHEET_SNAP_BACK_MS = 200;
export const SHEET_DISMISS_OUT_MS = 160;
export const SHEET_SNAP_EASING = EASE_OUT_EXPO;
const VELOCITY_WINDOW_MS = 110;
const RELEASE_PAUSE_CUTOFF_MS = 100;

export interface VelocitySample {
  y: number;
  t: number;
}

/**
 * Decide whether releasing a downward sheet drag should dismiss the sheet:
 * - Dragged past `thresholdPx` (default 84px), OR
 * - Fast downward flick (`dy >= 32px` and `velocity >= 0.45 px/ms`).
 */
export function shouldDismissSheet(
  dy: number,
  velocityPxPerMs: number,
  options?: {
    thresholdPx?: number;
    flickMinDistancePx?: number;
    velocityThreshold?: number;
  },
): boolean {
  const thresholdPx = options?.thresholdPx ?? SHEET_DISMISS_THRESHOLD_PX;
  const flickMinDistancePx = options?.flickMinDistancePx ?? SHEET_DISMISS_FLICK_MIN_PX;
  const velocityThreshold = options?.velocityThreshold ?? SHEET_DISMISS_VELOCITY_THRESHOLD;

  if (dy <= 0) return false;
  if (dy >= thresholdPx) return true;
  if (dy >= flickMinDistancePx && velocityPxPerMs >= velocityThreshold) return true;
  return false;
}

/**
 * Compute proportional backdrop opacity multiplier in `[0.12, 1]` while dragging downward.
 */
export function computeSheetBackdropOpacity(dragY: number, referenceHeight = 420): number {
  if (dragY <= 0) return 1;
  const span = Math.max(240, referenceHeight);
  const next = 1 - (dragY / span) * 0.85;
  return Math.round(Math.max(0.12, Math.min(1, next)) * 1000) / 1000;
}

/**
 * Compute downward release velocity (px/ms) from recent touch/mouse Y samples.
 * Returns 0 if the pointer paused for > 100ms before lifting, and returns negative
 * if the user reversed direction upward right before release.
 */
export function computeRecentVelocity(
  samples: readonly VelocitySample[],
  releaseTimeMs: number,
): number {
  if (samples.length < 2) return 0;
  const latest = samples[samples.length - 1];
  if (releaseTimeMs - latest.t > RELEASE_PAUSE_CUTOFF_MS) {
    return 0;
  }

  const cutoff = latest.t - VELOCITY_WINDOW_MS;
  const prev = samples[samples.length - 2];
  const lastDir = Math.sign(latest.y - prev.y);
  let anchor = prev;

  for (let i = samples.length - 2; i >= 0; i--) {
    if (samples[i].t < cutoff) break;
    if (i < samples.length - 2 && lastDir !== 0) {
      const segDir = Math.sign(samples[i + 1].y - samples[i].y);
      if (segDir !== 0 && segDir !== lastDir) {
        break;
      }
    }
    anchor = samples[i];
  }

  const dt = latest.t - anchor.t;
  if (dt <= 0) return 0;
  return (latest.y - anchor.y) / dt;
}

function isSheetHandleTarget(target: EventTarget | null, boundary: HTMLElement | null): boolean {
  const el = resolveTargetElement(target);
  if (!el || !boundary) return false;
  const handle = el.closest('[data-sheet-handle="true"]');
  return Boolean(handle && boundary.contains(handle));
}

function isEditableInputTarget(target: EventTarget | null): boolean {
  return isInteractiveControl(target, '[data-no-sheet-swipe="true"]');
}

function isMouseInteractiveTarget(target: EventTarget | null): boolean {
  const el = resolveTargetElement(target);
  if (!el) return false;
  if (el.closest('[data-sheet-grabber="true"]')) return false;
  return Boolean(
    el.closest(
      'button, a, input, textarea, select, [role="button"], [data-no-sheet-swipe="true"], [data-no-gesture="true"]',
    ),
  );
}

function hasScrolledVerticalAncestor(
  target: EventTarget | null,
  sheetEl: HTMLElement,
  explicitScrollEl: HTMLElement | null,
): boolean {
  if (explicitScrollEl && explicitScrollEl.scrollTop > 1) {
    return true;
  }
  let cur = resolveTargetElement(target);
  while (cur && cur !== sheetEl && cur !== document.body && cur !== document.documentElement) {
    if (cur.scrollTop > 1) {
      return true;
    }
    cur = cur.parentElement;
  }
  return sheetEl.scrollTop > 1;
}

export interface UseSheetSwipeDismissOptions {
  /** Enable/disable swipe-down dismissal (e.g., disable while submitting or deleting) */
  enabled?: boolean;
  /** Called once swipe-down dismiss completes */
  onClose: () => void;
  /** Optional explicit scrollable container inside the sheet */
  scrollEl?: HTMLElement | null;
  /** Downward distance in px required to dismiss on release (default 84) */
  thresholdPx?: number;
  /** Minimum distance in px required for fast downward flick dismissal (default 32) */
  flickMinDistancePx?: number;
  /** Downward velocity in px/ms required for fast flick dismissal (default 0.45) */
  velocityThreshold?: number;
  /** Slide-out animation duration in ms before calling onClose (default 160; 0 for instant) */
  dismissDurationMs?: number;
  /** When true, only drags starting on `[data-sheet-handle="true"]` can dismiss (ideal for compose sheets) */
  handleOnly?: boolean;
  /** Optional gate called on dismiss release; return false to spring back instead of closing (e.g., unsaved draft prompt) */
  canDismiss?: () => boolean;
}

export interface SheetHandleProps {
  'data-sheet-handle': 'true';
}

export interface UseSheetSwipeDismissResult {
  /** Callback ref to attach to the sheet surface container */
  sheetRef: (node: HTMLElement | null) => void;
  /** Optional callback ref to attach to the sheet's scrollable body (alternative to passing `scrollEl`) */
  scrollRef: (node: HTMLElement | null) => void;
  /** Spread onto the grabber bar and/or sheet header so both touch and mouse drag work smoothly */
  handleProps: SheetHandleProps;
  /** Current downward drag offset in px (`>= 0`) */
  dragY: number;
  /** True while actively following a downward drag */
  isDragging: boolean;
  /** True during the dismissal slide-out glide */
  isDismissing: boolean;
  /** Proportional backdrop opacity multiplier in `[0, 1]` */
  backdropOpacity: number;
  /** Ready-to-apply GPU transform & transition styles for the sheet panel */
  sheetStyle: CSSProperties;
  /** Ready-to-apply opacity & transition styles for the sibling backdrop overlay */
  backdropStyle: CSSProperties;
}

/**
 * Native iOS/Android-feel bottom-sheet swipe-down-to-dismiss hook.
 *
 * Features:
 * - Drag down from any `[data-sheet-handle="true"]` grabber/header area (touch OR desktop mouse)
 * - Seamlessly pull down inside the sheet body once `scrollEl.scrollTop <= 0`
 * - Never steals vertical scrolling when `scrollTop > 0`, horizontal gestures (`|dx| > |dy|`),
 *   or text selection inside `<input>` / `<textarea>` / `<select>`
 * - Clamps upward drag to 0 so the sheet never detaches from the bottom edge
 * - Live finger-follow `translate3d(0, dy, 0)` + proportional sibling backdrop fade
 * - Dismisses on `dy >= 84px` OR fast flick (`dy >= 32px` & `velocity >= 0.45 px/ms`),
 *   otherwise springs smoothly back (`200ms cubic-bezier(0.22, 1, 0.36, 1)`)
 */
export function useSheetSwipeDismiss(
  options: UseSheetSwipeDismissOptions,
): UseSheetSwipeDismissResult {
  const {
    enabled = true,
    onClose,
    scrollEl: scrollElProp = null,
    thresholdPx = SHEET_DISMISS_THRESHOLD_PX,
    flickMinDistancePx = SHEET_DISMISS_FLICK_MIN_PX,
    velocityThreshold = SHEET_DISMISS_VELOCITY_THRESHOLD,
    dismissDurationMs = SHEET_DISMISS_OUT_MS,
    handleOnly = false,
    canDismiss,
  } = options;

  const [sheetEl, setSheetEl] = useState<HTMLElement | null>(null);
  const [internalScrollEl, setInternalScrollEl] = useState<HTMLElement | null>(null);
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isSnappingBack, setIsSnappingBack] = useState(false);
  const [isDismissing, setIsDismissing] = useState(false);
  const [hasInteracted, setHasInteracted] = useState(false);
  const [sheetHeight, setSheetHeight] = useState(420);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const canDismissRef = useRef(canDismiss);
  canDismissRef.current = canDismiss;
  const scrollElRef = useRef<HTMLElement | null>(scrollElProp ?? internalScrollEl);
  scrollElRef.current = scrollElProp ?? internalScrollEl;
  const handleOnlyRef = useRef(handleOnly);
  handleOnlyRef.current = handleOnly;
  const thresholdRef = useRef(thresholdPx);
  thresholdRef.current = thresholdPx;
  const flickMinRef = useRef(flickMinDistancePx);
  flickMinRef.current = flickMinDistancePx;
  const velocityRef = useRef(velocityThreshold);
  velocityRef.current = velocityThreshold;
  const dismissDurationRef = useRef(dismissDurationMs);
  dismissDurationRef.current = dismissDurationMs;

  const sheetRef = useCallback((node: HTMLElement | null) => {
    setSheetEl(node);
  }, []);

  const scrollRef = useCallback((node: HTMLElement | null) => {
    setInternalScrollEl(node);
  }, []);

  useEffect(() => {
    if (!enabled || !sheetEl) {
      setDragY(0);
      setIsDragging(false);
      setIsSnappingBack(false);
      setIsDismissing(false);
      setHasInteracted(false);
      return;
    }

    let mode: 'idle' | 'touch' | 'mouse' = 'idle';
    let locked = false;
    let startedOnHandle = false;
    let startX = 0;
    let startY = 0;
    let lastDy = 0;
    let startTarget: EventTarget | null = null;
    let samples: VelocitySample[] = [];
    let lastTouchTime = 0;
    let dismissing = false;
    let snapBackTimer: ReturnType<typeof setTimeout> | null = null;
    let dismissTimer: ReturnType<typeof setTimeout> | null = null;
    let clickGuardCleanup: (() => void) | null = null;
    let mouseListenersCleanup: (() => void) | null = null;

    const clearSnapBackTimer = () => {
      if (snapBackTimer !== null) {
        clearTimeout(snapBackTimer);
        snapBackTimer = null;
      }
    };

    const clearDismissTimer = () => {
      if (dismissTimer !== null) {
        clearTimeout(dismissTimer);
        dismissTimer = null;
      }
    };

    const detachMouseListeners = () => {
      if (mouseListenersCleanup) {
        mouseListenersCleanup();
        mouseListenersCleanup = null;
      }
    };

    const disarmClickGuard = () => {
      if (clickGuardCleanup) {
        clickGuardCleanup();
        clickGuardCleanup = null;
      }
    };

    const armClickGuard = () => {
      disarmClickGuard();
      let timer: ReturnType<typeof setTimeout> | null = null;
      const onCaptureMouseDown = () => {
        if (Date.now() - lastTouchTime >= 600) {
          cleanup();
        }
      };
      const cleanup = () => {
        sheetEl.removeEventListener('click', onCaptureClick, true);
        sheetEl.removeEventListener('touchstart', cleanup, true);
        sheetEl.removeEventListener('mousedown', onCaptureMouseDown, true);
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (clickGuardCleanup === cleanup) {
          clickGuardCleanup = null;
        }
      };
      const onCaptureClick = (ev: MouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        cleanup();
      };
      sheetEl.addEventListener('click', onCaptureClick, true);
      sheetEl.addEventListener('touchstart', cleanup, true);
      sheetEl.addEventListener('mousedown', onCaptureMouseDown, true);
      timer = setTimeout(cleanup, 120);
      clickGuardCleanup = cleanup;
    };

    const startSnapBack = () => {
      clearSnapBackTimer();
      if (prefersReducedMotion()) {
        setIsSnappingBack(false);
        return;
      }
      setIsSnappingBack(true);
      snapBackTimer = setTimeout(() => {
        snapBackTimer = null;
        setIsSnappingBack(false);
      }, SHEET_SNAP_BACK_MS);
    };

    const resetSession = () => {
      mode = 'idle';
      locked = false;
      startedOnHandle = false;
      lastDy = 0;
      startTarget = null;
      samples = [];
      detachMouseListeners();
    };

    const recordSample = (y: number, t: number) => {
      samples.push({ y, t });
      if (samples.length > 10) {
        samples.shift();
      }
    };

    const measureHeight = () => {
      const rect = sheetEl.getBoundingClientRect();
      if (rect.height > 0) {
        setSheetHeight(rect.height);
      }
    };

    const finishGesture = (cancelled: boolean) => {
      const wasLocked = locked;
      const finalDy = lastDy;
      const releaseVelocity = cancelled ? 0 : computeRecentVelocity(samples, Date.now());
      resetSession();

      if (!wasLocked) return;

      const shouldClose =
        !cancelled &&
        shouldDismissSheet(finalDy, releaseVelocity, {
          thresholdPx: thresholdRef.current,
          flickMinDistancePx: flickMinRef.current,
          velocityThreshold: velocityRef.current,
        });

      if (shouldClose) {
        const allowed = canDismissRef.current ? canDismissRef.current() : true;
        if (!allowed) {
          armClickGuard();
          setIsDragging(false);
          setDragY(0);
          if (finalDy > 0) startSnapBack();
          return;
        }

        armClickGuard();
        dismissing = true;
        clearSnapBackTimer();
        setIsSnappingBack(false);
        setIsDragging(false);

        const dur = prefersReducedMotion() ? 0 : Math.max(0, dismissDurationRef.current);
        if (dur <= 0) {
          setDragY(0);
          setIsDismissing(false);
          dismissing = false;
          onCloseRef.current();
          return;
        }

        setIsDismissing(true);
        clearDismissTimer();
        dismissTimer = setTimeout(() => {
          dismissTimer = null;
          dismissing = false;
          setIsDismissing(false);
          setDragY(0);
          onCloseRef.current();
        }, dur);
        return;
      }

      armClickGuard();
      setIsDragging(false);
      setDragY(0);
      if (finalDy > 0) {
        startSnapBack();
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      lastTouchTime = Date.now();
      disarmClickGuard();
      if (dismissing) return;

      if (e.touches.length !== 1) {
        if (mode === 'touch' && locked) {
          finishGesture(true);
        } else {
          resetSession();
        }
        return;
      }

      const onHandle = isSheetHandleTarget(e.target, sheetEl);
      if (handleOnlyRef.current && !onHandle) {
        resetSession();
        return;
      }

      if (!onHandle) {
        if (isEditableInputTarget(e.target)) {
          resetSession();
          return;
        }
        if (hasScrolledVerticalAncestor(e.target, sheetEl, scrollElRef.current)) {
          resetSession();
          return;
        }
      }

      clearSnapBackTimer();
      setIsSnappingBack(false);

      const touch = e.touches[0];
      mode = 'touch';
      locked = false;
      startedOnHandle = onHandle;
      startX = touch.clientX;
      startY = touch.clientY;
      lastDy = 0;
      startTarget = e.target;
      samples = [{ y: touch.clientY, t: Date.now() }];
    };

    const onTouchMove = (e: TouchEvent) => {
      if (mode !== 'touch' || dismissing) return;
      if (e.touches.length !== 1) {
        if (locked) finishGesture(true);
        else resetSession();
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (!locked) {
        if (e.defaultPrevented) {
          resetSession();
          return;
        }
        if (Math.abs(dx) < SHEET_SWIPE_LOCK_DY && Math.abs(dy) < SHEET_SWIPE_LOCK_DY) {
          return;
        }
        // Never steal horizontal swipes
        if (Math.abs(dx) > Math.abs(dy)) {
          resetSession();
          return;
        }
        // Upward drag: release immediately for body scroll; stay undecided on handle
        if (dy <= 0) {
          if (!startedOnHandle) {
            resetSession();
          }
          return;
        }
        if (
          !startedOnHandle &&
          hasScrolledVerticalAncestor(startTarget, sheetEl, scrollElRef.current)
        ) {
          resetSession();
          return;
        }
        locked = true;
        measureHeight();
        setHasInteracted(true);
        setIsDragging(true);
      }

      if (e.cancelable) {
        e.preventDefault();
      }

      const clampedDy = Math.max(0, Math.round(dy));
      recordSample(touch.clientY, Date.now());
      if (clampedDy !== lastDy) {
        lastDy = clampedDy;
        setDragY(clampedDy);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      lastTouchTime = Date.now();
      if (mode !== 'touch') return;
      if (e.touches.length > 0) {
        if (locked) finishGesture(true);
        else resetSession();
        return;
      }
      finishGesture(false);
    };

    const onTouchCancel = () => {
      lastTouchTime = Date.now();
      if (mode !== 'touch') return;
      finishGesture(true);
    };

    const onMouseDown = (e: MouseEvent) => {
      if (dismissing || e.button !== 0) return;
      if (Date.now() - lastTouchTime < 600) return;
      if (!isSheetHandleTarget(e.target, sheetEl)) return;
      if (isMouseInteractiveTarget(e.target)) return;

      detachMouseListeners();
      disarmClickGuard();
      clearSnapBackTimer();
      setIsSnappingBack(false);

      mode = 'mouse';
      locked = false;
      startedOnHandle = true;
      startX = e.clientX;
      startY = e.clientY;
      lastDy = 0;
      startTarget = e.target;
      samples = [{ y: e.clientY, t: Date.now() }];

      const onWindowMouseMove = (mv: MouseEvent) => {
        if (mode !== 'mouse' || dismissing) return;
        const dx = mv.clientX - startX;
        const dy = mv.clientY - startY;

        if (!locked) {
          if (Math.abs(dx) < SHEET_SWIPE_LOCK_DY && Math.abs(dy) < SHEET_SWIPE_LOCK_DY) {
            return;
          }
          if (Math.abs(dx) > Math.abs(dy)) {
            resetSession();
            return;
          }
          if (dy <= 0) return;
          locked = true;
          measureHeight();
          setHasInteracted(true);
          setIsDragging(true);
        }

        if (mv.cancelable) {
          mv.preventDefault();
        }
        const clampedDy = Math.max(0, Math.round(dy));
        recordSample(mv.clientY, Date.now());
        if (clampedDy !== lastDy) {
          lastDy = clampedDy;
          setDragY(clampedDy);
        }
      };

      const onWindowMouseUp = () => {
        if (mode !== 'mouse') return;
        finishGesture(false);
      };

      const onWindowBlur = () => {
        if (mode !== 'mouse') return;
        finishGesture(true);
      };

      window.addEventListener('mousemove', onWindowMouseMove, { passive: false });
      window.addEventListener('mouseup', onWindowMouseUp);
      window.addEventListener('blur', onWindowBlur);
      mouseListenersCleanup = () => {
        window.removeEventListener('mousemove', onWindowMouseMove);
        window.removeEventListener('mouseup', onWindowMouseUp);
        window.removeEventListener('blur', onWindowBlur);
      };
    };

    sheetEl.addEventListener('touchstart', onTouchStart, { passive: true });
    sheetEl.addEventListener('touchmove', onTouchMove, { passive: false });
    sheetEl.addEventListener('touchend', onTouchEnd, { passive: true });
    sheetEl.addEventListener('touchcancel', onTouchCancel, { passive: true });
    sheetEl.addEventListener('mousedown', onMouseDown);

    return () => {
      sheetEl.removeEventListener('touchstart', onTouchStart);
      sheetEl.removeEventListener('touchmove', onTouchMove);
      sheetEl.removeEventListener('touchend', onTouchEnd);
      sheetEl.removeEventListener('touchcancel', onTouchCancel);
      sheetEl.removeEventListener('mousedown', onMouseDown);
      clearSnapBackTimer();
      clearDismissTimer();
      disarmClickGuard();
      resetSession();
      dismissing = false;
      setDragY(0);
      setIsDragging(false);
      setIsSnappingBack(false);
      setIsDismissing(false);
      setHasInteracted(false);
    };
  }, [enabled, sheetEl]);

  const handleProps = useMemo<SheetHandleProps>(
    () => ({ 'data-sheet-handle': 'true' }),
    [],
  );

  const backdropOpacity = isDismissing
    ? 0
    : isDragging
      ? computeSheetBackdropOpacity(dragY, sheetHeight)
      : 1;

  const sheetStyle = useMemo<CSSProperties>(() => {
    if (isDismissing) {
      return {
        transform: 'translate3d(0, 100%, 0)',
        transition: `transform ${dismissDurationMs}ms ${SHEET_SNAP_EASING}`,
        willChange: 'transform',
        animation: 'none',
        pointerEvents: 'none',
      };
    }
    if (isDragging) {
      return {
        transform: `translate3d(0, ${dragY}px, 0)`,
        transition: 'none',
        willChange: 'transform',
        animation: 'none',
      };
    }
    if (isSnappingBack) {
      return {
        transform: 'translate3d(0, 0, 0)',
        transition: `transform ${SHEET_SNAP_BACK_MS}ms ${SHEET_SNAP_EASING}`,
        willChange: 'transform',
        animation: 'none',
      };
    }
    if (hasInteracted) {
      return { animation: 'none' };
    }
    return {};
  }, [isDismissing, isDragging, isSnappingBack, hasInteracted, dragY, dismissDurationMs]);

  const backdropStyle = useMemo<CSSProperties>(() => {
    if (isDismissing) {
      return {
        opacity: 0,
        transition: `opacity ${dismissDurationMs}ms ease-out`,
        animation: 'none',
      };
    }
    if (isDragging) {
      return {
        opacity: backdropOpacity,
        transition: 'none',
        animation: 'none',
      };
    }
    if (isSnappingBack) {
      return {
        opacity: 1,
        transition: `opacity ${SHEET_SNAP_BACK_MS}ms ease-out`,
        animation: 'none',
      };
    }
    if (hasInteracted) {
      return { animation: 'none' };
    }
    return {};
  }, [isDismissing, isDragging, isSnappingBack, hasInteracted, backdropOpacity, dismissDurationMs]);

  return {
    sheetRef,
    scrollRef,
    handleProps,
    dragY,
    isDragging,
    isDismissing,
    backdropOpacity,
    sheetStyle,
    backdropStyle,
  };
}

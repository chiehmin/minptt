import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { EASE_OUT_EXPO, prefersReducedMotion } from '../lib/motion';
import {
  isInsideHorizontallyScrollableChild,
  isInteractiveControl,
} from './gestureTargets';

export const HORIZONTAL_SWIPE_EDGE_EXCLUSION_PX = 28;
export const HORIZONTAL_SWIPE_LOCK_DX = 14;
export const HORIZONTAL_SWIPE_DIRECTION_RATIO = 1.45;
export const HORIZONTAL_SWIPE_UNBOUND_YIELD_DX = 12;
export const HORIZONTAL_SWIPE_UNBOUND_YIELD_RATIO = 1.4;
export const HORIZONTAL_SWIPE_VERTICAL_LOCK_DY = 10;
export const HORIZONTAL_SWIPE_TRIGGER_DISTANCE = 56;
export const HORIZONTAL_SWIPE_FLICK_DISTANCE = 30;
export const HORIZONTAL_SWIPE_FLICK_VELOCITY = 0.35; // px/ms
export const HORIZONTAL_SWIPE_DAMPING = 0.55;
export const HORIZONTAL_SWIPE_BOUNDARY_DAMPING = 0.25;
export const HORIZONTAL_SWIPE_MAX_OFFSET = 72;
export const HORIZONTAL_SWIPE_BOUNDARY_MAX_OFFSET = 36;
export const HORIZONTAL_SWIPE_SNAP_BACK_MS = 180;

export type SwipeDirection = 'left' | 'right';
export type TabSlideDirection = SwipeDirection | null;

function isInteractiveFormControl(target: EventTarget | null): boolean {
  return isInteractiveControl(target, '[data-no-swipe="true"]');
}

/**
 * Returns true if a touch target should opt out of horizontal tab swiping
 * (form inputs, explicit opt-out attributes, or horizontally scrollable descendants).
 */
export function shouldIgnoreHorizontalSwipeTarget(
  target: EventTarget | null,
  container?: HTMLElement | null,
): boolean {
  return isInteractiveFormControl(target) || isInsideHorizontallyScrollableChild(target, container);
}

/**
 * Decide whether a released horizontal swipe should switch tabs.
 * Triggers on `|dx| >= 56px` OR fast flick (`|dx| >= 30px` with velocity `>= 0.35 px/ms`).
 */
export function shouldTriggerHorizontalSwipe(
  dx: number,
  durationMs: number,
): SwipeDirection | null {
  const absDx = Math.abs(dx);
  const triggered =
    absDx >= HORIZONTAL_SWIPE_TRIGGER_DISTANCE ||
    (absDx >= HORIZONTAL_SWIPE_FLICK_DISTANCE &&
      durationMs > 0 &&
      absDx / durationMs >= HORIZONTAL_SWIPE_FLICK_VELOCITY);
  if (!triggered) return null;
  return dx < 0 ? 'left' : 'right';
}

/**
 * Compute damped finger-follow offset in px for live mobile-first swipe feedback.
 * Rubber-bands at 0.25x when dragging past the first/last tab boundary.
 */
export function computeHorizontalDragOffset(
  dx: number,
  canSwipeLeft: boolean,
  canSwipeRight: boolean,
): number {
  if (dx === 0) return 0;
  const isLeft = dx < 0;
  const canSwipe = isLeft ? canSwipeLeft : canSwipeRight;
  const absDx = Math.abs(dx);
  const damped = canSwipe
    ? Math.min(HORIZONTAL_SWIPE_MAX_OFFSET, absDx * HORIZONTAL_SWIPE_DAMPING)
    : Math.min(HORIZONTAL_SWIPE_BOUNDARY_MAX_OFFSET, absDx * HORIZONTAL_SWIPE_BOUNDARY_DAMPING);
  const rounded = Math.round(damped);
  if (rounded === 0) return 0;
  return isLeft ? -rounded : rounded;
}

export interface UseHorizontalSwipeOptions {
  /** Scroll container / panel element to listen for touch swipes on */
  target: HTMLElement | null;
  /** Called on left-swipe release (finger right -> left: next tab) */
  onSwipeLeft?: () => void;
  /** Called on right-swipe release (finger left -> right: previous tab) */
  onSwipeRight?: () => void;
  /** Whether a next tab exists on the right; false applies 0.25x rubber-band & suppresses onSwipeLeft */
  canSwipeLeft?: boolean;
  /** Whether a previous tab exists on the left; false applies 0.25x rubber-band & suppresses onSwipeRight */
  canSwipeRight?: boolean;
  /** Enable/disable the gesture listener (default true) */
  enabled?: boolean;
  /** Optional synchronous ref indicating another gesture (e.g. swipe-back / pull-to-refresh) owns the touch. */
  isBlockedRef?: { readonly current: boolean };
  /** Left-edge back-gesture exclusion zone in px (default 28) */
  edgeExclusionPx?: number;
  /** Right-edge OS back-gesture exclusion zone in px measured from `window.innerWidth` (default 0) */
  rightEdgeExclusionPx?: number;
  /** When true, yield immediately on directions without a bound callback instead of rubber-banding or calling `preventDefault()` (allows coexisting with `useSwipeBack`). */
  ignoreUnboundDirections?: boolean;
  /** When true, ignore touches while the user has an active non-collapsed text selection. */
  ignoreWhenTextSelected?: boolean;
  /** When false, skip per-frame React state updates and report motion solely via `onDragMove` / `onDragEnd`. */
  trackReactState?: boolean;
  /** Optional imperative drag callback for zero-rerender 60/120fps visual indicators. */
  onDragMove?: (dx: number, armed: boolean, direction: SwipeDirection) => void;
  /** Optional imperative settle callback fired when a locked horizontal drag ends or cancels. */
  onDragEnd?: (triggered: boolean, direction: SwipeDirection | null) => void;
}

export interface UseHorizontalSwipeResult {
  /** Signed damped finger-follow offset in px (negative = left, positive = right; 0 at rest) */
  dragOffset: number;
  /** True while a horizontal swipe gesture is locked and actively tracking the finger */
  isSwiping: boolean;
  /** True briefly (~180ms) while smoothly snapping back after a cancelled or boundary swipe */
  isSnappingBack: boolean;
  /** Ready-to-spread style for the swipeable inner content wrapper */
  swipeStyle: CSSProperties;
}

/**
 * Mobile-first horizontal swipe gesture hook for segmented tab panels.
 *
 * Conflict-free by design:
 * - Ignores right-swipes starting in the left-edge back zone (`startX <= 28px`)
 * - Ignores touches inside `<input>` / `<textarea>` / `<select>` or horizontally scrollable children
 * - Locks out on vertical intent (`|dy| >= 10px && |dy| > |dx|`) so vertical scroll & pull-to-refresh stay silky
 * - Locks horizontal only when `|dx| >= 14px && |dx| > |dy| * 1.45`
 * - Suppresses stray synthetic click on release after a locked horizontal drag
 */
export function useHorizontalSwipe(
  options: UseHorizontalSwipeOptions,
): UseHorizontalSwipeResult {
  const {
    target,
    onSwipeLeft,
    onSwipeRight,
    canSwipeLeft = true,
    canSwipeRight = true,
    enabled = true,
    isBlockedRef,
    edgeExclusionPx = HORIZONTAL_SWIPE_EDGE_EXCLUSION_PX,
    rightEdgeExclusionPx = 0,
    ignoreUnboundDirections = false,
    ignoreWhenTextSelected = false,
    trackReactState = true,
    onDragMove,
    onDragEnd,
  } = options;

  const [dragOffset, setDragOffset] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  const [isSnappingBack, setIsSnappingBack] = useState(false);

  const onSwipeLeftRef = useRef(onSwipeLeft);
  onSwipeLeftRef.current = onSwipeLeft;
  const onSwipeRightRef = useRef(onSwipeRight);
  onSwipeRightRef.current = onSwipeRight;
  const canSwipeLeftRef = useRef(canSwipeLeft);
  canSwipeLeftRef.current = canSwipeLeft;
  const canSwipeRightRef = useRef(canSwipeRight);
  canSwipeRightRef.current = canSwipeRight;
  const edgeExclusionPxRef = useRef(edgeExclusionPx);
  edgeExclusionPxRef.current = edgeExclusionPx;
  const rightEdgeExclusionPxRef = useRef(rightEdgeExclusionPx);
  rightEdgeExclusionPxRef.current = rightEdgeExclusionPx;
  const ignoreUnboundRef = useRef(ignoreUnboundDirections);
  ignoreUnboundRef.current = ignoreUnboundDirections;
  const ignoreTextSelectionRef = useRef(ignoreWhenTextSelected);
  ignoreTextSelectionRef.current = ignoreWhenTextSelected;
  const trackReactStateRef = useRef(trackReactState);
  trackReactStateRef.current = trackReactState;
  const onDragMoveRef = useRef(onDragMove);
  onDragMoveRef.current = onDragMove;
  const onDragEndRef = useRef(onDragEnd);
  onDragEndRef.current = onDragEnd;
  const isBlockedRefRef = useRef(isBlockedRef);
  isBlockedRefRef.current = isBlockedRef;

  const clickGuardCleanupRef = useRef<(() => void) | null>(null);
  const disarmClickGuard = useCallback(() => {
    if (clickGuardCleanupRef.current) {
      clickGuardCleanupRef.current();
      clickGuardCleanupRef.current = null;
    }
  }, []);

  // Keep an armed synthetic-click guard alive when `enabled` flips false right after triggering
  // (e.g. opening a sheet), releasing it only on next touch, target change, timeout, or unmount.
  useEffect(() => () => disarmClickGuard(), [target, disarmClickGuard]);

  useEffect(() => {
    const el = target;
    if (!enabled || !el) return;

    let active = false;
    let directionLock: 'undecided' | 'horizontal' | 'vertical' = 'undecided';
    let lockedDirection: SwipeDirection | null = null;
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let startedInLeftEdge = false;
    let startedInRightEdge = false;
    let lastDx = 0;
    let lastOffset = 0;
    let startTarget: EventTarget | null = null;
    let snapBackTimer: ReturnType<typeof setTimeout> | null = null;

    const clearSnapBackTimer = () => {
      if (snapBackTimer !== null) {
        clearTimeout(snapBackTimer);
        snapBackTimer = null;
      }
    };

    const armClickGuard = () => {
      disarmClickGuard();
      let timer: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        el.removeEventListener('click', onCaptureClick, true);
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (clickGuardCleanupRef.current === cleanup) {
          clickGuardCleanupRef.current = null;
        }
      };

      const onCaptureClick = (ev: MouseEvent) => {
        ev.preventDefault();
        ev.stopPropagation();
        cleanup();
      };

      el.addEventListener('click', onCaptureClick, true);
      timer = setTimeout(cleanup, 350);
      clickGuardCleanupRef.current = cleanup;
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
      }, HORIZONTAL_SWIPE_SNAP_BACK_MS);
    };

    const resetGestureState = () => {
      active = false;
      directionLock = 'undecided';
      lockedDirection = null;
      startedInLeftEdge = false;
      startedInRightEdge = false;
      lastDx = 0;
      lastOffset = 0;
      startTarget = null;
    };

    const hasActiveTextSelection = (): boolean => {
      if (!ignoreTextSelectionRef.current || typeof window === 'undefined') return false;
      try {
        const sel = window.getSelection?.();
        return Boolean(sel && !sel.isCollapsed && sel.toString().length > 0);
      } catch {
        return false;
      }
    };

    const finishUnlockedState = (hadOffset: boolean, triggered: boolean, dir: SwipeDirection | null) => {
      if (trackReactStateRef.current) {
        setIsSwiping(false);
        setDragOffset(0);
        if (triggered) {
          clearSnapBackTimer();
          setIsSnappingBack(false);
        } else if (hadOffset) {
          startSnapBack();
        }
      }
      onDragEndRef.current?.(triggered, dir);
    };

    const onTouchCancel = () => {
      if (!active) return;
      const wasLocked = directionLock === 'horizontal';
      const hadOffset = lastOffset !== 0;
      const prevDir = lockedDirection;
      resetGestureState();
      if (!wasLocked) return;
      finishUnlockedState(hadOffset, false, prevDir);
    };

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        onTouchCancel();
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      disarmClickGuard();
      if (active && directionLock === 'horizontal') {
        onTouchCancel();
      }
      if (e.touches.length !== 1) {
        resetGestureState();
        return;
      }
      if (isBlockedRefRef.current?.current || isInteractiveFormControl(e.target) || hasActiveTextSelection()) {
        resetGestureState();
        return;
      }
      clearSnapBackTimer();
      if (trackReactStateRef.current) {
        setIsSnappingBack(false);
      }

      const touch = e.touches[0];
      active = true;
      directionLock = 'undecided';
      lockedDirection = null;
      startX = touch.clientX;
      startY = touch.clientY;
      startTime = Date.now();
      const edgeExclusion = edgeExclusionPxRef.current;
      startedInLeftEdge = edgeExclusion > 0 && startX <= edgeExclusion;
      const rightEdge = rightEdgeExclusionPxRef.current;
      const viewportRight =
        (typeof window !== 'undefined' && window.innerWidth > 0
          ? window.innerWidth
          : el.getBoundingClientRect().right) || 0;
      startedInRightEdge = rightEdge > 0 && viewportRight > 0 && viewportRight - startX <= rightEdge;
      lastDx = 0;
      lastOffset = 0;
      startTarget = e.target;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!active) return;
      if (e.touches.length !== 1) {
        const wasLocked = directionLock === 'horizontal';
        const hadOffset = lastOffset !== 0;
        const prevDir = lockedDirection;
        resetGestureState();
        if (wasLocked) {
          finishUnlockedState(hadOffset, false, prevDir);
        }
        return;
      }
      if (directionLock === 'vertical') return;

      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      const absDx = Math.abs(dx);
      const absDy = Math.abs(dy);

      if (directionLock === 'undecided') {
        if (e.defaultPrevented || isBlockedRefRef.current?.current) {
          directionLock = 'vertical';
          active = false;
          return;
        }
        if (absDy >= HORIZONTAL_SWIPE_VERTICAL_LOCK_DY && absDy > absDx) {
          directionLock = 'vertical';
          active = false;
          return;
        }
        // Yield at `useSwipeBack`'s earlier 12px / 1.4x threshold on unbound directions so a
        // same-frame right-then-left reversal before React commits cannot dual-lock both gestures.
        if (
          ignoreUnboundRef.current &&
          absDx >= HORIZONTAL_SWIPE_UNBOUND_YIELD_DX &&
          absDx >= absDy * HORIZONTAL_SWIPE_UNBOUND_YIELD_RATIO &&
          ((dx < 0 && !onSwipeLeftRef.current) || (dx > 0 && !onSwipeRightRef.current))
        ) {
          directionLock = 'vertical';
          active = false;
          return;
        }
        if (
          absDx >= HORIZONTAL_SWIPE_LOCK_DX &&
          absDx > absDy * HORIZONTAL_SWIPE_DIRECTION_RATIO
        ) {
          if ((startedInLeftEdge && dx > 0) || (startedInRightEdge && dx < 0)) {
            directionLock = 'vertical';
            active = false;
            return;
          }
          if (isInsideHorizontallyScrollableChild(startTarget, el) || hasActiveTextSelection()) {
            directionLock = 'vertical';
            active = false;
            return;
          }
          directionLock = 'horizontal';
          lockedDirection = dx < 0 ? 'left' : 'right';
          if (trackReactStateRef.current) {
            setIsSwiping(true);
          }
        } else {
          return;
        }
      }

      if (e.cancelable) {
        e.preventDefault();
      }

      let effectiveDx = dx;
      if ((startedInLeftEdge && effectiveDx > 0) || (startedInRightEdge && effectiveDx < 0)) {
        effectiveDx = 0;
      }
      if (ignoreUnboundRef.current) {
        if (effectiveDx > 0 && !onSwipeRightRef.current) effectiveDx = 0;
        if (effectiveDx < 0 && !onSwipeLeftRef.current) effectiveDx = 0;
      }
      lastDx = effectiveDx;

      const canLeft = Boolean(onSwipeLeftRef.current) && canSwipeLeftRef.current;
      const canRight = Boolean(onSwipeRightRef.current) && canSwipeRightRef.current;
      const nextOffset = computeHorizontalDragOffset(effectiveDx, canLeft, canRight);
      if (trackReactStateRef.current && nextOffset !== lastOffset) {
        lastOffset = nextOffset;
        setDragOffset(nextOffset);
      } else {
        lastOffset = nextOffset;
      }
      if (onDragMoveRef.current) {
        const dir: SwipeDirection =
          effectiveDx < 0 ? 'left' : effectiveDx > 0 ? 'right' : lockedDirection ?? 'left';
        const canDir = dir === 'left' ? canLeft : canRight;
        const armed = canDir && Math.abs(effectiveDx) >= HORIZONTAL_SWIPE_TRIGGER_DISTANCE;
        onDragMoveRef.current(effectiveDx, armed, dir);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!active) return;
      if (e.touches.length > 0) {
        const wasLocked = directionLock === 'horizontal';
        const hadOffset = lastOffset !== 0;
        const prevDir = lockedDirection;
        resetGestureState();
        if (wasLocked) {
          finishUnlockedState(hadOffset, false, prevDir);
        }
        return;
      }
      const wasLocked = directionLock === 'horizontal';
      const finalDx = lastDx;
      const finalOffset = lastOffset;
      const wasLeftEdge = startedInLeftEdge;
      const wasRightEdge = startedInRightEdge;
      const prevDir = lockedDirection;
      const durationMs = Math.max(1, Date.now() - startTime);
      resetGestureState();

      if (!wasLocked) return;

      armClickGuard();

      const direction = shouldTriggerHorizontalSwipe(finalDx, durationMs);
      const canLeft = Boolean(onSwipeLeftRef.current) && canSwipeLeftRef.current;
      const canRight = Boolean(onSwipeRightRef.current) && canSwipeRightRef.current;
      const willTriggerLeft = direction === 'left' && canLeft && !wasRightEdge;
      const willTriggerRight = direction === 'right' && canRight && !wasLeftEdge;
      const triggered = willTriggerLeft || willTriggerRight;
      const triggeredDir: SwipeDirection | null = willTriggerLeft
        ? 'left'
        : willTriggerRight
          ? 'right'
          : prevDir;

      finishUnlockedState(finalOffset !== 0, triggered, triggeredDir);

      if (triggered) {
        if (willTriggerLeft) {
          onSwipeLeftRef.current?.();
        } else {
          onSwipeRightRef.current?.();
        }
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchCancel, { passive: true });
    if (typeof window !== 'undefined') {
      window.addEventListener('blur', onTouchCancel);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      const wasLocked = directionLock === 'horizontal';
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
      if (typeof window !== 'undefined') {
        window.removeEventListener('blur', onTouchCancel);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      clearSnapBackTimer();
      resetGestureState();
      if (trackReactStateRef.current) {
        setIsSwiping(false);
        setIsSnappingBack(false);
        setDragOffset(0);
      }
      if (wasLocked) {
        onDragEndRef.current?.(false, null);
      }
    };
  }, [target, enabled, disarmClickGuard]);

  const swipeStyle = useMemo<CSSProperties>(() => {
    if (isSwiping && dragOffset !== 0) {
      return {
        transform: `translate3d(${dragOffset}px, 0, 0)`,
        transition: 'none',
        willChange: 'transform',
      };
    }
    if (isSnappingBack) {
      return {
        transform: 'translate3d(0, 0, 0)',
        transition: `transform ${HORIZONTAL_SWIPE_SNAP_BACK_MS}ms ${EASE_OUT_EXPO}`,
        willChange: 'transform',
      };
    }
    return {};
  }, [isSwiping, isSnappingBack, dragOffset]);

  return {
    dragOffset,
    isSwiping,
    isSnappingBack,
    swipeStyle,
  };
}

export interface TabSlideAnimationResult {
  direction: TabSlideDirection;
  /** CSS class name: `'animate-tab-slide-left' | 'animate-tab-slide-right' | ''` */
  className: string;
  /** Monotonic key that increments on tab switches while enabled; pass as React `key` on the animated content wrapper */
  slideKey: number;
}

/**
 * Tracks directional slide-in animation state across segmented tab switches
 * (triggered by either horizontal swipe or segmented control tap) without initial-mount flicker.
 */
export function useTabSlideAnimation(
  activeIndex: number,
  enabled = true,
): TabSlideAnimationResult {
  const [state, setState] = useState<{
    prevIndex: number;
    prevEnabled: boolean;
    direction: TabSlideDirection;
    slideKey: number;
  }>({
    prevIndex: activeIndex,
    prevEnabled: enabled,
    direction: null,
    slideKey: 0,
  });

  if (!enabled) {
    if (state.prevEnabled || state.direction !== null || state.prevIndex !== activeIndex) {
      setState({
        prevIndex: activeIndex,
        prevEnabled: false,
        direction: null,
        slideKey: state.slideKey,
      });
    }
  } else if (!state.prevEnabled) {
    setState({
      prevIndex: activeIndex,
      prevEnabled: true,
      direction: null,
      slideKey: state.slideKey,
    });
  } else if (state.prevIndex !== activeIndex) {
    setState({
      prevIndex: activeIndex,
      prevEnabled: true,
      direction: activeIndex > state.prevIndex ? 'left' : 'right',
      slideKey: state.slideKey + 1,
    });
  }

  const className =
    state.direction === 'left'
      ? 'animate-tab-slide-left'
      : state.direction === 'right'
        ? 'animate-tab-slide-right'
        : '';

  return {
    direction: state.direction,
    className,
    slideKey: state.slideKey,
  };
}

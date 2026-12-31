import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EASE_OUT_EXPO, prefersReducedMotion } from '../lib/motion';
import {
  isInsideHorizontallyScrollableChild,
  isInteractiveControl,
} from './gestureTargets';
import { computeRecentVelocity, type VelocitySample } from './useSheetSwipeDismiss';

export const PTR_THRESHOLD = 56;
export const PTR_MAX_PULL = 88;
export const PULL_UP_BOTTOM_TOLERANCE = 24;
export const SWIPE_BACK_DISTANCE = 84;
export const SWIPE_BACK_FAST_DISTANCE = 44;
export const SWIPE_BACK_FAST_VELOCITY = 0.45; // px/ms
export const SWIPE_BACK_COMMIT_RATIO = 0.34;
export const SWIPE_BACK_CANCEL_VELOCITY = -0.35; // px/ms
export const SWIPE_BACK_PARALLAX_RATIO = 0.24;
export const SWIPE_BACK_SCRIM_MAX_OPACITY = 0.28;
export const SWIPE_BACK_EASING = EASE_OUT_EXPO;

/**
 * True when a scroll container is within `tolerance` px of its bottom edge.
 */
export function isScrolledNearBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  tolerance = PULL_UP_BOTTOM_TOLERANCE,
): boolean {
  return scrollHeight - scrollTop - clientHeight <= tolerance;
}

/**
 * Compute damped pull distance for pull-to-refresh so the gesture feels elastic.
 */
export function computeDampedPull(rawDy: number): number {
  if (rawDy <= 0) return 0;
  // Elastic damping curve that eases smoothly toward PTR_MAX_PULL
  const damped = rawDy * 0.48;
  if (damped <= PTR_THRESHOLD) return Math.round(damped);
  const extra = damped - PTR_THRESHOLD;
  return Math.round(Math.min(PTR_MAX_PULL, PTR_THRESHOLD + extra * 0.35));
}

/**
 * Decide whether a released horizontal right-swipe should trigger back navigation.
 */
export function shouldTriggerSwipeBack(dx: number, durationMs: number): boolean {
  if (dx >= SWIPE_BACK_DISTANCE) return true;
  if (dx >= SWIPE_BACK_FAST_DISTANCE && durationMs > 0) {
    return dx / durationMs >= SWIPE_BACK_FAST_VELOCITY;
  }
  return false;
}

/**
 * Decide whether an interactive 1:1 full-page swipe-back should finish dismissing:
 * - Decisive leftward reversal before release cancels back navigation.
 * - Dragging past 34% of the surface width (at least `SWIPE_BACK_DISTANCE`) commits.
 * - Fast rightward flick (`dx >= 44px` and recent velocity `>= 0.45 px/ms`) commits.
 * - Single-frame drags (`recentVelocity === 0`) fall back to total elapsed duration.
 */
export function shouldCommitInteractiveSwipeBack(
  totalDx: number,
  surfaceWidth: number,
  recentVelocityPxPerMs: number,
  durationMs: number,
  allowDurationFallback = true,
): boolean {
  if (totalDx <= 0) return false;
  if (recentVelocityPxPerMs < SWIPE_BACK_CANCEL_VELOCITY) return false;
  const distanceThreshold = Math.max(
    SWIPE_BACK_DISTANCE,
    surfaceWidth > 0 ? Math.round(surfaceWidth * SWIPE_BACK_COMMIT_RATIO) : SWIPE_BACK_DISTANCE,
  );
  if (totalDx >= distanceThreshold) return true;
  if (totalDx >= SWIPE_BACK_FAST_DISTANCE && recentVelocityPxPerMs >= SWIPE_BACK_FAST_VELOCITY) {
    return true;
  }
  if (
    allowDurationFallback &&
    recentVelocityPxPerMs === 0 &&
    totalDx >= SWIPE_BACK_FAST_DISTANCE &&
    durationMs > 0
  ) {
    return totalDx / durationMs >= SWIPE_BACK_FAST_VELOCITY;
  }
  return false;
}

function computeSwipeBackSettleMs(
  remainingPx: number,
  width: number,
  velocityPxPerMs: number,
  commit: boolean,
): number {
  const ratio = width > 0 ? Math.max(0, Math.min(1, remainingPx / width)) : 1;
  const base = commit ? Math.round(140 + ratio * 110) : Math.round(150 + ratio * 90);
  const speed = Math.abs(velocityPxPerMs);
  if (commit && speed > SWIPE_BACK_FAST_VELOCITY) {
    const boost = Math.min(1, (speed - SWIPE_BACK_FAST_VELOCITY) / 1.5);
    return Math.max(125, Math.round(base * (1 - boost * 0.3)));
  }
  return base;
}

function isInsideInteractiveHorizontal(
  target: EventTarget | null,
  boundary?: HTMLElement | null,
): boolean {
  return (
    isInteractiveControl(target, '[data-no-swipe="true"]') ||
    isInsideHorizontallyScrollableChild(target, boundary)
  );
}

export type PullRefreshState = 'idle' | 'pulling' | 'ready' | 'refreshing';

export interface PullToRefreshResult {
  pullDistance: number;
  state: PullRefreshState;
  isDragging: boolean;
}

/**
 * Native-feeling touch Pull-to-Refresh attached to any vertical scroll container.
 */
export function usePullToRefresh(options: {
  target: HTMLElement | null;
  onRefresh: () => void | Promise<void>;
  refreshing?: boolean;
  enabled?: boolean;
}): PullToRefreshResult {
  const { target, onRefresh, refreshing = false, enabled = true } = options;
  const [pullDistance, setPullDistance] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const refreshingRef = useRef(refreshing);
  refreshingRef.current = refreshing;

  useEffect(() => {
    const el = target;
    if (!enabled || !el) return;

    let active = false;
    let locked = false;
    let startX = 0;
    let startY = 0;
    let currentPull = 0;
    let startTarget: EventTarget | null = null;

    const reset = () => {
      active = false;
      locked = false;
      currentPull = 0;
      startTarget = null;
      setIsDragging(false);
      setPullDistance(0);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        if (active || locked) reset();
        return;
      }
      if (refreshingRef.current) return;
      if (el.scrollTop > 1) return;
      if (isInteractiveControl(e.target)) return;
      active = true;
      locked = false;
      currentPull = 0;
      startTarget = e.target;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!active) return;
      if (e.touches.length !== 1) {
        reset();
        return;
      }
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      if (!locked) {
        if (e.defaultPrevented) {
          active = false;
          startTarget = null;
          return;
        }
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        // Abort if scrolling upward, moved off top, horizontal swipe dominates, or inside horizontal scroller
        if (
          dy <= 0 ||
          el.scrollTop > 1 ||
          Math.abs(dx) > dy * 0.85 ||
          isInsideInteractiveHorizontal(startTarget, el)
        ) {
          active = false;
          startTarget = null;
          return;
        }
        locked = true;
        setIsDragging(true);
      }

      if (el.scrollTop > 1 || dy <= 0) {
        if (el.scrollTop > 1) {
          reset();
          return;
        }
        currentPull = 0;
        setPullDistance(0);
        return;
      }

      if (e.cancelable) {
        e.preventDefault();
      }
      currentPull = computeDampedPull(dy);
      setPullDistance(currentPull);
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!active) return;
      if (e.touches.length !== 0) {
        reset();
        return;
      }
      const triggered = locked && currentPull >= PTR_THRESHOLD && !refreshingRef.current;
      reset();
      if (triggered) {
        void onRefreshRef.current();
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', reset, { passive: true });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', reset);
      reset();
    };
  }, [target, enabled]);

  const state: PullRefreshState = refreshing
    ? 'refreshing'
    : pullDistance >= PTR_THRESHOLD
      ? 'ready'
      : pullDistance > 0
        ? 'pulling'
        : 'idle';

  return {
    pullDistance: refreshing ? Math.max(pullDistance, 44) : pullDistance,
    state,
    isDragging,
  };
}

/**
 * Elastic bottom Pull-Up-to-Refresh for Live threads when already scrolled to the bottom.
 */
export function usePullUpToRefresh(options: {
  target: HTMLElement | null;
  onRefresh: () => void | Promise<void>;
  refreshing?: boolean;
  enabled?: boolean;
  bottomTolerance?: number;
}): PullToRefreshResult {
  const {
    target,
    onRefresh,
    refreshing = false,
    enabled = true,
    bottomTolerance = PULL_UP_BOTTOM_TOLERANCE,
  } = options;
  const [pullDistance, setPullDistance] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const refreshingRef = useRef(refreshing);
  refreshingRef.current = refreshing;

  useEffect(() => {
    const el = target;
    if (!enabled || !el) return;

    let active = false;
    let locked = false;
    let startX = 0;
    let startY = 0;
    let currentPull = 0;
    let startTarget: EventTarget | null = null;

    const reset = () => {
      active = false;
      locked = false;
      currentPull = 0;
      startTarget = null;
      setIsDragging(false);
      setPullDistance(0);
    };

    const nearBottom = () =>
      isScrolledNearBottom(el.scrollTop, el.clientHeight, el.scrollHeight, bottomTolerance);

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        if (active || locked) reset();
        return;
      }
      if (refreshingRef.current) return;
      if (!nearBottom()) return;
      if (isInteractiveControl(e.target)) return;
      active = true;
      locked = false;
      currentPull = 0;
      startTarget = e.target;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!active) return;
      if (e.touches.length !== 1) {
        reset();
        return;
      }
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      if (!locked) {
        if (e.defaultPrevented) {
          active = false;
          startTarget = null;
          return;
        }
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        // Abort if dragging downward, moved away from bottom, horizontal swipe dominates, or inside horizontal scroller
        if (
          dy >= 0 ||
          !nearBottom() ||
          Math.abs(dx) > Math.abs(dy) * 0.85 ||
          isInsideInteractiveHorizontal(startTarget, el)
        ) {
          active = false;
          startTarget = null;
          return;
        }
        locked = true;
        setIsDragging(true);
      }

      if (!nearBottom() || dy >= 0) {
        if (!nearBottom()) {
          reset();
          return;
        }
        currentPull = 0;
        setPullDistance(0);
        return;
      }

      if (e.cancelable) {
        e.preventDefault();
      }
      currentPull = computeDampedPull(-dy);
      setPullDistance(currentPull);
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!active) return;
      if (e.touches.length !== 0) {
        reset();
        return;
      }
      const triggered = locked && currentPull >= PTR_THRESHOLD && !refreshingRef.current;
      reset();
      if (triggered) {
        void onRefreshRef.current();
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', reset, { passive: true });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', reset);
      reset();
    };
  }, [target, enabled, bottomTolerance]);

  const state: PullRefreshState = refreshing
    ? 'refreshing'
    : pullDistance >= PTR_THRESHOLD
      ? 'ready'
      : pullDistance > 0
        ? 'pulling'
        : 'idle';

  return {
    pullDistance: refreshing ? Math.max(pullDistance, 44) : pullDistance,
    state,
    isDragging,
  };
}

export type SwipeBackPhase = 'idle' | 'dragging' | 'committing' | 'cancelling';

/**
 * Imperative DOM targets driven directly on each `touchmove` frame (zero React re-renders
 * during 60/120fps dragging). `onPhaseChange` fires only on discrete phase transitions.
 */
export interface SwipeBackHost {
  /** Active full-page element translated 0 -> width (including its sticky header). */
  getSurface: () => HTMLElement | null;
  /** Optional previous page revealed underneath, translated -24% -> 0% with parallax. */
  getUnderlay?: () => HTMLElement | null;
  /** Optional scrim overlay on the previous page, fading 0.28 -> 0. */
  getScrim?: () => HTMLElement | null;
  /** Invoked when phase transitions between idle, dragging, committing, and cancelling. */
  onPhaseChange?: (phase: SwipeBackPhase) => void;
}

export interface SwipeBackResult {
  offsetX: number;
  progress: number;
  isSwiping: boolean;
  phase: SwipeBackPhase;
}

interface TouchedSwipeNodes {
  surfaces: Set<HTMLElement>;
  underlays: Set<HTMLElement>;
  scrims: Set<HTMLElement>;
}

function createTouchedSwipeNodes(): TouchedSwipeNodes {
  return { surfaces: new Set(), underlays: new Set(), scrims: new Set() };
}

function applyInteractiveSwipeFrame(
  host: SwipeBackHost,
  offsetX: number,
  width: number,
  touched?: TouchedSwipeNodes,
): void {
  const progress = width > 0 ? Math.max(0, Math.min(1, offsetX / width)) : 0;
  const surface = host.getSurface();
  if (surface) {
    touched?.surfaces.add(surface);
    surface.style.transition = 'none';
    surface.style.willChange = 'transform';
    surface.style.transform = `translate3d(${offsetX}px, 0, 0)`;
  }
  const underlay = host.getUnderlay?.();
  if (underlay) {
    touched?.underlays.add(underlay);
    const pct = (-SWIPE_BACK_PARALLAX_RATIO * (1 - progress) * 100).toFixed(3);
    underlay.style.transition = 'none';
    underlay.style.willChange = 'transform';
    underlay.style.transform = `translate3d(${pct}%, 0, 0)`;
  }
  const scrim = host.getScrim?.();
  if (scrim) {
    touched?.scrims.add(scrim);
    scrim.style.transition = 'none';
    scrim.style.willChange = 'opacity';
    scrim.style.opacity = (SWIPE_BACK_SCRIM_MAX_OPACITY * (1 - progress)).toFixed(3);
  }
}

function applyInteractiveSwipeSettle(
  host: SwipeBackHost,
  commit: boolean,
  width: number,
  durationMs: number,
  touched?: TouchedSwipeNodes,
): void {
  const transformTransition = `transform ${durationMs}ms ${SWIPE_BACK_EASING}`;
  const opacityTransition = `opacity ${durationMs}ms ${SWIPE_BACK_EASING}`;
  const surface = host.getSurface();
  if (surface) {
    touched?.surfaces.add(surface);
    surface.style.transition = transformTransition;
    surface.style.willChange = 'transform';
    surface.style.transform = commit ? `translate3d(${width}px, 0, 0)` : 'translate3d(0, 0, 0)';
  }
  const underlay = host.getUnderlay?.();
  if (underlay) {
    touched?.underlays.add(underlay);
    const restPct = (-SWIPE_BACK_PARALLAX_RATIO * 100).toFixed(3);
    underlay.style.transition = transformTransition;
    underlay.style.willChange = 'transform';
    underlay.style.transform = commit ? 'translate3d(0, 0, 0)' : `translate3d(${restPct}%, 0, 0)`;
  }
  const scrim = host.getScrim?.();
  if (scrim) {
    touched?.scrims.add(scrim);
    scrim.style.transition = opacityTransition;
    scrim.style.willChange = 'opacity';
    scrim.style.opacity = commit ? '0' : String(SWIPE_BACK_SCRIM_MAX_OPACITY);
  }
}

function clearInteractiveSwipeStyles(
  host: SwipeBackHost | undefined,
  touched?: TouchedSwipeNodes,
): void {
  const clearTransform = (node: HTMLElement | null | undefined) => {
    if (!node) return;
    node.style.transform = '';
    node.style.transition = '';
    node.style.willChange = '';
  };
  const clearOpacity = (node: HTMLElement | null | undefined) => {
    if (!node) return;
    node.style.opacity = '';
    node.style.transition = '';
    node.style.willChange = '';
  };
  if (touched) {
    for (const s of touched.surfaces) clearTransform(s);
    for (const u of touched.underlays) clearTransform(u);
    for (const c of touched.scrims) clearOpacity(c);
    touched.surfaces.clear();
    touched.underlays.clear();
    touched.scrims.clear();
  }
  if (!host) return;
  clearTransform(host.getSurface());
  clearTransform(host.getUnderlay?.());
  clearOpacity(host.getScrim?.());
}

/**
 * Mobile swipe-right gesture to navigate back (e.g. Reader -> List, List -> Boards, Mail -> Inbox).
 *
 * When `host` is provided, drives 1:1 full-page tracking, underlay parallax, scrim fade, and
 * velocity-aware commit/cancel transitions directly on the DOM without per-frame React re-renders.
 */
export function useSwipeBack(options: {
  target: HTMLElement | null;
  onBack: () => void;
  enabled?: boolean;
  /** When true, only starts when touch begins within 44px of the left screen edge */
  edgeOnly?: boolean;
  /** When true (default), ignores touches on viewports `>= 768px` */
  mobileOnly?: boolean;
  /** Optional imperative DOM host for 1:1 full-page interactive swipe-back */
  host?: SwipeBackHost;
}): SwipeBackResult {
  const { target, onBack, enabled = true, edgeOnly = false, mobileOnly = true, host } = options;
  const [offsetX, setOffsetX] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  const [phase, setPhase] = useState<SwipeBackPhase>('idle');

  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const hostRef = useRef(host);
  hostRef.current = host;
  const phaseRef = useRef<SwipeBackPhase>('idle');
  const touchedNodesRef = useRef<TouchedSwipeNodes | null>(null);
  if (touchedNodesRef.current === null) {
    touchedNodesRef.current = createTouchedSwipeNodes();
  }
  const latestOffsetRef = useRef(0);
  const latestWidthRef = useRef(0);
  const pendingSettleRef = useRef<{ commit: boolean; width: number; durationMs: number } | null>(
    null,
  );

  // Sync imperative styles right after React commits DOM changes (e.g. mounting scrim on drag start,
  // or removing transforms only after `onBack()` hides the dismissed pane to prevent 1-frame flicker).
  useLayoutEffect(() => {
    const h = hostRef.current;
    const touched = touchedNodesRef.current ?? undefined;
    if (!h) {
      clearInteractiveSwipeStyles(undefined, touched);
      return;
    }
    if (phase === 'idle') {
      clearInteractiveSwipeStyles(h, touched);
    } else if (phase === 'dragging') {
      applyInteractiveSwipeFrame(h, latestOffsetRef.current, latestWidthRef.current, touched);
    } else {
      const pending = pendingSettleRef.current;
      if (pending) {
        applyInteractiveSwipeSettle(h, pending.commit, pending.width, pending.durationMs, touched);
      }
    }
  }, [phase]);

  // Always clear host inline transforms on unmount (e.g. when `onBack()` unmounts the child reader
  // in the same commit as `idle`, so the parent-owned list pane never keeps a stale `transform`).
  useLayoutEffect(
    () => () => {
      clearInteractiveSwipeStyles(hostRef.current, touchedNodesRef.current ?? undefined);
    },
    [],
  );

  useEffect(() => {
    const el = target;
    if (!enabled || !el) return;

    let active = false;
    let locked = false;
    let startX = 0;
    let startY = 0;
    let lockOriginX = 0;
    let startTime = 0;
    let lastTotalDx = 0;
    let lastOffset = 0;
    let surfaceWidth = 0;
    let startTarget: EventTarget | null = null;
    let samples: VelocitySample[] = [];
    let settleCleanup: (() => void) | null = null;
    let clickGuardCleanup: (() => void) | null = null;

    const setNextPhase = (next: SwipeBackPhase) => {
      if (phaseRef.current === next) return;
      phaseRef.current = next;
      setPhase(next);
      setIsSwiping(next === 'dragging');
      hostRef.current?.onPhaseChange?.(next);
    };

    const clearSettle = () => {
      if (settleCleanup) {
        settleCleanup();
        settleCleanup = null;
      }
      pendingSettleRef.current = null;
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
      const cleanup = () => {
        el.removeEventListener('click', onCaptureClick, true);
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
      el.addEventListener('click', onCaptureClick, true);
      timer = setTimeout(cleanup, 350);
      clickGuardCleanup = cleanup;
    };

    const resetTracking = () => {
      active = false;
      locked = false;
      lastTotalDx = 0;
      lastOffset = 0;
      startTarget = null;
      samples = [];
    };

    const cancelInteractive = (h: SwipeBackHost, offset: number, width: number, velocity: number) => {
      if (offset <= 0 || width <= 0 || prefersReducedMotion()) {
        latestOffsetRef.current = 0;
        clearInteractiveSwipeStyles(h, touchedNodesRef.current ?? undefined);
        setNextPhase('idle');
        return;
      }
      const durationMs = computeSwipeBackSettleMs(offset, width, velocity, false);
      const surface = h.getSurface();
      if (!surface) {
        latestOffsetRef.current = 0;
        clearInteractiveSwipeStyles(h, touchedNodesRef.current ?? undefined);
        setNextPhase('idle');
        return;
      }
      void surface.offsetWidth;
      pendingSettleRef.current = { commit: false, width, durationMs };
      applyInteractiveSwipeSettle(h, false, width, durationMs, touchedNodesRef.current ?? undefined);
      setNextPhase('cancelling');

      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearSettle();
        latestOffsetRef.current = 0;
        setNextPhase('idle');
      };
      const onTransitionEnd = (ev: TransitionEvent) => {
        if (ev.target === surface && ev.propertyName === 'transform') {
          finish();
        }
      };
      surface.addEventListener('transitionend', onTransitionEnd);
      const timer = setTimeout(finish, durationMs + 50);
      settleCleanup = () => {
        surface.removeEventListener('transitionend', onTransitionEnd);
        clearTimeout(timer);
      };
    };

    const commitInteractive = (h: SwipeBackHost, offset: number, width: number, velocity: number) => {
      const surface = h.getSurface();
      if (!surface || width <= 0 || prefersReducedMotion()) {
        latestOffsetRef.current = 0;
        onBackRef.current();
        clearInteractiveSwipeStyles(h, touchedNodesRef.current ?? undefined);
        setNextPhase('idle');
        return;
      }
      const durationMs = computeSwipeBackSettleMs(Math.max(0, width - offset), width, velocity, true);
      void surface.offsetWidth;
      pendingSettleRef.current = { commit: true, width, durationMs };
      applyInteractiveSwipeSettle(h, true, width, durationMs, touchedNodesRef.current ?? undefined);
      setNextPhase('committing');

      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearSettle();
        latestOffsetRef.current = 0;
        // Batch `onBack()` and `idle` so React hides the dismissed pane before `useLayoutEffect` clears styles.
        onBackRef.current();
        setNextPhase('idle');
      };
      const onTransitionEnd = (ev: TransitionEvent) => {
        if (ev.target === surface && ev.propertyName === 'transform') {
          finish();
        }
      };
      surface.addEventListener('transitionend', onTransitionEnd);
      const timer = setTimeout(finish, durationMs + 50);
      settleCleanup = () => {
        surface.removeEventListener('transitionend', onTransitionEnd);
        clearTimeout(timer);
      };
    };

    const abortGesture = () => {
      const wasLocked = locked;
      const prevOffset = lastOffset;
      const prevWidth = surfaceWidth;
      resetTracking();
      const h = hostRef.current;
      if (h) {
        if (wasLocked) {
          cancelInteractive(h, prevOffset, prevWidth, 0);
        }
      } else {
        clearInteractiveSwipeStyles(undefined, touchedNodesRef.current ?? undefined);
        if (phaseRef.current !== 'idle') {
          setNextPhase('idle');
        }
        setIsSwiping(false);
        setOffsetX(0);
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      disarmClickGuard();
      if (phaseRef.current === 'committing' || phaseRef.current === 'cancelling') return;
      if (e.touches.length !== 1) {
        if (active || locked) abortGesture();
        return;
      }
      if (mobileOnly && window.innerWidth >= 768) return;
      const touch = e.touches[0];
      if (edgeOnly && touch.clientX > 44) return;
      if (isInteractiveControl(e.target, '[data-no-swipe="true"]')) return;
      active = true;
      locked = false;
      lastTotalDx = 0;
      lastOffset = 0;
      surfaceWidth = 0;
      startTarget = e.target;
      startX = touch.clientX;
      startY = touch.clientY;
      lockOriginX = touch.clientX;
      startTime = Date.now();
      samples = [{ y: touch.clientX, t: startTime }];
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!active) return;
      if (e.touches.length !== 1) {
        abortGesture();
        return;
      }
      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (!locked) {
        if (e.defaultPrevented) {
          active = false;
          startTarget = null;
          return;
        }
        if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
        if (dx <= 0 || dx < Math.abs(dy) * 1.4 || isInsideInteractiveHorizontal(startTarget, el)) {
          active = false;
          startTarget = null;
          return;
        }
        locked = true;
        lockOriginX = touch.clientX;
        const h = hostRef.current;
        if (h) {
          const surface = h.getSurface();
          surfaceWidth = surface ? Math.round(surface.getBoundingClientRect().width) : 0;
          latestWidthRef.current = surfaceWidth;
          latestOffsetRef.current = 0;
          applyInteractiveSwipeFrame(h, 0, surfaceWidth, touchedNodesRef.current ?? undefined);
          setNextPhase('dragging');
        } else {
          setIsSwiping(true);
        }
      }

      if (e.cancelable) {
        e.preventDefault();
      }

      const now = Date.now();
      samples.push({ y: touch.clientX, t: now });
      if (samples.length > 8) {
        samples.shift();
      }

      const h = hostRef.current;
      if (h) {
        lastTotalDx = Math.max(0, dx);
        const clampedWidth = surfaceWidth > 0 ? surfaceWidth : window.innerWidth || 0;
        const nextOffset = Math.max(
          0,
          clampedWidth > 0
            ? Math.min(clampedWidth, Math.round(touch.clientX - lockOriginX))
            : Math.round(touch.clientX - lockOriginX),
        );
        lastOffset = nextOffset;
        latestOffsetRef.current = nextOffset;
        applyInteractiveSwipeFrame(h, nextOffset, surfaceWidth, touchedNodesRef.current ?? undefined);
      } else {
        if (dx <= 0) {
          lastTotalDx = 0;
          setOffsetX(0);
          return;
        }
        lastTotalDx = Math.min(220, dx);
        setOffsetX(lastTotalDx);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!active) return;
      if (e.touches.length !== 0) {
        abortGesture();
        return;
      }
      const wasLocked = locked;
      const finalTotalDx = lastTotalDx;
      const finalOffset = lastOffset;
      const finalWidth = surfaceWidth;
      const releaseTime = Date.now();
      const durationMs = Math.max(1, releaseTime - startTime);
      const recentVelocity = computeRecentVelocity(samples, releaseTime);
      const allowDurationFallback =
        samples.length < 2 || samples[samples.length - 1].t === samples[0].t;
      resetTracking();

      if (!wasLocked) return;
      armClickGuard();

      const h = hostRef.current;
      if (h) {
        const shouldCommit = shouldCommitInteractiveSwipeBack(
          finalTotalDx,
          finalWidth,
          recentVelocity,
          durationMs,
          allowDurationFallback,
        );
        if (shouldCommit) {
          commitInteractive(h, finalOffset, finalWidth, recentVelocity);
        } else {
          cancelInteractive(h, finalOffset, finalWidth, recentVelocity);
        }
      } else {
        const triggered = shouldTriggerSwipeBack(finalTotalDx, durationMs);
        clearInteractiveSwipeStyles(undefined, touchedNodesRef.current ?? undefined);
        if (phaseRef.current !== 'idle') {
          setNextPhase('idle');
        }
        setIsSwiping(false);
        setOffsetX(0);
        if (triggered) {
          onBackRef.current();
        }
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', abortGesture, { passive: true });

    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', abortGesture);
      clearSettle();
      disarmClickGuard();
      resetTracking();
      latestOffsetRef.current = 0;
      if (phaseRef.current !== 'idle') {
        phaseRef.current = 'idle';
        setPhase('idle');
        setIsSwiping(false);
        hostRef.current?.onPhaseChange?.('idle');
        clearInteractiveSwipeStyles(hostRef.current, touchedNodesRef.current ?? undefined);
      } else {
        clearInteractiveSwipeStyles(undefined, touchedNodesRef.current ?? undefined);
        setIsSwiping(false);
        setOffsetX(0);
      }
    };
  }, [target, enabled, edgeOnly, mobileOnly]);

  return {
    offsetX,
    progress: Math.min(1, offsetX / SWIPE_BACK_DISTANCE),
    isSwiping,
    phase,
  };
}

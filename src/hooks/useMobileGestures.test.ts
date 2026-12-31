// @vitest-environment happy-dom
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PTR_MAX_PULL,
  PTR_THRESHOLD,
  PULL_UP_BOTTOM_TOLERANCE,
  SWIPE_BACK_DISTANCE,
  SWIPE_BACK_PARALLAX_RATIO,
  SWIPE_BACK_SCRIM_MAX_OPACITY,
  computeDampedPull,
  isScrolledNearBottom,
  shouldCommitInteractiveSwipeBack,
  shouldTriggerSwipeBack,
  usePullToRefresh,
  usePullUpToRefresh,
  useSwipeBack,
  type PullToRefreshResult,
  type SwipeBackHost,
  type SwipeBackPhase,
  type SwipeBackResult,
} from './useMobileGestures';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function makeTouchEvent(
  type: string,
  x: number,
  y: number,
  opts: {
    touches?: Array<{ clientX: number; clientY: number }>;
    cancelable?: boolean;
  } = {},
): Event {
  const evt = new Event(type, { bubbles: true, cancelable: opts.cancelable ?? true });
  const touchList = opts.touches ?? (type === 'touchend' ? [] : [{ clientX: x, clientY: y }]);
  Object.defineProperty(evt, 'touches', { value: touchList });
  Object.defineProperty(evt, 'changedTouches', { value: [{ clientX: x, clientY: y }] });
  return evt;
}

describe('mobile gesture helpers', () => {
  it('computes smooth damped pull-to-refresh distances bounded by max pull', () => {
    expect(computeDampedPull(-20)).toBe(0);
    expect(computeDampedPull(0)).toBe(0);
    expect(computeDampedPull(60)).toBeGreaterThan(0);
    expect(computeDampedPull(60)).toBeLessThan(PTR_THRESHOLD);
    expect(computeDampedPull(140)).toBeGreaterThanOrEqual(PTR_THRESHOLD);
    expect(computeDampedPull(1000)).toBeLessThanOrEqual(PTR_MAX_PULL);
  });

  it('triggers swipe-back on long drag or fast flick, and ignores short slow drags', () => {
    expect(shouldTriggerSwipeBack(SWIPE_BACK_DISTANCE, 400)).toBe(true);
    expect(shouldTriggerSwipeBack(55, 80)).toBe(true); // fast flick: 0.68 px/ms
    expect(shouldTriggerSwipeBack(55, 300)).toBe(false); // slow short drag
    expect(shouldTriggerSwipeBack(25, 20)).toBe(false); // too short even if fast
  });

  it('detects near-bottom scroll boundaries accurately', () => {
    expect(isScrolledNearBottom(400, 600, 1000)).toBe(true);
    expect(isScrolledNearBottom(376, 600, 1000)).toBe(true); // exactly 24px
    expect(isScrolledNearBottom(375, 600, 1000)).toBe(false); // 25px > 24px
    expect(isScrolledNearBottom(0, 600, 500)).toBe(true); // short non-scrolling content
    expect(isScrolledNearBottom(352, 600, 1000, 48)).toBe(true);
    expect(PULL_UP_BOTTOM_TOLERANCE).toBe(24);
  });
});

describe('usePullUpToRefresh', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  function mountPullUpHarness(onRefresh: () => void) {
    let latest: PullToRefreshResult = { pullDistance: 0, state: 'idle', isDragging: false };
    let scrollerEl: HTMLDivElement | null = null;

    function Harness() {
      const [el, setEl] = useState<HTMLDivElement | null>(null);
      scrollerEl = el;
      latest = usePullUpToRefresh({ target: el, onRefresh });
      return React.createElement('div', { ref: setEl });
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    act(() => {
      root.render(React.createElement(Harness));
    });

    return {
      get el() {
        return scrollerEl!;
      },
      get state() {
        return latest;
      },
      unmount() {
        act(() => root.unmount());
        container.remove();
      },
    };
  }

  it('transitions idle -> pulling -> ready and triggers onRefresh when pulled up past threshold at bottom', () => {
    const onRefresh = vi.fn();
    const harness = mountPullUpHarness(onRefresh);

    Object.defineProperty(harness.el, 'scrollHeight', { configurable: true, value: 1200 });
    Object.defineProperty(harness.el, 'clientHeight', { configurable: true, value: 600 });
    Object.defineProperty(harness.el, 'scrollTop', { configurable: true, value: 585 }); // 15px from bottom

    // Pull up slightly -> pulling state
    act(() => {
      harness.el.dispatchEvent(makeTouchEvent('touchstart', 180, 500));
      harness.el.dispatchEvent(makeTouchEvent('touchmove', 180, 440)); // dy = -60 -> damped ~29px
    });
    expect(harness.state.state).toBe('pulling');
    expect(harness.state.isDragging).toBe(true);
    expect(harness.state.pullDistance).toBeGreaterThan(0);
    expect(harness.state.pullDistance).toBeLessThan(PTR_THRESHOLD);

    // Pull up past threshold (dy = -150 -> damped >= 56px) -> ready state
    act(() => {
      harness.el.dispatchEvent(makeTouchEvent('touchmove', 180, 350));
    });
    expect(harness.state.state).toBe('ready');
    expect(harness.state.pullDistance).toBeGreaterThanOrEqual(PTR_THRESHOLD);

    // Release -> triggers onRefresh and resets to idle
    act(() => {
      harness.el.dispatchEvent(makeTouchEvent('touchend', 180, 350));
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(harness.state.state).toBe('idle');
    expect(harness.state.pullDistance).toBe(0);

    harness.unmount();
  });

  it('ignores pull-up when not near bottom, when dragging downward, or when horizontal swipe dominates', () => {
    const onRefresh = vi.fn();
    const harness = mountPullUpHarness(onRefresh);

    Object.defineProperty(harness.el, 'scrollHeight', { configurable: true, value: 1200 });
    Object.defineProperty(harness.el, 'clientHeight', { configurable: true, value: 600 });

    // 1. Not at bottom (100px away) -> ignored
    Object.defineProperty(harness.el, 'scrollTop', { configurable: true, value: 500 });
    act(() => {
      harness.el.dispatchEvent(makeTouchEvent('touchstart', 180, 500));
      harness.el.dispatchEvent(makeTouchEvent('touchmove', 180, 300));
      harness.el.dispatchEvent(makeTouchEvent('touchend', 180, 300));
    });
    expect(onRefresh).not.toHaveBeenCalled();

    // 2. At bottom, dragging DOWN (scrolling up) -> ignored
    Object.defineProperty(harness.el, 'scrollTop', { configurable: true, value: 600 });
    act(() => {
      harness.el.dispatchEvent(makeTouchEvent('touchstart', 180, 300));
      harness.el.dispatchEvent(makeTouchEvent('touchmove', 180, 480));
      harness.el.dispatchEvent(makeTouchEvent('touchend', 180, 480));
    });
    expect(harness.state.state).toBe('idle');
    expect(onRefresh).not.toHaveBeenCalled();

    // 3. At bottom, horizontal swipe dominates -> ignored
    act(() => {
      harness.el.dispatchEvent(makeTouchEvent('touchstart', 100, 500));
      harness.el.dispatchEvent(makeTouchEvent('touchmove', 260, 460));
      harness.el.dispatchEvent(makeTouchEvent('touchend', 260, 460));
    });
    expect(harness.state.state).toBe('idle');
    expect(onRefresh).not.toHaveBeenCalled();

    harness.unmount();
  });

  it('resets on multi-touch pinch and ignores Text-node targets inside [data-no-gesture="true"] and .ptt-board-mode', () => {
    const onRefresh = vi.fn();
    const harness = mountPullUpHarness(onRefresh);

    Object.defineProperty(harness.el, 'scrollHeight', { configurable: true, value: 1200 });
    Object.defineProperty(harness.el, 'clientHeight', { configurable: true, value: 600 });
    Object.defineProperty(harness.el, 'scrollTop', { configurable: true, value: 600 });

    // 1. Multi-touch added mid-pull -> resets immediately and lifting 2nd finger does NOT trigger onRefresh
    act(() => {
      harness.el.dispatchEvent(makeTouchEvent('touchstart', 180, 500));
      harness.el.dispatchEvent(makeTouchEvent('touchmove', 180, 340)); // locked & ready
    });
    expect(harness.state.state).toBe('ready');

    act(() => {
      harness.el.dispatchEvent(
        makeTouchEvent('touchstart', 180, 340, {
          touches: [
            { clientX: 180, clientY: 340 },
            { clientX: 240, clientY: 380 },
          ],
        }),
      );
      harness.el.dispatchEvent(
        makeTouchEvent('touchend', 240, 380, {
          touches: [{ clientX: 180, clientY: 340 }],
        }),
      );
    });
    expect(harness.state.state).toBe('idle');
    expect(harness.state.pullDistance).toBe(0);
    expect(onRefresh).not.toHaveBeenCalled();

    // 2. WebKit Text node inside [data-no-gesture="true"] -> ignored
    const noGesture = document.createElement('div');
    noGesture.setAttribute('data-no-gesture', 'true');
    const textNode = document.createTextNode('Interactive label');
    noGesture.appendChild(textNode);
    harness.el.appendChild(noGesture);

    act(() => {
      textNode.dispatchEvent(makeTouchEvent('touchstart', 180, 500));
      textNode.dispatchEvent(makeTouchEvent('touchmove', 180, 320));
      textNode.dispatchEvent(makeTouchEvent('touchend', 180, 320));
    });
    expect(onRefresh).not.toHaveBeenCalled();

    // 3. WebKit Text node inside overflowing .ptt-board-mode -> ignored
    const ansiBlock = document.createElement('div');
    ansiBlock.className = 'ptt-board-mode';
    Object.defineProperty(ansiBlock, 'scrollWidth', { configurable: true, value: 800 });
    Object.defineProperty(ansiBlock, 'clientWidth', { configurable: true, value: 360 });
    const ansiText = document.createTextNode('ANSI line');
    ansiBlock.appendChild(ansiText);
    harness.el.appendChild(ansiBlock);

    act(() => {
      ansiText.dispatchEvent(makeTouchEvent('touchstart', 180, 500));
      ansiText.dispatchEvent(makeTouchEvent('touchmove', 180, 320));
      ansiText.dispatchEvent(makeTouchEvent('touchend', 180, 320));
    });
    expect(onRefresh).not.toHaveBeenCalled();

    harness.unmount();
  });
});

describe('usePullToRefresh & useSwipeBack hardening', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('prevents cross-gesture dual-lock when defaultPrevented is set and handles multi-touch & non-cancelable events', () => {
    const onRefresh = vi.fn();
    const onBack = vi.fn();
    let ptrState: PullToRefreshResult = { pullDistance: 0, state: 'idle', isDragging: false };
    let swipeState: SwipeBackResult = { offsetX: 0, progress: 0, isSwiping: false, phase: 'idle' };
    let outerEl: HTMLDivElement | null = null;
    let innerEl: HTMLDivElement | null = null;

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });

    function NestedHarness() {
      const [outer, setOuter] = useState<HTMLDivElement | null>(null);
      const [inner, setInner] = useState<HTMLDivElement | null>(null);
      outerEl = outer;
      innerEl = inner;
      swipeState = useSwipeBack({ target: outer, onBack });
      ptrState = usePullToRefresh({ target: inner, onRefresh });
      return React.createElement(
        'div',
        { ref: setOuter },
        React.createElement('div', { ref: setInner }),
      );
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    act(() => {
      root.render(React.createElement(NestedHarness));
    });

    // Diagonal pull-down-right: inner PTR locks at 6px and calls preventDefault -> outer swipe-back must NOT dual-lock!
    act(() => {
      innerEl!.dispatchEvent(makeTouchEvent('touchstart', 50, 100));
      innerEl!.dispatchEvent(makeTouchEvent('touchmove', 65, 130)); // dy=30, dx=15 -> PTR locks and calls preventDefault
      innerEl!.dispatchEvent(makeTouchEvent('touchmove', 180, 160));
    });
    expect(ptrState.isDragging).toBe(true);
    expect(swipeState.isSwiping).toBe(false);

    // Multi-touch cancels active PTR cleanly without calling onRefresh
    act(() => {
      innerEl!.dispatchEvent(
        makeTouchEvent('touchmove', 180, 260, {
          touches: [
            { clientX: 180, clientY: 260 },
            { clientX: 220, clientY: 300 },
          ],
        }),
      );
      innerEl!.dispatchEvent(makeTouchEvent('touchend', 180, 260));
    });
    expect(ptrState.isDragging).toBe(false);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();

    // Non-cancelable touchmove during swipe-back does not throw and respects cancelable guard
    act(() => {
      outerEl!.dispatchEvent(makeTouchEvent('touchstart', 40, 200));
      outerEl!.dispatchEvent(makeTouchEvent('touchmove', 140, 204, { cancelable: false }));
      outerEl!.dispatchEvent(makeTouchEvent('touchend', 140, 204));
    });
    expect(onBack).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
    container.remove();
  });

  it('decides interactive swipe-back commit using width ratio, fast flick, and leftward reversal cancellation', () => {
    // 390px viewport -> slow drag threshold = round(390 * 0.34) = 133px
    expect(shouldCommitInteractiveSwipeBack(100, 390, 0, 500)).toBe(false);
    expect(shouldCommitInteractiveSwipeBack(133, 390, 0, 600)).toBe(true);
    // Fast flick past 44px commits even below 34% width
    expect(shouldCommitInteractiveSwipeBack(55, 390, 0.78, 70)).toBe(true);
    expect(shouldCommitInteractiveSwipeBack(25, 390, 1.2, 20)).toBe(false);
    // Decisive leftward reversal cancels even past 34% width
    expect(shouldCommitInteractiveSwipeBack(200, 390, -0.5, 300)).toBe(false);
    // Synthetic single-frame drag (dt === 0) falls back to duration
    expect(shouldCommitInteractiveSwipeBack(100, 390, 0, 1)).toBe(true);
  });

  it('drives 1:1 surface, underlay parallax, and scrim directly on DOM with zero per-frame re-renders and cleans up when onBack unmounts', () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      const phases: SwipeBackPhase[] = [];
      let renderCount = 0;
      const surface = document.createElement('div');
      const underlay = document.createElement('div');
      const scrim = document.createElement('div');
      vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
        width: 390,
        height: 844,
        top: 0,
        left: 0,
        right: 390,
        bottom: 844,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(underlay, scrim, surface);

      const host: SwipeBackHost = {
        getSurface: () => surface,
        getUnderlay: () => underlay,
        getScrim: () => scrim,
        onPhaseChange: (p) => phases.push(p),
      };

      const onBackSpy = vi.fn();

      function Child({ onBack }: { onBack: () => void }) {
        renderCount += 1;
        useSwipeBack({ target: surface, onBack, host });
        return null;
      }

      function Parent() {
        const [mounted, setMounted] = useState(true);
        return mounted
          ? React.createElement(Child, {
              onBack: () => {
                onBackSpy();
                setMounted(false);
              },
            })
          : null;
      }

      const mountNode = document.createElement('div');
      document.body.appendChild(mountNode);
      const root: Root = createRoot(mountNode);
      act(() => root.render(React.createElement(Parent)));
      expect(renderCount).toBe(1);

      // 1. Short slow drag -> lock without initial jump, track 1:1 without React re-renders, then cancel
      act(() => {
        surface.dispatchEvent(makeTouchEvent('touchstart', 50, 200));
        vi.advanceTimersByTime(16);
        surface.dispatchEvent(makeTouchEvent('touchmove', 65, 201)); // locks at x=65 (offset 0)
      });
      expect(phases).toEqual(['dragging']);
      expect(surface.style.transform).toBe('translate3d(0px, 0, 0)');
      expect(underlay.style.transform).toBe(
        `translate3d(${(-SWIPE_BACK_PARALLAX_RATIO * 100).toFixed(3)}%, 0, 0)`,
      );
      expect(scrim.style.opacity).toBe(SWIPE_BACK_SCRIM_MAX_OPACITY.toFixed(3));
      const rendersAfterLock = renderCount;

      act(() => {
        for (let x = 75; x <= 125; x += 10) {
          vi.advanceTimersByTime(16);
          surface.dispatchEvent(makeTouchEvent('touchmove', x, 201));
        }
      });
      // 6 extra touchmove frames -> ZERO React re-renders
      expect(renderCount).toBe(rendersAfterLock);
      expect(surface.style.transform).toBe('translate3d(60px, 0, 0)'); // 125 - 65

      // Pause 200ms then release -> below 133px threshold, cancels cleanly
      act(() => {
        vi.advanceTimersByTime(200);
        surface.dispatchEvent(makeTouchEvent('touchend', 125, 201));
      });
      expect(phases).toEqual(['dragging', 'cancelling']);
      expect(onBackSpy).not.toHaveBeenCalled();
      expect(surface.style.transform).toBe('translate3d(0, 0, 0)');

      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(phases).toEqual(['dragging', 'cancelling', 'idle']);
      expect(surface.style.transform).toBe('');
      expect(underlay.style.transform).toBe('');
      expect(scrim.style.opacity).toBe('');

      // 2. Drag past commit threshold -> animates out to 390px, then fires onBack (unmounting Child) & clears styles
      phases.length = 0;
      act(() => {
        surface.dispatchEvent(makeTouchEvent('touchstart', 40, 200));
        vi.advanceTimersByTime(16);
        surface.dispatchEvent(makeTouchEvent('touchmove', 56, 200)); // locks at x=56
        vi.advanceTimersByTime(300);
        surface.dispatchEvent(makeTouchEvent('touchmove', 256, 200)); // offset 200, totalDx 216
        vi.advanceTimersByTime(150);
        surface.dispatchEvent(makeTouchEvent('touchend', 256, 200));
      });
      expect(phases).toEqual(['dragging', 'committing']);
      expect(surface.style.transform).toBe('translate3d(390px, 0, 0)');
      expect(underlay.style.transform).toBe('translate3d(0, 0, 0)');
      expect(scrim.style.opacity).toBe('0');
      expect(onBackSpy).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(onBackSpy).toHaveBeenCalledTimes(1);
      expect(surface.style.transform).toBe('');
      expect(surface.style.willChange).toBe('');
      expect(underlay.style.transform).toBe('');
      expect(scrim.style.opacity).toBe('');

      act(() => root.unmount());
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the originally-mutated underlay and scrim DOM nodes when host getters switch mid-swipe', () => {
    vi.useFakeTimers();
    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
      const surface = document.createElement('div');
      const underlayA = document.createElement('div');
      const underlayB = document.createElement('div');
      const scrimA = document.createElement('div');
      const scrimB = document.createElement('div');
      vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
        width: 390,
        height: 844,
        top: 0,
        left: 0,
        right: 390,
        bottom: 844,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      document.body.append(underlayA, underlayB, scrimA, scrimB, surface);

      let activeUnderlay = underlayA;
      let activeScrim = scrimA;
      const host: SwipeBackHost = {
        getSurface: () => surface,
        getUnderlay: () => activeUnderlay,
        getScrim: () => activeScrim,
      };

      function Harness() {
        useSwipeBack({ target: surface, onBack: vi.fn(), host });
        return null;
      }

      const mountNode = document.createElement('div');
      document.body.appendChild(mountNode);
      const root: Root = createRoot(mountNode);
      act(() => root.render(React.createElement(Harness)));

      act(() => {
        surface.dispatchEvent(makeTouchEvent('touchstart', 40, 200));
        vi.advanceTimersByTime(16);
        surface.dispatchEvent(makeTouchEvent('touchmove', 56, 200));
      });
      expect(underlayA.style.transform).not.toBe('');
      expect(scrimA.style.opacity).not.toBe('');

      // Host switches underlay/scrim mid-drag before release.
      activeUnderlay = underlayB;
      activeScrim = scrimB;
      act(() => {
        vi.advanceTimersByTime(16);
        surface.dispatchEvent(makeTouchEvent('touchmove', 90, 200));
        vi.advanceTimersByTime(200);
        surface.dispatchEvent(makeTouchEvent('touchend', 90, 200));
        vi.advanceTimersByTime(300);
      });

      expect(underlayA.style.transform).toBe('');
      expect(underlayA.style.willChange).toBe('');
      expect(underlayB.style.transform).toBe('');
      expect(scrimA.style.opacity).toBe('');
      expect(scrimB.style.opacity).toBe('');
      expect(surface.style.transform).toBe('');

      act(() => root.unmount());
    } finally {
      vi.useRealTimers();
    }
  });
});

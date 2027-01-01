// @vitest-environment happy-dom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleSummary, HotArticlesMode } from '../../shared/types';
import { HOT_ARTICLES_BOARD } from '../../shared/types';
import {
  HORIZONTAL_SWIPE_BOUNDARY_DAMPING,
  HORIZONTAL_SWIPE_BOUNDARY_MAX_OFFSET,
  HORIZONTAL_SWIPE_DAMPING,
  HORIZONTAL_SWIPE_EDGE_EXCLUSION_PX,
  HORIZONTAL_SWIPE_FLICK_DISTANCE,
  HORIZONTAL_SWIPE_MAX_OFFSET,
  HORIZONTAL_SWIPE_SNAP_BACK_MS,
  HORIZONTAL_SWIPE_TRIGGER_DISTANCE,
  computeHorizontalDragOffset,
  shouldIgnoreHorizontalSwipeTarget,
  shouldTriggerHorizontalSwipe,
  useHorizontalSwipe,
  useTabSlideAnimation,
  type UseHorizontalSwipeOptions,
  type UseHorizontalSwipeResult,
} from './useHorizontalSwipe';

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => false,
    getPlatform: () => 'web',
  },
  registerPlugin: () => ({}),
  SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT', Default: 'DEFAULT' },
  SystemBars: { setStyle: vi.fn(async () => {}) },
}));

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async () => ({ remove: async () => {} })),
  },
}));

vi.mock('./useBbsSession', () => {
  const snap = {
    status: 'logged_out' as const,
    statusText: '未登入',
    username: null,
    isAuthenticated: false,
    hasSavedCredentials: false,
    lastError: null,
  };
  return {
    useBbsSession: () => snap,
    useBbsSessionSelector: (selector: (s: unknown) => unknown) => selector(snap),
  };
});

vi.mock('../lib/hotThumbnailHydrator', () => ({
  getThumbCacheKey: (board: string, id: string) => `${board.toLowerCase()}:${id}`,
  hydrateHotThumbnails: () => () => {},
}));

import { AppStoreProvider } from '../store/useAppStore';
import { ArticleList, LONG_PRESS_DELAY_MS } from '../components/Articles/ArticleList';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function createTouchEvent(
  type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
  points: Array<{ x: number; y: number }>,
): Event {
  const evt = new Event(type, { bubbles: true, cancelable: true });
  const touchList = points.map((p) => ({ clientX: p.x, clientY: p.y }));
  Object.defineProperty(evt, 'touches', {
    value: type === 'touchend' || type === 'touchcancel' ? [] : touchList,
  });
  Object.defineProperty(evt, 'changedTouches', { value: touchList });
  return evt;
}

function dispatchSingleTouch(
  el: EventTarget,
  type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
  x: number,
  y: number,
): Event {
  const evt = createTouchEvent(type, [{ x, y }]);
  el.dispatchEvent(evt);
  return evt;
}

describe('horizontal swipe pure helpers', () => {
  it('triggers on distance >= 56px or fast flick >= 30px at >= 0.35 px/ms', () => {
    expect(shouldTriggerHorizontalSwipe(-HORIZONTAL_SWIPE_TRIGGER_DISTANCE, 400)).toBe('left');
    expect(shouldTriggerHorizontalSwipe(HORIZONTAL_SWIPE_TRIGGER_DISTANCE, 400)).toBe('right');
    expect(shouldTriggerHorizontalSwipe(-55, 400)).toBeNull();

    // Fast flick: 30px in 80ms = 0.375 px/ms >= 0.35
    expect(shouldTriggerHorizontalSwipe(-HORIZONTAL_SWIPE_FLICK_DISTANCE, 80)).toBe('left');
    expect(shouldTriggerHorizontalSwipe(35, 90)).toBe('right');

    // Too slow or too short
    expect(shouldTriggerHorizontalSwipe(-40, 200)).toBeNull(); // 0.20 px/ms
    expect(shouldTriggerHorizontalSwipe(-29, 20)).toBeNull(); // < 30px even if fast
    expect(shouldTriggerHorizontalSwipe(0, 100)).toBeNull();
  });

  it('computes damped finger-follow offset and 0.25x boundary rubber-banding within max bounds', () => {
    expect(computeHorizontalDragOffset(0, true, true)).toBe(0);
    expect(computeHorizontalDragOffset(-1, false, false)).toBe(0); // never returns -0
    expect(Object.is(computeHorizontalDragOffset(-1, false, false), 0)).toBe(true);

    // Normal swipe direction
    expect(computeHorizontalDragOffset(-40, true, true)).toBe(
      -Math.round(40 * HORIZONTAL_SWIPE_DAMPING),
    );
    expect(computeHorizontalDragOffset(40, true, true)).toBe(
      Math.round(40 * HORIZONTAL_SWIPE_DAMPING),
    );
    expect(computeHorizontalDragOffset(-300, true, true)).toBe(-HORIZONTAL_SWIPE_MAX_OFFSET);
    expect(computeHorizontalDragOffset(300, true, true)).toBe(HORIZONTAL_SWIPE_MAX_OFFSET);

    // At first/last boundary -> rubber-banded at 0.25x and tightly capped
    expect(computeHorizontalDragOffset(-80, false, true)).toBe(
      -Math.round(80 * HORIZONTAL_SWIPE_BOUNDARY_DAMPING),
    );
    expect(computeHorizontalDragOffset(80, true, false)).toBe(
      Math.round(80 * HORIZONTAL_SWIPE_BOUNDARY_DAMPING),
    );
    expect(computeHorizontalDragOffset(-400, false, true)).toBe(
      -HORIZONTAL_SWIPE_BOUNDARY_MAX_OFFSET,
    );
    expect(computeHorizontalDragOffset(400, true, false)).toBe(
      HORIZONTAL_SWIPE_BOUNDARY_MAX_OFFSET,
    );
  });

  it('ignores form controls, opt-out markers, and horizontally scrollable children but not truncated text', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const select = document.createElement('select');
    const noSwipeWrap = document.createElement('div');
    noSwipeWrap.setAttribute('data-no-swipe', 'true');
    const noSwipeChild = document.createElement('span');
    noSwipeWrap.appendChild(noSwipeChild);

    // Horizontally scrollable chip strip (overflow-x: auto + scrollWidth > clientWidth + 2)
    const chipStrip = document.createElement('div');
    chipStrip.style.overflowX = 'auto';
    Object.defineProperty(chipStrip, 'scrollWidth', { value: 600, configurable: true });
    Object.defineProperty(chipStrip, 'clientWidth', { value: 320, configurable: true });
    const chipBtn = document.createElement('button');
    chipStrip.appendChild(chipBtn);

    // Non-overflowing chip strip (scrollWidth === clientWidth)
    const shortStrip = document.createElement('div');
    shortStrip.style.overflowX = 'auto';
    Object.defineProperty(shortStrip, 'scrollWidth', { value: 320, configurable: true });
    Object.defineProperty(shortStrip, 'clientWidth', { value: 320, configurable: true });
    const shortBtn = document.createElement('button');
    shortStrip.appendChild(shortBtn);

    // ANSI 80-col table (.ptt-board-mode) overflowing horizontally
    const ansiBox = document.createElement('div');
    ansiBox.className = 'ptt-board-mode';
    Object.defineProperty(ansiBox, 'scrollWidth', { value: 800, configurable: true });
    Object.defineProperty(ansiBox, 'clientWidth', { value: 360, configurable: true });
    const ansiLine = document.createElement('span');
    ansiBox.appendChild(ansiLine);

    // Truncated text label (overflow-x: hidden + scrollWidth > clientWidth) -> must NOT block swipe!
    const truncatedTitle = document.createElement('span');
    truncatedTitle.style.overflowX = 'hidden';
    Object.defineProperty(truncatedTitle, 'scrollWidth', { value: 500, configurable: true });
    Object.defineProperty(truncatedTitle, 'clientWidth', { value: 200, configurable: true });

    // WebKit Text node inside [data-no-gesture="true"] and overflow-x: overlay scroller
    const noGestureWrap = document.createElement('div');
    noGestureWrap.setAttribute('data-no-gesture', 'true');
    const noGestureText = document.createTextNode('Opt-out text');
    noGestureWrap.appendChild(noGestureText);

    const overlayScroller = document.createElement('div');
    overlayScroller.style.overflowX = 'overlay';
    Object.defineProperty(overlayScroller, 'scrollWidth', { value: 640, configurable: true });
    Object.defineProperty(overlayScroller, 'clientWidth', { value: 320, configurable: true });
    const overlayText = document.createTextNode('Wide table');
    overlayScroller.appendChild(overlayText);

    container.append(
      input,
      textarea,
      select,
      noSwipeWrap,
      noGestureWrap,
      overlayScroller,
      chipStrip,
      shortStrip,
      ansiBox,
      truncatedTitle,
    );

    expect(shouldIgnoreHorizontalSwipeTarget(input, container)).toBe(true);
    expect(shouldIgnoreHorizontalSwipeTarget(textarea, container)).toBe(true);
    expect(shouldIgnoreHorizontalSwipeTarget(select, container)).toBe(true);
    expect(shouldIgnoreHorizontalSwipeTarget(noSwipeChild, container)).toBe(true);
    expect(shouldIgnoreHorizontalSwipeTarget(noGestureText, container)).toBe(true);
    expect(shouldIgnoreHorizontalSwipeTarget(overlayText, container)).toBe(true);
    expect(shouldIgnoreHorizontalSwipeTarget(chipBtn, container)).toBe(true);
    expect(shouldIgnoreHorizontalSwipeTarget(ansiLine, container)).toBe(true);

    expect(shouldIgnoreHorizontalSwipeTarget(shortBtn, container)).toBe(false);
    expect(shouldIgnoreHorizontalSwipeTarget(truncatedTitle, container)).toBe(false);

    container.remove();
  });
});

describe('useHorizontalSwipe hook', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  function mountHarness(
    initialOpts: Omit<UseHorizontalSwipeOptions, 'target'> = {},
    onRowClick?: () => void,
  ) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    const latest: { result: UseHorizontalSwipeResult | null; scrollEl: HTMLDivElement | null } = {
      result: null,
      scrollEl: null,
    };

    function Harness({ opts }: { opts: Omit<UseHorizontalSwipeOptions, 'target'> }) {
      const [el, setEl] = useState<HTMLDivElement | null>(null);
      latest.scrollEl = el;
      const swipe = useHorizontalSwipe({ target: el, ...opts });
      latest.result = swipe;
      return createElement(
        'div',
        { ref: setEl, 'data-testid': 'swipe-container' },
        createElement(
          'div',
          { style: swipe.swipeStyle, 'data-testid': 'swipe-content' },
          createElement(
            'button',
            { type: 'button', 'data-testid': 'row-btn', onClick: onRowClick },
            'Row',
          ),
          createElement('input', { type: 'text', 'data-testid': 'text-input' }),
          createElement(
            'div',
            {
              'data-testid': 'h-scroller',
              className: 'overflow-x-auto',
              style: { overflowX: 'auto' },
            },
            createElement('button', { type: 'button', 'data-testid': 'h-chip' }, 'Chip'),
          ),
        ),
      );
    }

    act(() => {
      root.render(createElement(Harness, { opts: initialOpts }));
    });

    return {
      container,
      latest,
      rerender(nextOpts: Omit<UseHorizontalSwipeOptions, 'target'>) {
        act(() => {
          root.render(createElement(Harness, { opts: nextOpts }));
        });
      },
      unmount() {
        act(() => {
          root.unmount();
        });
        container.remove();
      },
    };
  }

  it('triggers onSwipeLeft on full drag, tracks live dragOffset, and suppresses stray release click', () => {
    const onSwipeLeft = vi.fn();
    const onSwipeRight = vi.fn();
    const onRowClick = vi.fn();
    const h = mountHarness({ onSwipeLeft, onSwipeRight }, onRowClick);
    const rowBtn = h.container.querySelector('[data-testid="row-btn"]') as HTMLButtonElement;

    act(() => {
      dispatchSingleTouch(rowBtn, 'touchstart', 240, 200);
      vi.advanceTimersByTime(60);
      // Below 14px lock threshold -> not swiping yet
      const earlyMove = dispatchSingleTouch(rowBtn, 'touchmove', 230, 200);
      expect(earlyMove.defaultPrevented).toBe(false);
    });
    expect(h.latest.result?.isSwiping).toBe(false);
    expect(h.latest.result?.dragOffset).toBe(0);

    act(() => {
      vi.advanceTimersByTime(60);
      // Crosses 14px horizontal lock -> engages & calls preventDefault
      const move1 = dispatchSingleTouch(rowBtn, 'touchmove', 200, 202);
      expect(move1.defaultPrevented).toBe(true);
    });
    expect(h.latest.result?.isSwiping).toBe(true);
    expect(h.latest.result?.dragOffset).toBe(-Math.round(40 * HORIZONTAL_SWIPE_DAMPING));

    act(() => {
      vi.advanceTimersByTime(100);
      dispatchSingleTouch(rowBtn, 'touchmove', 160, 204); // dx = -80 >= 56
      dispatchSingleTouch(rowBtn, 'touchend', 160, 204);
    });

    expect(onSwipeLeft).toHaveBeenCalledTimes(1);
    expect(onSwipeRight).not.toHaveBeenCalled();
    expect(h.latest.result?.isSwiping).toBe(false);
    expect(h.latest.result?.dragOffset).toBe(0);
    expect(h.latest.result?.isSnappingBack).toBe(false);

    // Stray synthetic click immediately after swipe is swallowed
    act(() => {
      rowBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(onRowClick).not.toHaveBeenCalled();

    // Subsequent deliberate tap (new touchstart + click) works immediately
    act(() => {
      dispatchSingleTouch(rowBtn, 'touchstart', 150, 200);
      dispatchSingleTouch(rowBtn, 'touchend', 150, 200);
      rowBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(onRowClick).toHaveBeenCalledTimes(1);

    h.unmount();
  });

  it('triggers onSwipeRight on fast flick (>= 30px & >= 0.35 px/ms) and snaps back on slow short drag', () => {
    const onSwipeLeft = vi.fn();
    const onSwipeRight = vi.fn();
    const h = mountHarness({ onSwipeLeft, onSwipeRight });
    const el = h.latest.scrollEl!;

    // 1. Fast right flick: 36px in 70ms = 0.514 px/ms -> triggers onSwipeRight
    act(() => {
      dispatchSingleTouch(el, 'touchstart', 120, 200);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(el, 'touchmove', 156, 202);
      vi.advanceTimersByTime(30);
      dispatchSingleTouch(el, 'touchend', 156, 202);
    });
    expect(onSwipeRight).toHaveBeenCalledTimes(1);
    expect(onSwipeLeft).not.toHaveBeenCalled();

    // 2. Slow short drag: 36px in 300ms = 0.12 px/ms -> does NOT trigger, snaps back smoothly
    act(() => {
      dispatchSingleTouch(el, 'touchstart', 200, 200);
      vi.advanceTimersByTime(150);
      dispatchSingleTouch(el, 'touchmove', 164, 200);
      vi.advanceTimersByTime(150);
      dispatchSingleTouch(el, 'touchend', 164, 200);
    });
    expect(onSwipeLeft).not.toHaveBeenCalled();
    expect(h.latest.result?.isSwiping).toBe(false);
    expect(h.latest.result?.dragOffset).toBe(0);
    expect(h.latest.result?.isSnappingBack).toBe(true);
    expect(h.latest.result?.swipeStyle.transition).toContain(`${HORIZONTAL_SWIPE_SNAP_BACK_MS}ms`);

    act(() => {
      vi.advanceTimersByTime(HORIZONTAL_SWIPE_SNAP_BACK_MS + 10);
    });
    expect(h.latest.result?.isSnappingBack).toBe(false);
    expect(h.latest.result?.swipeStyle).toEqual({});

    h.unmount();
  });

  it('ignores right-swipes starting in the left-edge back-gesture zone (startX <= 28px)', () => {
    const onSwipeRight = vi.fn();
    const h = mountHarness({ onSwipeRight });
    const el = h.latest.scrollEl!;

    // Starting at x = 20 (<= 28) -> must be ignored so edge swipe-back wins
    act(() => {
      dispatchSingleTouch(el, 'touchstart', 20, 200);
      vi.advanceTimersByTime(30);
      const mv = dispatchSingleTouch(el, 'touchmove', 120, 200);
      expect(mv.defaultPrevented).toBe(false);
      dispatchSingleTouch(el, 'touchend', 120, 200);
    });
    expect(onSwipeRight).not.toHaveBeenCalled();
    expect(h.latest.result?.isSwiping).toBe(false);

    // Starting at exact boundary x = 28 -> also ignored
    act(() => {
      dispatchSingleTouch(el, 'touchstart', HORIZONTAL_SWIPE_EDGE_EXCLUSION_PX, 200);
      vi.advanceTimersByTime(30);
      dispatchSingleTouch(el, 'touchmove', 140, 200);
      dispatchSingleTouch(el, 'touchend', 140, 200);
    });
    expect(onSwipeRight).not.toHaveBeenCalled();

    // Starting at x = 29 (> 28) -> triggers normally
    act(() => {
      dispatchSingleTouch(el, 'touchstart', HORIZONTAL_SWIPE_EDGE_EXCLUSION_PX + 1, 200);
      vi.advanceTimersByTime(30);
      dispatchSingleTouch(el, 'touchmove', 140, 200);
      dispatchSingleTouch(el, 'touchend', 140, 200);
    });
    expect(onSwipeRight).toHaveBeenCalledTimes(1);

    h.unmount();
  });

  it('locks out horizontal swipe when vertical movement dominates first or event was already claimed', () => {
    const onSwipeLeft = vi.fn();
    const h = mountHarness({ onSwipeLeft });
    const el = h.latest.scrollEl!;

    // 1. Vertical scroll dominates first (|dy| >= 10 && |dy| > |dx|), then finger drifts horizontally
    act(() => {
      dispatchSingleTouch(el, 'touchstart', 250, 200);
      vi.advanceTimersByTime(20);
      const vMove = dispatchSingleTouch(el, 'touchmove', 248, 212); // dy = 12, dx = -2 -> vertical lock
      expect(vMove.defaultPrevented).toBe(false);
      vi.advanceTimersByTime(30);
      const hMoveAfter = dispatchSingleTouch(el, 'touchmove', 120, 214); // huge horizontal drift after vertical lock
      expect(hMoveAfter.defaultPrevented).toBe(false);
      dispatchSingleTouch(el, 'touchend', 120, 214);
    });
    expect(onSwipeLeft).not.toHaveBeenCalled();
    expect(h.latest.result?.isSwiping).toBe(false);

    // 2. Diagonal drag not meeting |dx| > |dy| * 1.45 stays unlocked
    act(() => {
      dispatchSingleTouch(el, 'touchstart', 250, 200);
      vi.advanceTimersByTime(20);
      // dx = -16, dy = 12 -> 16 <= 12 * 1.45 (17.4)
      const diag = dispatchSingleTouch(el, 'touchmove', 234, 212);
      expect(diag.defaultPrevented).toBe(false);
      dispatchSingleTouch(el, 'touchend', 234, 212);
    });
    expect(onSwipeLeft).not.toHaveBeenCalled();

    // 3. Another gesture (e.g. pull-to-refresh) already called preventDefault while undecided
    const ptrPretend = (ev: Event) => ev.preventDefault();
    el.addEventListener('touchmove', ptrPretend, { capture: true });
    act(() => {
      dispatchSingleTouch(el, 'touchstart', 250, 200);
      vi.advanceTimersByTime(20);
      dispatchSingleTouch(el, 'touchmove', 150, 200);
      dispatchSingleTouch(el, 'touchend', 150, 200);
    });
    el.removeEventListener('touchmove', ptrPretend, { capture: true });
    expect(onSwipeLeft).not.toHaveBeenCalled();

    h.unmount();
  });

  it('rubber-bands at 0.25x without firing callbacks at tab boundaries', () => {
    const onSwipeLeft = vi.fn();
    const onSwipeRight = vi.fn();
    const h = mountHarness({
      onSwipeLeft,
      onSwipeRight,
      canSwipeLeft: false,
      canSwipeRight: true,
    });
    const el = h.latest.scrollEl!;

    act(() => {
      dispatchSingleTouch(el, 'touchstart', 260, 200);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(el, 'touchmove', 160, 200); // dx = -100, boundary -> -25px
    });
    expect(h.latest.result?.isSwiping).toBe(true);
    expect(h.latest.result?.dragOffset).toBe(-25);

    act(() => {
      dispatchSingleTouch(el, 'touchend', 160, 200);
    });
    expect(onSwipeLeft).not.toHaveBeenCalled();
    expect(h.latest.result?.isSwiping).toBe(false);
    expect(h.latest.result?.dragOffset).toBe(0);
    expect(h.latest.result?.isSnappingBack).toBe(true);

    h.unmount();
  });

  it('ignores touches starting on form inputs or horizontally scrollable descendants, and respects enabled=false & touchcancel', () => {
    const onSwipeLeft = vi.fn();
    const h = mountHarness({ onSwipeLeft });
    const input = h.container.querySelector('[data-testid="text-input"]') as HTMLInputElement;
    const scroller = h.container.querySelector('[data-testid="h-scroller"]') as HTMLDivElement;
    const chip = h.container.querySelector('[data-testid="h-chip"]') as HTMLButtonElement;
    Object.defineProperty(scroller, 'scrollWidth', { value: 700, configurable: true });
    Object.defineProperty(scroller, 'clientWidth', { value: 320, configurable: true });

    // Input touch ignored
    act(() => {
      dispatchSingleTouch(input, 'touchstart', 250, 200);
      dispatchSingleTouch(input, 'touchmove', 150, 200);
      dispatchSingleTouch(input, 'touchend', 150, 200);
    });
    expect(onSwipeLeft).not.toHaveBeenCalled();

    // Horizontally scrollable child touch ignored
    act(() => {
      dispatchSingleTouch(chip, 'touchstart', 250, 200);
      dispatchSingleTouch(chip, 'touchmove', 150, 200);
      dispatchSingleTouch(chip, 'touchend', 150, 200);
    });
    expect(onSwipeLeft).not.toHaveBeenCalled();

    // touchcancel resets without firing callback
    const el = h.latest.scrollEl!;
    act(() => {
      dispatchSingleTouch(el, 'touchstart', 250, 200);
      dispatchSingleTouch(el, 'touchmove', 150, 200);
      dispatchSingleTouch(el, 'touchcancel', 150, 200);
    });
    expect(onSwipeLeft).not.toHaveBeenCalled();
    expect(h.latest.result?.isSwiping).toBe(false);
    expect(h.latest.result?.dragOffset).toBe(0);

    // Multi-touch ignored
    act(() => {
      el.dispatchEvent(
        createTouchEvent('touchstart', [
          { x: 250, y: 200 },
          { x: 100, y: 200 },
        ]),
      );
      el.dispatchEvent(
        createTouchEvent('touchmove', [
          { x: 150, y: 200 },
          { x: 50, y: 200 },
        ]),
      );
      el.dispatchEvent(createTouchEvent('touchend', [{ x: 150, y: 200 }]));
    });
    expect(onSwipeLeft).not.toHaveBeenCalled();

    // enabled = false disables swipe
    h.rerender({ onSwipeLeft, enabled: false });
    act(() => {
      dispatchSingleTouch(el, 'touchstart', 250, 200);
      dispatchSingleTouch(el, 'touchmove', 150, 200);
      dispatchSingleTouch(el, 'touchend', 150, 200);
    });
    expect(onSwipeLeft).not.toHaveBeenCalled();

    h.unmount();
  });
});

describe('useTabSlideAnimation hook', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('tracks left/right directional slides without initial-mount animation and increments slideKey on consecutive same-direction switches', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    let latest = { direction: null as 'left' | 'right' | null, className: '', slideKey: 0 };

    function Probe({ index, enabled = true }: { index: number; enabled?: boolean }) {
      latest = useTabSlideAnimation(index, enabled);
      return createElement('div');
    }

    act(() => {
      root.render(createElement(Probe, { index: 0, enabled: true }));
    });
    expect(latest).toEqual({ direction: null, className: '', slideKey: 0 });

    // 0 -> 1 (next tab -> slide left)
    act(() => {
      root.render(createElement(Probe, { index: 1, enabled: true }));
    });
    expect(latest).toEqual({ direction: 'left', className: 'animate-tab-slide-left', slideKey: 1 });

    // 1 -> 2 (consecutive same direction -> slideKey increments so CSS animation replays)
    act(() => {
      root.render(createElement(Probe, { index: 2, enabled: true }));
    });
    expect(latest).toEqual({ direction: 'left', className: 'animate-tab-slide-left', slideKey: 2 });

    // 2 -> 1 (prev tab -> slide right)
    act(() => {
      root.render(createElement(Probe, { index: 1, enabled: true }));
    });
    expect(latest).toEqual({ direction: 'right', className: 'animate-tab-slide-right', slideKey: 3 });

    // Disabling clears direction; re-enabling establishes baseline without bogus slide
    act(() => {
      root.render(createElement(Probe, { index: 1, enabled: false }));
    });
    expect(latest.direction).toBeNull();
    expect(latest.className).toBe('');

    act(() => {
      root.render(createElement(Probe, { index: 0, enabled: true }));
    });
    expect(latest.direction).toBeNull();
    expect(latest.className).toBe('');

    act(() => {
      root.unmount();
    });
    container.remove();
  });
});

describe('ArticleList Hot Articles horizontal swipe & slide animation integration', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T12:00:00Z'));
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  const sampleHotArticle: ArticleSummary = {
    id: 'M.1735280000.A.123',
    board: 'Gossiping',
    title: '[問卦] 熱門滑動切換測試文章',
    category: '問卦',
    cleanTitle: '[問卦] 熱門滑動切換測試文章',
    isReply: false,
    author: 'tester',
    date: '12/27',
    pushRaw: '爆',
    pushScore: 100,
    url: 'https://www.ptt.cc/bbs/Gossiping/M.1735280000.A.123.html',
    aid: '#1dR00000',
    isPinned: false,
    isDeleted: false,
  };

  function mountHotArticleList(
    initialMode: HotArticlesMode = 'favorites',
    isHotFeed = true,
    extraProps: {
      articles?: ArticleSummary[];
      onOpenBoardsDrawer?: () => void;
      canSwipeBackToBoards?: boolean;
    } = {},
  ) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const onHotModeChange = vi.fn<(mode: HotArticlesMode) => void>();
    const onSelectArticle = vi.fn();

    function Wrapper() {
      const [mode, setMode] = useState<HotArticlesMode>(initialMode);
      return createElement(
        AppStoreProvider,
        null,
        createElement(ArticleList, {
          board: isHotFeed ? HOT_ARTICLES_BOARD : 'Stock',
          articles: extraProps.articles ?? [sampleHotArticle],
          pinnedArticles: [],
          selectedArticleKey: null,
          loading: false,
          loadingMore: false,
          error: null,
          requiresOver18: false,
          activeQuery: '',
          hasMore: false,
          isHotFeed,
          hotMode: mode,
          canSwipeBackToBoards: extraProps.canSwipeBackToBoards,
          onOpenBoardsDrawer: extraProps.onOpenBoardsDrawer,
          onHotModeChange: (next) => {
            onHotModeChange(next);
            setMode(next);
          },
          onSelectArticle,
          onRefresh: () => {},
          onLoadMore: () => {},
          onSearch: () => {},
          onConfirmOver18: () => {},
        }),
      );
    }

    act(() => {
      root.render(createElement(Wrapper));
    });

    return {
      container,
      onHotModeChange,
      onSelectArticle,
      unmount() {
        act(() => {
          root.unmount();
        });
        container.remove();
      },
    };
  }

  it('defaults to 我的最愛 first and switches 我的最愛 ⇄ 全站 via horizontal swipe & pills', () => {
    const multiBoardArticles: ArticleSummary[] = [
      sampleHotArticle,
      {
        ...sampleHotArticle,
        id: 'M.1735280001.A.124',
        board: 'NBA',
        title: '[情報] NBA 最愛熱門文章',
      },
      {
        ...sampleHotArticle,
        id: 'M.1735280002.A.125',
        board: 'KoreaStar',
        title: '[閒聊] 非最愛熱門看板文章',
      },
    ];
    const { container, onHotModeChange, onSelectArticle, unmount } = mountHotArticleList(
      'favorites',
      true,
      { articles: multiBoardArticles },
    );

    // Old redundant segmented tabs are removed
    const allButtonTexts = Array.from(container.querySelectorAll('button')).map((b) =>
      b.textContent?.trim(),
    );
    expect(allButtonTexts).not.toContain('全站熱門');
    expect(allButtonTexts).not.toContain('最愛熱門');

    // Filter strip puts 我的最愛 FIRST, 全站 SECOND, and 分區 | 混搭 on the right
    const filterStrip = container.querySelector('[data-testid="hot-filter-strip"]') as HTMLElement;
    const stripButtons = Array.from(filterStrip.querySelectorAll('button'));
    expect(stripButtons.map((b) => b.textContent?.trim())).toEqual([
      '我的最愛',
      '全站',
      '分區',
      '混搭',
    ]);
    expect(stripButtons[0].getAttribute('aria-pressed')).toBe('true');
    expect(stripButtons[1].getAttribute('aria-pressed')).toBe('false');
    expect(stripButtons[2].getAttribute('aria-pressed')).toBe('true');
    expect(stripButtons[3].getAttribute('aria-pressed')).toBe('false');

    // Initial 我的最愛 landing screen filters out non-favorite KoreaStar instantaneously
    expect(container.textContent).not.toContain('非最愛熱門看板文章');

    const getRow = () =>
      Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('熱門滑動切換測試文章'),
      )!;
    const getSlideEl = () => container.querySelector('[data-hot-tab-slide]') as HTMLElement;

    expect(getSlideEl().getAttribute('data-hot-tab-slide')).toBe('none');
    expect(getSlideEl().className).toBe('');

    // Swiping right on 我的最愛 (first/leftmost boundary) does NOT call onHotModeChange
    act(() => {
      const r0 = getRow();
      dispatchSingleTouch(r0, 'touchstart', 80, 220);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(r0, 'touchmove', 190, 220);
      dispatchSingleTouch(r0, 'touchend', 190, 220);
    });
    expect(onHotModeChange).not.toHaveBeenCalled();

    // 1. Swiping left on 我的最愛 switches favorites -> all without firing row click or action dialog
    const nbaRow = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('NBA 最愛熱門文章'),
    )!;
    act(() => {
      dispatchSingleTouch(nbaRow, 'touchstart', 260, 220);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(nbaRow, 'touchmove', 170, 222); // dx = -90
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(nbaRow, 'touchend', 170, 222);
      nbaRow.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(LONG_PRESS_DELAY_MS + 100);
    });

    expect(onHotModeChange).toHaveBeenCalledWith('all');
    expect(onSelectArticle).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(getSlideEl().className).toContain('animate-tab-slide-left');
    // 全站 view reveals non-favorite KoreaStar immediately
    expect(container.textContent).toContain('非最愛熱門看板文章');

    // 2. Swiping left again on 全站 (last/rightmost boundary) does NOT call onHotModeChange
    onHotModeChange.mockClear();
    const rowInAll = getRow();
    act(() => {
      dispatchSingleTouch(rowInAll, 'touchstart', 260, 220);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(rowInAll, 'touchmove', 150, 220);
      dispatchSingleTouch(rowInAll, 'touchend', 150, 220);
    });
    expect(onHotModeChange).not.toHaveBeenCalled();

    // 3. Right-swipe from left edge (x = 18 <= 28) on 全站 is ignored
    act(() => {
      dispatchSingleTouch(rowInAll, 'touchstart', 18, 220);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(rowInAll, 'touchmove', 150, 220);
      dispatchSingleTouch(rowInAll, 'touchend', 150, 220);
    });
    expect(onHotModeChange).not.toHaveBeenCalled();

    // 4. Right-swipe from x = 80 on 全站 switches all -> favorites with animate-tab-slide-right
    act(() => {
      dispatchSingleTouch(rowInAll, 'touchstart', 80, 220);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(rowInAll, 'touchmove', 180, 220);
      dispatchSingleTouch(rowInAll, 'touchend', 180, 220);
    });
    expect(onHotModeChange).toHaveBeenCalledWith('favorites');
    expect(getSlideEl().className).toContain('animate-tab-slide-right');
    expect(container.textContent).not.toContain('非最愛熱門看板文章');

    // 5. Clicking 全站 pill triggers smooth directional slide-left; clicking 我的最愛 triggers slide-right
    const allPill = Array.from(filterStrip.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '全站',
    )!;
    act(() => {
      allPill.click();
    });
    expect(getSlideEl().className).toContain('animate-tab-slide-left');

    const favPill = Array.from(filterStrip.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('我的最愛'),
    )!;
    act(() => {
      favPill.click();
    });
    expect(getSlideEl().className).toContain('animate-tab-slide-right');

    unmount();
  });

  it('falls back cleanly to 全站 when user has 0 favorites and offers 1-tap 改看全站熱門 CTA when favorites have 0 matches', () => {
    const nonFavOnly: ArticleSummary[] = [
      {
        ...sampleHotArticle,
        id: 'M.1735280009.A.999',
        board: 'KoreaStar',
        title: '[閒聊] 僅非最愛看板有熱文',
      },
    ];

    // 1. User has favorites (default), but none match -> offers 1-tap 改看全站熱門 CTA
    const withEmptyMatches = mountHotArticleList('favorites', true, { articles: nonFavOnly });
    const switchAllBtn = Array.from(withEmptyMatches.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '改看全站熱門',
    )!;
    expect(switchAllBtn).toBeTruthy();
    act(() => {
      switchAllBtn.click();
    });
    expect(withEmptyMatches.onHotModeChange).toHaveBeenCalledWith('all');
    expect(withEmptyMatches.container.textContent).toContain('僅非最愛看板有熱文');
    withEmptyMatches.unmount();

    // 2. User has 0 favorites -> falls back cleanly to 全站 and hides empty 我的最愛 pill
    window.localStorage.setItem('minptt_state_v1', JSON.stringify({ favorites: [] }));
    const zeroFavs = mountHotArticleList('favorites', true, { articles: nonFavOnly });
    const strip = zeroFavs.container.querySelector('[data-testid="hot-filter-strip"]') as HTMLElement;
    expect(strip.textContent).not.toContain('我的最愛');
    expect(strip.textContent).toContain('全站');
    expect(zeroFavs.container.textContent).toContain('僅非最愛看板有熱文');
    zeroFavs.unmount();
  });

  it('streamlines hot-filter-strip to mode pills + 分區 | 混搭 toggle (zero board filter chips) and preserves horizontal swipe across both layouts', () => {
    const boardNames = [
      'Gossiping',
      'Stock',
      'NBA',
      'C_Chat',
      'Baseball',
      'HatePolitics',
      'KoreaStar',
      'Boy-Girl',
    ];
    const articles: ArticleSummary[] = boardNames.flatMap((bName, bIdx) =>
      Array.from({ length: boardNames.length - bIdx }, (_, i) => ({
        ...sampleHotArticle,
        id: `M.${1735280000 - bIdx * 100 - i}.A.${String(bIdx * 10 + i).padStart(3, '0')}`,
        board: bName,
        title: `[討論] ${bName} 文章 #${i}`,
      })),
    );

    const { container, onHotModeChange, unmount } = mountHotArticleList('all', true, { articles });

    // Streamlined Row 2 has zero board filter pills or 依看板 picker
    const strip = container.querySelector('[data-testid="hot-filter-strip"]') as HTMLElement;
    expect(strip).not.toBeNull();
    expect(strip.className).not.toContain('overflow-x-auto');
    expect(container.querySelectorAll('[data-quick-hot-board]').length).toBe(0);
    expect(strip.textContent).not.toContain('依看板');
    expect(Array.from(strip.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual([
      '我的最愛',
      '全站',
      '分區',
      '混搭',
    ]);

    // Defaults to 分區 grouped board sections without redundant row board badges
    expect(container.querySelectorAll('[data-testid^="hot-board-section-"]').length).toBe(8);
    expect(container.querySelectorAll('[data-testid="article-row-board-badge"]').length).toBe(0);

    // Switch to 混搭 flat list -> shows board badges and still supports right-swipe 全站 -> 我的最愛
    const toggle = container.querySelector('[data-testid="hot-layout-toggle"]')!;
    const mixedBtn = Array.from(toggle.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === '混搭',
    )!;
    act(() => {
      mixedBtn.click();
    });

    expect(container.querySelectorAll('[data-testid^="hot-board-section-"]').length).toBe(0);
    expect(container.querySelectorAll('[data-testid="article-row-board-badge"]').length).toBe(
      articles.length,
    );

    const rowInMixed = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Gossiping 文章 #0'),
    )!;
    act(() => {
      dispatchSingleTouch(rowInMixed, 'touchstart', 80, 220);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(rowInMixed, 'touchmove', 190, 220);
      dispatchSingleTouch(rowInMixed, 'touchend', 190, 220);
    });
    expect(onHotModeChange).toHaveBeenCalledWith('favorites');

    unmount();
  });

  it('does not enable hot-tab swipe on regular board views (isHotFeed = false)', () => {
    const { container, onHotModeChange, unmount } = mountHotArticleList('all', false);
    const row = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('熱門滑動切換測試文章'),
    )!;

    act(() => {
      dispatchSingleTouch(row, 'touchstart', 260, 220);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(row, 'touchmove', 140, 220);
      dispatchSingleTouch(row, 'touchend', 140, 220);
    });

    expect(onHotModeChange).not.toHaveBeenCalled();
    expect(container.querySelector('[data-hot-tab-slide]')).toBeNull();

    unmount();
  });

  it('supports right-swipe back to Boards list on regular mobile boards (left edge x=10 & mid-screen x=120) without hijacking category chips or desktop split-pane', () => {
    const onOpenBoardsDrawer = vi.fn();
    const { container, onSelectArticle, unmount } = mountHotArticleList('all', false, {
      onOpenBoardsDrawer,
      canSwipeBackToBoards: true,
    });

    const row = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('熱門滑動切換測試文章'),
    )!;
    expect(row).toBeTruthy();

    // 1. Left-edge right-swipe (x = 10 -> 110) invokes onOpenBoardsDrawer once
    act(() => {
      dispatchSingleTouch(row, 'touchstart', 10, 240);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(row, 'touchmove', 110, 242);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(row, 'touchend', 110, 242);
      row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(LONG_PRESS_DELAY_MS + 100);
    });
    expect(onOpenBoardsDrawer).toHaveBeenCalledTimes(1);
    expect(onSelectArticle).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')).toBeNull();

    // 2. Mid-screen right-swipe (x = 120 -> 220) ALSO invokes onOpenBoardsDrawer once
    onOpenBoardsDrawer.mockClear();
    act(() => {
      dispatchSingleTouch(row, 'touchstart', 120, 240);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(row, 'touchmove', 220, 244);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(row, 'touchend', 220, 244);
    });
    expect(onOpenBoardsDrawer).toHaveBeenCalledTimes(1);

    // 3. Left-swipe on a regular board does NOT invoke onOpenBoardsDrawer or rubber-band the pane
    const rootPane = container.firstElementChild as HTMLElement;
    expect(container.querySelector('[data-swipe-drag-container="true"]')).toBeNull();
    onOpenBoardsDrawer.mockClear();
    act(() => {
      dispatchSingleTouch(row, 'touchstart', 260, 240);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(row, 'touchmove', 140, 240);
    });
    expect(rootPane.style.transform).toBe('');
    act(() => {
      dispatchSingleTouch(row, 'touchend', 140, 240);
    });
    expect(onOpenBoardsDrawer).not.toHaveBeenCalled();

    // 3b. Mid-drag right translates the entire board pane (including header) with no floating 「看板」 pill
    vi.spyOn(rootPane, 'getBoundingClientRect').mockReturnValue({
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
    act(() => {
      dispatchSingleTouch(row, 'touchstart', 80, 240);
      vi.advanceTimersByTime(16);
      dispatchSingleTouch(row, 'touchmove', 96, 240); // lock at x=96
      vi.advanceTimersByTime(16);
      dispatchSingleTouch(row, 'touchmove', 166, 240); // offset 70px
    });
    expect(rootPane.style.transform).toBe('translate3d(70px, 0, 0)');
    expect(
      Array.from(container.querySelectorAll('[aria-hidden="true"]')).some(
        (el) => el.textContent?.trim() === '看板',
      ),
    ).toBe(false);
    act(() => {
      vi.advanceTimersByTime(200);
      dispatchSingleTouch(row, 'touchend', 166, 240);
      vi.advanceTimersByTime(300);
    });
    expect(rootPane.style.transform).toBe('');

    // 4. Right-swipe starting on the horizontally scrollable category chip bar is IGNORED
    const chipStrip = container.querySelector('[data-testid="board-category-strip"]') as HTMLDivElement;
    expect(chipStrip).not.toBeNull();
    Object.defineProperty(chipStrip, 'scrollWidth', { value: 640, configurable: true });
    Object.defineProperty(chipStrip, 'clientWidth', { value: 320, configurable: true });
    const chipBtn = chipStrip.querySelector('button') as HTMLButtonElement;

    act(() => {
      dispatchSingleTouch(chipBtn, 'touchstart', 120, 100);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(chipBtn, 'touchmove', 240, 100);
      dispatchSingleTouch(chipBtn, 'touchend', 240, 100);
    });
    expect(onOpenBoardsDrawer).not.toHaveBeenCalled();

    unmount();

    // 5. Desktop split-pane (canSwipeBackToBoards = false) does NOT swipe-back
    const desktopOnOpenBoards = vi.fn();
    const desktop = mountHotArticleList('all', false, {
      onOpenBoardsDrawer: desktopOnOpenBoards,
      canSwipeBackToBoards: false,
    });
    const desktopRow = Array.from(desktop.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('熱門滑動切換測試文章'),
    )!;
    act(() => {
      dispatchSingleTouch(desktopRow, 'touchstart', 120, 240);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(desktopRow, 'touchmove', 240, 240);
      dispatchSingleTouch(desktopRow, 'touchend', 240, 240);
    });
    expect(desktopOnOpenBoards).not.toHaveBeenCalled();
    desktop.unmount();
  });
});

describe('useHorizontalSwipe right-edge exclusion, unbound direction yield & zero-rerender drag', () => {
  const originalInnerWidth = window.innerWidth;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true, writable: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(window, 'innerWidth', {
      value: originalInnerWidth,
      configurable: true,
      writable: true,
    });
    document.body.innerHTML = '';
  });

  function mountImperative(
    initialOpts: Omit<UseHorizontalSwipeOptions, 'target'>,
  ) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    let renderCount = 0;

    function Harness({ opts }: { opts: Omit<UseHorizontalSwipeOptions, 'target'> }) {
      renderCount += 1;
      const [el, setEl] = useState<HTMLDivElement | null>(null);
      useHorizontalSwipe({ target: el, ...opts });
      return createElement('div', { ref: setEl, 'data-testid': 'imp-target' });
    }

    act(() => {
      root.render(createElement(Harness, { opts: initialOpts }));
    });
    const el = container.querySelector('[data-testid="imp-target"]') as HTMLDivElement;
    return {
      el,
      getRenderCount: () => renderCount,
      resetRenderCount: () => {
        renderCount = 0;
      },
      rerender: (opts: Omit<UseHorizontalSwipeOptions, 'target'>) => {
        act(() => {
          root.render(createElement(Harness, { opts }));
        });
      },
      unmount: () => {
        act(() => root.unmount());
        container.remove();
      },
    };
  }

  it('ignores left-swipe starting inside rightEdgeExclusionPx and triggers from inner screen with 0 React re-renders', () => {
    const onSwipeLeft = vi.fn();
    const onDragMove = vi.fn();
    const onDragEnd = vi.fn();
    const h = mountImperative({
      onSwipeLeft,
      canSwipeLeft: true,
      canSwipeRight: false,
      rightEdgeExclusionPx: 36,
      ignoreUnboundDirections: true,
      trackReactState: false,
      onDragMove,
      onDragEnd,
    });
    h.resetRenderCount();

    // 1. Inside far-right 36px OS edge (x = 370 -> 260): ignored
    act(() => {
      dispatchSingleTouch(h.el, 'touchstart', 370, 200);
      vi.advanceTimersByTime(30);
      dispatchSingleTouch(h.el, 'touchmove', 260, 200);
      dispatchSingleTouch(h.el, 'touchend', 260, 200);
    });
    expect(onSwipeLeft).not.toHaveBeenCalled();
    expect(onDragMove).not.toHaveBeenCalled();
    expect(h.getRenderCount()).toBe(0);

    // 2. Inner screen (x = 320 -> 240): streams imperative updates & arms without a single React re-render
    act(() => {
      dispatchSingleTouch(h.el, 'touchstart', 320, 200);
      vi.advanceTimersByTime(40);
      dispatchSingleTouch(h.el, 'touchmove', 290, 200); // dx = -30 (unarmed)
      vi.advanceTimersByTime(60);
      dispatchSingleTouch(h.el, 'touchmove', 250, 200); // dx = -70 (armed)
      dispatchSingleTouch(h.el, 'touchend', 250, 200);
    });
    expect(h.getRenderCount()).toBe(0);
    expect(onDragMove).toHaveBeenNthCalledWith(1, -30, false, 'left');
    expect(onDragMove).toHaveBeenNthCalledWith(2, -70, true, 'left');
    expect(onDragEnd).toHaveBeenCalledWith(true, 'left');
    expect(onSwipeLeft).toHaveBeenCalledTimes(1);

    h.unmount();
  });

  it('yields unbound right-swipe without calling preventDefault so parent useSwipeBack can handle it', () => {
    const onSwipeLeft = vi.fn();
    const onDragMove = vi.fn();
    const h = mountImperative({
      onSwipeLeft,
      ignoreUnboundDirections: true,
      trackReactState: false,
      onDragMove,
    });

    let movePrevented = false;
    act(() => {
      dispatchSingleTouch(h.el, 'touchstart', 120, 200);
      vi.advanceTimersByTime(30);
      const ev = new Event('touchmove', { bubbles: true, cancelable: true }) as TouchEvent;
      Object.defineProperty(ev, 'touches', { value: [{ clientX: 200, clientY: 200 }] });
      h.el.dispatchEvent(ev);
      movePrevented = ev.defaultPrevented;
      dispatchSingleTouch(h.el, 'touchend', 200, 200);
    });

    expect(movePrevented).toBe(false);
    expect(onDragMove).not.toHaveBeenCalled();
    expect(onSwipeLeft).not.toHaveBeenCalled();
    h.unmount();
  });

  it('calls onDragEnd(false, null) when disabled mid-drag and ignores active text selections', () => {
    const onSwipeLeft = vi.fn();
    const onDragEnd = vi.fn();
    const baseOpts: Omit<UseHorizontalSwipeOptions, 'target'> = {
      onSwipeLeft,
      ignoreUnboundDirections: true,
      ignoreWhenTextSelected: true,
      trackReactState: false,
      onDragEnd,
      enabled: true,
    };
    const h = mountImperative(baseOpts);

    act(() => {
      dispatchSingleTouch(h.el, 'touchstart', 300, 200);
      dispatchSingleTouch(h.el, 'touchmove', 260, 200);
    });
    h.rerender({ ...baseOpts, enabled: false });
    expect(onDragEnd).toHaveBeenCalledWith(false, null);

    onDragEnd.mockClear();
    h.rerender({ ...baseOpts, enabled: true });
    const selSpy = vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: false,
      toString: () => 'selected text',
    } as Selection);
    act(() => {
      dispatchSingleTouch(h.el, 'touchstart', 300, 200);
      dispatchSingleTouch(h.el, 'touchmove', 200, 200);
      dispatchSingleTouch(h.el, 'touchend', 200, 200);
    });
    selSpy.mockRestore();
    expect(onSwipeLeft).not.toHaveBeenCalled();
    expect(onDragEnd).not.toHaveBeenCalled();

    h.unmount();
  });

  it('yields at dx=+12 on unbound right direction so same-frame reversal to left cannot dual-lock', () => {
    const onSwipeLeft = vi.fn();
    const onDragMove = vi.fn();
    const h = mountImperative({
      onSwipeLeft,
      ignoreUnboundDirections: true,
      trackReactState: false,
      onDragMove,
    });

    act(() => {
      dispatchSingleTouch(h.el, 'touchstart', 120, 200);
      vi.advanceTimersByTime(16);
      dispatchSingleTouch(h.el, 'touchmove', 132, 200); // dx = +12 (useSwipeBack lock threshold)
      dispatchSingleTouch(h.el, 'touchmove', 40, 200); // dx = -80 same-frame reversal
      dispatchSingleTouch(h.el, 'touchend', 40, 200);
    });

    expect(onDragMove).not.toHaveBeenCalled();
    expect(onSwipeLeft).not.toHaveBeenCalled();
    h.unmount();
  });

  it('cleans up dropped touchend on next touchstart, blur, and visibilitychange in imperative mode', () => {
    const onDragEnd = vi.fn();
    const h = mountImperative({
      onSwipeLeft: vi.fn(),
      ignoreUnboundDirections: true,
      trackReactState: false,
      onDragEnd,
    });

    // 1. Dropped touchend followed by a fresh touchstart
    act(() => {
      dispatchSingleTouch(h.el, 'touchstart', 300, 200);
      dispatchSingleTouch(h.el, 'touchmove', 260, 200);
      dispatchSingleTouch(h.el, 'touchstart', 280, 200);
    });
    expect(onDragEnd).toHaveBeenCalledTimes(1);
    expect(onDragEnd).toHaveBeenLastCalledWith(false, 'left');

    // 2. Dropped touchend followed by window blur
    act(() => {
      dispatchSingleTouch(h.el, 'touchmove', 240, 200);
      window.dispatchEvent(new Event('blur'));
    });
    expect(onDragEnd).toHaveBeenCalledTimes(2);
    expect(onDragEnd).toHaveBeenLastCalledWith(false, 'left');

    // 3. Dropped touchend followed by document visibilitychange -> hidden
    const origVis = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    act(() => {
      dispatchSingleTouch(h.el, 'touchstart', 300, 200);
      dispatchSingleTouch(h.el, 'touchmove', 250, 200);
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    if (origVis) {
      Object.defineProperty(document, 'visibilityState', origVis);
    } else {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    }
    expect(onDragEnd).toHaveBeenCalledTimes(3);
    expect(onDragEnd).toHaveBeenLastCalledWith(false, 'left');
    h.unmount();
  });

  it('keeps the synthetic click guard armed when enabled flips false right after onSwipeLeft triggers', () => {
    const child = document.createElement('button');
    const onClick = vi.fn();
    child.addEventListener('click', onClick);

    const onSwipeLeft = vi.fn();
    const baseOpts: Omit<UseHorizontalSwipeOptions, 'target'> = {
      onSwipeLeft,
      ignoreUnboundDirections: true,
      trackReactState: false,
      enabled: true,
    };
    const h = mountImperative(baseOpts);
    h.el.appendChild(child);

    act(() => {
      dispatchSingleTouch(h.el, 'touchstart', 300, 200);
      vi.advanceTimersByTime(30);
      dispatchSingleTouch(h.el, 'touchmove', 220, 200);
      dispatchSingleTouch(h.el, 'touchend', 220, 200);
    });
    expect(onSwipeLeft).toHaveBeenCalledTimes(1);

    // Flip enabled -> false as when ThreadNavSheet opens synchronously
    h.rerender({ ...baseOpts, enabled: false });

    // Stray synthetic click inside target must still be swallowed
    act(() => {
      child.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(onClick).not.toHaveBeenCalled();

    // After 350ms guard window expires, clicks pass through again
    act(() => {
      vi.advanceTimersByTime(360);
      child.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(onClick).toHaveBeenCalledTimes(1);
    h.unmount();
  });
});

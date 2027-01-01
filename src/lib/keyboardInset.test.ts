// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installKeyboardInsetSync, useKeyboardOpen } from './keyboardInset';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

interface FakeVisualViewport extends EventTarget {
  height: number;
  offsetTop: number;
  offsetLeft?: number;
  scale?: number;
}

function createFakeVisualViewport(height: number, offsetTop = 0): FakeVisualViewport {
  const target = new EventTarget() as FakeVisualViewport;
  target.height = height;
  target.offsetTop = offsetTop;
  return target;
}

describe('installKeyboardInsetSync', () => {
  const originalInnerWidthDesc = Object.getOwnPropertyDescriptor(window, 'innerWidth');
  const originalInnerHeightDesc = Object.getOwnPropertyDescriptor(window, 'innerHeight');
  const originalVisualViewportDesc = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  const originalScrollTo = window.scrollTo;

  const setViewport = (innerHeight: number, vv: FakeVisualViewport | undefined) => {
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: innerHeight,
    });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      writable: true,
      value: vv,
    });
  };

  beforeEach(() => {
    document.documentElement.removeAttribute('data-native-keyboard');
    document.documentElement.removeAttribute('data-keyboard-open');
    document.documentElement.style.removeProperty('--keyboard-height');
  });

  afterEach(() => {
    document.documentElement.removeAttribute('data-native-keyboard');
    document.documentElement.removeAttribute('data-keyboard-open');
    document.documentElement.style.removeProperty('--keyboard-height');
    if (originalInnerWidthDesc) {
      Object.defineProperty(window, 'innerWidth', originalInnerWidthDesc);
    }
    if (originalInnerHeightDesc) {
      Object.defineProperty(window, 'innerHeight', originalInnerHeightDesc);
    }
    if (originalVisualViewportDesc) {
      Object.defineProperty(window, 'visualViewport', originalVisualViewportDesc);
    } else {
      delete (window as unknown as Record<string, unknown>).visualViewport;
    }
    window.scrollTo = originalScrollTo;
    document.body.innerHTML = '';
  });

  it('tracks visualViewport resize and scroll events and updates CSS vars/attributes', () => {
    const vv = createFakeVisualViewport(844, 0);
    const scrollToSpy = vi.fn();
    window.scrollTo = scrollToSpy;
    setViewport(844, vv);

    const cleanup = installKeyboardInsetSync();
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('0px');
    expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('false');

    // Keyboard opens (336px)
    vv.height = 508;
    vv.offsetTop = 0;
    vv.dispatchEvent(new Event('resize'));
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('336px');
    expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');

    // Scroll event with offsetTop shifts remaining inset & snaps window scroll back
    vv.height = 508;
    vv.offsetTop = 20;
    vv.dispatchEvent(new Event('scroll'));
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('316px');
    expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');
    expect(scrollToSpy).toHaveBeenCalledWith(0, 0);

    // Keyboard closes
    vv.height = 844;
    vv.offsetTop = 0;
    vv.dispatchEvent(new Event('resize'));
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('0px');
    expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('false');

    cleanup();
  });

  it('ignores sub-80px viewport changes (such as browser address bar resize)', () => {
    const vv = createFakeVisualViewport(844, 0);
    setViewport(844, vv);

    const cleanup = installKeyboardInsetSync();

    // 79px delta should be treated as 0 (not keyboard)
    vv.height = 765;
    vv.dispatchEvent(new Event('resize'));
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('0px');
    expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('false');

    // Exactly 80px delta triggers keyboard mode
    vv.height = 764;
    vv.dispatchEvent(new Event('resize'));
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('80px');
    expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');

    cleanup();
  });

  it('removes visualViewport listeners on cleanup', () => {
    const vv = createFakeVisualViewport(844, 0);
    setViewport(844, vv);

    const cleanup = installKeyboardInsetSync();
    cleanup();

    vv.height = 480;
    vv.dispatchEvent(new Event('resize'));
    vv.dispatchEvent(new Event('scroll'));
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('0px');
    expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('false');
  });

  it('defers --keyboard-height to native iOS while still snapping stray offsetTop scroll', () => {
    const vv = createFakeVisualViewport(844, 0);
    const scrollToSpy = vi.fn();
    window.scrollTo = scrollToSpy;
    setViewport(844, vv);

    document.documentElement.setAttribute('data-native-keyboard', 'ios');
    document.documentElement.style.setProperty('--keyboard-height', '346.0px');
    document.documentElement.setAttribute('data-keyboard-open', 'true');

    const cleanup = installKeyboardInsetSync();

    // VisualViewport resize must not clobber native iOS --keyboard-height or data-keyboard-open
    vv.height = 600;
    vv.offsetTop = 0;
    vv.dispatchEvent(new Event('resize'));
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('346.0px');
    expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');
    expect(scrollToSpy).not.toHaveBeenCalled();

    // Stray offsetTop > 0 snaps window back to (0, 0) without altering --keyboard-height
    vv.offsetTop = 44;
    vv.dispatchEvent(new Event('scroll'));
    expect(scrollToSpy).toHaveBeenCalledWith(0, 0);
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('346.0px');
    expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');

    cleanup();
  });

  it('useKeyboardOpen reacts to data-keyboard-open attribute changes', async () => {
    function Probe() {
      const open = useKeyboardOpen();
      return React.createElement('span', { 'data-testid': 'probe' }, open ? 'open' : 'closed');
    }

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    act(() => {
      root.render(React.createElement(Probe));
    });
    expect(container.textContent).toBe('closed');

    await act(async () => {
      document.documentElement.setAttribute('data-keyboard-open', 'true');
      await Promise.resolve();
    });
    expect(container.textContent).toBe('open');

    await act(async () => {
      document.documentElement.setAttribute('data-keyboard-open', 'false');
      await Promise.resolve();
    });
    expect(container.textContent).toBe('closed');

    act(() => root.unmount());
  });

  it('detects Android adjustResize layout-viewport shrink only while an editable input is focused', () => {
    const vv = createFakeVisualViewport(844, 0);
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
    setViewport(844, vv);

    const cleanup = installKeyboardInsetSync();

    // Shrink window WITHOUT focused input (e.g. desktop window resize) -> remains false
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 520 });
    vv.height = 520;
    window.dispatchEvent(new Event('resize'));
    expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('false');
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('0px');

    // Restore resting height, focus textarea, then shrink both innerHeight & vv.height (Android adjustResize)
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 });
    vv.height = 844;
    window.dispatchEvent(new Event('resize'));

    const ta = document.createElement('textarea');
    document.body.appendChild(ta);
    ta.focus();
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 500 });
    vv.height = 500;
    vv.dispatchEvent(new Event('resize'));
    expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');
    // No double subtraction when Android already resized the WebView
    expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('0px');

    // Keyboard closes -> returns to false
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 });
    vv.height = 844;
    vv.dispatchEvent(new Event('resize'));
    expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('false');

    cleanup();
  });

  it('snaps sub-80px visualViewport offsetTop and stray window/root scroll back to (0, 0) unless zoomed', () => {
    const vv = createFakeVisualViewport(915, 0);
    const scrollToSpy = vi.fn();
    window.scrollTo = scrollToSpy;
    const rafCallbacks: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    const cancelSpy = vi.fn();
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    window.cancelAnimationFrame = cancelSpy;
    setViewport(915, vv);

    const cleanup = installKeyboardInsetSync();
    try {
      // Sub-80px offsetTop (e.g. ~48px Pixel status-bar shift during IME resize) must still reset
      vv.height = 867;
      vv.offsetTop = 48;
      vv.dispatchEvent(new Event('scroll'));
      expect(scrollToSpy).toHaveBeenCalledTimes(1);
      expect(scrollToSpy).toHaveBeenCalledWith(0, 0);

      // Follow-up rAF resets once more if still offset (and does not loop infinitely)
      expect(rafCallbacks).toHaveLength(1);
      rafCallbacks.shift()!(16);
      expect(scrollToSpy).toHaveBeenCalledTimes(2);
      expect(rafCallbacks).toHaveLength(0);

      // window scroll with vv.offsetTop === 0 still snaps scrollTop back to 0
      vv.height = 915;
      vv.offsetTop = 0;
      document.documentElement.scrollTop = 36;
      document.body.scrollTop = 12;
      window.dispatchEvent(new Event('scroll'));
      expect(document.documentElement.scrollTop).toBe(0);
      expect(document.body.scrollTop).toBe(0);
      expect(scrollToSpy).toHaveBeenCalledTimes(3);

      // Pinch-zoomed viewport must not be snapped
      scrollToSpy.mockClear();
      vv.scale = 1.5;
      vv.offsetTop = 48;
      vv.dispatchEvent(new Event('scroll'));
      expect(scrollToSpy).not.toHaveBeenCalled();
    } finally {
      cleanup();
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
    }

    expect(cancelSpy).toHaveBeenCalled();

    // After cleanup, stray window scroll is no longer intercepted
    scrollToSpy.mockClear();
    document.documentElement.scrollTop = 20;
    window.dispatchEvent(new Event('scroll'));
    expect(scrollToSpy).not.toHaveBeenCalled();
    document.documentElement.scrollTop = 0;
  });

  it('ignores pinch-zoom visualViewport shrink so mobile-bottom-nav is not hidden while zoomed', () => {
    const vv = createFakeVisualViewport(844, 0);
    setViewport(844, vv);
    const cleanup = installKeyboardInsetSync();
    try {
      vv.scale = 1.5;
      vv.height = 562;
      vv.dispatchEvent(new Event('resize'));
      expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('0px');
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('false');

      // Zooming back to 1.0 with the same shrunk height reflects a real keyboard
      vv.scale = 1.0;
      vv.dispatchEvent(new Event('resize'));
      expect(document.documentElement.style.getPropertyValue('--keyboard-height')).toBe('282px');
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');
    } finally {
      cleanup();
    }
  });

  it('handles 600ms resizeSettleTimer fallback, refocus cancel, width-change reset, cleanup, and unmounted focused input', () => {
    vi.useFakeTimers();
    const vv = createFakeVisualViewport(844, 0);
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
    setViewport(844, vv);
    const cleanup = installKeyboardInsetSync();
    try {
      const input = document.createElement('input');
      document.body.appendChild(input);
      input.focus();

      // Android adjustResize shrinks both innerHeight & vv.height
      Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 500 });
      vv.height = 500;
      window.dispatchEvent(new Event('resize'));
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');

      // Blur while viewport stays shrunk (e.g. split-screen): stays true until 600ms
      input.blur();
      document.dispatchEvent(new Event('focusout'));
      vi.advanceTimersByTime(0);
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');

      vi.advanceTimersByTime(300);
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');

      // Re-focusing before 600ms cancels the settle timer
      input.focus();
      document.dispatchEvent(new Event('focusin'));
      vi.advanceTimersByTime(600);
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');

      // Removing a focused input without focusout self-heals on pointerdown + 600ms settle
      input.remove();
      document.dispatchEvent(new Event('pointerdown'));
      vi.advanceTimersByTime(599);
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');
      vi.advanceTimersByTime(1);
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('false');

      // Restoring height & changing width clears wasResizedByKeyboard immediately
      Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 });
      vv.height = 844;
      window.dispatchEvent(new Event('resize'));

      const input2 = document.createElement('input');
      document.body.appendChild(input2);
      input2.focus();
      Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 500 });
      vv.height = 500;
      window.dispatchEvent(new Event('resize'));
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');

      input2.blur();
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 844 });
      window.dispatchEvent(new Event('resize'));
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('false');

      // Recovery within < 80px clears wasResizedByKeyboard immediately
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 });
      vv.height = 844;
      window.dispatchEvent(new Event('resize'));
      input2.focus();
      Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 500 });
      vv.height = 500;
      window.dispatchEvent(new Event('resize'));
      input2.blur();
      Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 790 });
      vv.height = 790;
      window.dispatchEvent(new Event('resize'));
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('false');

      // Cleanup cancels pending focusOutTimer & resizeSettleTimer without mutating DOM
      Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 844 });
      vv.height = 844;
      window.dispatchEvent(new Event('resize'));
      input2.focus();
      Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: 500 });
      vv.height = 500;
      window.dispatchEvent(new Event('resize'));
      input2.blur();
      document.dispatchEvent(new Event('focusout'));
      vi.advanceTimersByTime(0);
      cleanup();
      vi.advanceTimersByTime(1000);
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it('useKeyboardOpen(false) does not observe mutations and resets to false when disabled', async () => {
    document.documentElement.setAttribute('data-keyboard-open', 'true');
    function Probe({ enabled }: { enabled: boolean }) {
      const open = useKeyboardOpen(enabled);
      return React.createElement('span', null, open ? 'open' : 'closed');
    }
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    act(() => root.render(React.createElement(Probe, { enabled: false })));
    expect(container.textContent).toBe('closed');

    act(() => root.render(React.createElement(Probe, { enabled: true })));
    expect(container.textContent).toBe('open');

    act(() => root.render(React.createElement(Probe, { enabled: false })));
    expect(container.textContent).toBe('closed');

    await act(async () => {
      document.documentElement.setAttribute('data-keyboard-open', 'false');
      await Promise.resolve();
      document.documentElement.setAttribute('data-keyboard-open', 'true');
      await Promise.resolve();
    });
    expect(container.textContent).toBe('closed');

    act(() => root.unmount());
  });
});

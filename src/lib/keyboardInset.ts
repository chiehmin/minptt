import { useEffect, useState } from 'react';

export const KEYBOARD_INSET_MIN_PX = 80;

export function readKeyboardOpenState(): boolean {
  if (typeof document === 'undefined') return false;
  return document.documentElement.getAttribute('data-keyboard-open') === 'true';
}

/**
 * React hook returning whether the software keyboard is currently open,
 * driven by `html[data-keyboard-open="true"]` (updated by the native iOS
 * bridge or the web `visualViewport` fallback).
 */
export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState<boolean>(readKeyboardOpenState);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const sync = () => {
      setOpen(root.getAttribute('data-keyboard-open') === 'true');
    };
    sync();

    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(sync);
    observer.observe(root, {
      attributes: true,
      attributeFilter: ['data-keyboard-open'],
    });
    return () => observer.disconnect();
  }, []);

  return open;
}

function isEditableElementFocused(): boolean {
  if (typeof document === 'undefined') return false;
  const active = document.activeElement as HTMLElement | null;
  if (!active) return false;
  const tag = active.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(active.isContentEditable);
}

/**
 * Syncs `--keyboard-height` and `data-keyboard-open` on `document.documentElement`
 * from `window.visualViewport` for iOS Safari PWA and mobile browsers, and also
 * detects Android `adjustResize` layout-viewport shrinkage (where `vv.height`
 * matches `window.innerHeight`, so `--keyboard-height` stays `0px` while
 * `data-keyboard-open` flips to `"true"` to clear redundant bottom safe-area gaps).
 *
 * When native iOS (`data-native-keyboard="ios"`) owns keyboard height updates
 * directly via UIKit notifications, this avoids mutating `--keyboard-height`
 * and only snaps stray viewport scroll offsets back to `(0, 0)`.
 */
export function installKeyboardInsetSync(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  const root = document.documentElement;
  const vv = window.visualViewport;
  let baselineWidth = window.innerWidth;
  let baselineHeight = window.innerHeight;
  let focusOutTimer: ReturnType<typeof setTimeout> | null = null;
  let scrollResetRaf: number | null = null;

  const resetViewportScroll = (scheduleFollowUp = true) => {
    if ((vv?.scale ?? 1) > 1.02) return;
    const hasStrayOffset =
      (vv != null && (vv.offsetTop > 0 || (vv.offsetLeft ?? 0) > 0)) ||
      (window.scrollY ?? 0) > 0 ||
      (window.scrollX ?? 0) > 0 ||
      root.scrollTop > 0 ||
      (document.body?.scrollTop ?? 0) > 0;
    if (!hasStrayOffset) return;
    if (root.scrollTop > 0) root.scrollTop = 0;
    if (document.body && document.body.scrollTop > 0) document.body.scrollTop = 0;
    window.scrollTo?.(0, 0);
    if (
      scheduleFollowUp &&
      scrollResetRaf === null &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      scrollResetRaf = window.requestAnimationFrame(() => {
        scrollResetRaf = null;
        resetViewportScroll(false);
      });
    }
  };

  const sync = (fromResize = false) => {
    if (root.getAttribute('data-native-keyboard') === 'ios') {
      resetViewportScroll();
      return;
    }

    const curWidth = window.innerWidth;
    const curHeight = window.innerHeight;
    if (Math.abs(curWidth - baselineWidth) > 2 || curHeight > baselineHeight) {
      baselineWidth = curWidth;
      baselineHeight = curHeight;
    } else if (
      fromResize &&
      !isEditableElementFocused() &&
      baselineHeight - curHeight >= KEYBOARD_INSET_MIN_PX
    ) {
      // Desktop window resize with no focused editable input — adopt new resting height.
      // Only update on actual resize events so delayed Android adjustResize after focusout
      // does not collapse baselineHeight to the shrunk keyboard-open viewport.
      baselineHeight = curHeight;
    }

    const rawInset = vv ? Math.max(0, Math.round(curHeight - vv.height - vv.offsetTop)) : 0;
    const inset = rawInset >= KEYBOARD_INSET_MIN_PX ? rawInset : 0;
    const resizedByKeyboard =
      inset === 0 &&
      isEditableElementFocused() &&
      baselineHeight - curHeight >= KEYBOARD_INSET_MIN_PX;
    const isOpen = inset > 0 || resizedByKeyboard;

    root.style.setProperty('--keyboard-height', `${inset}px`);
    root.setAttribute('data-keyboard-open', isOpen ? 'true' : 'false');
    resetViewportScroll();
  };

  const onResize = () => sync(true);
  const onNonResize = () => sync(false);
  const onWindowScroll = () => resetViewportScroll();
  const onFocusChange = () => {
    if (focusOutTimer !== null) {
      clearTimeout(focusOutTimer);
      focusOutTimer = null;
    }
    focusOutTimer = setTimeout(() => {
      focusOutTimer = null;
      sync(false);
    }, 0);
  };

  sync(true);
  vv?.addEventListener('resize', onResize);
  vv?.addEventListener('scroll', onNonResize);
  window.addEventListener('resize', onResize);
  window.addEventListener('scroll', onWindowScroll, { passive: true });
  document.addEventListener('focusin', onNonResize);
  document.addEventListener('focusout', onFocusChange);

  return () => {
    if (focusOutTimer !== null) {
      clearTimeout(focusOutTimer);
      focusOutTimer = null;
    }
    if (scrollResetRaf !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(scrollResetRaf);
      scrollResetRaf = null;
    }
    vv?.removeEventListener('resize', onResize);
    vv?.removeEventListener('scroll', onNonResize);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('scroll', onWindowScroll);
    document.removeEventListener('focusin', onNonResize);
    document.removeEventListener('focusout', onFocusChange);
  };
}

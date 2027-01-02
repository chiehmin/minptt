export const EASE_OUT_EXPO = 'cubic-bezier(0.22, 1, 0.36, 1)';

const activeReplayCleanups = new WeakMap<Element, Map<string, () => void>>();

/** Returns true when the user has enabled OS-level reduced motion. */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Returns `'auto'` when instant scrolling or OS-level reduced motion is requested, else `'smooth'`. */
export function getScrollBehavior(instant = false): ScrollBehavior {
  return instant || prefersReducedMotion() ? 'auto' : 'smooth';
}

/** Removes a replayed animation class and detaches any pending completion listeners. */
export function clearCssAnimation(el: HTMLElement | SVGElement | null, className: string): void {
  if (!el) return;
  const map = activeReplayCleanups.get(el);
  const existing = map?.get(className);
  if (existing) {
    existing();
  } else {
    el.classList.remove(className);
  }
}

/**
 * Replays a short-lived CSS animation class on an existing DOM node and strips it
 * on `animationend` / `animationcancel` so no lingering `transform` or `will-change` remains.
 */
export function replayCssAnimation(el: HTMLElement | SVGElement | null, className: string): void {
  if (!el) return;
  clearCssAnimation(el, className);
  if (prefersReducedMotion()) return;

  // Force a synchronous reflow so re-adding the same class reliably restarts the animation.
  el.getBoundingClientRect();

  let map = activeReplayCleanups.get(el);
  if (!map) {
    map = new Map();
    activeReplayCleanups.set(el, map);
  }

  const cleanup = () => {
    el.removeEventListener('animationend', onDone);
    el.removeEventListener('animationcancel', onDone);
    el.classList.remove(className);
    const currentMap = activeReplayCleanups.get(el);
    if (currentMap?.get(className) === cleanup) {
      currentMap.delete(className);
      if (currentMap.size === 0) {
        activeReplayCleanups.delete(el);
      }
    }
  };

  let expectedAnimName = '';
  const onDone = (event: Event) => {
    if (event.target !== el) return;
    const animName = (event as AnimationEvent).animationName;
    if (expectedAnimName && animName && animName !== expectedAnimName) return;
    cleanup();
  };

  map.set(className, cleanup);
  el.addEventListener('animationend', onDone);
  el.addEventListener('animationcancel', onDone);
  el.classList.add(className);
  if (typeof getComputedStyle === 'function') {
    const computed = getComputedStyle(el).animationName;
    if (computed && computed !== 'none') {
      expectedAnimName = computed;
    }
  }
}

/** Triggers a brief haptic vibration on supported devices, safely swallowing errors. */
export function tryVibrate(ms = 12): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(ms);
    }
  } catch {
    // ignore unsupported haptics
  }
}

/** Triggers a subtle GPU scale pop on the first SVG inside a button/container (or itself). */
export function triggerIconPop(container: HTMLElement | null): void {
  if (!container) return;
  const target = container.querySelector<SVGElement>('svg') ?? container;
  replayCssAnimation(target, 'minptt-pop');
}

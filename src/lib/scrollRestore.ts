import type { MutableRefObject } from 'react';

/**
 * Restores `scrollEl.scrollTop = target` synchronously while arming `pendingRef`
 * so stale `scrollTop = 0` events emitted by iOS WKWebView as `display: none` lifts
 * are ignored until the next animation frame (or immediately upon user interaction).
 */
export function scheduleScrollRestore(
  scrollEl: HTMLElement,
  target: number,
  pendingRef: MutableRefObject<number | null>,
  onApplied?: (actualTop: number) => void,
): () => void {
  pendingRef.current = target;
  scrollEl.scrollTop = target;
  onApplied?.(scrollEl.scrollTop);

  let active = true;
  let rafId = 0;

  const detach = () => {
    if (!active) return;
    active = false;
    cancelAnimationFrame(rafId);
    scrollEl.removeEventListener('touchstart', cancelRestore);
    scrollEl.removeEventListener('wheel', cancelRestore);
    scrollEl.removeEventListener('pointerdown', cancelRestore);
  };

  const cancelRestore = () => {
    if (!active) return;
    detach();
    if (pendingRef.current === target) {
      pendingRef.current = null;
    }
  };

  scrollEl.addEventListener('touchstart', cancelRestore, { passive: true, once: true });
  scrollEl.addEventListener('wheel', cancelRestore, { passive: true, once: true });
  scrollEl.addEventListener('pointerdown', cancelRestore, { passive: true, once: true });
  rafId = requestAnimationFrame(() => {
    if (!active) return;
    detach();
    if (pendingRef.current === target) {
      if (Math.abs(scrollEl.scrollTop - target) > 2) {
        scrollEl.scrollTop = target;
        onApplied?.(scrollEl.scrollTop);
      }
      pendingRef.current = null;
    }
  });

  return cancelRestore;
}

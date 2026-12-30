import { useEffect, useState } from 'react';

const MAX_TIMEOUT_MS = 2_147_000_000;
const WAKE_BUFFER_MS = 50;

export function formatCooldownRemaining(remainingSec: number): string {
  const clamped = Math.max(1, Math.ceil(remainingSec));
  const days = Math.floor(clamped / 86_400);
  const hours = Math.floor((clamped % 86_400) / 3_600);
  const mins = Math.floor((clamped % 3_600) / 60);
  const secs = clamped % 60;
  if (days > 0) {
    return hours > 0 ? `${days} 天 ${hours} 小時` : `${days} 天`;
  }
  if (hours > 0) {
    return mins > 0 ? `${hours} 小時 ${mins} 分` : `${hours} 小時`;
  }
  if (mins <= 0) return `${secs} 秒`;
  return `${mins} 分 ${String(secs).padStart(2, '0')} 秒`;
}

/**
 * Tracks `Date.now()` for a cooldown expiry timestamp without a 1s interval,
 * re-arming if `setTimeout` wakes early and refreshing on `visibilitychange` /
 * `focus` so returning from device sleep or iOS WKWebView suspension never
 * leaves cooldown buttons stuck disabled.
 */
export function useCooldownNow(nextExpiryMs: number | null): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const updateNow = (now: number) => setNowMs((prev) => (prev === now ? prev : now));
    const current = Date.now();
    updateNow(current);
    if (nextExpiryMs === null || nextExpiryMs <= current) return;

    let timer: number | null = null;
    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };
    const arm = (now = Date.now()) => {
      clearTimer();
      if (now >= nextExpiryMs) {
        updateNow(now);
        return;
      }
      const delay = Math.min(nextExpiryMs - now + WAKE_BUFFER_MS, MAX_TIMEOUT_MS);
      timer = window.setTimeout(() => {
        timer = null;
        arm();
      }, delay);
    };
    const refresh = () => {
      const now = Date.now();
      updateNow(now);
      if (now >= nextExpiryMs) {
        clearTimer();
      } else {
        arm(now);
      }
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        refresh();
      }
    };

    arm(current);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', refresh);
    return () => {
      clearTimer();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', refresh);
    };
  }, [nextExpiryMs]);

  return nowMs;
}

export function isPttRateLimitStatus(status: unknown): status is number {
  return (
    status === 403 ||
    status === 429 ||
    status === 503 ||
    (typeof status === 'number' && status >= 520 && status <= 526)
  );
}

export function extractHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const status = (err as { status?: unknown }).status;
  return typeof status === 'number' && Number.isFinite(status) ? status : null;
}

export function isPttRateLimitError(err: unknown): boolean {
  if (!err) return false;
  const status = extractHttpStatus(err);
  if (status !== null) {
    return isPttRateLimitStatus(status);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(?:403|429|503|52[0-6])\b|forbidden|too many requests|service unavailable/i.test(msg);
}

export interface HttpCircuitBreaker {
  isOpen(now?: number): boolean;
  remainingMs(now?: number): number;
  getOpenUntil(): number;
  getTrippedAt(): number;
  trip(status?: number | null, cooldownMs?: number, now?: number): boolean;
  reset(): void;
}

export const DEFAULT_PTT_HTTP_CIRCUIT_COOLDOWN_MS = 60_000;
export const MAX_PTT_HTTP_CIRCUIT_COOLDOWN_MS = 10 * 60_000;

/**
 * Shared IP-level cooldown breaker for `www.ptt.cc` HTTPS 403/429/503/520-526 responses
 * so Hot Feed scans, thumbnail hydration, unread prefetch, tracked-thread refreshes, and
 * Live article polling stop immediately instead of piling onto an upstream throttle.
 */
export function createHttpCircuitBreaker(
  defaultCooldownMs = DEFAULT_PTT_HTTP_CIRCUIT_COOLDOWN_MS,
): HttpCircuitBreaker {
  let openUntil = 0;
  let trippedAt = 0;
  return {
    isOpen(now = Date.now()): boolean {
      return openUntil > 0 && now < openUntil;
    },
    remainingMs(now = Date.now()): number {
      return openUntil > now ? openUntil - now : 0;
    },
    getOpenUntil(): number {
      return openUntil;
    },
    getTrippedAt(): number {
      return trippedAt;
    },
    trip(status?: number | null, cooldownMs?: number, now = Date.now()): boolean {
      if (status !== undefined && status !== null && !isPttRateLimitStatus(status)) {
        return false;
      }
      const duration =
        cooldownMs !== undefined && Number.isFinite(cooldownMs)
          ? Math.min(MAX_PTT_HTTP_CIRCUIT_COOLDOWN_MS, Math.max(1_000, cooldownMs))
          : status === 403 || status === 429
            ? Math.max(defaultCooldownMs, 120_000)
            : defaultCooldownMs;
      const nextUntil = now + duration;
      if (nextUntil > openUntil) {
        openUntil = nextUntil;
        trippedAt = now;
      }
      return true;
    },
    reset(): void {
      openUntil = 0;
      trippedAt = 0;
    },
  };
}

export const pttHttpCircuit = createHttpCircuitBreaker();

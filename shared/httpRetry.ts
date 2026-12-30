import { createAbortError } from './abort.js';

export const DEFAULT_TRANSIENT_HTTP_MAX_RETRIES = 1;
export const DEFAULT_TRANSIENT_HTTP_BASE_DELAY_MS = 250;
export const DEFAULT_TRANSIENT_HTTP_JITTER_MS = 150;

/**
 * Only retry transient upstream 5xx HTML responses (`500`, `502`, `503`) on
 * idempotent `www.ptt.cc` GETs. Never retry 4xx (incl. `403`, `404`, `429`).
 */
export function isTransientRetryableHttpStatus(status: number): boolean {
  return status === 500 || status === 502 || status === 503;
}

export function waitWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface TransientHttpRetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  jitterMs?: number;
  signal?: AbortSignal;
  random?: () => number;
}

/**
 * Runs an idempotent HTTP fetch up to `1 + maxRetries` times when the response
 * status is a transient `500` / `502` / `503`, waiting `baseDelayMs + jitter`
 * between attempts while honoring `AbortSignal` both before and during the wait.
 */
export async function withTransientHttpRetry<T extends { status: number }>(
  fn: (attempt: number) => Promise<T>,
  opts: TransientHttpRetryOptions = {},
): Promise<T> {
  const {
    maxRetries = DEFAULT_TRANSIENT_HTTP_MAX_RETRIES,
    baseDelayMs = DEFAULT_TRANSIENT_HTTP_BASE_DELAY_MS,
    jitterMs = DEFAULT_TRANSIENT_HTTP_JITTER_MS,
    signal,
    random = Math.random,
  } = opts;
  let attempt = 0;
  while (true) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    const res = await fn(attempt);
    if (attempt >= maxRetries || !isTransientRetryableHttpStatus(res.status)) {
      return res;
    }
    const rawJitter = jitterMs > 0 ? Math.floor(random() * (jitterMs + 1)) : 0;
    const jitter = Math.max(0, Math.min(jitterMs, rawJitter));
    await waitWithAbort(baseDelayMs + jitter, signal);
    attempt += 1;
  }
}

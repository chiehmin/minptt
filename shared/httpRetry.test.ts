import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAbortError } from './abort';
import { isTransientRetryableHttpStatus, withTransientHttpRetry } from './httpRetry';

describe('shared/httpRetry (#63)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries only 500, 502, and 503', () => {
    expect(isTransientRetryableHttpStatus(500)).toBe(true);
    expect(isTransientRetryableHttpStatus(502)).toBe(true);
    expect(isTransientRetryableHttpStatus(503)).toBe(true);
    for (const code of [200, 302, 304, 400, 403, 404, 429, 501, 504]) {
      expect(isTransientRetryableHttpStatus(code), `status ${code}`).toBe(false);
    }
  });

  it('retries once after baseDelayMs + jitter and succeeds on 500 -> 200', async () => {
    vi.useFakeTimers();
    const calls: number[] = [];
    const fn = vi.fn(async (attempt: number) => {
      calls.push(attempt);
      return attempt === 0 ? { status: 500, body: 'err' } : { status: 200, body: 'ok' };
    });

    const promise = withTransientHttpRetry(fn, {
      maxRetries: 1,
      baseDelayMs: 250,
      jitterMs: 150,
      random: () => 0.5, // floor(0.5 * 151) = 75 -> 325ms
    });

    await vi.advanceTimersByTimeAsync(324);
    expect(fn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    const res = await promise;
    expect(res).toEqual({ status: 200, body: 'ok' });
    expect(calls).toEqual([0, 1]);
  });

  it('stops after maxRetries on 500 -> 500', async () => {
    vi.useFakeTimers();
    const fn = vi.fn(async () => ({ status: 500 }));
    const promise = withTransientHttpRetry(fn, { random: () => 0 });
    await vi.advanceTimersByTimeAsync(250);
    await expect(promise).resolves.toEqual({ status: 500 });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('does not retry 404 or 429', async () => {
    const fn404 = vi.fn(async () => ({ status: 404 }));
    await expect(withTransientHttpRetry(fn404)).resolves.toEqual({ status: 404 });
    expect(fn404).toHaveBeenCalledTimes(1);

    const fn429 = vi.fn(async () => ({ status: 429 }));
    await expect(withTransientHttpRetry(fn429)).resolves.toEqual({ status: 429 });
    expect(fn429).toHaveBeenCalledTimes(1);
  });

  it('aborts promptly during the retry backoff wait without firing a second request', async () => {
    vi.useFakeTimers();
    const ac = new AbortController();
    const fn = vi.fn(async () => ({ status: 503 }));
    const promise = withTransientHttpRetry(fn, {
      signal: ac.signal,
      baseDelayMs: 300,
      jitterMs: 0,
    });
    const caught = promise.catch((err) => err);

    await vi.advanceTimersByTimeAsync(50);
    expect(fn).toHaveBeenCalledTimes(1);
    ac.abort();
    const err = await caught;
    expect(isAbortError(err)).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

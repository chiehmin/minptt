// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANALYTICS_INSTALL_ID_KEY,
  ANALYTICS_LAST_DAY_KEY,
  ANALYTICS_OPT_OUT_KEY,
  PRIMARY_TIMEOUT_MS,
  PROXY_STICKY_TTL_MS,
  UMAMI_HOSTNAME,
  UMAMI_PRIMARY_ENDPOINT,
  UMAMI_PROXY_ENDPOINT,
  UMAMI_WEBSITE_ID,
  getSessionCacheToken,
  isAnalyticsEnabled,
  isAnalyticsOptedOut,
  isProxySticky,
  resetAnalyticsStateForTests,
  setAnalyticsOptOut,
  trackHeartbeat,
} from './index';
import { setBuildDisabledOverrideForTests } from './config';
import { setDemoModeOverrideForTests } from '../demoMode';

interface CapturedRequest {
  url: string;
  headers: Record<string, string>;
  body: {
    type: string;
    payload: {
      website: string;
      hostname: string;
      url: string;
      title: string;
      id: string;
      name?: string;
      data?: Record<string, string | number | boolean>;
    };
  };
}

function makeOkResponse(cacheToken?: string, status = 200): Response {
  const body = cacheToken ? JSON.stringify({ cache: cacheToken }) : JSON.stringify({ ok: true });
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function parseCall(call: [RequestInfo | URL, RequestInit?]): CapturedRequest {
  const [url, init] = call;
  return {
    url: String(url),
    headers: (init?.headers ?? {}) as Record<string, string>,
    body: JSON.parse(String(init?.body ?? '{}')),
  };
}

function mockFetch(impl: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const fn = vi.fn<typeof fetch>(impl);
  globalThis.fetch = fn;
  return fn;
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('MinPtt cookieless Umami daily-active analytics + mp-edge fallback proxy', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, 'sessionStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    setBuildDisabledOverrideForTests(null);
    setDemoModeOverrideForTests(null);
    resetAnalyticsStateForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    setBuildDisabledOverrideForTests(null);
    setDemoModeOverrideForTests(null);
    resetAnalyticsStateForTests();
  });

  it('sends strictly one daily-active pageview per UTC day (even across cold restarts and concurrent calls)', async () => {
    const fetchMock = mockFetch(async () => makeOkResponse('umami-cache-token-123'));
    const day1 = Date.UTC(2026, 11, 27, 2, 0, 0);
    const day2 = Date.UTC(2026, 11, 28, 0, 1, 0);

    // Concurrent calls on day 1 deduplicate to a single HTTP request
    const [r1, r1Dup] = await Promise.all([
      trackHeartbeat({ platform: 'ios', now: day1 }),
      trackHeartbeat({ platform: 'ios', now: day1 + 10 }),
    ]);
    expect(r1).toEqual({ sent: true, usedProxy: false });
    expect(r1Dup).toEqual({ sent: true, usedProxy: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getSessionCacheToken()).toBe('umami-cache-token-123');

    const req = parseCall(fetchMock.mock.calls[0]);
    const installId = window.localStorage.getItem(ANALYTICS_INSTALL_ID_KEY);
    expect(installId).toBeTruthy();
    expect(window.localStorage.getItem(ANALYTICS_LAST_DAY_KEY)).toBe('2026-12-27');
    expect(req.url).toBe(UMAMI_PRIMARY_ENDPOINT);
    expect(req.headers['x-umami-cache']).toBeUndefined();
    expect(req.body.type).toBe('event');
    expect(req.body.payload).toMatchObject({
      website: UMAMI_WEBSITE_ID,
      hostname: UMAMI_HOSTNAME,
      url: '/minptt/app/ios',
      title: 'MinPtt (ios)',
      id: installId,
    });
    // Standard pageview (no custom event name or event_data rows) so Umami Overview counts Visitors & Pages in 1 event
    expect(req.body.payload.name).toBeUndefined();
    expect(req.body.payload.data).toBeUndefined();

    // Foreground resume later the same UTC day -> 0 requests
    expect(await trackHeartbeat({ platform: 'ios', now: day1 + 60_000 })).toEqual({
      sent: false,
      usedProxy: false,
      skippedReason: 'already_tracked',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Simulated cold app restart (in-memory state cleared) on the same UTC day -> still 0 requests
    resetAnalyticsStateForTests();
    expect(await trackHeartbeat({ platform: 'ios', now: day1 + 3_600_000 })).toEqual({
      sent: false,
      usedProxy: false,
      skippedReason: 'already_tracked',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Next UTC day -> sends 1 request with the same installId
    expect(await trackHeartbeat({ platform: 'android', now: day2 })).toEqual({
      sent: true,
      usedProxy: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const req2 = parseCall(fetchMock.mock.calls[1]);
    expect(req2.body.payload.url).toBe('/minptt/app/android');
    expect(req2.body.payload.title).toBe('MinPtt (android)');
    expect(req2.body.payload.id).toBe(installId);
    expect(window.localStorage.getItem(ANALYTICS_LAST_DAY_KEY)).toBe('2026-12-28');
  });

  it('does not advance last-day marker when request fails, so a later retry the same day succeeds once', async () => {
    const fetchMock = mockFetch(async () => {
      throw new TypeError('offline');
    });
    const now = Date.UTC(2026, 11, 27, 8, 0, 0);

    const failed = await trackHeartbeat({ platform: 'ios', now });
    expect(failed).toEqual({ sent: false, usedProxy: true });
    expect(window.localStorage.getItem(ANALYTICS_LAST_DAY_KEY)).toBeNull();
    // Primary + proxy attempted once each
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockImplementation(async () => makeOkResponse());
    const recovered = await trackHeartbeat({ platform: 'ios', now: now + 5_000 });
    expect(recovered).toEqual({ sent: true, usedProxy: false });
    expect(window.localStorage.getItem(ANALYTICS_LAST_DAY_KEY)).toBe('2026-12-27');

    // Subsequent call same day is skipped
    expect(await trackHeartbeat({ platform: 'ios', now: now + 10_000 })).toEqual({
      sent: false,
      usedProxy: false,
      skippedReason: 'already_tracked',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('falls back to mp-edge proxy on network error and sticks to proxy for 20 minutes', async () => {
    const t0 = Date.UTC(2026, 11, 27, 23, 55, 0);
    const fetchMock = mockFetch(async (url) => {
      if (String(url) === UMAMI_PRIMARY_ENDPOINT) {
        throw new TypeError('Failed to fetch');
      }
      return makeOkResponse('proxy-tok');
    });

    const res1 = await trackHeartbeat({ platform: 'android', now: t0 });
    expect(res1).toEqual({ sent: true, usedProxy: true });
    expect(isProxySticky(t0 + 1000)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(parseCall(fetchMock.mock.calls[1]).url).toBe(UMAMI_PROXY_ENDPOINT);

    // 10 minutes later (now next UTC day, still inside 20m sticky window) -> hits proxy directly
    const res2 = await trackHeartbeat({ platform: 'android', now: t0 + 10 * 60_000 });
    expect(res2).toEqual({ sent: true, usedProxy: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(parseCall(fetchMock.mock.calls[2]).url).toBe(UMAMI_PROXY_ENDPOINT);

    // After 20m TTL expires on a new day -> retries primary first
    expect(isProxySticky(t0 + PROXY_STICKY_TTL_MS + 1)).toBe(false);
    const nextDay = Date.UTC(2026, 11, 29, 0, 1, 0);
    fetchMock.mockImplementationOnce(async () => makeOkResponse());
    const res3 = await trackHeartbeat({ platform: 'android', now: nextDay });
    expect(res3).toEqual({ sent: true, usedProxy: false });
    expect(parseCall(fetchMock.mock.calls[3]).url).toBe(UMAMI_PRIMARY_ENDPOINT);
  });

  it.each([403, 451, 500, 502, 503])(
    'falls back to mp-edge proxy on HTTP %i from primary collector',
    async (status) => {
      mockFetch(async (url) => {
        if (String(url) === UMAMI_PRIMARY_ENDPOINT) {
          return new Response('blocked', { status });
        }
        return makeOkResponse();
      });

      const res = await trackHeartbeat({ platform: 'ios', now: Date.UTC(2026, 11, 27, 1, 0, 0) });
      expect(res).toEqual({ sent: true, usedProxy: true });
      expect(isProxySticky(Date.UTC(2026, 11, 27, 1, 0, 1))).toBe(true);
    },
  );

  it('does not fall back to proxy on HTTP 400 client error', async () => {
    const fetchMock = mockFetch(async () => new Response('bad request', { status: 400 }));
    const res = await trackHeartbeat({ platform: 'web', now: Date.UTC(2026, 11, 27, 1, 0, 0) });
    expect(res).toEqual({ sent: false, usedProxy: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(isProxySticky()).toBe(false);
  });

  it('falls back to mp-edge proxy when primary exceeds the 3.5s timeout', async () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 11, 27, 5, 0, 0);
    mockFetch((url, init) => {
      if (String(url) === UMAMI_PRIMARY_ENDPOINT) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      }
      return Promise.resolve(makeOkResponse());
    });

    const promise = trackHeartbeat({ platform: 'android', now });
    await vi.advanceTimersByTimeAsync(PRIMARY_TIMEOUT_MS + 50);
    const res = await promise;
    expect(res).toEqual({ sent: true, usedProxy: true });
  });

  it('respects user opt-out, build-time kill switch, and Demo mode with zero network or storage side effects', async () => {
    const fetchMock = mockFetch(async () => makeOkResponse());

    setAnalyticsOptOut(true);
    expect(isAnalyticsOptedOut()).toBe(true);
    expect(isAnalyticsEnabled()).toBe(false);
    expect(window.localStorage.getItem(ANALYTICS_OPT_OUT_KEY)).toBe('1');
    expect(await trackHeartbeat({ platform: 'ios' })).toEqual({
      sent: false,
      usedProxy: false,
      skippedReason: 'opted_out',
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(ANALYTICS_INSTALL_ID_KEY)).toBeNull();

    setAnalyticsOptOut(false);
    setBuildDisabledOverrideForTests(true);
    expect(await trackHeartbeat({ platform: 'android' })).toEqual({
      sent: false,
      usedProxy: false,
      skippedReason: 'disabled_by_build',
    });
    expect(fetchMock).not.toHaveBeenCalled();

    setBuildDisabledOverrideForTests(null);
    setDemoModeOverrideForTests({ demoMode: true });
    expect(await trackHeartbeat({ platform: 'web' })).toEqual({
      sent: false,
      usedProxy: false,
      skippedReason: 'demo_mode',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('aborts in-flight request immediately when user opts out and never triggers proxy or writes last-day', async () => {
    let aborted = false;
    const fetchMock = mockFetch((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });

    const pending = trackHeartbeat({ platform: 'ios', now: Date.UTC(2026, 11, 27, 4, 0, 0) });
    await Promise.resolve();
    setAnalyticsOptOut(true);
    const res = await pending;
    expect(aborted).toBe(true);
    expect(res).toEqual({ sent: false, usedProxy: false, skippedReason: 'opted_out' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(ANALYTICS_LAST_DAY_KEY)).toBeNull();
  });

  it('keeps opt-out active in memory and avoids double-pinging when localStorage writes fail', async () => {
    const day = Date.UTC(2026, 11, 28, 4, 0, 0);
    const fetchMock = mockFetch(() =>
      Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
    );
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError');
    });
    try {
      const first = await trackHeartbeat({ platform: 'ios', now: day });
      expect(first.sent).toBe(true);
      setAnalyticsOptOut(true);
      const second = await trackHeartbeat({ platform: 'ios', now: day + 60_000 });
      expect(second).toEqual({ sent: false, usedProxy: false, skippedReason: 'opted_out' });
      // Even if re-enabled in the same UTC day while storage stays unwritable, do not double-ping
      setAnalyticsOptOut(false);
      const third = await trackHeartbeat({ platform: 'ios', now: day + 120_000 });
      expect(third).toEqual({ sent: false, usedProxy: false, skippedReason: 'already_tracked' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it('defers to localStorage when writable so opt-out toggles in another tab are observed immediately', () => {
    setAnalyticsOptOut(false);
    expect(isAnalyticsOptedOut()).toBe(false);
    // Simulate another browser tab opting out directly via localStorage
    window.localStorage.setItem(ANALYTICS_OPT_OUT_KEY, '1');
    expect(isAnalyticsOptedOut()).toBe(true);
    setAnalyticsOptOut(true);
    window.localStorage.removeItem(ANALYTICS_OPT_OUT_KEY);
    expect(isAnalyticsOptedOut()).toBe(false);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { createPttPollingClient, type ArticlePollingSession, type PollingHttpResponse } from './pttPollingClient';
import type { ArticleDetail, PushItem } from './types';

function makeDetail(pushes: PushItem[] = [], commentMode: 'legacy' | 'nest' = 'legacy'): ArticleDetail {
  return {
    id: 'M.1700000001.A.001',
    board: 'Test',
    aid: '#1bTest01',
    author: 'op (OP)',
    authorId: 'op',
    title: 'Title',
    category: null,
    cleanTitle: 'Title',
    date: 'Thu Dec 31 00:00:00 2026',
    url: 'https://www.ptt.cc/bbs/Test/M.1700000001.A.001.html',
    lines: [],
    pushes,
    media: [],
    stats: { total: pushes.length, push: 0, boo: 0, arrow: pushes.length, score: 0 },
    hasAnsiArt: false,
    commentMode,
  };
}

function makePush(floor: number, content: string): PushItem {
  return {
    floor,
    tag: '→',
    userId: 'u1',
    content,
    segments: [{ type: 'text', text: content }],
    ipDatetime: '12/31 00:00',
    isOp: false,
    media: [],
  };
}

function makeSession(overrides: Partial<ArticlePollingSession> = {}): ArticlePollingSession {
  return {
    pollUrl: '/poll/Test/M.1700000001.A.001.html?cacheKey=abc',
    longPollUrl: '/v1/longpoll?id=Test/M.1700000001.A.001',
    offset: 100,
    htmlOffset: 100,
    httpPushCount: 0,
    lastModified: null,
    etag: null,
    authorId: 'op',
    hydratedDetail: makeDetail(),
    hasAheadBbsTail: false,
    pendingRefetch: false,
    replacedAfterRefetch: false,
    updatedAt: Date.now(),
    ...overrides,
  };
}

describe('createPttPollingClient session lifecycle & delta handling', () => {
  it('normalizes session keys, tracks generation bumps, and evicts both over18 variants', () => {
    const fetchMock = vi.fn();
    const client = createPttPollingClient({
      maxSessions: 10,
      fetch: fetchMock,
      classifyPollError: () => 'error',
      parsePushDelta: () => ({ pushes: [], media: [] }),
      onDetailUpdated: vi.fn(),
      onInvalidateArticleCache: vi.fn(),
    });

    const k1 = client.getSessionKey(' Stock ', 'M.1.A.001', false);
    const k2 = client.getSessionKey('stock', 'm.1.a.001', false);
    expect(k1).toBe(k2);
    const g0 = client.getSessionGen(k1);
    client.setSession(k1, makeSession());
    client.setSession(client.getSessionKey('Stock', 'M.1.A.001', true), makeSession());
    expect(client.getSessionGen(k1)).toBeGreaterThan(g0);

    client.evictArticle('Stock', 'M.1.A.001');
    expect(client.getSession(k1)).toBeUndefined();
    expect(client.getSession(client.getSessionKey('Stock', 'M.1.A.001', true))).toBeUndefined();
  });

  it('returns immediate slice when hydratedDetail already has pushes ahead of sincePushCount', async () => {
    const fetchMock = vi.fn();
    const client = createPttPollingClient({
      maxSessions: 10,
      fetch: fetchMock,
      classifyPollError: () => 'error',
      parsePushDelta: () => ({ pushes: [], media: [] }),
      onDetailUpdated: vi.fn(),
      onInvalidateArticleCache: vi.fn(),
    });

    const key = client.getSessionKey('Test', 'M.1700000001.A.001', false);
    client.setSession(key, makeSession({ hydratedDetail: makeDetail([makePush(1, 'first'), makePush(2, 'second')]) }));

    const res = await client.pollSession({
      board: 'Test',
      cleanId: 'M.1700000001.A.001',
      over18: false,
      longPoll: false,
      timeoutMs: 1_000,
      sincePushCount: 1,
    });
    expect(res.status).toBe('updated');
    expect(res.pushes?.map((p) => p.content)).toEqual(['second']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('coalesces concurrent polls and propagates 429/503 httpStatus cleanly', async () => {
    let resolveLp!: (r: PollingHttpResponse) => void;
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => new Promise<PollingHttpResponse>((r) => { resolveLp = r; }))
      .mockResolvedValueOnce({ status: 429, body: '', lastModified: null, etag: null });

    const client = createPttPollingClient({
      maxSessions: 10,
      fetch: fetchMock,
      classifyPollError: () => 'error',
      parsePushDelta: () => ({ pushes: [], media: [] }),
      onDetailUpdated: vi.fn(),
      onInvalidateArticleCache: vi.fn(),
    });
    const key = client.getSessionKey('Test', 'M.1700000001.A.001', false);
    client.setSession(key, makeSession());

    const p1 = client.pollSession({
      board: 'Test',
      cleanId: 'M.1700000001.A.001',
      over18: false,
      longPoll: false,
      timeoutMs: 2_000,
    });
    const p2 = client.pollSession({
      board: 'Test',
      cleanId: 'M.1700000001.A.001',
      over18: false,
      longPoll: false,
      timeoutMs: 2_000,
    });

    resolveLp({
      status: 200,
      body: JSON.stringify({ size: 200, sig: 's1' }),
      lastModified: 'Thu, 31 Dec 2026 00:01:00 GMT',
      etag: '"e1"',
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ status: 'error', httpStatus: 429 });
    expect(r2).toEqual({ status: 'error', httpStatus: 429 });
    // Only 1 longpoll + 1 delta fetch for 2 concurrent callers, and offset did NOT advance on 429.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(client.getSession(key)?.offset).toBe(100);
    expect(client.getSession(key)?.lastModified).toBeNull();
  });

  it('appends parsed push delta, advances offset & cursor headers, and notifies onDetailUpdated', async () => {
    const onDetailUpdated = vi.fn();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        status: 200,
        body: JSON.stringify({ size: 180, sig: 'sig1' }),
        lastModified: 'Thu, 31 Dec 2026 00:02:00 GMT',
        etag: '"e2"',
      })
      .mockResolvedValueOnce({
        status: 200,
        body: JSON.stringify({ success: true, contentHtml: '<div class="push">ok</div>' }),
        lastModified: null,
        etag: null,
      });

    const client = createPttPollingClient({
      maxSessions: 10,
      fetch: fetchMock,
      classifyPollError: () => 'error',
      parsePushDelta: () => ({ pushes: [makePush(1, 'new push')], media: [] }),
      onDetailUpdated,
      onInvalidateArticleCache: vi.fn(),
    });
    const key = client.getSessionKey('Test', 'M.1700000001.A.001', false);
    client.setSession(key, makeSession());

    const res = await client.pollSession({
      board: 'Test',
      cleanId: 'M.1700000001.A.001',
      over18: false,
      longPoll: false,
      timeoutMs: 2_000,
      sincePushCount: 0,
    });
    expect(res.status).toBe('updated');
    expect(res.totalPushes).toBe(1);
    expect(res.pushes?.[0].content).toBe('new push');
    expect(client.getSession(key)?.offset).toBe(180);
    expect(client.getSession(key)?.lastModified).toBe('Thu, 31 Dec 2026 00:02:00 GMT');
    expect(onDetailUpdated).toHaveBeenCalledTimes(1);
  });

  it('marks session pendingRefetch when longpoll reports size shrinkage or delta success=false', async () => {
    const onInvalidate = vi.fn();
    const fetchMock = vi.fn().mockResolvedValueOnce({
      status: 200,
      body: JSON.stringify({ size: 50, sig: 'shrunk' }),
      lastModified: null,
      etag: null,
    });
    const client = createPttPollingClient({
      maxSessions: 10,
      fetch: fetchMock,
      classifyPollError: () => 'error',
      parsePushDelta: () => ({ pushes: [], media: [] }),
      onDetailUpdated: vi.fn(),
      onInvalidateArticleCache: onInvalidate,
    });
    const key = client.getSessionKey('Test', 'M.1700000001.A.001', false);
    client.setSession(key, makeSession({ offset: 100 }));

    const res = await client.pollSession({
      board: 'Test',
      cleanId: 'M.1700000001.A.001',
      over18: false,
      longPoll: false,
      timeoutMs: 2_000,
    });
    expect(res.status).toBe('refetch');
    expect(client.getSession(key)?.pendingRefetch).toBe(true);
    expect(onInvalidate).toHaveBeenCalledWith('Test', 'M.1700000001.A.001');
  });
});

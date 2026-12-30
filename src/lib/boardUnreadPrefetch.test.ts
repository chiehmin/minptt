import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardPageResponse } from '../../shared/types';
import {
  clearBoardPageCacheForTests,
  isBoardOver18Skipped,
  recordBoardPageSnapshot,
} from './boardPageCache';
import {
  BOARD_PREFETCH_CHECK_TTL_MS,
  BOARD_PREFETCH_CIRCUIT_BREAKER_MS,
  isBoardPrefetchCircuitOpen,
  prefetchBoardsUnread,
  resetBoardUnreadPrefetchStateForTests,
} from './boardUnreadPrefetch';

function makePageResponse(board: string, id = 'M.1798500000.A.123'): BoardPageResponse {
  return {
    board,
    page: 1,
    prevPage: null,
    nextPage: null,
    query: null,
    articles: [
      {
        id,
        board,
        title: `[閒聊] ${board} latest`,
        category: '閒聊',
        cleanTitle: `${board} latest`,
        isReply: false,
        author: 'op',
        date: '12/30',
        pushRaw: '5',
        pushScore: 5,
        url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
        aid: '#1abc',
        isPinned: false,
        isDeleted: false,
      },
    ],
    pinnedArticles: [],
  };
}

describe('boardUnreadPrefetch', () => {
  beforeEach(() => {
    clearBoardPageCacheForTests(true);
    resetBoardUnreadPrefetchStateForTests();
  });

  afterEach(() => {
    clearBoardPageCacheForTests(true);
    resetBoardUnreadPrefetchStateForTests();
    vi.restoreAllMocks();
  });

  it('caps concurrent requests at concurrency=2 and skips boards within TTL', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const fetched: string[] = [];

    const fetcher = vi.fn(async ({ board, over18 }: { board: string; over18?: boolean }) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      fetched.push(board);
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
      const res = makePageResponse(board);
      recordBoardPageSnapshot(board, Boolean(over18), res);
      return res;
    });

    const firstPass = await prefetchBoardsUnread({
      boards: ['Gossiping', 'Stock', 'iOS', 'C_Chat', 'gossiping'],
      over18: true,
      concurrency: 2,
      stepDelayMs: 5,
      fetcher,
    });

    expect(firstPass).toMatchObject({ checked: 4, skipped: 0, aborted: false, circuitTripped: false });
    expect(peakInFlight).toBeLessThanOrEqual(2);
    expect(fetched).toEqual(['Gossiping', 'Stock', 'iOS', 'C_Chat']);

    // Second pass immediately within 120s TTL makes zero calls
    fetcher.mockClear();
    const secondPass = await prefetchBoardsUnread({
      boards: ['Gossiping', 'Stock', 'iOS', 'C_Chat'],
      over18: true,
      stepDelayMs: 0,
      checkTtlMs: BOARD_PREFETCH_CHECK_TTL_MS,
      fetcher,
    });
    expect(secondPass).toMatchObject({ checked: 0, skipped: 4 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('stops immediately on AbortSignal without starting queued boards', async () => {
    const controller = new AbortController();
    const started: string[] = [];

    const fetcher = vi.fn(async ({ board }: { board: string; signal?: AbortSignal }) => {
      started.push(board);
      controller.abort();
      return makePageResponse(board);
    });

    const result = await prefetchBoardsUnread({
      boards: ['A', 'B', 'C', 'D'],
      over18: true,
      concurrency: 1,
      stepDelayMs: 50,
      signal: controller.signal,
      fetcher,
    });

    expect(result.aborted).toBe(true);
    expect(started).toEqual(['A']);
  });

  it('records requiresOver18 boards when over18=false and skips them on later passes', async () => {
    const fetcher = vi.fn(async ({ board }: { board: string }) => ({
      board,
      page: null,
      prevPage: null,
      nextPage: null,
      query: null,
      articles: [],
      pinnedArticles: [],
      requiresOver18: true,
    }));

    await prefetchBoardsUnread({
      boards: ['Gossiping'],
      over18: false,
      stepDelayMs: 0,
      fetcher,
    });
    expect(isBoardOver18Skipped('Gossiping')).toBe(true);

    fetcher.mockClear();
    const next = await prefetchBoardsUnread({
      boards: ['Gossiping'],
      over18: false,
      stepDelayMs: 0,
      fetcher,
    });
    expect(next.skipped).toBe(1);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('trips the 5-minute circuit breaker on HTTP 429 and skips subsequent passes until cooldown expires', async () => {
    let fakeNow = 1_000_000;
    const rateLimitErr = Object.assign(new Error('PTT 回傳錯誤狀態碼 (429)'), { status: 429 });
    const fetcher = vi.fn<() => Promise<BoardPageResponse>>(async () => {
      throw rateLimitErr;
    });

    const first = await prefetchBoardsUnread({
      boards: ['A', 'B', 'C'],
      over18: true,
      concurrency: 1,
      stepDelayMs: 0,
      now: () => fakeNow,
      fetcher,
    });

    expect(first.circuitTripped).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(isBoardPrefetchCircuitOpen(fakeNow)).toBe(true);

    // Still open during cooldown -> 0 requests
    fetcher.mockClear();
    const blocked = await prefetchBoardsUnread({
      boards: ['A'],
      over18: true,
      stepDelayMs: 0,
      now: () => fakeNow + 60_000,
      fetcher,
    });
    expect(blocked.circuitTripped).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();

    // After 5m cooldown -> resumes cleanly and resets consecutiveErrors (a single transient error does not re-trip)
    fakeNow += BOARD_PREFETCH_CIRCUIT_BREAKER_MS + 1;
    let calls = 0;
    fetcher.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) throw new Error('single network blip');
      return makePageResponse('B');
    });
    const resumed = await prefetchBoardsUnread({
      boards: ['A', 'B'],
      over18: true,
      concurrency: 1,
      stepDelayMs: 0,
      now: () => fakeNow,
      fetcher,
    });
    expect(resumed).toMatchObject({ checked: 1, circuitTripped: false });
  });

  it('skips background prefetch when navigator.connection.saveData is enabled', async () => {
    const prevConnection = (navigator as { connection?: unknown }).connection;
    Object.defineProperty(navigator, 'connection', {
      value: { saveData: true },
      configurable: true,
    });
    try {
      const fetcher = vi.fn(async ({ board }: { board: string }) => makePageResponse(board));
      const res = await prefetchBoardsUnread({
        boards: ['Stock'],
        over18: true,
        stepDelayMs: 0,
        fetcher,
      });
      expect(res.checked).toBe(0);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, 'connection', {
        value: prevConnection,
        configurable: true,
      });
    }
  });
});

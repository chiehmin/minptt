// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, ArticleSummary, BoardInfo, PushItem } from '../../shared/types';
import type { PttHttpGetOptions, PttHttpResponse } from '../native/pttNative';

const mockNative = vi.hoisted(() => ({
  isNative: false,
  httpGet: vi.fn<(opts: PttHttpGetOptions) => Promise<PttHttpResponse>>(),
  fetchLinkPreview: vi.fn(),
  cancelNativeHttpRequest: vi.fn<(requestId: string) => void>(),
}));

vi.mock('../native/pttNative', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../native/pttNative')>();
  return {
    ...actual,
    isNativeApp: () => mockNative.isNative,
    cancelNativeHttpRequest: (id: string) => mockNative.cancelNativeHttpRequest(id),
    PttNative: {
      ...actual.PttNative,
      httpGet: (opts: PttHttpGetOptions) => mockNative.httpGet(opts),
      fetchLinkPreview: (...args: unknown[]) => mockNative.fetchLinkPreview(...args),
    },
  };
});

import { pttHttpCircuit, isPttRateLimitStatus, isPttRateLimitError } from '../../shared/pttHttpCircuit';
import { createPttPollingClient } from '../../shared/pttPollingClient';
import { isHardOver18Html } from '../../shared/pttHtmlParser';
import { appendPushesToArticleDetail } from '../../shared/polling';
import { parseNestRsComments, tokenizeFloorRefs } from '../../shared/nestComments';
import { parseBbsTailLines, findMatchingRealPushIndex } from '../../shared/bbsTailPushes';
import { parseLinkPreviewHtml } from '../../shared/linkPreview';
import { parseArticle as parseArticleCheerio, parseBoardPage, parsePushDelta } from '../../server/pttParser';
import { parseArticleDom, parseBoardPageDom, parsePushDeltaDom } from '../lib/pttHtmlParser';
import { clearPttApiCacheForTests, fetchArticleDetail, fetchBoardPage, fetchHotBoards } from './pttApi';
import { fetchHotArticles } from './hotFeed';
import {
  clearHotFeedCacheForTests,
  getCachedHotFeed,
  getStaleHotArticles,
  invalidateHotFeedArticle,
  setCachedHotFeed,
} from './hotFeedCache';
import { clearLinkPreviewCache, fetchLinkPreview, getCachedLinkPreview } from './linkPreview';
import { clearThumbnailCache, hydrateHotThumbnails } from '../lib/hotThumbnailHydrator';
import {
  isRateLimitOrOverloadError,
  prefetchBoardsUnread,
  resetBoardUnreadPrefetchStateForTests,
} from '../lib/boardUnreadPrefetch';
import { clearDemoSnapshotCacheForTests, loadDemoSnapshot } from '../lib/demoSnapshot';
import { trackedThreadsStore } from '../lib/trackedThreadsStore';
import { installKeyboardInsetSync } from '../lib/keyboardInset';

function makeOkRes(url: string, body: string, status = 200): PttHttpResponse {
  return { status, body, url };
}

function makeSummary(board: string, id: string, title = 'Test'): ArticleSummary {
  return {
    id,
    board,
    title,
    category: null,
    cleanTitle: title,
    isReply: false,
    author: 'op',
    date: '12/31',
    pushRaw: '10',
    pushScore: 10,
    url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
    aid: null,
    isPinned: false,
    isDeleted: false,
  };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => map.get(k) ?? null,
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  };
}

describe('v0.5.18 API, parser, cache & store hardening', () => {
  let memStorage: Storage;

  beforeEach(() => {
    memStorage = createMemoryStorage();
    Object.defineProperty(window, 'localStorage', { value: memStorage, configurable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: memStorage, configurable: true });
    mockNative.isNative = false;
    mockNative.httpGet.mockReset();
    mockNative.fetchLinkPreview.mockReset();
    mockNative.cancelNativeHttpRequest.mockReset();
    pttHttpCircuit.reset();
    clearPttApiCacheForTests();
    clearHotFeedCacheForTests();
    clearLinkPreviewCache();
    clearThumbnailCache();
    resetBoardUnreadPrefetchStateForTests();
    clearDemoSnapshotCacheForTests();
    trackedThreadsStore.resetForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.documentElement.removeAttribute('data-keyboard-open');
    document.documentElement.style.removeProperty('--keyboard-height');
  });

  it('trips pttHttpCircuit on 403/429/503/520-526, halts hotFeed + skips SWR on degraded partial, and halts thumbnail hydrator', async () => {
    for (const code of [403, 429, 503, 520, 523, 526]) {
      expect(isPttRateLimitStatus(code)).toBe(true);
    }
    expect(isPttRateLimitStatus(404)).toBe(false);
    expect(isPttRateLimitStatus(500)).toBe(false);

    mockNative.isNative = true;
    let calls = 0;
    mockNative.httpGet.mockImplementation(async (opts) => {
      calls += 1;
      if (opts.url.includes('/Board0/')) {
        return makeOkRes(
          opts.url,
          '<div class="r-list-container"><div class="r-ent"><div class="nrec"><span class="hl f3">20</span></div><div class="title"><a href="/bbs/Board0/M.1700000001.A.001.html">[測試] ok</a></div><div class="meta"><div class="author">op</div><div class="date">12/31</div></div></div></div>',
        );
      }
      return makeOkRes(opts.url, 'rate limited', 429);
    });

    const boards: BoardInfo[] = Array.from({ length: 12 }, (_, i) => ({
      name: `Board${i}`,
      nuser: 1000 - i,
      nuserRaw: String(1000 - i),
      className: 'TEST',
      title: `Board ${i}`,
    }));

    const hot = await fetchHotArticles({ hotBoards: boards, over18: true, refresh: true });
    expect(pttHttpCircuit.isOpen()).toBe(true);
    expect(calls).toBeLessThan(12);
    expect(hot.scannedBoards.length).toBeLessThanOrEqual(1);
    expect(hot.failedBoards.length).toBeGreaterThan(hot.scannedBoards.length);
    expect(getStaleHotArticles(true)).toBeNull();

    // Thumbnail hydrator makes 0 requests while circuit is open.
    const callsBeforeThumb = calls;
    const cancel = hydrateHotThumbnails({
      articles: [makeSummary('Board0', 'M.1700000001.A.001')],
      over18: true,
    });
    await new Promise((r) => setTimeout(r, 30));
    cancel();
    expect(calls).toBe(callsBeforeThumb);
  });

  it('does not cache degraded 200 OK HTML (empty boards, missing r-list-container, missing main-content)', async () => {
    mockNative.isNative = true;
    mockNative.httpGet
      .mockResolvedValueOnce(makeOkRes('https://www.ptt.cc/bbs/hotboards.html', '<html><body></body></html>'))
      .mockResolvedValueOnce(
        makeOkRes(
          'https://www.ptt.cc/bbs/hotboards.html',
          '<div class="b-ent"><a class="board" href="/bbs/NBA/index.html"><div class="board-name">NBA</div><div class="board-nuser">100</div><div class="board-class">籃球</div><div class="board-title">◎NBA</div></a></div>',
        ),
      );

    const b1 = await fetchHotBoards(false);
    expect(b1).toEqual([]);
    const b2 = await fetchHotBoards(false);
    expect(b2.length).toBe(1);

    mockNative.httpGet
      .mockResolvedValueOnce(makeOkRes('https://www.ptt.cc/bbs/NBA/index.html', '<html><body>maintenance</body></html>'))
      .mockResolvedValueOnce(
        makeOkRes(
          'https://www.ptt.cc/bbs/NBA/index.html',
          '<div class="r-list-container"><div class="r-ent"><div class="title"><a href="/bbs/NBA/M.1700000001.A.001.html">Ok</a></div><div class="meta"><div class="author">a</div><div class="date">12/31</div></div></div></div>',
        ),
      );
    const p1 = await fetchBoardPage({ board: 'NBA', over18: true }).catch(() => null);
    const p2 = await fetchBoardPage({ board: 'NBA', over18: true });
    expect(p1?.articles.length ?? 0).toBe(0);
    expect(p2.articles.length).toBe(1);

    mockNative.httpGet
      .mockResolvedValueOnce(
        makeOkRes('https://www.ptt.cc/bbs/NBA/M.1700000001.A.001.html', '<html><body>empty shell</body></html>'),
      )
      .mockResolvedValueOnce(
        makeOkRes(
          'https://www.ptt.cc/bbs/NBA/M.1700000001.A.001.html',
          '<div id="main-content"><div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">Real</span></div>Body line</div>',
        ),
      );
    await fetchArticleDetail({ board: 'NBA', articleId: 'M.1700000001.A.001', over18: true }).catch(() => {});
    const a2 = await fetchArticleDetail({ board: 'NBA', articleId: 'M.1700000001.A.001', over18: true });
    expect(a2.title).toBe('Real');
  });

  it('aborts pollSession immediately when signal is already aborted with 0 upstream fetches', async () => {
    const fetchSpy = vi.fn();
    const client = createPttPollingClient({
      maxSessions: 8,
      fetch: fetchSpy,
      classifyPollError: () => 'error',
      parsePushDelta: () => ({ pushes: [], media: [] }),
      onDetailUpdated: () => {},
      onInvalidateArticleCache: () => {},
    });
    const controller = new AbortController();
    controller.abort();
    await expect(
      client.pollSession({
        board: 'Test',
        cleanId: 'M.1700000001.A.001',
        over18: true,
        longPoll: false,
        timeoutMs: 3_000,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('ignores numeric substrings in 404 board errors for rate-limit checks and prefetch consecutiveErrors', async () => {
    const err404 = Object.assign(new Error('找不到看板「520」'), { status: 404 });
    expect(isPttRateLimitError(err404)).toBe(false);
    expect(isRateLimitOrOverloadError(err404)).toBe(false);

    const fetched: string[] = [];
    const res = await prefetchBoardsUnread({
      boards: ['520', '521', '522', '523', 'NBA'],
      over18: true,
      concurrency: 1,
      stepDelayMs: 0,
      fetcher: async ({ board }) => {
        fetched.push(board);
        if (board !== 'NBA') throw Object.assign(new Error(`找不到看板「${board}」`), { status: 404 });
        return {
          board: 'NBA',
          page: 1,
          prevPage: null,
          nextPage: null,
          query: null,
          articles: [],
          pinnedArticles: [],
        };
      },
    });
    expect(fetched).toEqual(['520', '521', '522', '523', 'NBA']);
    expect(res.circuitTripped).toBe(false);
    expect(res.checked).toBe(1);
  });

  it('skips negative caching for transient 429/503 HTTP link previews while caching 404', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('rate')) return new Response('', { status: 429 });
      if (url.includes('unavail')) return new Response('', { status: 503 });
      return new Response('', { status: 404 });
    });

    await fetchLinkPreview('https://example.com/rate');
    await fetchLinkPreview('https://example.com/unavail');
    await fetchLinkPreview('https://example.com/missing');

    expect(getCachedLinkPreview('https://example.com/rate')).toBeUndefined();
    expect(getCachedLinkPreview('https://example.com/unavail')).toBeUndefined();
    expect(getCachedLinkPreview('https://example.com/missing')).toBeNull();
  });

  it('preserves remaining TTL in invalidateHotFeedArticle', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    setCachedHotFeed(
      'all:1',
      {
        mode: 'all',
        articles: [
          { ...makeSummary('NBA', 'M.1.A.001'), createdAt: 1_000_000, ageHours: 0, hotScore: 10 },
          { ...makeSummary('NBA', 'M.2.A.002'), createdAt: 1_000_000, ageHours: 0, hotScore: 5 },
        ],
        scannedBoards: ['NBA'],
        skippedOver18Boards: [],
        failedBoards: [],
        updatedAt: 1_000_000,
      },
      10_000,
    );
    vi.advanceTimersByTime(8_000);
    invalidateHotFeedArticle('NBA', 'M.1.A.001');
    const stillValid = getCachedHotFeed('all:1');
    expect(stillValid?.articles.map((a) => a.id)).toEqual(['M.2.A.002']);

    // Should expire after the remaining 2s, not reset to full 180s.
    vi.advanceTimersByTime(3_000);
    expect(getCachedHotFeed('all:1')).toBeNull();
  });

  it('passes AbortSignal in loadDemoSnapshot and clears inflight promise on failure', async () => {
    let seenSignal: AbortSignal | undefined;
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async (_input, init) => {
        seenSignal = init?.signal ?? undefined;
        throw new Error('network down');
      })
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            version: 1,
            generatedAt: '2026-12-31T00:00:00Z',
            hotBoards: [],
            hotArticles: {
              mode: 'all',
              articles: [],
              scannedBoards: [],
              skippedOver18Boards: [],
              failedBoards: [],
              updatedAt: 0,
            },
            boards: {},
            articles: {},
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    await expect(loadDemoSnapshot()).rejects.toThrow();
    expect(seenSignal).toBeInstanceOf(AbortSignal);
    const snap = await loadDemoSnapshot();
    expect(snap).toBeTruthy();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('hardens HTML parsers, delta recovery, Nest OP flag, floor refs, linkPreview head slice, and tail push matching', () => {
    const strayAndWrapped =
      '</div><div class="wrapper"><div class="push"><span class="push-tag">推 </span><span class="push-userid">alice</span><span class="push-content">: after stray</span><span class="push-ipdatetime"> 12/31 12:00</span></div></div>';
    expect(parsePushDelta(strayAndWrapped, 'op', 5).pushes.map((p) => p.content)).toEqual(['after stray']);
    expect(parsePushDeltaDom(strayAndWrapped, 'op', 5).pushes.map((p) => p.content)).toEqual(['after stray']);

    const baseDetail: ArticleDetail = {
      id: 'M.1.A.001',
      board: 'Test',
      aid: '#1',
      author: 'op',
      authorId: 'op',
      title: 'T',
      category: null,
      cleanTitle: 'T',
      date: '',
      url: '',
      lines: [],
      pushes: [],
      media: [],
      stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
      hasAnsiArt: false,
      commentMode: 'nest',
    };
    const nestOpPush: PushItem = {
      floor: 1,
      tag: '→',
      userId: 'Anonymous',
      content: 'op anon',
      segments: [{ type: 'text', text: 'op anon' }],
      ipDatetime: '12/31 12:00',
      isOp: true,
      media: [],
      mode: 'nest',
    };
    const merged = appendPushesToArticleDetail(baseDetail, [nestOpPush]);
    expect(merged.pushes[0]?.isOp).toBe(true);

    expect(isHardOver18Html('<div class="over18-notice extra">18+</div>')).toBe(true);

    const plainSegs = [{ type: 'text' as const, text: 'no refs here' }];
    expect(tokenizeFloorRefs(plainSegs)).toBe(plainSegs);
    const hugeSegs = tokenizeFloorRefs([{ type: 'text', text: '>>999999999999999999999' }]);
    expect(hugeSegs.every((s) => s.type === 'text')).toBe(true);

    const nestedPreOrigin =
      '<div id="main-content"><div class="quote"><div class="push"><span class="push-tag">推 </span><span class="push-userid">q</span><span class="push-content">: quoted</span></div></div><span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span></div>';
    expect(parseArticleCheerio(nestedPreOrigin, 'Test', 'M.1.A.001').pushes).toHaveLength(0);
    expect(parseArticleDom(nestedPreOrigin, 'Test', 'M.1.A.001').pushes).toHaveLength(0);

    const firstPageHtml =
      '<div class="btn-group btn-group-paging"><a class="btn wide" href="/bbs/Test/index2.html">下頁 ›</a></div><div class="r-list-container"></div>';
    expect(parseBoardPage(firstPageHtml, 'Test').page).toBe(1);
    expect(parseBoardPageDom(firstPageHtml, 'Test').page).toBe(1);

    const preview = parseLinkPreviewHtml(
      '<html><head><!-- </head> --><title>Real Title</title></head><body></body></html>',
      'https://example.com/post',
    );
    expect(preview?.title).toBe('Real Title');

    const t0 = performance.now();
    parseBbsTailLines([`推 user: ${' '.repeat(6000)}12/31 12:00`], 'op');
    expect(performance.now() - t0).toBeLessThan(500);

    const idx = findMatchingRealPushIndex(
      [
        {
          floor: 1,
          tag: '推',
          userId: 'alice',
          content: '你好嗎?今天?',
          segments: [{ type: 'text', text: '你好嗎?今天?' }],
          ipDatetime: '12/31 12:00',
          isOp: false,
          media: [],
          mode: 'legacy',
        },
      ],
      { userId: 'alice', content: '你好嗎?今天😊', ipDatetime: '12/31 12:00', baseCount: 0 },
      new Set(),
    );
    expect(idx).toBe(0);
  });

  it('ref-counts coalesced waiters in trackedThreadsStore.checkForUpdates', async () => {
    trackedThreadsStore.upsert('guest', {
      board: 'Test',
      articleId: 'M.1700000001.A.001',
      title: 'T',
      author: 'op',
      source: 'manual',
      lastSeenFloor: 0,
      latestKnownFloor: 0,
      latestKnownPushCount: 0,
      now: Date.now(),
    });

    let resolveFetch!: (detail: ArticleDetail) => void;
    let upstreamSignal: AbortSignal | undefined;
    const deps = {
      fetchDetail: vi.fn((params: { signal?: AbortSignal }) => {
        upstreamSignal = params.signal;
        return new Promise<ArticleDetail>((resolve) => {
          resolveFetch = resolve;
        });
      }),
      pollOnce: vi.fn(),
      hasPollingSession: () => false,
      isNative: () => false,
      isDemo: () => false,
    };

    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = trackedThreadsStore.checkForUpdates('guest', {
      over18Confirmed: true,
      force: true,
      signal: c1.signal,
      deps: deps as never,
    });
    const p2 = trackedThreadsStore.checkForUpdates('guest', {
      over18Confirmed: true,
      force: true,
      signal: c2.signal,
      deps: deps as never,
    });
    await Promise.resolve();
    c1.abort();
    await p1.catch(() => {});
    expect(upstreamSignal?.aborted).toBe(false);

    resolveFetch({
      id: 'M.1700000001.A.001',
      board: 'Test',
      aid: '#1',
      author: 'op',
      authorId: 'op',
      title: 'T',
      category: null,
      cleanTitle: 'T',
      date: '',
      url: '',
      lines: [],
      pushes: [],
      media: [],
      stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
      hasAnsiArt: false,
      commentMode: 'legacy',
    });
    const r2 = await p2;
    expect(r2.checkedCount).toBe(1);
    expect(deps.fetchDetail).toHaveBeenCalledTimes(1);
  });

  it('preserves keyboardInset baseline on focusout before resize', () => {
    vi.useFakeTimers();
    const listeners = new Map<string, Set<() => void>>();
    const vv = {
      height: 844,
      offsetTop: 0,
      addEventListener: (ev: string, fn: () => void) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        listeners.get(ev)?.delete(fn);
      },
    };
    const origVv = window.visualViewport;
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    const uninstall = installKeyboardInsetSync();
    try {
      const input = document.createElement('input');
      document.body.appendChild(input);
      input.focus();
      input.dispatchEvent(new Event('focusin', { bubbles: true }));
      vv.height = 520;
      listeners.get('resize')?.forEach((fn) => fn());
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');

      // focusout before keyboard actually finishes animating down must NOT shrink baselineHeight to 520.
      input.blur();
      input.dispatchEvent(new Event('focusout', { bubbles: true }));
      vi.advanceTimersByTime(50);
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');

      vv.height = 844;
      listeners.get('resize')?.forEach((fn) => fn());
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('false');

      // Android adjustResize: both innerHeight and vv.height shrink together; keep
      // data-keyboard-open="true" after blur while the IME steps back open, then clear once restored.
      input.focus();
      input.dispatchEvent(new Event('focusin', { bubbles: true }));
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 520 });
      vv.height = 520;
      window.dispatchEvent(new Event('resize'));
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');

      input.blur();
      input.dispatchEvent(new Event('focusout', { bubbles: true }));
      vi.advanceTimersByTime(50);
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');

      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 680 });
      vv.height = 680;
      window.dispatchEvent(new Event('resize'));
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('true');

      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
      vv.height = 844;
      window.dispatchEvent(new Event('resize'));
      expect(document.documentElement.getAttribute('data-keyboard-open')).toBe('false');
      input.remove();
    } finally {
      uninstall();
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: origVv });
    }
  });

  it('covers Round 2 API/parser edge cases (native timeout, script comment in head, RS skip continuation, legacy push parity, circuit clamp & hotFeed probe)', async () => {
    // 1. Circuit breaker cooldown clamp (max 10 min)
    pttHttpCircuit.trip(429, 999_999_999, 1_000_000);
    expect(pttHttpCircuit.remainingMs(1_000_000)).toBe(10 * 60_000);
    pttHttpCircuit.reset();

    // 2. Native REQUEST_TIMEOUT and Android HTTP 429 rejection are NOT negatively cached
    mockNative.isNative = true;
    mockNative.fetchLinkPreview
      .mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'REQUEST_TIMEOUT' }))
      .mockRejectedValueOnce(Object.assign(new Error('HTTP 429'), { code: 'NETWORK_ERROR' }));
    await fetchLinkPreview('https://example.com/native-timeout');
    await fetchLinkPreview('https://example.com/native-429');
    expect(getCachedLinkPreview('https://example.com/native-timeout')).toBeUndefined();
    expect(getCachedLinkPreview('https://example.com/native-429')).toBeUndefined();

    // 3. `<!--` inside `<script>` does not swallow `</head>` or pull `<body>` og:title in
    const lp = parseLinkPreviewHtml(
      '<html><head><title>Real Head</title><script>const re = /<!--/;</script></head><body><!-- footer --><meta property="og:title" content="Body Leak"></body></html>',
      'https://example.com/head',
    );
    expect(lp?.title).toBe('Real Head');

    // 4. `<meta content="</head>">` and `<title></head>` do not truncate head
    const lpMeta = parseLinkPreviewHtml(
      '<html><head><meta name="x" content="</head>"><meta property="og:title" content="After Meta"></head><body></body></html>',
      'https://example.com/meta',
    );
    expect(lpMeta?.title).toBe('After Meta');

    // 5. Rejected out-of-range RS comment header skips its continuation lines
    const rsParsed = parseNestRsComments(
      [
        '\x1ealice|1|12/31 12:00|1.1.1.1|first',
        '\x1ebob|999999999|12/31 12:01|1.1.1.1|invalid floor',
        '\x1e+bob|leaked line',
        '\x1ecarol|2|12/31 12:02|1.1.1.1|second',
      ],
      'op',
      (text) => [{ type: 'text', text }],
    );
    expect(rsParsed.map((p) => p.content)).toEqual(['first', 'second']);

    // 6. extractLegacyPush matches DOMParser on empty first .push-userid and nested wrapper
    const trickyHtml =
      '<div id="main-content"><span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>' +
      '<div class="push"><span class="push-tag">推 </span><span class="push-userid"></span><span class="push-userid">alice</span><span class="push-content">: skipped</span><span class="push-ipdatetime"> 12/31 12:00</span></div>' +
      '<div class="push"><div><span class="push-tag">噓 </span></div><span class="push-userid">bob</span><span class="push-content">: nested tag</span><span class="push-ipdatetime"> 12/31 12:01</span></div>' +
      '</div>';
    expect(parseArticleCheerio(trickyHtml, 'Test', 'M.1.A.001').pushes.map((p) => [p.tag, p.userId, p.content])).toEqual(
      parseArticleDom(trickyHtml, 'Test', 'M.1.A.001').pushes.map((p) => [p.tag, p.userId, p.content]),
    );
    expect(parseArticleCheerio(trickyHtml, 'Test', 'M.1.A.001').pushes.map((p) => [p.tag, p.userId, p.content])).toEqual([
      ['噓', 'bob', 'nested tag'],
    ]);

    // 7. hotFeed refresh: true runs a single-board probe when circuit is open and recovers on 200 OK
    pttHttpCircuit.trip(429);
    expect(pttHttpCircuit.isOpen()).toBe(true);
    mockNative.httpGet.mockImplementation(async (opts) =>
      makeOkRes(
        opts.url,
        '<div class="r-list-container"><div class="r-ent"><div class="nrec"><span class="hl f3">15</span></div><div class="title"><a href="/bbs/NBA/M.1700000099.A.001.html">[測試] recovered</a></div><div class="meta"><div class="author">op</div><div class="date">12/31</div></div></div></div>',
      ),
    );
    const recovered = await fetchHotArticles({
      hotBoards: [
        { name: 'NBA', nuser: 500, nuserRaw: '500', className: '籃球', title: 'NBA' },
        { name: 'C_Chat', nuser: 400, nuserRaw: '400', className: '閒聊', title: 'C_Chat' },
      ],
      over18: true,
      refresh: true,
    });
    expect(pttHttpCircuit.isOpen()).toBe(false);
    expect(recovered.scannedBoards).toEqual(['NBA', 'C_Chat']);

    // 8. Unclosed <title> and unclosed <title attr> never leak later <script> og:title
    expect(
      parseLinkPreviewHtml(
        '<html><head><title>Unclosed</head><body><script>var s=\'<meta property="og:title" content="Leaked">\';</script></body></html>',
        'https://example.com/unclosed-title',
      ),
    ).toBeNull();
    expect(
      parseLinkPreviewHtml(
        '<head><title x="unclosed><script><meta property=\'og:title\' content=\'Leaked\'></script>',
        'https://example.com/unclosed-title-attr',
      ),
    ).toBeNull();

    // 9. hotFeed probe returning degraded 200 OK (no r-list-container) must NOT reset circuit or fan out
    pttHttpCircuit.trip(429);
    let probeCalls = 0;
    mockNative.httpGet.mockImplementation(async (opts) => {
      probeCalls += 1;
      return makeOkRes(opts.url, '<html><body>challenge shell</body></html>', 200);
    });
    await expect(
      fetchHotArticles({
        hotBoards: [
          { name: 'NBA', nuser: 500, nuserRaw: '500', className: '籃球', title: 'NBA' },
          { name: 'C_Chat', nuser: 400, nuserRaw: '400', className: '閒聊', title: 'C_Chat' },
        ],
        over18: true,
        refresh: true,
      }),
    ).rejects.toThrow();
    expect(probeCalls).toBe(1);
    expect(pttHttpCircuit.isOpen()).toBe(true);

    // 10. over18=false probe hitting /ask/over18 on Gossiping still closes circuit and scans NBA
    const over18Html =
      '<div class="over18-notice"><form action="/ask/over18" method="post"><button name="yes" value="yes">我同意</button></form></div>';
    const nbaHtml =
      '<div class="r-list-container"><div class="r-ent"><div class="nrec"><span class="hl f3">15</span></div><div class="title"><a href="/bbs/NBA/M.1700000100.A.001.html">[測試] after over18</a></div><div class="meta"><div class="author">op</div><div class="date">12/31</div></div></div></div>';
    mockNative.httpGet.mockImplementation(async (opts) =>
      makeOkRes(opts.url, opts.url.includes('/Gossiping/') ? over18Html : nbaHtml),
    );
    const over18Recovered = await fetchHotArticles({
      hotBoards: [
        { name: 'Gossiping', nuser: 900, nuserRaw: '900', className: '綜合', title: 'Gossiping' },
        { name: 'NBA', nuser: 500, nuserRaw: '500', className: '籃球', title: 'NBA' },
      ],
      over18: false,
      refresh: true,
    });
    expect(pttHttpCircuit.isOpen()).toBe(false);
    expect(over18Recovered.skippedOver18Boards).toEqual(['Gossiping']);
    expect(over18Recovered.scannedBoards).toEqual(['NBA']);
    expect(over18Recovered.failedBoards).toEqual([]);

    // 11. over18=false probe with mid-probe concurrent re-trip stays open, stops fan-out, and rejects (no empty-feed wipe)
    pttHttpCircuit.trip(429);
    let retripCalls = 0;
    mockNative.httpGet.mockImplementation(async (opts) => {
      retripCalls += 1;
      pttHttpCircuit.trip(503);
      return makeOkRes(opts.url, over18Html);
    });
    await expect(
      fetchHotArticles({
        hotBoards: [
          { name: 'Gossiping', nuser: 900, nuserRaw: '900', className: '綜合', title: 'Gossiping' },
          { name: 'NBA', nuser: 500, nuserRaw: '500', className: '籃球', title: 'NBA' },
        ],
        over18: false,
        refresh: true,
      }),
    ).rejects.toThrow();
    expect(retripCalls).toBe(1);
    expect(pttHttpCircuit.isOpen()).toBe(true);

    // 12. over18=false probe with exclusively over-18 boards still resolves cleanly when circuit resets
    mockNative.httpGet.mockImplementation(async (opts) => makeOkRes(opts.url, over18Html));
    const over18Only = await fetchHotArticles({
      hotBoards: [{ name: 'Gossiping', nuser: 900, nuserRaw: '900', className: '綜合', title: 'Gossiping' }],
      over18: false,
      refresh: true,
    });
    expect(pttHttpCircuit.isOpen()).toBe(false);
    expect(over18Only.skippedOver18Boards).toEqual(['Gossiping']);
    expect(over18Only.failedBoards).toEqual([]);
  });
});

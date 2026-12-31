// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PushItem } from '../../shared/types';
import type { PttHttpGetOptions, PttHttpResponse } from '../native/pttNative';

const mockNativeState = vi.hoisted(() => ({
  isNative: false,
  httpGet: vi.fn<(opts: PttHttpGetOptions) => Promise<PttHttpResponse>>(),
  cancelNativeHttpRequest: vi.fn<(requestId: string) => void>(),
}));

vi.mock('../native/pttNative', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../native/pttNative')>();
  return {
    ...actual,
    isNativeApp: () => mockNativeState.isNative,
    cancelNativeHttpRequest: (requestId: string) => mockNativeState.cancelNativeHttpRequest(requestId),
    PttNative: {
      ...actual.PttNative,
      httpGet: (opts: PttHttpGetOptions) => mockNativeState.httpGet(opts),
    },
  };
});

import {
  appendPushesToArticleDetail,
  buildLongPollHeaders,
  buildPollingDeltaCandidates,
  buildPollingDeltaPath,
  buildRefollowPollUrl,
  isArticleLikelyStale,
} from '../../shared/polling';
import { fetchHotArticles, getStaleHotArticles } from './hotFeed';
import {
  clearPttApiCacheForTests,
  extractArticlePollingMeta,
  fetchArticleDetail,
  fetchArticlePreviewDetail,
  fetchBoardClass,
  fetchBoardPage,
  fetchHotBoards,
  fetchTrackedArticleHtml,
  getNativePollingHtmlStamp,
  getStaleHotBoards,
  hasNativePollingSession,
  invalidateArticleCache,
  invalidateBoardCache,
  pollArticlePushesOnce,
  probeArticleLongPollOnce,
  splicePollingContentHtml,
  syncCachedArticleDetail,
} from './pttApi';
import { boardApiRuntimeCachePattern } from '../../vite.config';
import {
  DEMO_SNAPSHOT_MISSING_NOTICE,
  setDemoModeOverrideForTests,
} from '../lib/demoMode';
import { clearDemoSnapshotCacheForTests, loadDemoSnapshot } from '../lib/demoSnapshot';
import {
  formatOptimisticPushTime,
  reconcileOptimisticPushes,
  type OptimisticPushEntry,
} from '../components/Reader/ArticleReader';

const SAMPLE_ARTICLE_HTML = `
<div id="main-content" class="bbs-screen bbs-content">
  <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">opUser ()</span></div>
  <div class="article-metaline-right"><span class="article-meta-tag">看板</span><span class="article-meta-value">Test</span></div>
  <div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[測試] 快取測試</span></div>
  <div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Sun Dec 27 00:47:30 2026</span></div>
  Hello body
  --
  <span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>
</div>
<div id="article-polling" data-pollurl="/poll/Test/M.1798303652.A.D8E.html?cacheKey=2117-1&amp;offset=296&amp;offset-sig=abc" data-longpollurl="/v1/longpoll?id=deadbeef" data-offset="296"></div>
`;

describe('PTT live push polling hydration & cache-busting', () => {
  afterEach(() => {
    mockNativeState.isNative = false;
    mockNativeState.httpGet.mockReset();
    mockNativeState.cancelNativeHttpRequest.mockReset();
    setDemoModeOverrideForTests(null);
    clearDemoSnapshotCacheForTests();
    clearPttApiCacheForTests();
    vi.restoreAllMocks();
  });

  it('extracts #article-polling metadata and splices new push HTML inside #main-content', () => {
    const meta = extractArticlePollingMeta(SAMPLE_ARTICLE_HTML);
    expect(meta).not.toBeNull();
    expect(meta!.pollUrl).toBe('/poll/Test/M.1798303652.A.D8E.html?cacheKey=2117-1&offset=296&offset-sig=abc');
    expect(meta!.longPollUrl).toBe('/v1/longpoll?id=deadbeef');
    expect(meta!.offset).toBe(296);

    const deltaHtml =
      '<div class="push"><span class="push-tag">推 </span><span class="push-userid">alice</span><span class="push-content">: 即時推文</span><span class="push-ipdatetime"> 12/27 01:00</span></div>';
    const spliced = splicePollingContentHtml(SAMPLE_ARTICLE_HTML, meta!.tagStart, deltaHtml);
    expect(spliced).toContain('即時推文</span><span class="push-ipdatetime"> 12/27 01:00</span></div></div>');

    // Must reject protocol-relative // URLs
    const protoRelative = `<div id="article-polling" data-pollurl="//evil.example/poll" data-longpollurl="/v1/longpoll?id=1" data-offset="10"></div>`;
    expect(extractArticlePollingMeta(protoRelative)).toBeNull();
    const protoRelativeLp = `<div id="article-polling" data-pollurl="/poll/Test/M.1.A.1.html" data-longpollurl="//evil.example/lp" data-offset="10"></div>`;
    expect(extractArticlePollingMeta(protoRelativeLp)).toBeNull();
  });

  it('hydrates live pushes via /v1/longpoll + /poll and sets no-cache headers on native refresh: true', async () => {
    mockNativeState.isNative = true;
    const httpGetMock = mockNativeState.httpGet.mockImplementation(async (opts) => {
      if (opts.url.includes('/bbs/Test/M.1798303652.A.D8E.html')) {
        return { status: 200, body: SAMPLE_ARTICLE_HTML, url: opts.url };
      }
      if (opts.url.includes('/v1/longpoll?id=deadbeef')) {
        return {
          status: 200,
          body: JSON.stringify({ size: 512, sig: 'sig512' }),
          url: opts.url,
        };
      }
      if (opts.url.includes('/poll/Test/M.1798303652.A.D8E.html') && opts.url.includes('size=512')) {
        return {
          status: 200,
          body: JSON.stringify({
            success: true,
            contentHtml:
              '<div class="push"><span class="push-tag">→ </span><span class="push-userid">opUser</span><span class="push-content">: 剛推完馬上出現</span><span class="push-ipdatetime"> 12/27 01:02</span></div>',
          }),
          url: opts.url,
        };
      }
      throw new Error(`Unexpected URL: ${opts.url}`);
    });

    const detail = await fetchArticleDetail({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      refresh: true,
    });

    expect(detail.pushes).toHaveLength(1);
    expect(detail.pushes[0]).toMatchObject({
      tag: '→',
      userId: 'opUser',
      content: '剛推完馬上出現',
      isOp: true,
    });

    // First call (article HTML) must include cache-buster and Cache-Control: no-cache
    const firstCall = httpGetMock.mock.calls[0][0];
    expect(firstCall.url).toMatch(/_t=\d+/);
    expect(firstCall.headers?.['Cache-Control']).toBe('no-cache');
    expect(firstCall.headers?.Pragma).toBe('no-cache');

    // Second call (/v1/longpoll) must match bbs.js: no &_t cache-buster and Accept: application/json
    const lpCall = httpGetMock.mock.calls[1][0];
    expect(lpCall.url).toBe('https://www.ptt.cc/v1/longpoll?id=deadbeef');
    expect(lpCall.url).not.toContain('_t=');
    expect(lpCall.headers?.Accept).toBe('application/json, */*');
  });

  it('hydrates inline on initial open (refresh: false) when board pushScore exceeds static HTML, recovers drifted cacheKey 404, and prevents push regression', async () => {
    mockNativeState.isNative = true;
    const staleHtml = `
      <div id="main-content" class="bbs-screen bbs-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">opUser ()</span></div>
        <div class="article-metaline-right"><span class="article-meta-tag">看板</span><span class="article-meta-value">MobileComm</span></div>
        <div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[閒聊] MinPtt</span></div>
        <div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Sun Dec 27 20:01:24 2026</span></div>
        Body
        <div class="push"><span class="push-tag">推 </span><span class="push-userid">u1</span><span class="push-content">: first</span><span class="push-ipdatetime"> 12/27 20:12</span></div>
      </div>
      <div id="article-polling" data-pollurl="/poll/MobileComm/M.1798372886.A.FE7.html?cacheKey=2119-1011344653&amp;offset=500&amp;offset-sig=sig500" data-longpollurl="/v1/longpoll?id=feedface" data-offset="500"></div>
    `;

    let longPollDormant = false;
    const seenUrls: string[] = [];
    mockNativeState.httpGet.mockImplementation(async (opts) => {
      seenUrls.push(opts.url);
      if (opts.url.includes('/bbs/MobileComm/M.1798372886.A.FE7.html')) {
        return { status: 200, body: staleHtml, url: opts.url };
      }
      if (opts.url.includes('/v1/longpoll?id=feedface')) {
        if (longPollDormant) {
          throw new Error('The request timed out.');
        }
        return {
          status: 200,
          body: JSON.stringify({
            size: 900,
            sig: 'sig900',
            cacheKey: '2119-1011344652', // shifted by 1 vs static HTML
          }),
          url: opts.url,
          lastModified: 'Sun, 27 Dec 2026 12:55:43 GMT',
        };
      }
      // Must try drifted cacheKey first and succeed (original cacheKey would 404)
      if (opts.url.includes('cacheKey=2119-1011344652') && opts.url.includes('size=900')) {
        return {
          status: 200,
          body: JSON.stringify({
            success: true,
            pollUrl:
              '/poll/MobileComm/M.1798372886.A.FE7.html?cacheKey=2119-1011344652&offset=900&offset-sig=sig900',
            contentHtml:
              '<div class="push"><span class="push-tag">推 </span><span class="push-userid">u2</span><span class="push-content">: second</span><span class="push-ipdatetime"> 12/27 20:45</span></div>' +
              '<div class="push"><span class="push-tag">推 </span><span class="push-userid">u3</span><span class="push-content">: third</span><span class="push-ipdatetime"> 12/27 20:47</span></div>',
          }),
          url: opts.url,
        };
      }
      return { status: 404, body: '404', url: opts.url };
    });

    // Initial open (refresh: false) with board list expectedPushScore = 3 -> hydrates inline immediately!
    const opened = await fetchArticleDetail({
      board: 'MobileComm',
      articleId: 'M.1798372886.A.FE7',
      over18: true,
      refresh: false,
      expectedPushScore: 3,
    });
    expect(opened.pushes).toHaveLength(3);
    expect(opened.pushes.map((p) => p.userId)).toEqual(['u1', 'u2', 'u3']);
    expect(seenUrls.some((u) => u.includes('cacheKey=2119-1011344652'))).toBe(true);

    // Later refresh when nchan buffer expired (longpoll times out) and static HTML is still 900s-stale:
    // must NOT regress from 3 pushes back down to 1!
    longPollDormant = true;
    const refreshed = await fetchArticleDetail({
      board: 'MobileComm',
      articleId: 'M.1798372886.A.FE7',
      over18: true,
      refresh: true,
    });
    expect(refreshed.pushes).toHaveLength(3);
    expect(refreshed.pushes.map((p) => p.userId)).toEqual(['u1', 'u2', 'u3']);
  });

  it('streams real-time Live pushes via pollArticlePushesOnce with If-Modified-Since + If-None-Match: 0 and advances pollUrl', async () => {
    mockNativeState.isNative = true;
    const lpCalls: PttHttpGetOptions[] = [];
    let pollRound = 0;

    mockNativeState.httpGet.mockImplementation(async (opts) => {
      if (opts.url.includes('/bbs/Test/M.1798303652.A.D8E.html')) {
        return { status: 200, body: SAMPLE_ARTICLE_HTML, url: opts.url };
      }
      if (opts.url.includes('/v1/longpoll?id=deadbeef')) {
        lpCalls.push(opts);
        pollRound++;
        if (pollRound === 1) {
          return {
            status: 200,
            body: JSON.stringify({ size: 512, sig: 'sig512', cacheKey: '2117-1' }),
            url: opts.url,
            lastModified: 'Sun, 27 Dec 2026 12:58:00 GMT',
          };
        }
        if (pollRound === 2) {
          return {
            status: 200,
            body: JSON.stringify({ size: 700, sig: 'sig700', cacheKey: '2117-1' }),
            url: opts.url,
            lastModified: 'Sun, 27 Dec 2026 12:58:05 GMT',
            etag: '"7"',
          };
        }
        throw new Error('The request timed out.');
      }
      if (opts.url.includes('size=512')) {
        return {
          status: 200,
          body: JSON.stringify({
            success: true,
            pollUrl: '/poll/Test/M.1798303652.A.D8E.html?cacheKey=2117-1&offset=512&offset-sig=sig512',
            contentHtml:
              '<div class="push"><span class="push-tag">推 </span><span class="push-userid">alice</span><span class="push-content">: 第一波</span><span class="push-ipdatetime"> 12/27 12:58</span></div>',
          }),
          url: opts.url,
        };
      }
      if (opts.url.includes('offset=512') && opts.url.includes('size=700')) {
        return {
          status: 200,
          body: JSON.stringify({
            success: true,
            pollUrl: '/poll/Test/M.1798303652.A.D8E.html?cacheKey=2117-1&offset=700&offset-sig=sig700',
            contentHtml:
              '<div class="push"><span class="push-tag">→ </span><span class="push-userid">opUser</span><span class="push-content">: 第二波 https://i.imgur.com/live01.png</span><span class="push-ipdatetime"> 12/27 12:58</span></div>',
          }),
          url: opts.url,
        };
      }
      throw new Error(`Unexpected URL: ${opts.url}`);
    });

    // Initial open without stale hint returns immediately without blocking on longpoll
    const initial = await fetchArticleDetail({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      refresh: false,
    });
    expect(initial.pushes).toHaveLength(0);
    expect(lpCalls).toHaveLength(0);

    // Round 1 (background or first live tick): no If-Modified-Since yet
    const r1 = await pollArticlePushesOnce({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      longPoll: true,
    });
    expect(r1.status).toBe('updated');
    expect(r1.basePushCount).toBe(0);
    expect(r1.pushes).toHaveLength(1);
    expect(r1.pushes![0]).toMatchObject({ floor: 1, userId: 'alice', content: '第一波' });
    expect(lpCalls[0].headers?.['If-Modified-Since']).toBeUndefined();

    // Round 2 (live cursor active): MUST pair If-Modified-Since with If-None-Match: '0'
    const r2 = await pollArticlePushesOnce({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      longPoll: true,
    });
    expect(r2.status).toBe('updated');
    expect(r2.basePushCount).toBe(1);
    expect(r2.pushes).toHaveLength(1);
    expect(r2.pushes![0]).toMatchObject({ floor: 2, userId: 'opUser', isOp: true });
    expect(r2.media).toHaveLength(1);
    expect(lpCalls[1].headers?.['If-Modified-Since']).toBe('Sun, 27 Dec 2026 12:58:00 GMT');
    expect(lpCalls[1].headers?.['If-None-Match']).toBe('0');

    // Round 3: passes received ETag '"7"' and maps timeout error to status: 'timeout'
    const r3 = await pollArticlePushesOnce({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      longPoll: true,
    });
    expect(r3.status).toBe('timeout');
    expect(lpCalls[2].headers?.['If-Modified-Since']).toBe('Sun, 27 Dec 2026 12:58:05 GMT');
    expect(lpCalls[2].headers?.['If-None-Match']).toBe('"7"');

    // Cached article now reflects both streamed pushes without refetching
    const merged = appendPushesToArticleDetail(
      appendPushesToArticleDetail(initial, r1.pushes!, r1.media),
      r2.pushes!,
      r2.media,
    );
    expect(merged.stats).toEqual({ total: 2, push: 1, boo: 0, arrow: 1, score: 1 });
    expect(merged.media).toHaveLength(1);
  });

  it('coalesces concurrent pollArticlePushesOnce calls for the same article into a single upstream poll and keeps upstream alive when only one waiter aborts', async () => {
    mockNativeState.isNative = true;
    const pollDeferreds: Array<() => void> = [];
    let lpCalls = 0;

    mockNativeState.httpGet.mockImplementation(async (opts) => {
      if (opts.url.includes('/bbs/Test/M.1798303652.A.D8E.html')) {
        return { status: 200, body: SAMPLE_ARTICLE_HTML, url: opts.url };
      }
      if (opts.url.includes('/v1/longpoll?id=deadbeef')) {
        lpCalls++;
        return {
          status: 200,
          body: JSON.stringify({ size: 512, sig: 'sig512', cacheKey: '2117-1' }),
          url: opts.url,
          lastModified: 'Sun, 27 Dec 2026 12:59:00 GMT',
        };
      }
      if (opts.url.includes('size=512')) {
        await new Promise<void>((resolve) => pollDeferreds.push(resolve));
        return {
          status: 200,
          body: JSON.stringify({
            success: true,
            pollUrl: '/poll/Test/M.1798303652.A.D8E.html?cacheKey=2117-1&offset=512&offset-sig=sig512',
            contentHtml:
              '<div class="push"><span class="push-tag">推 </span><span class="push-userid">alice</span><span class="push-content">: 僅出現一次</span><span class="push-ipdatetime"> 12/27 12:59</span></div>',
          }),
          url: opts.url,
        };
      }
      throw new Error(`Unexpected URL: ${opts.url}`);
    });

    await fetchArticleDetail({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      refresh: false,
    });

    // Launch three overlapping pollArticlePushesOnce calls simultaneously (one will abort)
    const abortCtrl = new AbortController();
    const p1 = pollArticlePushesOnce({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      longPoll: false,
      sincePushCount: 0,
    });
    const p2 = pollArticlePushesOnce({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      longPoll: true,
      sincePushCount: 0,
    });
    const p3 = pollArticlePushesOnce({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      longPoll: true,
      sincePushCount: 0,
      signal: abortCtrl.signal,
    });

    // Coalesced into strictly ONE upstream /v1/longpoll and ONE /poll/... request
    await vi.waitFor(() => expect(pollDeferreds).toHaveLength(1));
    expect(lpCalls).toBe(1);

    abortCtrl.abort();
    await expect(p3).rejects.toMatchObject({ name: 'AbortError' });

    pollDeferreds[0]();
    const [res1, res2] = await Promise.all([p1, p2]);
    expect(res1).toMatchObject({ status: 'updated', basePushCount: 0, totalPushes: 1 });
    expect(res2).toMatchObject({ status: 'updated', basePushCount: 0, totalPushes: 1 });
    expect(res1.pushes).toHaveLength(1);
    expect(res2.pushes).toHaveLength(1);

    // Cached article must contain exactly 1 push, never 2!
    const cached = await fetchArticleDetail({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      refresh: false,
    });
    expect(cached.pushes).toHaveLength(1);
    expect(cached.pushes[0].content).toBe('僅出現一次');
  });

  it('returns status: refetch when /v1/longpoll reports file size shrink after a Nest comment edit/delete/merge', async () => {
    mockNativeState.isNative = true;
    mockNativeState.httpGet.mockImplementation(async (opts) => {
      if (opts.url.includes('/bbs/Test/M.1798303652.A.D8E.html')) {
        return { status: 200, body: SAMPLE_ARTICLE_HTML, url: opts.url };
      }
      if (opts.url.includes('/v1/longpoll?id=deadbeef')) {
        // SAMPLE_ARTICLE_HTML has data-offset="256"; return smaller size 200 (e.g. deleted comment)
        return {
          status: 200,
          body: JSON.stringify({ size: 200, sig: 'sig200', cacheKey: '2117-1' }),
          url: opts.url,
          lastModified: 'Sun, 27 Dec 2026 13:00:00 GMT',
        };
      }
      throw new Error(`Unexpected URL: ${opts.url}`);
    });

    await fetchArticleDetail({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      refresh: false,
    });

    const res = await pollArticlePushesOnce({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      longPoll: true,
    });
    expect(res.status).toBe('refetch');
  });

  it('builds cacheKey-recovered delta candidates, paired longpoll headers, refollow URLs, and staleness checks', () => {
    expect(
      buildPollingDeltaCandidates(
        '/poll/Gossiping/M.1.A.1.html?cacheKey=2119-100&offset=10&offset-sig=a',
        20,
        'b',
        '2119-99',
      ),
    ).toEqual([
      '/poll/Gossiping/M.1.A.1.html?cacheKey=2119-99&offset=10&offset-sig=a&size=20&size-sig=b',
      '/poll/Gossiping/M.1.A.1.html?cacheKey=2119-100&offset=10&offset-sig=a&size=20&size-sig=b',
    ]);
    expect(
      buildPollingDeltaCandidates(
        '/poll/Gossiping/M.1.A.1.html?cacheKey=2119-100&offset=10&offset-sig=a',
        20,
        'b',
        '2119-100',
      ),
    ).toEqual([
      '/poll/Gossiping/M.1.A.1.html?cacheKey=2119-100&offset=10&offset-sig=a&size=20&size-sig=b',
    ]);

    expect(buildLongPollHeaders()).toEqual({ Accept: 'application/json, */*' });
    expect(buildLongPollHeaders({ lastModified: 'Sun, 27 Dec 2026 12:00:00 GMT', etag: null })).toEqual({
      Accept: 'application/json, */*',
      'If-Modified-Since': 'Sun, 27 Dec 2026 12:00:00 GMT',
      'If-None-Match': '0',
    });
    expect(
      buildRefollowPollUrl('/poll/Gossiping/M.1.A.1.html?cacheKey=1&offset=10&offset-sig=a', 55, 'sig55', '2119-99'),
    ).toBe('/poll/Gossiping/M.1.A.1.html?cacheKey=2119-99&offset=55&offset-sig=sig55');

    expect(isArticleLikelyStale({ pushes: [], stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 } }, 2)).toBe(true);
    expect(isArticleLikelyStale({ pushes: [], stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 } }, -10)).toBe(true);
    expect(
      isArticleLikelyStale(
        {
          pushes: Array.from({ length: 5 }, (_, i) => ({
            floor: i + 1,
            tag: '推' as const,
            userId: `u${i}`,
            content: 'ok',
            segments: [],
            ipDatetime: '',
            isOp: false,
            media: [],
          })),
          stats: { total: 5, push: 4, boo: 0, arrow: 1, score: 4 },
        },
        4,
      ),
    ).toBe(false);
  });

  it('sends cache: no-store and _t cache-buster on web refresh: true', async () => {
    mockNativeState.isNative = false;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'M.1798303652.A.D8E',
          board: 'Test',
          aid: '#1hB--asE',
          author: 'opUser',
          authorId: 'opUser',
          title: 'test',
          category: null,
          cleanTitle: 'test',
          date: '',
          url: 'https://www.ptt.cc/bbs/Test/M.1798303652.A.D8E.html',
          lines: [],
          pushes: [],
          media: [],
          stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await fetchArticleDetail({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      refresh: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/refresh=1&_t=\d+/);
    expect(init?.cache).toBe('no-store');
  });

  it('cache-busts fetchBoardPage on native and web when refresh: true', async () => {
    const sampleBoardHtml = `
      <div class="r-list-container action-bar-margin bbs-screen">
        <div class="r-ent">
          <div class="nrec"><span class="hl f2">1</span></div>
          <div class="title"><a href="/bbs/Test/M.1798305753.A.C7F.html">[測試] Fresh Post</a></div>
          <div class="meta"><div class="author">demo</div><div class="date">12/27</div></div>
        </div>
      </div>
    `;

    // Native path: refresh: true bypasses 10s nativeCache and sends no-cache + _t
    mockNativeState.isNative = true;
    const httpGetMock = mockNativeState.httpGet.mockResolvedValue({
      status: 200,
      body: sampleBoardHtml,
      url: 'https://www.ptt.cc/bbs/Test/index.html',
    });

    await fetchBoardPage({ board: 'Test', over18: true, refresh: false });
    await fetchBoardPage({ board: 'Test', over18: true, refresh: false });
    expect(httpGetMock).toHaveBeenCalledTimes(1);

    const refreshed = await fetchBoardPage({ board: 'Test', over18: true, refresh: true });
    expect(httpGetMock).toHaveBeenCalledTimes(2);
    expect(refreshed.articles).toHaveLength(1);
    const refreshOpts = httpGetMock.mock.calls[1][0];
    expect(refreshOpts.url).toMatch(/\/bbs\/Test\/index\.html\?_t=\d+/);
    expect(refreshOpts.headers?.['Cache-Control']).toBe('no-cache');
    expect(refreshOpts.headers?.Pragma).toBe('no-cache');

    // Web path: refresh: true sends refresh=1&_t=... + cache: no-store + no-cache headers
    mockNativeState.isNative = false;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          board: 'Test',
          page: null,
          prevPage: null,
          nextPage: null,
          query: null,
          requiresOver18: false,
          articles: [],
          pinnedArticles: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await fetchBoardPage({ board: 'Test', over18: true, refresh: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [webUrl, webInit] = fetchMock.mock.calls[0];
    expect(String(webUrl)).toMatch(/\/api\/boards\/Test\/articles\?.*refresh=1&_t=\d+/);
    expect(webInit?.cache).toBe('no-store');
    expect((webInit?.headers as Record<string, string>)?.['Cache-Control']).toBe('no-cache');
    expect((webInit?.headers as Record<string, string>)?.Pragma).toBe('no-cache');
  });
});

describe('ArticleReader optimistic push reconciliation', () => {
  const makeRealPush = (floor: number, userId: string, content: string): PushItem => ({
    floor,
    tag: '推',
    userId,
    content,
    segments: [{ type: 'text', text: content }],
    ipDatetime: '12/27 01:05',
    isOp: false,
    media: [],
  });

  it('appends pending optimistic pushes immediately and deduplicates cleanly once server pushes arrive', () => {
    const existing = [makeRealPush(1, 'bob', 'earlier push')];
    const optimistic: OptimisticPushEntry[] = [
      { id: 'o1', tag: '推', userId: 'alice', content: '剛推的留言', ipDatetime: '12/27 01:06', baseCount: 1 },
      { id: 'o2', tag: '→', userId: 'alice', content: '第二行續推', ipDatetime: '12/27 01:06', baseCount: 1 },
    ];

    // Before server refresh includes them: both appear immediately at floors 2 & 3
    const before = reconcileOptimisticPushes(existing, optimistic, 'opUser');
    expect(before.mergedPushes).toHaveLength(3);
    expect(before.mergedPushes[1]).toMatchObject({ floor: 2, userId: 'alice', content: '剛推的留言' });
    expect(before.mergedPushes[2]).toMatchObject({ floor: 3, userId: 'alice', content: '第二行續推' });
    expect(before.remainingOptimistic).toHaveLength(2);

    // Partial arrival: first line arrives, second stays pending without duplicating first
    const partial = reconcileOptimisticPushes(
      [...existing, makeRealPush(2, 'alice', '剛推的留言')],
      optimistic,
      'opUser',
    );
    expect(partial.mergedPushes).toHaveLength(3);
    expect(partial.remainingOptimistic).toHaveLength(1);
    expect(partial.remainingOptimistic[0].id).toBe('o2');

    // Full arrival: both deduplicated cleanly
    const after = reconcileOptimisticPushes(
      [
        ...existing,
        makeRealPush(2, 'alice', '剛推的留言'),
        makeRealPush(3, 'alice', '第二行續推'),
      ],
      optimistic,
      'opUser',
    );
    expect(after.mergedPushes).toHaveLength(3);
    expect(after.remainingOptimistic).toHaveLength(0);
  });

  it('handles repeated identical pushes without collapsing two separate submissions into one', () => {
    const existing = [makeRealPush(1, 'alice', '推一個')];
    const optimistic: OptimisticPushEntry[] = [
      { id: 'o1', tag: '推', userId: 'alice', content: '推一個', ipDatetime: '12/27 01:06', baseCount: 1 },
      { id: 'o2', tag: '→', userId: 'alice', content: '推一個', ipDatetime: '12/27 01:06', baseCount: 1 },
    ];

    // Only one new server push arrived -> the second optimistic copy must remain visible
    const res = reconcileOptimisticPushes(
      [...existing, makeRealPush(2, 'alice', '推一個')],
      optimistic,
      'opUser',
    );
    expect(res.mergedPushes).toHaveLength(3);
    expect(res.remainingOptimistic).toHaveLength(1);
  });

  it('formats optimistic push timestamp as MM/DD HH:mm', () => {
    const sample = new Date('2026-12-27T01:05:00+08:00');
    expect(formatOptimisticPushTime(sample)).toBe('12/27 01:05');
  });
});

describe('Web Demo mode static snapshot routing (zero proxy, zero /api)', () => {
  afterEach(() => {
    mockNativeState.isNative = false;
    setDemoModeOverrideForTests(null);
    clearDemoSnapshotCacheForTests();
    clearPttApiCacheForTests();
    vi.restoreAllMocks();
  });

  it('serves hotboards, hotArticles, board lists, in-memory search, and article details from demo-snapshot.json with a single fetch', async () => {
    mockNativeState.isNative = false;
    setDemoModeOverrideForTests({
      demoMode: true,
      channel: 'stable',
      baseUrl: '/minptt/demo/',
    });

    const snapshotPayload = {
      version: 1,
      generatedAt: '2026-12-27T03:30:00.000Z',
      hotBoards: [
        { name: 'NBA', nuser: 4321, nuserRaw: '4321', className: '籃球', title: '◎[NBA] 季後賽' },
      ],
      hotArticles: {
        mode: 'all',
        articles: [
          {
            id: 'M.1798265140.A.C62',
            board: 'NBA',
            title: '[BOX ] Nuggets 116:108 Warriors',
            category: 'BOX',
            cleanTitle: 'Nuggets 116:108 Warriors',
            isReply: false,
            author: 'Rambo',
            date: '12/27',
            pushRaw: '爆',
            pushScore: 100,
            url: 'https://www.ptt.cc/bbs/NBA/M.1798265140.A.C62.html',
            aid: '#1hBraqnY',
            isPinned: false,
            isDeleted: false,
            createdAt: 1798265140,
            ageHours: 1.5,
            hotScore: 98,
          },
        ],
        scannedBoards: ['NBA'],
        skippedOver18Boards: [],
        failedBoards: [],
        updatedAt: 1798342200000,
      },
      boards: {
        nba: {
          board: 'NBA',
          page: 1,
          prevPage: null,
          nextPage: null,
          query: null,
          articles: [
            {
              id: 'M.1798265140.A.C62',
              board: 'NBA',
              title: '[BOX ] Nuggets 116:108 Warriors',
              category: 'BOX',
              cleanTitle: 'Nuggets 116:108 Warriors',
              isReply: false,
              author: 'Rambo',
              date: '12/27',
              pushRaw: '爆',
              pushScore: 100,
              url: 'https://www.ptt.cc/bbs/NBA/M.1798265140.A.C62.html',
              aid: '#1hBraqnY',
              isPinned: false,
              isDeleted: false,
            },
          ],
          pinnedArticles: [],
        },
      },
      articles: {
        'nba:M.1798265140.A.C62': {
          id: 'M.1798265140.A.C62',
          board: 'NBA',
          aid: '#1hBraqnY',
          author: 'Rambo',
          authorId: 'Rambo',
          title: '[BOX ] Nuggets 116:108 Warriors',
          category: 'BOX',
          cleanTitle: 'Nuggets 116:108 Warriors',
          date: 'Sun Dec 27 00:00:00 2026',
          url: 'https://www.ptt.cc/bbs/NBA/M.1798265140.A.C62.html',
          lines: [{ segments: [{ type: 'text', text: 'Nuggets 116:108', colorClass: 'f3 b4 hl' }] }],
          pushes: [],
          media: [],
          stats: { total: 100, push: 95, boo: 2, arrow: 3, score: 93 },
          hasAnsiArt: true,
        },
      },
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify(snapshotPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const boards = await fetchHotBoards(false);
    expect(boards).toHaveLength(1);
    expect(boards[0]).toMatchObject({ name: 'NBA', nuser: 4321 });

    const hot = await fetchHotArticles({ over18: true });
    expect(hot.articles).toHaveLength(1);

    const page = await fetchBoardPage({ board: 'NBA', query: 'Nuggets' });
    expect(page.articles).toHaveLength(1);

    const detail = await fetchArticleDetail({
      board: 'NBA',
      articleId: 'M.1798265140.A.C62',
      refresh: true,
    });
    expect(detail.hasAnsiArt).toBe(true);

    const preview = await fetchArticlePreviewDetail({
      board: 'NBA',
      articleId: 'M.1798265140.A.C62',
    });
    expect(preview.id).toBe('M.1798265140.A.C62');

    await expect(
      fetchArticleDetail({ board: 'NBA', articleId: 'M.1798265999.A.999' }),
    ).rejects.toThrow(DEMO_SNAPSHOT_MISSING_NOTICE);

    // Strictly ONE static snapshot request; zero /api or external proxy calls!
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe('/minptt/demo/demo-snapshot.json');
  });

  it('builds polling delta paths with ? or & and splices inside #main-content even with sibling divs', () => {
    expect(buildPollingDeltaPath('/poll/Test/M.1.A.1.html', 512, 'sig1')).toBe(
      '/poll/Test/M.1.A.1.html?size=512&size-sig=sig1',
    );
    expect(buildPollingDeltaPath('/poll/Test/M.1.A.1.html?offset=100', 512, 'sig1')).toBe(
      '/poll/Test/M.1.A.1.html?offset=100&size=512&size-sig=sig1',
    );

    const htmlWithSibling = [
      '<div id="main-content"><div class="push">old</div></div>',
      '<div class="sibling-ad">banner</div>',
      '<div id="article-polling" data-pollurl="/poll/Test/M.1.A.1.html" data-longpollurl="/v1/longpoll?id=1" data-offset="10"></div>',
    ].join('');
    const meta = extractArticlePollingMeta(htmlWithSibling)!;
    const spliced = splicePollingContentHtml(
      htmlWithSibling,
      meta.tagStart,
      '<div class="push">new</div>',
    );
    expect(spliced).toBe(
      '<div id="main-content"><div class="push">old</div><div class="push">new</div></div>' +
        '<div class="sibling-ad">banner</div>' +
        '<div id="article-polling" data-pollurl="/poll/Test/M.1.A.1.html" data-longpollurl="/v1/longpoll?id=1" data-offset="10"></div>',
    );
  });

  it('does not trigger unhandled rejections when fetchHotBoards or loadDemoSnapshot fails', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      mockNativeState.isNative = true;
      mockNativeState.httpGet.mockRejectedValueOnce(new Error('native hotboards boom'));
      await expect(fetchHotBoards(false)).rejects.toThrow('native hotboards boom');

      mockNativeState.isNative = false;
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('boom', { status: 500 }));
      await expect(loadDemoSnapshot()).rejects.toThrow('無法載入試用快照 (500)');

      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('passes AbortSignal to web fetches and aborts native requests cleanly', async () => {
    const controller = new AbortController();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ boards: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await fetchHotBoards(false, controller.signal);
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/boards/hot',
      expect.objectContaining({ signal: controller.signal }),
    );

    controller.abort();
    await expect(fetchBoardPage({ board: 'Gossiping', signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(
      fetchArticleDetail({
        board: 'Gossiping',
        articleId: 'M.1798303652.A.D8E',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // Native abort while in-flight forwards requestId cancellation to native bridge
    mockNativeState.isNative = true;
    mockNativeState.cancelNativeHttpRequest.mockReset();
    const nativeCtrl = new AbortController();
    let capturedRequestId: string | undefined;
    mockNativeState.httpGet.mockImplementationOnce((opts) => {
      capturedRequestId = opts.requestId;
      return new Promise(() => {});
    });
    const pending = fetchBoardPage({ board: 'Test', signal: nativeCtrl.signal });
    nativeCtrl.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(capturedRequestId).toMatch(/^http-\d+$/);
    expect(mockNativeState.cancelNativeHttpRequest).toHaveBeenCalledTimes(1);
    expect(mockNativeState.cancelNativeHttpRequest).toHaveBeenCalledWith(capturedRequestId);

    // Pre-aborted native request does not invoke PttNative.httpGet at all
    mockNativeState.httpGet.mockClear();
    mockNativeState.cancelNativeHttpRequest.mockClear();
    await expect(fetchBoardPage({ board: 'Test', signal: nativeCtrl.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(mockNativeState.httpGet).not.toHaveBeenCalled();
    expect(mockNativeState.cancelNativeHttpRequest).not.toHaveBeenCalled();
  });

  it('syncCachedArticleDetail updates 15s nativeCache and polling session hydratedDetail without regressing fresher entries', async () => {
    mockNativeState.isNative = true;
    const htmlCalls: string[] = [];

    mockNativeState.httpGet.mockImplementation(async (opts) => {
      if (opts.url.includes('/bbs/Test/M.1798303652.A.D8E.html')) {
        htmlCalls.push(opts.url);
        return { status: 200, body: SAMPLE_ARTICLE_HTML, url: opts.url };
      }
      if (opts.url.includes('/v1/longpoll?id=deadbeef')) {
        return {
          status: 200,
          body: JSON.stringify({ size: 512, sig: 'sig512', cacheKey: '2117-1' }),
          url: opts.url,
          lastModified: 'Sun, 27 Dec 2026 12:58:00 GMT',
        };
      }
      if (opts.url.includes('size=512')) {
        return {
          status: 200,
          body: JSON.stringify({
            success: true,
            pollUrl: '/poll/Test/M.1798303652.A.D8E.html?cacheKey=2117-1&offset=512&offset-sig=sig512',
            contentHtml: [
              '<div class="push"><span class="push-tag">推 </span><span class="push-userid">bbsUser</span><span class="push-content">: 同步推文 1</span><span class="push-ipdatetime"> 12/27 12:57</span></div>',
              '<div class="push"><span class="push-tag">推 </span><span class="push-userid">liveUser</span><span class="push-content">: 全新 Live 推文</span><span class="push-ipdatetime"> 12/27 12:58</span></div>',
            ].join(''),
          }),
          url: opts.url,
        };
      }
      throw new Error(`Unexpected URL: ${opts.url}`);
    });

    const initial = await fetchArticleDetail({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      refresh: false,
    });
    expect(initial.pushes).toHaveLength(0);
    expect(htmlCalls).toHaveLength(1);

    const bbsSynced = appendPushesToArticleDetail(initial, [
      {
        floor: 1,
        tag: '推',
        userId: 'bbsUser',
        content: '同步推文 1',
        segments: [{ type: 'text', text: '同步推文 1' }],
        ipDatetime: '12/27 12:57',
        isOp: false,
        media: [],
      },
    ]);
    syncCachedArticleDetail(bbsSynced, true);

    // Re-opening within 15s returns the BBS-synced pushes straight from nativeCache without refetching HTML
    const reopened = await fetchArticleDetail({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      refresh: false,
    });
    expect(htmlCalls).toHaveLength(1);
    expect(reopened.pushes).toHaveLength(1);
    expect(reopened.pushes[0].content).toBe('同步推文 1');

    // Attempt to sync a stale detail with fewer pushes must NOT regress nativeCache
    syncCachedArticleDetail(initial, true);
    const stillSynced = await fetchArticleDetail({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      refresh: false,
    });
    expect(stillSynced.pushes).toHaveLength(1);

    // Subsequent Live poll containing both the already-synced push and a brand-new push deduplicates cleanly
    // and returns ONLY the newly added push and accurate totalPushes
    const pollRes = await pollArticlePushesOnce({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      longPoll: true,
    });
    expect(pollRes.status).toBe('updated');
    expect(pollRes.basePushCount).toBe(1);
    expect(pollRes.pushes).toHaveLength(1);
    expect(pollRes.pushes?.[0]).toMatchObject({
      floor: 2,
      userId: 'liveUser',
      content: '全新 Live 推文',
    });
    expect(pollRes.totalPushes).toBe(2);

    const afterPoll = await fetchArticleDetail({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      refresh: false,
    });
    expect(afterPoll.pushes.map((p) => p.content)).toEqual(['同步推文 1', '全新 Live 推文']);
  });

  it('syncCachedArticleDetail strips isOptimistic pushes and prevSession stale-HTML protection never duplicates pushes', async () => {
    mockNativeState.isNative = true;
    const htmlWithTwoPushes = `
      <div id="main-content" class="bbs-screen bbs-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">opUser ()</span></div>
        <div class="article-metaline-right"><span class="article-meta-tag">看板</span><span class="article-meta-value">MobileComm</span></div>
        <div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[閒聊] Stale Dedup</span></div>
        <div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Mon Dec 28 07:00:00 2026</span></div>
        Body
        <div class="push"><span class="push-tag">推 </span><span class="push-userid">u1</span><span class="push-content">: first</span><span class="push-ipdatetime"> 12/28 07:40</span></div>
        <div class="push"><span class="push-tag">推 </span><span class="push-userid">u2</span><span class="push-content">: second</span><span class="push-ipdatetime"> 12/28 07:41</span></div>
      </div>
      <div id="article-polling" data-pollurl="/poll/MobileComm/M.1798372886.A.FE7.html?cacheKey=2119-1&amp;offset=500&amp;offset-sig=sig500" data-longpollurl="/v1/longpoll?id=stale123" data-offset="500"></div>
    `;
    // Simulate a later static HTML snapshot where OP deleted u1 (so u2 shifted to index 0, u3 is at index 1)
    const htmlAfterOpDeletedFirst = `
      <div id="main-content" class="bbs-screen bbs-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">opUser ()</span></div>
        <div class="article-metaline-right"><span class="article-meta-tag">看板</span><span class="article-meta-value">MobileComm</span></div>
        <div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[閒聊] Stale Dedup</span></div>
        <div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Mon Dec 28 07:00:00 2026</span></div>
        Body
        <div class="push"><span class="push-tag">推 </span><span class="push-userid">u2</span><span class="push-content">: second</span><span class="push-ipdatetime"> 12/28 07:41</span></div>
        <div class="push"><span class="push-tag">推 </span><span class="push-userid">u3</span><span class="push-content">: third</span><span class="push-ipdatetime"> 12/28 07:47</span></div>
      </div>
      <div id="article-polling" data-pollurl="/poll/MobileComm/M.1798372886.A.FE7.html?cacheKey=2119-1&amp;offset=500&amp;offset-sig=sig500" data-longpollurl="/v1/longpoll?id=stale123" data-offset="500"></div>
    `;

    let phase = 1;
    mockNativeState.httpGet.mockImplementation(async (opts) => {
      if (opts.url.includes('/bbs/MobileComm/M.1798372886.A.FE7.html')) {
        return {
          status: 200,
          body: phase === 1 ? htmlWithTwoPushes : htmlAfterOpDeletedFirst,
          url: opts.url,
        };
      }
      if (opts.url.includes('/v1/longpoll?id=stale123')) {
        if (phase === 1) {
          return {
            status: 200,
            body: JSON.stringify({ size: 900, sig: 'sig900', cacheKey: '2119-1' }),
            url: opts.url,
          };
        }
        throw new Error('The request timed out.');
      }
      if (opts.url.includes('size=900')) {
        return {
          status: 200,
          body: JSON.stringify({
            success: true,
            pollUrl: '/poll/MobileComm/M.1798372886.A.FE7.html?cacheKey=2119-1&offset=900&offset-sig=sig900',
            contentHtml:
              '<div class="push"><span class="push-tag">推 </span><span class="push-userid">u3</span><span class="push-content">: third</span><span class="push-ipdatetime"> 12/28 07:47</span></div>',
          }),
          url: opts.url,
        };
      }
      throw new Error(`Unexpected URL: ${opts.url}`);
    });

    // Phase 1: hydrate [u1, u2, u3] at offset 900
    const initial = await fetchArticleDetail({
      board: 'MobileComm',
      articleId: 'M.1798372886.A.FE7',
      over18: true,
      refresh: true,
    });
    expect(initial.pushes.map((p) => p.userId)).toEqual(['u1', 'u2', 'u3']);

    // Defensively ensure syncCachedArticleDetail strips any isOptimistic push before caching
    const withOptimistic = appendPushesToArticleDetail(initial, [
      {
        floor: 4,
        tag: '推',
        userId: 'me',
        content: '不該被快取的樂觀推文',
        segments: [{ type: 'text', text: '不該被快取的樂觀推文' }],
        ipDatetime: '12/28 07:48',
        isOp: false,
        media: [],
        isOptimistic: true,
      },
    ]);
    syncCachedArticleDetail(withOptimistic, true);
    const cachedCheck = await fetchArticleDetail({
      board: 'MobileComm',
      articleId: 'M.1798372886.A.FE7',
      over18: true,
      refresh: false,
    });
    expect(cachedCheck.pushes.map((p) => p.userId)).toEqual(['u1', 'u2', 'u3']);
    expect(cachedCheck.pushes.some((p) => p.isOptimistic)).toBe(false);

    // Phase 2: refresh returns [u2, u3] (length 2 < prevSession length 3) with dormant longpoll
    // Old blind `slice(2)` would have appended `u3` a second time -> [u2, u3, u3]!
    // Fixed mergeBbsTailPushes recognizes [u2, u3] is already present -> zero duplicates!
    phase = 2;
    const refreshed = await fetchArticleDetail({
      board: 'MobileComm',
      articleId: 'M.1798372886.A.FE7',
      over18: true,
      refresh: true,
    });
    expect(refreshed.pushes.map((p) => p.userId)).toEqual(['u2', 'u3']);
  });

  it('invalidateArticleCache evicts matching native board index/search and article entries case-insensitively', async () => {
    mockNativeState.isNative = true;
    const sampleBoardHtml = `
      <div class="r-list-container action-bar-margin bbs-screen">
        <div class="r-ent">
          <div class="nrec"></div>
          <div class="title"><a href="/bbs/Test/M.1798303652.A.D8E.html">[測試] Post</a></div>
          <div class="meta"><div class="author">opUser</div><div class="date">12/27</div></div>
        </div>
      </div>
    `;
    const sampleOtherArticleHtml = SAMPLE_ARTICLE_HTML.replace(
      /M\.1798303652\.A\.D8E/g,
      'M.1798303699.A.FFF',
    );
    const httpGetMock = mockNativeState.httpGet.mockImplementation(async (opts) => {
      if (opts.url.includes('M.1798303652.A.D8E.html')) {
        return { status: 200, body: SAMPLE_ARTICLE_HTML, url: opts.url };
      }
      if (opts.url.includes('M.1798303699.A.FFF.html')) {
        return { status: 200, body: sampleOtherArticleHtml, url: opts.url };
      }
      return { status: 200, body: sampleBoardHtml, url: opts.url };
    });

    // Populate cache for Test (index, page 2, search, two articles) and unrelated Test2 board
    await fetchBoardPage({ board: 'Test' });
    await fetchBoardPage({ board: 'Test', page: 2 });
    await fetchBoardPage({ board: 'Test', query: '測試' });
    await fetchBoardPage({ board: 'Test2' });
    await fetchArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.D8E' });
    await fetchArticleDetail({ board: 'Test', articleId: 'M.1798303699.A.FFF' });
    expect(httpGetMock).toHaveBeenCalledTimes(6);

    // Confirm all hit cache before invalidation
    await fetchBoardPage({ board: 'Test' });
    await fetchBoardPage({ board: 'Test', query: '測試' });
    await fetchArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.D8E' });
    expect(httpGetMock).toHaveBeenCalledTimes(6);

    // Invalidate Test + M.1798303652.A.D8E using different casing
    invalidateArticleCache('test', 'm.1798303652.a.d8e.html');

    // Test2 and the other article in Test stay cached
    await fetchBoardPage({ board: 'Test2' });
    await fetchArticleDetail({ board: 'Test', articleId: 'M.1798303699.A.FFF' });
    expect(httpGetMock).toHaveBeenCalledTimes(6);

    // Test index, page 2, search, and the targeted article refetch
    await fetchBoardPage({ board: 'Test' });
    await fetchBoardPage({ board: 'Test', page: 2 });
    await fetchBoardPage({ board: 'Test', query: '測試' });
    await fetchArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.D8E' });
    expect(httpGetMock).toHaveBeenCalledTimes(10);

    // Board-only invalidation clears Test index/search without evicting cached articles
    invalidateArticleCache('TEST');
    await fetchArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.D8E' });
    expect(httpGetMock).toHaveBeenCalledTimes(10);
    await fetchBoardPage({ board: 'Test' });
    await fetchBoardPage({ board: 'Test', query: '測試' });
    expect(httpGetMock).toHaveBeenCalledTimes(12);

    // invalidateBoardCache evicts board pages without evicting cached articles
    invalidateBoardCache('test');
    await fetchArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.D8E' });
    expect(httpGetMock).toHaveBeenCalledTimes(12);
    await fetchBoardPage({ board: 'test' });
    await fetchBoardPage({ board: 'TEST' }); // lowercased cache key shared across casings
    expect(httpGetMock).toHaveBeenCalledTimes(13);
  });

  it('excludes /poll, refresh=1, and _t from Workbox NetworkFirst runtimeCaching while matching normal board/article routes', () => {
    const match = (raw: string) => boardApiRuntimeCachePattern({ url: new URL(raw, 'https://example.com') });
    expect(match('/api/boards/hot')).toBe(true);
    expect(match('/api/boards/Test/articles?over18=1')).toBe(true);
    expect(match('/api/boards/Poll/articles?over18=1')).toBe(true);
    expect(match('/api/boards/Test/articles/M.1798303652.A.D8E?over18=1')).toBe(true);

    expect(match('/api/boards/Test/articles/M.1798303652.A.D8E/poll?long=1&waitMs=22000')).toBe(false);
    expect(match('/api/boards/Test/articles/M.1798303652.A.D8E/poll/')).toBe(false);
    expect(match('/api/boards/Test/articles?over18=1&refresh=1')).toBe(false);
    expect(match('/api/boards/Test/articles/M.1798303652.A.D8E?preview=1&maxBytes=49152')).toBe(false);
    expect(match('/api/boards/Test/articles?over18=1&refresh=1&_t=1700000000')).toBe(false);
    expect(match('/api/boards/Test/articles/M.1798303652.A.D8E?_t=1700000000')).toBe(false);
    expect(match('/api/boards/hot?refresh=1&_t=1700000000')).toBe(false);
    expect(match('/api/health')).toBe(false);
  });

  it('preserves identical same-minute +1 pushes when hasAheadBbsTail is false, deduplicates while ahead, and resets once HTTP catches up', async () => {
    mockNativeState.isNative = true;
    const htmlWithOne = `
      <div id="main-content" class="bbs-screen bbs-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">opUser ()</span></div>
        <div class="article-metaline-right"><span class="article-meta-tag">看板</span><span class="article-meta-value">Test</span></div>
        <div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[測試] Dup</span></div>
        <div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Mon Dec 28 08:00:00 2026</span></div>
        Body
        <div class="push"><span class="push-tag">→ </span><span class="push-userid">alice</span><span class="push-content">: +1</span><span class="push-ipdatetime"> 12/28 08:01</span></div>
      </div>
      <div id="article-polling" data-pollurl="/poll/Test/M.1798303652.A.D8E.html?cacheKey=1-1&amp;offset=300&amp;offset-sig=s300" data-longpollurl="/v1/longpoll?id=dup1" data-offset="300"></div>
    `;
    const plusOneDiv =
      '<div class="push"><span class="push-tag">→ </span><span class="push-userid">alice</span><span class="push-content">: +1</span><span class="push-ipdatetime"> 12/28 08:01</span></div>';
    let round = 0;

    mockNativeState.httpGet.mockImplementation(async (opts) => {
      if (opts.url.includes('/bbs/Test/')) {
        return { status: 200, body: htmlWithOne, url: opts.url };
      }
      if (opts.url.includes('/v1/longpoll')) {
        round++;
        const size = 300 + round * 100;
        return {
          status: 200,
          body: JSON.stringify({ size, sig: `s${size}`, cacheKey: '1-1' }),
          url: opts.url,
          lastModified: `Mon, 28 Dec 2026 00:0${round}:00 GMT`,
        };
      }
      if (opts.url.includes('/poll/')) {
        const size = 300 + round * 100;
        return {
          status: 200,
          body: JSON.stringify({
            success: true,
            pollUrl: `/poll/Test/M.1798303652.A.D8E.html?cacheKey=1-1&offset=${size}&offset-sig=s${size}`,
            contentHtml: plusOneDiv,
          }),
          url: opts.url,
        };
      }
      throw new Error(`Unexpected URL: ${opts.url}`);
    });

    const initial = await fetchArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.D8E' });
    expect(initial.pushes).toHaveLength(1);

    // Round 1 (hasAheadBbsTail === false): second identical same-minute `+1` MUST be preserved!
    const r1 = await pollArticlePushesOnce({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      longPoll: true,
    });
    expect(r1.status).toBe('updated');
    expect(r1.totalPushes).toBe(2);

    // Simulate BBS tail sync pulling 3rd `+1` ahead of HTTP (sets hasAheadBbsTail = true)
    const afterR1 = await fetchArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.D8E' });
    const withBbs3rd = appendPushesToArticleDetail(afterR1, [
      {
        floor: 3,
        tag: '→',
        userId: 'alice',
        content: '+1',
        segments: [{ type: 'text', text: '+1' }],
        ipDatetime: '12/28 08:01',
        isOp: false,
        media: [],
      },
    ]);
    syncCachedArticleDetail(withBbs3rd, true);

    // Round 2: HTTP catches up to that 3rd `+1` -> deduplicated (idle), and hasAheadBbsTail resets!
    const r2 = await pollArticlePushesOnce({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      longPoll: true,
    });
    expect(r2.status).toBe('idle');

    // Round 3: brand-new 4th `+1` in the same minute -> preserved because HTTP has caught up!
    const r3 = await pollArticlePushesOnce({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      longPoll: true,
    });
    expect(r3.status).toBe('updated');
    expect(r3.totalPushes).toBe(4);
  });

  it('skips shrink-guard on Nest & after refetch, delays lastModified on delta failure, evicts hotFeed SWR on 404, and forwards web preview cap & sincePushCount', async () => {
    // 1. Native Nest shrink-guard skip & delayed cursor on 500
    mockNativeState.isNative = true;
    const nestHtml = `
      <div id="main-content" class="bbs-screen bbs-content">
        <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">op ()</span></div>
        <div class="article-metaline-right"><span class="article-meta-tag">看板</span><span class="article-meta-value">Test</span></div>
        <div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[測試] Nest</span></div>
        <div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Mon Dec 28 08:00:00 2026</span></div>
        Body
\x1eu1|1|12/28/2026 08:01||first
      </div>
      <div id="article-polling" data-pollurl="/poll/Test/M.1798303652.A.N01.html?cacheKey=1-1&amp;offset=400&amp;offset-sig=s400" data-longpollurl="/v1/longpoll?id=nest1" data-offset="400"></div>
    `;
    const lpHeaders: Array<Record<string, string> | undefined> = [];
    let phase = 1;
    mockNativeState.httpGet.mockImplementation(async (opts) => {
      if (opts.url.includes('/bbs/Test/M.1798303652.A.123.html')) {
        if (phase === 4) return { status: 404, body: '404', url: opts.url };
        return { status: 200, body: nestHtml.replace(/N01/g, '123'), url: opts.url };
      }
      if (opts.url.includes('/v1/longpoll')) {
        lpHeaders.push(opts.headers);
        if (phase === 3) throw new Error('The request timed out.');
        return {
          status: 200,
          body: JSON.stringify({ size: 600, sig: 's600', cacheKey: '1-1' }),
          url: opts.url,
          lastModified: 'Mon, 28 Dec 2026 00:10:00 GMT',
        };
      }
      if (opts.url.includes('/poll/')) {
        if (phase === 1) return { status: 500, body: 'err', url: opts.url };
        return {
          status: 200,
          body: JSON.stringify({
            success: true,
            pollUrl: '/poll/Test/M.1798303652.A.123.html?cacheKey=1-1&offset=600&offset-sig=s600',
            contentHtml: '\x1eu1|1|12/28/2026 08:01||first\n\x1eu2|2|12/28/2026 08:02||second',
          }),
          url: opts.url,
        };
      }
      throw new Error(`Unexpected URL: ${opts.url}`);
    });

    await fetchArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.123' });

    // Phase 1: delta 500 -> 'error' and Last-Modified NOT saved
    expect(
      await pollArticlePushesOnce({ board: 'Test', articleId: 'M.1798303652.A.123', longPoll: true }),
    ).toEqual({ status: 'error' });

    // Phase 2: delta succeeds, floor 1 deduped by floor, floor 2 added; previous 500 did NOT leak If-Modified-Since
    phase = 2;
    const p2 = await pollArticlePushesOnce({
      board: 'Test',
      articleId: 'M.1798303652.A.123',
      longPoll: true,
    });
    expect(lpHeaders[1]?.['If-Modified-Since']).toBeUndefined();
    expect(p2.status).toBe('updated');
    expect(p2.pushes?.map((p) => p.floor)).toEqual([2]);

    // Phase 3: Nest refresh with dormant longpoll does NOT resurrect floor 2
    phase = 3;
    const refreshed = await fetchArticleDetail({
      board: 'Test',
      articleId: 'M.1798303652.A.123',
      refresh: true,
    });
    expect(refreshed.pushes.map((p) => p.floor)).toEqual([1]);

    // 2. hotFeed SWR eviction on evictHotFeed: true & 404 (and NOT on regular invalidateArticleCache)
    const storageMap = new Map<string, string>();
    const memStorage: Storage = {
      get length() {
        return storageMap.size;
      },
      clear: () => storageMap.clear(),
      getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
      key: (i: number) => Array.from(storageMap.keys())[i] ?? null,
      removeItem: (k: string) => {
        storageMap.delete(k);
      },
      setItem: (k: string, v: string) => {
        storageMap.set(k, String(v));
      },
    };
    const origStorageDesc = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', { value: memStorage, configurable: true });
    try {
      const savedAt = Date.now() - 60_000;
      const swrPayload = {
        savedAt,
        data: {
          mode: 'all',
          articles: [
            { id: 'M.1798303652.A.123', board: 'Test', title: 'Del' },
            { id: 'M.1798303652.A.999', board: 'Test', title: 'Keep' },
          ],
          scannedBoards: ['Test'],
          skippedOver18Boards: [],
          failedBoards: [],
          updatedAt: savedAt,
        },
      };
      memStorage.setItem('minptt_swr_hotarticles_v2:unified:over18=1', JSON.stringify(swrPayload));
      invalidateArticleCache('Test', 'M.1798303652.A.123');
      expect(getStaleHotArticles(true)?.articles).toHaveLength(2);

      phase = 4;
      await expect(
        fetchArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.123', refresh: true }),
      ).rejects.toThrow('文章不存在或已被刪除');
      const after404Raw = JSON.parse(
        memStorage.getItem('minptt_swr_hotarticles_v2:unified:over18=1') || '{}',
      ) as { savedAt: number; data: { articles: Array<{ id: string }> } };
      expect(after404Raw.savedAt).toBe(savedAt);
      expect(after404Raw.data.articles.map((a) => a.id)).toEqual(['M.1798303652.A.999']);
    } finally {
      if (origStorageDesc) {
        Object.defineProperty(window, 'localStorage', origStorageDesc);
      }
    }

    // 3. Web mode forwards preview=1&maxBytes=49152 and sincePushCount
    mockNativeState.isNative = false;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/poll?')) {
        return new Response(JSON.stringify({ status: 'idle' }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          id: 'M.1798303652.A.999',
          board: 'Test',
          aid: null,
          author: '',
          authorId: '',
          title: '',
          category: null,
          cleanTitle: '',
          date: '',
          url: '',
          lines: [],
          pushes: [],
          media: [],
          stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
        }),
        { status: 200 },
      );
    });
    await fetchArticlePreviewDetail({ board: 'Test', articleId: 'M.1798303652.A.999', over18: true });
    expect(String(fetchSpy.mock.calls[0][0])).toBe(
      '/api/boards/Test/articles/M.1798303652.A.999?over18=1&preview=1&maxBytes=49152',
    );
    await pollArticlePushesOnce({
      board: 'Test',
      articleId: 'M.1798303652.A.999',
      longPoll: true,
      sincePushCount: 7,
    });
    expect(String(fetchSpy.mock.calls[1][0])).toContain('sincePushCount=7');
  });

  it('evicts nativePollingSessions in true LRU order (not FIFO) past 120 entries', async () => {
    mockNativeState.isNative = true;
    const lpPolled = new Set<string>();
    mockNativeState.httpGet.mockImplementation(async (opts) => {
      const m = /M\.\d+\.A\.[0-9A-F]+/i.exec(opts.url);
      const id = m?.[0] ?? 'unknown';
      if (opts.url.includes('/bbs/Test/')) {
        return {
          status: 200,
          body: SAMPLE_ARTICLE_HTML.replace(/M\.1798303652\.A\.D8E/g, id).replace('deadbeef', id),
          url: opts.url,
        };
      }
      if (opts.url.includes('/v1/longpoll')) {
        const idMatch = /id=([^&]+)/.exec(opts.url);
        if (idMatch) lpPolled.add(idMatch[1]);
        return { status: 200, body: JSON.stringify({ size: 296, sig: 'abc' }), url: opts.url };
      }
      throw new Error(`Unexpected URL: ${opts.url}`);
    });

    const idFor = (i: number) => `M.${1798000000 + i}.A.${i.toString(16).toUpperCase().padStart(3, '0')}`;
    for (let i = 0; i < 120; i++) {
      await fetchArticleDetail({ board: 'Test', articleId: idFor(i) });
    }
    // Touch idFor(0) so idFor(1) becomes LRU
    await pollArticlePushesOnce({ board: 'Test', articleId: idFor(0) });
    // Insert 121st session -> evicts idFor(1), NOT idFor(0)
    await fetchArticleDetail({ board: 'Test', articleId: idFor(120) });

    lpPolled.clear();
    await pollArticlePushesOnce({ board: 'Test', articleId: idFor(0) });
    await pollArticlePushesOnce({ board: 'Test', articleId: idFor(1) });
    expect(lpPolled.has(idFor(0))).toBe(true);
    expect(lpPolled.has(idFor(1))).toBe(false);
  });

  it('clears native hydratedDetail and updates offset on refetch instead of resurrecting deleted classic pushes', async () => {
    mockNativeState.isNative = true;
    const html2 = SAMPLE_ARTICLE_HTML.replace(
      'data-offset="296"',
      'data-offset="500"',
    )
      .replace('offset=296', 'offset=500')
      .replace(
        '<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>',
        '<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>\n  <div class="push"><span class="push-tag">推 </span><span class="push-userid">u1</span><span class="push-content">: keep</span><span class="push-ipdatetime"> 12/28 08:01</span></div><div class="push"><span class="push-tag">推 </span><span class="push-userid">u2</span><span class="push-content">: gone</span><span class="push-ipdatetime"> 12/28 08:02</span></div>',
      );
    const html1 = SAMPLE_ARTICLE_HTML.replace(
      'data-offset="296"',
      'data-offset="380"',
    )
      .replace('offset=296', 'offset=380')
      .replace(
        '<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>',
        '<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc)</span>\n  <div class="push"><span class="push-tag">推 </span><span class="push-userid">u1</span><span class="push-content">: keep</span><span class="push-ipdatetime"> 12/28 08:01</span></div>',
      );
    let phase = 1;
    let htmlFetches = 0;
    mockNativeState.httpGet.mockImplementation(async (opts) => {
      if (opts.url.includes('/bbs/Test/M.1798303652.A.D8E.html')) {
        htmlFetches++;
        return { status: 200, body: phase === 1 ? html2 : html1, url: opts.url };
      }
      if (opts.url.includes('/v1/longpoll')) {
        return {
          status: 200,
          body: JSON.stringify({ size: 380, sig: 's380', cacheKey: '2117-1' }),
          url: opts.url,
          lastModified: 'Mon, 28 Dec 2026 00:20:00 GMT',
        };
      }
      throw new Error(`Unexpected URL: ${opts.url}`);
    });

    const d1 = await fetchArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.D8E' });
    expect(d1.pushes).toHaveLength(2);
    // Lowercased board + hex suffix reuses the exact same cached article entry
    await fetchArticleDetail({ board: 'test', articleId: 'M.1798303652.A.d8e' });
    expect(htmlFetches).toBe(1);

    expect(
      await pollArticlePushesOnce({ board: 'Test', articleId: 'M.1798303652.A.D8E' }),
    ).toEqual({ status: 'refetch' });
    // Session remains pending refetch until full reload
    expect(
      await pollArticlePushesOnce({ board: 'Test', articleId: 'M.1798303652.A.D8E', sincePushCount: 0 }),
    ).toEqual({ status: 'refetch' });

    phase = 2;
    const d2 = await fetchArticleDetail({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      refresh: true,
    });
    expect(d2.pushes.map((p) => p.userId)).toEqual(['u1']);
    // After refetch, offset is 380 so longpoll size=380 is now idle (not a repeated refetch)
    expect(
      await pollArticlePushesOnce({ board: 'Test', articleId: 'M.1798303652.A.D8E', sincePushCount: 1 }),
    ).toEqual({ status: 'idle' });
  });

  it('isolates native polling sessions by over18 flag and guards malformed stale hot boards', async () => {
    const store = new Map<string, string>();
    const origStorageDesc = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    try {
      window.localStorage.setItem(
        'minptt_swr_hotboards_v1',
        JSON.stringify({ savedAt: Date.now(), data: { bad: true } }),
      );
      expect(getStaleHotBoards()).toEqual([]);

      mockNativeState.isNative = true;
      mockNativeState.httpGet.mockImplementation(async (opts) => {
        if (opts.url.includes('/bbs/Gossiping/M.1798303652.A.D8E.html')) {
          return { status: 200, body: SAMPLE_ARTICLE_HTML, url: opts.url };
        }
        throw new Error(`Unexpected URL: ${opts.url}`);
      });

      await fetchArticleDetail({ board: 'Gossiping', articleId: 'M.1798303652.A.D8E', over18: true });
      expect(hasNativePollingSession('Gossiping', 'M.1798303652.A.D8E', true)).toBe(true);
      expect(hasNativePollingSession('Gossiping', 'M.1798303652.A.D8E', false)).toBe(false);
      expect(hasNativePollingSession('Gossiping', 'M.1798303652.A.D8E')).toBe(true);
      expect(
        await pollArticlePushesOnce({
          board: 'Gossiping',
          articleId: 'M.1798303652.A.D8E',
          over18: false,
        }),
      ).toEqual({ status: 'idle' });

      invalidateArticleCache('Gossiping', 'M.1798303652.A.D8E');
      expect(hasNativePollingSession('Gossiping', 'M.1798303652.A.D8E', true)).toBe(false);
    } finally {
      if (origStorageDesc) {
        Object.defineProperty(window, 'localStorage', origStorageDesc);
      }
    }
  });

  it('coalesces concurrent first-page fetchBoardPage calls and keeps shared request alive when one waiter aborts', async () => {
    mockNativeState.isNative = true;
    let resolveHttp: ((val: { status: number; body: string; url: string }) => void) | null = null;
    mockNativeState.httpGet.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveHttp = resolve;
        }),
    );

    const bgCtrl = new AbortController();
    const fgCtrl = new AbortController();

    const bgPromise = fetchBoardPage({ board: 'Stock', over18: true, signal: bgCtrl.signal });
    const fgPromise = fetchBoardPage({ board: 'stock', over18: true, signal: fgCtrl.signal });

    expect(mockNativeState.httpGet).toHaveBeenCalledTimes(1);

    // Background prefetch aborts while foreground board click is still waiting
    bgCtrl.abort();
    await expect(bgPromise).rejects.toMatchObject({ name: 'AbortError' });
    expect(mockNativeState.cancelNativeHttpRequest).not.toHaveBeenCalled();

    resolveHttp!({
      status: 200,
      url: 'https://www.ptt.cc/bbs/Stock/index.html',
      body: `
        <div class="r-list-container action-bar-margin bbs-screen">
          <div class="r-ent">
            <div class="nrec"><span class="hl f2">5</span></div>
            <div class="title"><a href="/bbs/Stock/M.1798500999.A.123.html">[新聞] Coalesced</a></div>
            <div class="meta"><div class="author">op</div><div class="date">12/30</div></div>
          </div>
        </div>
      `,
    });

    const fgRes = await fgPromise;
    expect(fgRes.articles).toHaveLength(1);
    expect(fgRes.articles[0]?.id).toBe('M.1798500999.A.123');

    // Subsequent call within 60s fresh window serves directly from boardPageCache
    const cachedRes = await fetchBoardPage({ board: 'Stock', over18: true });
    expect(cachedRes.articles[0]?.id).toBe('M.1798500999.A.123');
    expect(mockNativeState.httpGet).toHaveBeenCalledTimes(1);
  });
});

describe('transient www.ptt.cc 5xx HTML GET retry (#63)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    mockNativeState.isNative = false;
    mockNativeState.httpGet.mockReset();
    clearPttApiCacheForTests();
  });

  it('retries native fetchArticleDetail once on 500 -> 200 and does not retry 404', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    mockNativeState.isNative = true;
    mockNativeState.httpGet
      .mockResolvedValueOnce({ status: 500, body: 'Internal Server Error', url: 'https://www.ptt.cc/bbs/Test/M.1798303652.A.D8E.html' })
      .mockResolvedValueOnce({ status: 200, body: SAMPLE_ARTICLE_HTML, url: 'https://www.ptt.cc/bbs/Test/M.1798303652.A.D8E.html' });

    const okPromise = fetchArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.D8E' });
    await vi.advanceTimersByTimeAsync(300);
    const detail = await okPromise;
    expect(detail.title).toContain('快取測試');
    expect(mockNativeState.httpGet).toHaveBeenCalledTimes(2);

    mockNativeState.httpGet.mockReset();
    mockNativeState.httpGet.mockResolvedValueOnce({ status: 404, body: 'Not Found', url: 'https://www.ptt.cc/bbs/Test/M.1798303652.A.404.html' });
    await expect(
      fetchArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.404' }),
    ).rejects.toThrow('文章不存在或已被刪除');
    expect(mockNativeState.httpGet).toHaveBeenCalledTimes(1);
  });

  it('fails native fetchHotBoards after 500 -> 500 and aborts fetchBoardPage during retry delay', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    mockNativeState.isNative = true;
    mockNativeState.httpGet
      .mockResolvedValueOnce({ status: 500, body: 'err1', url: 'https://www.ptt.cc/bbs/hotboards.html' })
      .mockResolvedValueOnce({ status: 502, body: 'err2', url: 'https://www.ptt.cc/bbs/hotboards.html' });

    const failPromise = fetchHotBoards(true).catch((e) => e);
    await vi.advanceTimersByTimeAsync(300);
    const err = await failPromise;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error & { status?: number }).status).toBe(502);
    expect(mockNativeState.httpGet).toHaveBeenCalledTimes(2);

    mockNativeState.httpGet.mockReset();
    mockNativeState.httpGet.mockResolvedValueOnce({ status: 503, body: 'busy', url: 'https://www.ptt.cc/bbs/NBA/index.html' });
    const ac = new AbortController();
    const boardPromise = fetchBoardPage({
      board: 'NBA',
      refresh: true,
      signal: ac.signal,
    }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(50);
    ac.abort();
    const abortErr = await boardPromise;
    expect((abortErr as { name?: string })?.name).toBe('AbortError');
    await vi.advanceTimersByTimeAsync(500);
    expect(mockNativeState.httpGet).toHaveBeenCalledTimes(1);
  });

  it('fetches, caches, deduplicates, retries 5xx, and handles 404 for native fetchBoardClass (#74)', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    mockNativeState.isNative = true;

    const clsHtml = `
      <div class="b-list-container">
        <div class="b-ent">
          <a class="board" href="/cls/802">
            <div class="board-name">H_Group</div>
            <div class="board-nuser"></div>
            <div class="board-class">一一</div>
            <div class="board-title">&#931;戰略高手     遊戲, 數位, 程設</div>
          </a>
        </div>
        <div class="b-ent">
          <a class="board" href="/bbs/Soft_Job/index.html">
            <div class="board-name">Soft_Job</div>
            <div class="board-nuser">42</div>
            <div class="board-class">工作</div>
            <div class="board-title">&#9678;[軟體] 軟體工程師</div>
          </a>
        </div>
        <div class="b-ent">
          <a class="board" href="/cls/802">
            <div class="board-name">H_Group</div>
            <div class="board-nuser"></div>
            <div class="board-class">一一</div>
            <div class="board-title">&#931;戰略高手     遊戲, 數位, 程設</div>
          </a>
        </div>
      </div>
    `;

    // Invalid class ID rejected without network call
    await expect(fetchBoardClass(0)).rejects.toThrow('無效的分類代碼');
    await expect(fetchBoardClass(-5)).rejects.toThrow('無效的分類代碼');
    expect(mockNativeState.httpGet).not.toHaveBeenCalled();

    // Concurrent calls share a single in-flight fetch and retry transient 500 -> 200
    mockNativeState.httpGet
      .mockResolvedValueOnce({ status: 500, body: 'err', url: 'https://www.ptt.cc/cls/1' })
      .mockResolvedValueOnce({ status: 200, body: clsHtml, url: 'https://www.ptt.cc/cls/1' });

    const p1 = fetchBoardClass(1);
    const p2 = fetchBoardClass(1);
    await vi.advanceTimersByTimeAsync(300);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(r2);
    expect(r1.entries).toHaveLength(2);
    expect(r1.entries[0]).toMatchObject({ kind: 'class', classId: 802, name: 'H_Group' });
    expect(r1.entries[1]).toMatchObject({ kind: 'board', name: 'Soft_Job', nuser: 42 });
    expect(mockNativeState.httpGet).toHaveBeenCalledTimes(2);

    // Subsequent call served from 20-minute TTL cache (0 network calls)
    const cached = await fetchBoardClass(1);
    expect(cached.entries).toHaveLength(2);
    expect(mockNativeState.httpGet).toHaveBeenCalledTimes(2);

    // 404 is surfaced cleanly without retry
    mockNativeState.httpGet.mockResolvedValueOnce({
      status: 404,
      body: 'Not Found',
      url: 'https://www.ptt.cc/cls/999999',
    });
    await expect(fetchBoardClass(999999)).rejects.toThrow('找不到分類目錄 (#999999)');
    expect(mockNativeState.httpGet).toHaveBeenCalledTimes(3);

    // Web mode evicts 20-minute cache entry on 404 refresh
    mockNativeState.isNative = false;
    const origFetch = globalThis.fetch;
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ classId: 77, entries: [{ kind: 'board', name: 'NBA', nuser: 10, nuserRaw: '10', className: '籃球', title: 'NBA' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      expect((await fetchBoardClass(77)).entries).toHaveLength(1);

      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Not Found' }), { status: 404 }));
      await expect(fetchBoardClass(77, true)).rejects.toThrow('Not Found');

      // Subsequent non-refresh call must hit network again instead of returning evicted cache
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ classId: 77, entries: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      expect((await fetchBoardClass(77, false)).entries).toHaveLength(0);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('runs DOMParser strictly once on fetchArticleDetail({ refresh: true }) with delta hydration and respects timeoutMs/retryOnTransient5xx', async () => {
    mockNativeState.isNative = true;
    const parseSpy = vi.spyOn(DOMParser.prototype, 'parseFromString');
    mockNativeState.httpGet.mockImplementation(async (opts) => {
      if (opts.url.includes('/bbs/Test/M.1798303652.A.D8E.html')) {
        return { status: 200, body: SAMPLE_ARTICLE_HTML, url: opts.url };
      }
      if (opts.url.includes('/v1/longpoll?id=deadbeef')) {
        return {
          status: 200,
          body: JSON.stringify({ size: 512, sig: 'sig512' }),
          url: opts.url,
        };
      }
      if (opts.url.includes('/poll/Test/M.1798303652.A.D8E.html')) {
        return {
          status: 200,
          body: JSON.stringify({
            success: true,
            contentHtml:
              '<div class="push"><span class="push-tag">推 </span><span class="push-userid">bob</span><span class="push-content">: single parse</span><span class="push-ipdatetime"> 12/31 14:00</span></div>',
          }),
          url: opts.url,
        };
      }
      throw new Error(`Unexpected URL: ${opts.url}`);
    });

    const detail = await fetchArticleDetail({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      refresh: true,
      timeoutMs: 4_500,
      retryOnTransient5xx: false,
    });
    expect(detail.pushes).toHaveLength(1);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(mockNativeState.httpGet.mock.calls[0]?.[0]).toMatchObject({ timeoutMs: 4_500 });

    // retryOnTransient5xx: false must not retry HTTP 503
    mockNativeState.httpGet.mockReset();
    mockNativeState.httpGet.mockResolvedValue({
      status: 503,
      body: 'Service Unavailable',
      url: 'https://www.ptt.cc/bbs/Test/M.1798303652.A.D8F.html',
    });
    await expect(
      fetchArticleDetail({
        board: 'Test',
        articleId: 'M.1798303652.A.D8F',
        retryOnTransient5xx: false,
      }),
    ).rejects.toThrow('503');
    expect(mockNativeState.httpGet).toHaveBeenCalledTimes(1);
  });

  it('skips DOMParser in fetchTrackedArticleHtml when offset + offset-sig match and reports 429/503 on probe/poll', async () => {
    mockNativeState.isNative = true;
    const parseSpy = vi.spyOn(DOMParser.prototype, 'parseFromString');
    mockNativeState.httpGet.mockResolvedValue({
      status: 200,
      body: SAMPLE_ARTICLE_HTML,
      url: 'https://www.ptt.cc/bbs/Test/M.1798303652.A.D8E.html',
    });

    // First call parses once and exposes htmlOffset + htmlOffsetSig
    const first = await fetchTrackedArticleHtml({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      timeoutMs: 5_000,
    });
    expect(first.status).toBe('detail');
    if (first.status !== 'detail') throw new Error('expected detail');
    expect(first.htmlOffset).toBe(296);
    expect(first.htmlOffsetSig).toBe('abc');
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(mockNativeState.httpGet.mock.calls[0]?.[0]?.url).toBe(
      'https://www.ptt.cc/bbs/Test/M.1798303652.A.D8E.html',
    );
    expect(getNativePollingHtmlStamp('Test', 'M.1798303652.A.D8E')).toEqual({
      offset: 296,
      offsetSig: 'abc',
    });

    // Second call with matching offset + offset-sig skips DOMParser completely
    parseSpy.mockClear();
    const second = await fetchTrackedArticleHtml({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      knownHtmlOffset: 296,
      knownHtmlOffsetSig: 'abc',
    });
    expect(second).toMatchObject({
      status: 'unchanged',
      htmlOffset: 296,
      htmlOffsetSig: 'abc',
      longPollUrl: '/v1/longpoll?id=deadbeef',
    });
    expect(parseSpy).not.toHaveBeenCalled();

    // Changed signature re-parses once
    const third = await fetchTrackedArticleHtml({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: true,
      knownHtmlOffset: 296,
      knownHtmlOffsetSig: 'differentSig',
    });
    expect(third.status).toBe('detail');
    expect(parseSpy).toHaveBeenCalledTimes(1);

    // pollArticlePushesOnce surfaces httpStatus on 429
    mockNativeState.httpGet.mockResolvedValueOnce({
      status: 429,
      body: 'Too Many Requests',
      url: 'https://www.ptt.cc/v1/longpoll?id=deadbeef',
    });
    expect(
      await pollArticlePushesOnce({
        board: 'Test',
        articleId: 'M.1798303652.A.D8E',
        over18: true,
        longPoll: false,
      }),
    ).toEqual({ status: 'error', httpStatus: 429 });

    // probeArticleLongPollOnce returns idle, changed, and 503 httpStatus
    mockNativeState.httpGet.mockResolvedValueOnce({
      status: 200,
      body: JSON.stringify({ size: 296 }),
      url: 'https://www.ptt.cc/v1/longpoll?id=deadbeef',
    });
    expect(
      await probeArticleLongPollOnce({ longPollUrl: '/v1/longpoll?id=deadbeef', offset: 296 }),
    ).toEqual({ status: 'idle' });

    mockNativeState.httpGet.mockResolvedValueOnce({
      status: 200,
      body: JSON.stringify({ size: 512 }),
      url: 'https://www.ptt.cc/v1/longpoll?id=deadbeef',
    });
    expect(
      await probeArticleLongPollOnce({ longPollUrl: '/v1/longpoll?id=deadbeef', offset: 296 }),
    ).toEqual({ status: 'changed', size: 512 });

    mockNativeState.httpGet.mockResolvedValueOnce({
      status: 503,
      body: 'Service Unavailable',
      url: 'https://www.ptt.cc/v1/longpoll?id=deadbeef',
    });
    expect(
      await probeArticleLongPollOnce({ longPollUrl: '/v1/longpoll?id=deadbeef', offset: 296 }),
    ).toEqual({ status: 'error', httpStatus: 503 });

    // getNativePollingHtmlStamp isolates over18 sessions and rejects pendingRefetch sessions
    const altHtml = SAMPLE_ARTICLE_HTML.replace('offset=296&amp;offset-sig=abc', 'offset=296&amp;offset-sig=over18off');
    mockNativeState.httpGet.mockResolvedValueOnce({
      status: 200,
      body: altHtml,
      url: 'https://www.ptt.cc/bbs/Test/M.1798303652.A.D8E.html',
    });
    await fetchTrackedArticleHtml({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      over18: false,
    });
    expect(getNativePollingHtmlStamp('Test', 'M.1798303652.A.D8E', true)).toEqual({
      offset: 296,
      offsetSig: 'abc',
    });
    expect(getNativePollingHtmlStamp('Test', 'M.1798303652.A.D8E', false)).toEqual({
      offset: 296,
      offsetSig: 'over18off',
    });
    // Trigger pendingRefetch via longpoll shrink (size < offset) -> stamp must return null
    mockNativeState.httpGet.mockResolvedValueOnce({
      status: 200,
      body: JSON.stringify({ size: 200, sig: 'shrinksig', cacheKey: '2117-1' }),
      url: 'https://www.ptt.cc/v1/longpoll?id=deadbeef',
    });
    expect(
      await pollArticlePushesOnce({
        board: 'Test',
        articleId: 'M.1798303652.A.D8E',
        over18: true,
        longPoll: false,
      }),
    ).toEqual({ status: 'refetch' });
    expect(getNativePollingHtmlStamp('Test', 'M.1798303652.A.D8E', true)).toBeNull();
  });
});

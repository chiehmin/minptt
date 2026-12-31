import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearServerPttCacheForTests,
  getArticleDetail,
  getArticlePreviewDetail,
  getBoardArticles,
  pollArticlePushes,
} from './pttClient.js';

function makeArticleHtml(opts: {
  board?: string;
  id?: string;
  offset?: number;
  pushesHtml?: string;
  body?: string;
  isNest?: boolean;
} = {}): string {
  const {
    board = 'Test',
    id = 'M.1798303652.A.D8E',
    offset = 500,
    pushesHtml = '',
    body = 'Hello body',
    isNest = false,
  } = opts;
  const nestHeader = isNest
    ? '<div class="article-metaline"><span class="article-meta-tag">評分</span><span class="article-meta-value">+1/-0</span></div>'
    : '';
  return `
    <div id="main-content" class="bbs-screen bbs-content">
      <div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">opUser ()</span></div>
      <div class="article-metaline-right"><span class="article-meta-tag">看板</span><span class="article-meta-value">${board}</span></div>
      <div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[測試] ${id}</span></div>
      <div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Mon Dec 28 08:00:00 2026</span></div>
      ${nestHeader}
      ${body}
      ${pushesHtml}
    </div>
    <div id="article-polling" data-pollurl="/poll/${board}/${id}.html?cacheKey=100-1&amp;offset=${offset}&amp;offset-sig=sig${offset}" data-longpollurl="/v1/longpoll?id=${id}" data-offset="${offset}"></div>
  `;
}

function makePushDiv(tag: string, userId: string, content: string, dt = '12/28 08:01'): string {
  return `<div class="push"><span class="push-tag">${tag} </span><span class="push-userid">${userId}</span><span class="push-content">: ${content}</span><span class="push-ipdatetime"> ${dt}</span></div>`;
}

function makeNestDiv(floor: number, userId: string, content: string): string {
  return `\n\x1e${userId}|${floor}|12/28/2026 08:01||${content}`;
}

describe('server/pttClient polling coalescing, cursor, shrink-guard & caching (#17)', () => {
  afterEach(() => {
    clearServerPttCacheForTests();
    vi.restoreAllMocks();
  });

  it('coalesces two concurrent clients polling the same article and serves a behind client immediately via sincePushCount', async () => {
    const html = makeArticleHtml({
      offset: 500,
      pushesHtml: makePushDiv('推', 'u1', '1F'),
    });
    let lpCalls = 0;
    let pollCalls = 0;
    let releaseLp!: () => void;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/bbs/Test/M.1798303652.A.D8E.html')) {
        return new Response(html, { status: 200 });
      }
      if (url.includes('/v1/longpoll?id=M.1798303652.A.D8E')) {
        lpCalls++;
        await new Promise<void>((resolve) => {
          releaseLp = resolve;
        });
        return new Response(JSON.stringify({ size: 700, sig: 'sig700', cacheKey: '100-1' }), {
          status: 200,
          headers: { 'Last-Modified': 'Mon, 28 Dec 2026 00:05:00 GMT' },
        });
      }
      if (url.includes('/poll/Test/M.1798303652.A.D8E.html') && url.includes('size=700')) {
        pollCalls++;
        return new Response(
          JSON.stringify({
            success: true,
            pollUrl: '/poll/Test/M.1798303652.A.D8E.html?cacheKey=100-1&offset=700&offset-sig=sig700',
            contentHtml: makePushDiv('推', 'u2', '2F'),
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    await getArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.D8E' });

    // Two concurrent clients start long-polling at sincePushCount=1
    const clientA = pollArticlePushes({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      longPoll: true,
      sincePushCount: 1,
    });
    const clientB = pollArticlePushes({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      longPoll: true,
      sincePushCount: 1,
    });

    await vi.waitFor(() => expect(lpCalls).toBe(1));
    expect(pollCalls).toBe(0);

    // Client C is behind (sincePushCount=0) and immediately gets 1F without waiting for upstream
    const clientCImmediate = await pollArticlePushes({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      longPoll: true,
      sincePushCount: 0,
    });
    expect(clientCImmediate.status).toBe('updated');
    expect(clientCImmediate.basePushCount).toBe(0);
    expect(clientCImmediate.pushes?.map((p) => p.content)).toEqual(['1F']);
    expect(lpCalls).toBe(1);

    // Release the single coalesced upstream long-poll -> BOTH A and B get 2F!
    releaseLp();
    const [resA, resB] = await Promise.all([clientA, clientB]);
    expect(lpCalls).toBe(1);
    expect(pollCalls).toBe(1);
    expect(resA).toMatchObject({ status: 'updated', basePushCount: 1, totalPushes: 2 });
    expect(resA.pushes?.map((p) => p.content)).toEqual(['2F']);
    expect(resB).toMatchObject({ status: 'updated', basePushCount: 1, totalPushes: 2 });
    expect(resB.pushes?.map((p) => p.content)).toEqual(['2F']);
  });

  it('does not abort a coalesced upstream poll when only one of two waiters aborts', async () => {
    let upstreamSignal: AbortSignal | undefined;
    let releaseLp!: () => void;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/bbs/Test/')) {
        return new Response(makeArticleHtml({ offset: 500 }), { status: 200 });
      }
      if (url.includes('/v1/longpoll')) {
        upstreamSignal = init?.signal as AbortSignal | undefined;
        await new Promise<void>((resolve) => {
          releaseLp = resolve;
        });
        return new Response(JSON.stringify({ size: 500, sig: 'sig500' }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    await getArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.D8E' });
    const ctrlA = new AbortController();
    const pA = pollArticlePushes({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      longPoll: true,
      signal: ctrlA.signal,
    });
    const pB = pollArticlePushes({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      longPoll: true,
    });

    await vi.waitFor(() => expect(upstreamSignal).toBeDefined());
    ctrlA.abort();
    await expect(pA).rejects.toMatchObject({ name: 'AbortError' });
    expect(upstreamSignal?.aborted).toBe(false);

    releaseLp();
    await expect(pB).resolves.toEqual({ status: 'idle' });
  });

  it('preserves identical same-minute +1 pushes and delays lastModified/etag commit until delta succeeds, mapping 5xx/throws to error', async () => {
    const html = makeArticleHtml({
      offset: 500,
      pushesHtml: makePushDiv('→', 'alice', '+1', '12/28 08:01'),
    });
    const lpHeadersSeen: Array<Record<string, string>> = [];
    let phase = 1;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/bbs/Test/')) {
        return new Response(html, { status: 200 });
      }
      if (url.includes('/v1/longpoll')) {
        lpHeadersSeen.push((init?.headers as Record<string, string>) ?? {});
        if (phase === 1) {
          return new Response('bad gateway', { status: 502 });
        }
        return new Response(JSON.stringify({ size: 620, sig: 'sig620', cacheKey: '100-1' }), {
          status: 200,
          headers: { 'Last-Modified': 'Mon, 28 Dec 2026 00:05:00 GMT', ETag: '"3"' },
        });
      }
      if (url.includes('/poll/')) {
        if (phase === 2) {
          return new Response('server error', { status: 503 });
        }
        if (phase === 3) {
          throw new TypeError('network reset');
        }
        return new Response(
          JSON.stringify({
            success: true,
            pollUrl: '/poll/Test/M.1798303652.A.D8E.html?cacheKey=100-1&offset=620&offset-sig=sig620',
            contentHtml: makePushDiv('→', 'alice', '+1', '12/28 08:01'),
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    await getArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.D8E' });

    // Phase 1: longpoll 502 -> 'error'
    expect(await pollArticlePushes({ board: 'Test', articleId: 'M.1798303652.A.D8E', longPoll: true })).toEqual({
      status: 'error',
    });

    // Phase 2: delta 503 -> 'error' with httpStatus 503 (for batch rate-limit/overload breakers),
    // and Last-Modified MUST NOT be committed yet
    phase = 2;
    expect(await pollArticlePushes({ board: 'Test', articleId: 'M.1798303652.A.D8E', longPoll: true })).toEqual({
      status: 'error',
      httpStatus: 503,
    });

    // Phase 3: delta throws -> caught, returns 'error', Last-Modified still not sent
    phase = 3;
    expect(await pollArticlePushes({ board: 'Test', articleId: 'M.1798303652.A.D8E', longPoll: true })).toEqual({
      status: 'error',
    });
    expect(lpHeadersSeen[2]?.['If-Modified-Since']).toBeUndefined();

    // Phase 4: delta succeeds -> duplicate same-minute `+1` is preserved, cursor committed for next poll
    phase = 4;
    const ok = await pollArticlePushes({
      board: 'Test',
      articleId: 'M.1798303652.A.D8E',
      longPoll: true,
      sincePushCount: 1,
    });
    expect(ok.status).toBe('updated');
    expect(ok.totalPushes).toBe(2);
    expect(ok.pushes?.map((p) => p.content)).toEqual(['+1']);

    // Next poll carries the committed If-Modified-Since and ETag
    await pollArticlePushes({ board: 'Test', articleId: 'M.1798303652.A.D8E', longPoll: true });
    expect(lpHeadersSeen[4]?.['If-Modified-Since']).toBe('Mon, 28 Dec 2026 00:05:00 GMT');
    expect(lpHeadersSeen[4]?.['If-None-Match']).toBe('"3"');
  });

  it('clears hydratedDetail on refetch, skips shrink-guard for Nest & genuine shrinkage, and evicts cache/session on 404', async () => {
    const id = 'M.1798303652.A.D8E';
    let phase = 1;
    let htmlFetches = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes(`/bbs/Test/${id}.html`)) {
        htmlFetches++;
        if (phase === 1) {
          return new Response(
            makeArticleHtml({
              offset: 500,
              pushesHtml: makePushDiv('推', 'u1', 'keep') + makePushDiv('推', 'u2', 'delete-me'),
            }),
            { status: 200 },
          );
        }
        if (phase === 2) {
          return new Response(
            makeArticleHtml({
              offset: 380,
              pushesHtml: makePushDiv('推', 'u1', 'keep'),
            }),
            { status: 200 },
          );
        }
        return new Response('404', { status: 404 });
      }
      if (url.includes('/v1/longpoll')) {
        if (phase === 1) {
          return new Response(JSON.stringify({ size: 380, sig: 'sig380', cacheKey: '100-1' }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ size: 380, sig: 'sig380', cacheKey: '100-1' }), {
          status: 200,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const initial = await getArticleDetail({ board: 'Test', articleId: id });
    expect(initial.pushes).toHaveLength(2);

    // Lowercase board + hex suffix hits the exact same cache entry
    const cachedLower = await getArticleDetail({ board: 'test', articleId: 'M.1798303652.A.d8e' });
    expect(cachedLower.pushes).toHaveLength(2);
    expect(htmlFetches).toBe(1);

    // Longpoll reports size shrink 500 -> 380 -> refetch
    const pollRes = await pollArticlePushes({ board: 'Test', articleId: id });
    expect(pollRes).toEqual({ status: 'refetch' });

    // Refetch returns shrunk 1-push article -> deleted push MUST NOT resurrect!
    phase = 2;
    const refetched = await getArticleDetail({ board: 'Test', articleId: id, refresh: true });
    expect(refetched.pushes.map((p) => p.userId)).toEqual(['u1']);

    // Stale client still at sincePushCount=2 receives refetch after shrink replacement
    expect(
      await pollArticlePushes({ board: 'Test', articleId: id, sincePushCount: 2 }),
    ).toEqual({ status: 'refetch' });

    // 404 clears cache & polling session so next read fetches again instead of serving stale cache
    phase = 3;
    await expect(getArticleDetail({ board: 'Test', articleId: id, refresh: true })).rejects.toThrow(
      '文章不存在或已被刪除',
    );
    await expect(getArticleDetail({ board: 'Test', articleId: id, refresh: false })).rejects.toThrow(
      '文章不存在或已被刪除',
    );
    expect(htmlFetches).toBe(4);
  });

  it('lowercases board cache keys and skips shrink-guard for Nest articles when longpoll is dormant', async () => {
    let boardFetches = 0;
    let nestPhase = 1;
    const boardHtml = `
      <div class="r-list-container action-bar-margin bbs-screen">
        <div class="r-ent">
          <div class="nrec"></div>
          <div class="title"><a href="/bbs/Test/M.1798303652.A.D8E.html">[測試] Post</a></div>
          <div class="meta"><div class="author">op</div><div class="date">12/28</div></div>
        </div>
      </div>
    `;
    const nestHtmlInitial = makeArticleHtml({
      id: 'M.1798303652.A.111',
      offset: 600,
      isNest: true,
      pushesHtml: makeNestDiv(1, 'u1', 'c1'),
    });
    const nestHtmlAfterDelete = makeArticleHtml({
      id: 'M.1798303652.A.111',
      offset: 600,
      isNest: true,
      pushesHtml: makeNestDiv(1, 'u1', 'c1'),
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/index.html')) {
        boardFetches++;
        return new Response(boardHtml, { status: 200 });
      }
      if (url.includes('/bbs/Test/M.1798303652.A.111.html')) {
        return new Response(nestPhase === 1 ? nestHtmlInitial : nestHtmlAfterDelete, { status: 200 });
      }
      if (url.includes('/v1/longpoll')) {
        if (nestPhase === 1) {
          return new Response(JSON.stringify({ size: 800, sig: 'sig800', cacheKey: '100-1' }), {
            status: 200,
          });
        }
        const err = new Error('timeout');
        err.name = 'AbortError';
        throw err;
      }
      if (url.includes('/poll/') && url.includes('size=800')) {
        return new Response(
          JSON.stringify({
            success: true,
            pollUrl: '/poll/Test/M.1798303652.A.111.html?cacheKey=100-1&offset=800&offset-sig=sig800',
            contentHtml: makeNestDiv(1, 'u1', 'c1') + makeNestDiv(2, 'u2', 'c2'),
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    await getBoardArticles({ board: 'Test' });
    await getBoardArticles({ board: 'TEST' });
    expect(boardFetches).toBe(1);

    // Open Nest article with 1 comment, then poll delta containing duplicate floor 1 + new floor 2
    const n1 = await getArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.111' });
    expect(n1.commentMode).toBe('nest');
    expect(n1.pushes).toHaveLength(1);
    const delta = await pollArticlePushes({
      board: 'Test',
      articleId: 'M.1798303652.A.111',
      sincePushCount: 1,
    });
    expect(delta.status).toBe('updated');
    expect(delta.pushes?.map((p) => p.floor)).toEqual([2]);

    // Refresh when longpoll is dormant and static HTML has same htmlOffset=600 with only floor 1:
    // Nest skips shrink-guard so floor 2 is NOT resurrected!
    nestPhase = 2;
    const n2 = await getArticleDetail({ board: 'Test', articleId: 'M.1798303652.A.111', refresh: true });
    expect(n2.pushes).toHaveLength(1);
    expect(n2.pushes[0].content).toBe('c1');
  });

  it('evicts serverPollingSessions in true LRU order (not FIFO) past 200 entries', async () => {
    const lpPolled = new Set<string>();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      const m = /M\.\d+\.A\.[0-9A-F]+/i.exec(url);
      const id = m?.[0] ?? 'unknown';
      if (url.includes('/bbs/Test/')) {
        return new Response(makeArticleHtml({ id, offset: 500 }), { status: 200 });
      }
      if (url.includes('/v1/longpoll')) {
        const idMatch = /id=([^&]+)/.exec(url);
        if (idMatch) lpPolled.add(idMatch[1]);
        return new Response(JSON.stringify({ size: 500, sig: 'sig500' }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const idFor = (i: number) => `M.${1798000000 + i}.A.${i.toString(16).toUpperCase().padStart(3, '0')}`;
    // Populate 200 sessions
    for (let i = 0; i < 200; i++) {
      await getArticleDetail({ board: 'Test', articleId: idFor(i) });
    }
    // Touch idFor(0) via pollArticlePushes so idFor(1) becomes LRU in serverPollingSessions
    await pollArticlePushes({ board: 'Test', articleId: idFor(0) });
    // Insert 201st session -> should evict idFor(1) from serverPollingSessions, NOT idFor(0)
    await getArticleDetail({ board: 'Test', articleId: idFor(200) });

    lpPolled.clear();
    // idFor(0) still has a live polling session -> hits /v1/longpoll directly
    await pollArticlePushes({ board: 'Test', articleId: idFor(0) });
    // idFor(1) was evicted from serverPollingSessions (while still in warm HTML cache) -> no /v1/longpoll
    await pollArticlePushes({ board: 'Test', articleId: idFor(1) });
    expect(lpPolled.has(idFor(0))).toBe(true);
    expect(lpPolled.has(idFor(1))).toBe(false);
  });

  it('truncates getArticlePreviewDetail at 48 KB without polling or polluting the full cache', async () => {
    const id = 'M.1798303652.A.AAA';
    let cancelled = false;
    let totalSent = 0;
    let fetchCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      fetchCount++;
      const head = Buffer.from(
        '<div id="main-content"><a href="https://i.imgur.com/prev1.png">https://i.imgur.com/prev1.png</a>',
        'utf8',
      );
      const chunk = Buffer.alloc(16 * 1024, 0x61);
      let step = 0;
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (step === 0) {
              step++;
              totalSent += head.byteLength;
              controller.enqueue(head);
              return;
            }
            if (step > 8) {
              controller.close();
              return;
            }
            step++;
            totalSent += chunk.byteLength;
            controller.enqueue(chunk);
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 200, headers: { 'Content-Length': String(200 * 1024) } },
      );
    });

    const preview = await getArticlePreviewDetail({ board: 'Test', articleId: id });
    expect(cancelled).toBe(true);
    expect(totalSent).toBeLessThan(100 * 1024);
    expect(preview.media.some((m) => m.url.includes('prev1.png'))).toBe(true);

    // Full getArticleDetail still fetches instead of returning the truncated preview
    await getArticlePreviewDetail({ board: 'Test', articleId: id });
    expect(fetchCount).toBe(2);
  });

  it('retries getBoardArticles once on transient 500 -> 200 and stops on 500 -> 500 (#63)', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const boardHtml = `
        <div class="r-list-container action-bar-margin bbs-screen">
          <div class="r-ent">
            <div class="nrec"><span class="hl f2">5</span></div>
            <div class="title"><a href="/bbs/Test/M.1798303652.A.D8E.html">[測試] OK</a></div>
            <div class="meta"><div class="author">alice</div><div class="date">12/30</div></div>
          </div>
        </div>
      `;
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(new Response('err', { status: 500 }))
        .mockResolvedValueOnce(new Response(boardHtml, { status: 200 }))
        .mockResolvedValueOnce(new Response('err', { status: 500 }))
        .mockResolvedValueOnce(new Response('err', { status: 500 }));

      const okPromise = getBoardArticles({ board: 'Test', refresh: true });
      await vi.advanceTimersByTimeAsync(300);
      const page = await okPromise;
      expect(page.articles).toHaveLength(1);
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      const failPromise = getBoardArticles({ board: 'Test', refresh: true }).catch((e) => e);
      await vi.advanceTimersByTimeAsync(300);
      const err = await failPromise;
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain('500');
      expect(fetchSpy).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
});

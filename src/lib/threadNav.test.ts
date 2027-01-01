// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ArticleSummary, BoardPageResponse } from '../../shared/types';
import { parseBoardPage } from '../../server/pttParser';
import { parseBoardPageDom } from './pttHtmlParser';

const mocks = vi.hoisted(() => ({
  fetchBoardPage: vi.fn(),
}));

vi.mock('../api/pttApi', () => ({
  fetchBoardPage: mocks.fetchBoardPage,
}));

import {
  buildSeededThreadSnapshot,
  buildThreadSnapshot,
  clearThreadNavCache,
  doesArticleMatchThread,
  formatThreadPositionLabel,
  getCachedThreadSnapshot,
  loadThreadPage,
  resolveAdjacentThreadArticle,
  resolveThreadTarget,
  type ThreadPageChunk,
} from './threadNav';

function makeSummary(
  id: string,
  overrides: Partial<ArticleSummary> = {},
): ArticleSummary {
  return {
    id,
    board: 'MobileComm',
    title: 'Re: [討論] 大家換機怎麼轉資料',
    category: '討論',
    cleanTitle: '[討論] 大家換機怎麼轉資料',
    isReply: true,
    author: 'alice',
    date: '01/01',
    pushRaw: '12',
    pushScore: 12,
    url: `https://www.ptt.cc/bbs/MobileComm/${id}.html`,
    aid: '#1hCFuM_1',
    isPinned: false,
    isDeleted: false,
    ...overrides,
  };
}

function makePageResponse(overrides: Partial<BoardPageResponse> = {}): BoardPageResponse {
  return {
    board: 'MobileComm',
    page: 1,
    prevPage: null,
    nextPage: null,
    query: 'thread:[討論] 大家換機怎麼轉資料',
    articles: [],
    pinnedArticles: [],
    ...overrides,
  };
}

describe('threadNav & oldestPage parser parity', () => {
  afterEach(() => {
    clearThreadNavCache();
    mocks.fetchBoardPage.mockReset();
  });

  it('parses oldestPage from 最舊 with exact DOMParser === Cheerio parity and omits when absent', () => {
    const searchHtml = `
      <div class="btn-group btn-group-paging">
        <a class="btn wide" href="/bbs/MobileComm/search?page=5&amp;q=thread%3Atest">最舊</a>
        <a class="btn wide" href="/bbs/MobileComm/search?page=2&amp;q=thread%3Atest">‹ 上頁</a>
        <a class="btn wide disabled">下頁 ›</a>
      </div>
      <div class="r-list-container"></div>
    `;
    const domRes = parseBoardPageDom(searchHtml, 'MobileComm', 'thread:test');
    const srvRes = parseBoardPage(searchHtml, 'MobileComm', 'thread:test');
    expect(domRes).toEqual(srvRes);
    expect(domRes.oldestPage).toBe(5);
    expect(domRes.prevPage).toBe(2);
    expect(domRes.nextPage).toBeNull();

    const singleHtml = `
      <div class="btn-group btn-group-paging">
        <a class="btn wide disabled">最舊</a>
        <a class="btn wide disabled">‹ 上頁</a>
      </div>
      <div class="r-list-container"></div>
    `;
    const singleDom = parseBoardPageDom(singleHtml, 'MobileComm', 'thread:test');
    const singleSrv = parseBoardPage(singleHtml, 'MobileComm', 'thread:test');
    expect(singleDom).toEqual(singleSrv);
    expect('oldestPage' in singleDom).toBe(false);
  });

  it('resolves valid thread targets while preserving casing/brackets and rejecting invalid rows', () => {
    const target = resolveThreadTarget({
      board: 'NBA',
      id: 'M.1798700001.A.001',
      title: 'Re: [BOX ] Lakers 110:102 Celtics',
      cleanTitle: '[BOX ] Lakers 110:102 Celtics',
    });
    expect(target).toEqual({
      board: 'NBA',
      threadKey: 'nba\0[box ] lakers 110:102 celtics',
      normalizedTitle: '[box ] lakers 110:102 celtics',
      queryTitle: '[BOX ] Lakers 110:102 Celtics',
      searchQuery: 'thread:[BOX ] Lakers 110:102 Celtics',
    });

    expect(resolveThreadTarget({ board: 'NBA', title: '[公告]', cleanTitle: '[公告]' })).toBeNull();
    expect(resolveThreadTarget({ board: 'NBA', title: '   ' })).toBeNull();
    expect(resolveThreadTarget({ board: 'NBA', id: 'optimistic-1', title: '[閒聊] hi' })).toBeNull();
    expect(resolveThreadTarget({ board: 'NBA', title: '[閒聊] hi', isDeleted: true })).toBeNull();
  });

  it('sorts chronologically oldest->newest, deduplicates shifted pages, and models sparse gaps safely', () => {
    const target = resolveThreadTarget({
      board: 'MobileComm',
      title: '[討論] 大家換機怎麼轉資料',
      cleanTitle: '[討論] 大家換機怎麼轉資料',
    })!;

    const a1 = makeSummary('M.1798700100.A.001', { isReply: false, author: 'op' });
    const a2 = makeSummary('M.1798700200.A.002', { author: 'u2' });
    const a9 = makeSummary('M.1798700900.A.009', { author: 'u9' });
    const a10 = makeSummary('M.1798701000.A.010', { author: 'u10' });
    const deleted = makeSummary('deleted-p1-0', { isDeleted: true, author: '-' });

    const seed = buildSeededThreadSnapshot(target, [a10, deleted, a2, a10]);
    expect(seed.hydrated).toBe(false);
    expect(seed.items.map((a) => a.id)).toEqual([a2.id, a10.id]);
    expect(seed.entries.every((e) => e.kind === 'article' && e.exactIndex === null)).toBe(true);

    // Sparse pages: page 1 (newest) and page 4 (oldest) loaded after jumping via `=`
    const pages = new Map<number, ThreadPageChunk>([
      [1, { page: 1, articles: [a10, a9, a2], olderPage: 2, newerPage: null, oldestPage: 4 }],
      [4, { page: 4, articles: [a2, a1], olderPage: null, newerPage: 3, oldestPage: 4 }],
    ]);
    const snap = buildThreadSnapshot(target, pages, 1000);
    expect(snap.reachedOldest).toBe(true);
    expect(snap.hasUnloadedOlder).toBe(false);
    expect(snap.hasPageGap).toBe(true);
    // a2 is deduplicated onto the newer page (page 1)
    expect(snap.entries).toEqual([
      { kind: 'article', article: a1, exactIndex: 1, page: 4 },
      { kind: 'gap', olderPageToLoad: 3, newerPageToLoad: 2, missingPages: 2 },
      { kind: 'article', article: a2, exactIndex: null, page: 1 },
      { kind: 'article', article: a9, exactIndex: null, page: 1 },
      { kind: 'article', article: a10, exactIndex: null, page: 1 },
    ]);

    // Stepping across a gap fetches the adjacent missing page instead of skipping 40 posts
    expect(resolveAdjacentThreadArticle(snap, a1.id, 'next')).toEqual({ kind: 'need_page', page: 3 });
    expect(resolveAdjacentThreadArticle(snap, a2.id, 'prev')).toEqual({ kind: 'need_page', page: 2 });
    expect(resolveAdjacentThreadArticle(snap, a10.id, 'next')).toEqual({ kind: 'boundary', edge: 'newest' });
    expect(resolveAdjacentThreadArticle(snap, a1.id, 'prev')).toEqual({ kind: 'boundary', edge: 'oldest' });
    expect(resolveAdjacentThreadArticle(snap, a9.id, 'first')).toEqual({
      kind: 'article',
      article: a1,
      slide: 'prev',
    });
    expect(formatThreadPositionLabel(snap, a1.id).text).toBe('#1 · 4+');
    expect(formatThreadPositionLabel(snap, a9.id).text).toBe('4+ 篇');

    // Matches slightly truncated Re: article by loaded ID even if normalized threadKey differs
    expect(doesArticleMatchThread(snap, 'MobileComm', a9.id, 'mobilecomm\0truncated')).toBe(true);
    expect(doesArticleMatchThread(snap, 'Gossiping', a9.id, 'gossiping\0truncated')).toBe(false);
  });

  it('requests oldestPage directly for first (=) when unreached, and scans otherwise', () => {
    const target = resolveThreadTarget({ board: 'MobileComm', title: '[討論] 長串' })!;
    const a10 = makeSummary('M.1798701000.A.010', { cleanTitle: '[討論] 長串', title: 'Re: [討論] 長串' });
    const withOldest = buildThreadSnapshot(
      target,
      new Map([[1, { page: 1, articles: [a10], olderPage: 2, newerPage: null, oldestPage: 6 }]]),
      1000,
    );
    expect(resolveAdjacentThreadArticle(withOldest, a10.id, 'first')).toEqual({ kind: 'need_page', page: 6 });

    const withoutOldest = buildThreadSnapshot(
      target,
      new Map([[1, { page: 1, articles: [a10], olderPage: 2, newerPage: null, oldestPage: null }]]),
      1000,
    );
    expect(resolveAdjacentThreadArticle(withoutOldest, a10.id, 'first')).toEqual({ kind: 'scan_oldest' });
  });

  it('caches snapshots, coalesces concurrent page fetches safely across aborts, and merges parallel pages', async () => {
    const target = resolveThreadTarget({ board: 'MobileComm', title: '[討論] 大家換機怎麼轉資料' })!;
    const a1 = makeSummary('M.1798700100.A.001', { isReply: false });
    const a2 = makeSummary('M.1798700200.A.002');
    const a3 = makeSummary('M.1798700300.A.003');

    let resolveP1!: (v: BoardPageResponse) => void;
    mocks.fetchBoardPage.mockImplementationOnce(
      () => new Promise<BoardPageResponse>((r) => { resolveP1 = r; }),
    );

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1a = loadThreadPage({ target, page: 1, signal: ac1.signal });
    const p1b = loadThreadPage({ target, page: 1, signal: ac2.signal });
    expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(1);

    // Aborting caller 1 rejects caller 1 without aborting caller 2's shared request
    ac1.abort();
    await expect(p1a).rejects.toMatchObject({ name: 'AbortError' });

    resolveP1(makePageResponse({ page: 1, prevPage: 2, articles: [a3, a2] }));
    const snap1 = await p1b;
    expect(snap1.items.map((a) => a.id)).toEqual([a2.id, a3.id]);
    expect(getCachedThreadSnapshot(target.threadKey)?.items.length).toBe(2);

    // Cache hit does not refetch
    const cached = await loadThreadPage({ target, page: 1 });
    expect(cached).toBe(snap1);
    expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(1);

    // Loading page 2 merges cleanly into page 1 and promotes exact indices
    mocks.fetchBoardPage.mockResolvedValueOnce(
      makePageResponse({ page: 2, prevPage: null, nextPage: 1, articles: [a1] }),
    );
    const snap2 = await loadThreadPage({ target, page: 2 });
    expect(snap2.items.map((a) => a.id)).toEqual([a1.id, a2.id, a3.id]);
    expect(snap2.reachedOldest).toBe(true);
    expect(formatThreadPositionLabel(snap2, a2.id)).toEqual({
      text: '2 / 3',
      isExact: true,
      currentIndex: 1,
    });

    // refresh: true replaces cache with a single fresh request
    mocks.fetchBoardPage.mockResolvedValueOnce(
      makePageResponse({ page: 1, prevPage: null, articles: [a3, a2, a1] }),
    );
    const refreshed = await loadThreadPage({ target, page: 1, refresh: true });
    expect(refreshed.pages.size).toBe(1);
    expect(mocks.fetchBoardPage).toHaveBeenCalledTimes(3);
  });
});

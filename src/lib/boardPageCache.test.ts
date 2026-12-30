import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleSummary, BoardPageResponse } from '../../shared/types';
import {
  BOARD_PAGE_FRESH_TTL_MS,
  BOARD_PAGE_STALE_TTL_MS,
  clearBoardPageCacheForTests,
  extractLatestNormalArticle,
  getBoardLatestMeta,
  getCachedBoardPage,
  invalidateBoardPageCache,
  isBoardOver18Skipped,
  markBoardOver18Skipped,
  recordBoardPageSnapshot,
  subscribeBoardLatestMeta,
} from './boardPageCache';

function makeArticle(overrides: Partial<ArticleSummary> = {}): ArticleSummary {
  const id = overrides.id ?? 'M.1798500000.A.123';
  const board = overrides.board ?? 'Gossiping';
  return {
    id,
    board,
    title: '[問卦] 測試文章',
    category: '問卦',
    cleanTitle: '測試文章',
    isReply: false,
    author: 'tester',
    date: '12/30',
    pushRaw: '10',
    pushScore: 10,
    url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
    aid: '#1abcdefg',
    isPinned: false,
    isDeleted: false,
    ...overrides,
  };
}

function makePage(board: string, articles: ArticleSummary[]): BoardPageResponse {
  return {
    board,
    page: 100,
    prevPage: 99,
    nextPage: null,
    query: null,
    articles,
    pinnedArticles: [
      makeArticle({ id: 'M.1799999999.A.FFF', board, isPinned: true, title: '[公告] 置底' }),
    ],
  };
}

describe('boardPageCache', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));
    clearBoardPageCacheForTests(true);
  });

  afterEach(() => {
    clearBoardPageCacheForTests(true);
    vi.useRealTimers();
  });

  it('extracts newest non-pinned, non-deleted article and preserves array order on same-second ties', () => {
    const articles: ArticleSummary[] = [
      makeArticle({ id: 'deleted-p100-0-0', isDeleted: true }),
      makeArticle({ id: 'M.1798500500.A.BBB' }), // newest in newest-first array (same ts tie)
      makeArticle({ id: 'M.1798500500.A.AAA' }), // slightly older same-second post
      makeArticle({ id: 'M.1798500999.A.PIN', isPinned: true }),
      makeArticle({ id: 'M.1798500100.A.001' }),
    ];

    expect(extractLatestNormalArticle(articles)).toEqual({
      id: 'M.1798500500.A.BBB',
      ts: 1798500500,
    });

    expect(
      extractLatestNormalArticle([
        makeArticle({ id: 'deleted-p1-0-0', isDeleted: true }),
        makeArticle({ id: 'M.1798500999.A.PIN', isPinned: true }),
      ]),
    ).toBeNull();
  });

  it('tracks fresh vs stale SWR cache windows and notifies subscribers on latest-article changes', () => {
    const listener = vi.fn();
    const unsub = subscribeBoardLatestMeta(listener);
    const t0 = Date.now();
    const page1 = makePage('Stock', [makeArticle({ board: 'Stock', id: 'M.1798500100.A.111' })]);

    recordBoardPageSnapshot('Stock', true, page1, t0);
    expect(listener).toHaveBeenCalledTimes(1);

    const fresh = getCachedBoardPage('stock', true, t0 + BOARD_PAGE_FRESH_TTL_MS - 1);
    expect(fresh?.isFresh).toBe(true);
    expect(fresh?.response.articles[0]?.id).toBe('M.1798500100.A.111');

    // Recording same latest article again does not emit redundant subscriber notifications
    recordBoardPageSnapshot('Stock', true, page1, t0 + 10_000);
    expect(listener).toHaveBeenCalledTimes(1);

    // Past fresh TTL (measured from the t0 + 10_000 update) but within stale TTL -> isFresh=false
    const stale = getCachedBoardPage('Stock', true, t0 + 10_000 + BOARD_PAGE_FRESH_TTL_MS + 5_000);
    expect(stale).not.toBeNull();
    expect(stale?.isFresh).toBe(false);

    // Past stale TTL -> expired
    const expired = getCachedBoardPage('Stock', true, t0 + 10_000 + BOARD_PAGE_STALE_TTL_MS + 5_000);
    expect(expired).toBeNull();

    unsub();
  });

  it('invalidates cached pages across over18 flags and resets checkedAt for prompt re-check', () => {
    const t0 = Date.now();
    recordBoardPageSnapshot(
      'Gossiping',
      true,
      makePage('Gossiping', [makeArticle({ id: 'M.1798500200.A.222' })]),
      t0,
    );
    expect(getCachedBoardPage('Gossiping', true, t0)).not.toBeNull();
    expect(getBoardLatestMeta('Gossiping')?.checkedAt).toBe(t0);

    invalidateBoardPageCache('GOSSIPING');
    expect(getCachedBoardPage('Gossiping', true, t0)).toBeNull();
    expect(getBoardLatestMeta('Gossiping')?.checkedAt).toBe(0);
    expect(getBoardLatestMeta('Gossiping')?.latest?.id).toBe('M.1798500200.A.222');
  });

  it('remembers over18-skipped boards until over18=true succeeds', () => {
    markBoardOver18Skipped('Gossiping');
    expect(isBoardOver18Skipped('gossiping')).toBe(true);

    recordBoardPageSnapshot(
      'Gossiping',
      true,
      makePage('Gossiping', [makeArticle({ id: 'M.1798500300.A.333' })]),
    );
    expect(isBoardOver18Skipped('gossiping')).toBe(false);
  });
});

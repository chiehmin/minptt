import { afterEach, describe, expect, it, vi } from 'vitest';
import { PTT_ROOT_CLASS_ID } from '../../shared/pttParserCore';
import type { ArticleDetail, ArticleSummary } from '../../shared/types';
import { DEMO_SNAPSHOT_MISSING_NOTICE } from './demoMode';
import {
  clearDemoSnapshotCacheForTests,
  getDemoArticleDetail,
  getDemoArticlePreviewDetail,
  getDemoBoardClass,
  getDemoBoardPage,
  getDemoHotArticles,
  getDemoHotBoards,
  getLoadedDemoSnapshot,
  getLoadedDemoSnapshotMeta,
  loadDemoSnapshot,
  setDemoSnapshotForTests,
  subscribeDemoSnapshotMeta,
  type DemoSnapshot,
} from './demoSnapshot';

function makeSummary(overrides: Partial<ArticleSummary> = {}): ArticleSummary {
  return {
    id: 'M.1700000001.A.001',
    board: 'NBA',
    title: '[情報] Lakers win',
    category: '情報',
    cleanTitle: 'Lakers win',
    isReply: false,
    author: 'alice',
    date: '1/01',
    pushRaw: '50',
    pushScore: 50,
    url: 'https://www.ptt.cc/bbs/NBA/M.1700000001.A.001.html',
    aid: '#1b000001',
    isPinned: false,
    isDeleted: false,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<ArticleDetail> = {}): ArticleDetail {
  return {
    id: 'M.1700000001.A.001',
    aid: '#1b000001',
    board: 'NBA',
    author: 'alice (A)',
    authorId: 'alice',
    title: '[情報] Lakers win',
    category: '情報',
    cleanTitle: 'Lakers win',
    date: 'Fri Jan  1 12:00:00 2027',
    url: 'https://www.ptt.cc/bbs/NBA/M.1700000001.A.001.html',
    lines: [{ segments: [{ type: 'text', text: 'Body' }] }],
    pushes: [],
    media: [],
    stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 50 },
    hasAnsiArt: false,
    ...overrides,
  };
}

function makeSnapshot(): DemoSnapshot {
  const art1 = makeSummary();
  const art2 = makeSummary({
    id: 'M.1700000002.A.002',
    title: 'Re: [情報] Lakers win',
    isReply: true,
    author: 'bob',
    pushScore: 10,
  });
  const pinned = makeSummary({
    id: 'M.1700000000.A.000',
    title: '[公告] 版規',
    category: '公告',
    author: 'SYSOP',
    pushScore: 0,
    isPinned: true,
  });
  const hotOnly = makeSummary({
    id: 'M.1700000003.A.003',
    board: 'C_Chat',
    title: '[閒聊] New anime',
    category: '閒聊',
    author: 'carol',
    pushScore: 99,
  });
  return {
    version: 1,
    generatedAt: '2027-01-01T00:00:00.000Z',
    hotBoards: [
      { name: 'NBA', nuser: 1000, nuserRaw: '1000', className: '籃球', title: 'NBA' },
      { name: 'C_Chat', nuser: 900, nuserRaw: '900', className: '閒聊', title: 'C_Chat' },
      { name: 'Stock', nuser: 800, nuserRaw: '800', className: ' ', title: 'Stock' },
      { name: 'basketballTW', nuser: 400, nuserRaw: '400', className: '籃球', title: 'TW' },
    ],
    hotArticles: {
      mode: 'all',
      articles: [{ ...art1, hotScore: 100 } as never, { ...hotOnly, hotScore: 90 } as never],
      scannedBoards: ['NBA', 'C_Chat'],
      skippedOver18Boards: [],
      failedBoards: [],
      updatedAt: 1798761600000,
    },
    boards: {
      nba: {
        board: 'NBA',
        page: 1,
        prevPage: 9,
        nextPage: null,
        query: null,
        articles: [art1, art2],
        pinnedArticles: [pinned],
      },
    },
    articles: {
      'nba:M.1700000001.A.001': makeDetail(),
    },
  };
}

afterEach(() => {
  clearDemoSnapshotCacheForTests();
  vi.restoreAllMocks();
});

describe('demoSnapshot', () => {
  it('loads, deduplicates concurrent fetches, notifies listeners (ignoring throwing listener), and validates responses', async () => {
    const snap = makeSnapshot();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => snap,
    } as Response);

    const seen: Array<ReturnType<typeof getLoadedDemoSnapshotMeta>> = [];
    const unsubBad = subscribeDemoSnapshotMeta(() => {
      throw new Error('listener boom');
    });
    const unsub = subscribeDemoSnapshotMeta((m) => seen.push(m));

    const [a, b] = await Promise.all([loadDemoSnapshot(), loadDemoSnapshot()]);
    expect(a).toBe(snap);
    expect(b).toBe(snap);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(getLoadedDemoSnapshot()).toBe(snap);
    expect(getLoadedDemoSnapshotMeta()).toEqual({
      generatedAt: snap.generatedAt,
      boardCount: 1,
      articleDetailCount: 1,
    });
    expect(seen).toHaveLength(1);

    unsubBad();
    unsub();
    clearDemoSnapshotCacheForTests();
    expect(getLoadedDemoSnapshotMeta()).toBeNull();

    fetchSpy.mockResolvedValueOnce({ ok: false, status: 503 } as Response);
    await expect(loadDemoSnapshot()).rejects.toThrow('503');

    fetchSpy.mockResolvedValueOnce({ ok: true, json: async () => ({ bad: true }) } as Response);
    await expect(loadDemoSnapshot()).rejects.toThrow('試用快照格式無效');
  });

  it('returns hot boards, hot articles, grouped class entries, and throws on unknown classId', async () => {
    setDemoSnapshotForTests(makeSnapshot());
    expect((await getDemoHotBoards()).map((b) => b.name)).toContain('NBA');
    expect((await getDemoHotArticles()).scannedBoards).toEqual(['NBA', 'C_Chat']);

    const rootCls = await getDemoBoardClass(PTT_ROOT_CLASS_ID);
    expect(rootCls.entries[0]).toMatchObject({ kind: 'class', className: '籃球' });
    const firstId = rootCls.entries[0].kind === 'class' ? rootCls.entries[0].classId : -1;
    const child = await getDemoBoardClass(firstId);
    expect(child.entries.map((e) => e.name)).toEqual(['NBA', 'basketballTW']);
    expect(rootCls.entries.some((e) => e.className === '其他')).toBe(true);

    await expect(getDemoBoardClass(99_999)).rejects.toThrow('找不到分類目錄');
  });

  it('filters board pages by thread, author, recommend, bracket category, keyword, pagination, and hot-only fallback', async () => {
    setDemoSnapshotForTests(makeSnapshot());

    const page1 = await getDemoBoardPage({ board: 'NBA' });
    expect(page1.articles).toHaveLength(2);
    expect(page1.prevPage).toBeNull();

    const page2 = await getDemoBoardPage({ board: 'NBA', page: 2 });
    expect(page2.articles).toEqual([]);

    const thread = await getDemoBoardPage({ board: 'NBA', query: 'thread:[情報] lakers win' });
    expect(thread.articles).toHaveLength(2);

    const byAuthor = await getDemoBoardPage({ board: 'NBA', query: 'author:bob' });
    expect(byAuthor.articles.map((a) => a.id)).toEqual(['M.1700000002.A.002']);

    const byRec = await getDemoBoardPage({ board: 'NBA', query: 'recommend:30 [情報]' });
    expect(byRec.articles.map((a) => a.id)).toEqual(['M.1700000001.A.001']);

    const byKeyword = await getDemoBoardPage({ board: 'NBA', query: '版規' });
    expect(byKeyword.articles.map((a) => a.id)).toEqual(['M.1700000000.A.000']);

    const hotFallback = await getDemoBoardPage({ board: 'C_Chat' });
    expect(hotFallback.articles).toHaveLength(1);

    await expect(getDemoBoardPage({ board: 'UnknownBoard' })).rejects.toThrow(DEMO_SNAPSHOT_MISSING_NOTICE);
    await expect(getDemoBoardPage({ board: 'toString' })).rejects.toThrow(DEMO_SNAPSHOT_MISSING_NOTICE);

    const detail = await getDemoArticleDetail({ board: 'NBA', articleId: 'M.1700000001.A.001.html' });
    expect(detail.title).toBe('[情報] Lakers win');
    expect(await getDemoArticlePreviewDetail({ board: 'nba', articleId: 'M.1700000001.A.001' })).toBe(detail);
    await expect(getDemoArticleDetail({ board: 'NBA', articleId: 'M.9.A.999' })).rejects.toThrow(DEMO_SNAPSHOT_MISSING_NOTICE);
  });
});

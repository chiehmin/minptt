import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, ArticleSummary } from '../../shared/types';

const mockFetchPreview = vi.hoisted(() => vi.fn());

vi.mock('../api/pttApi', () => ({
  fetchArticlePreviewDetail: (...args: unknown[]) => mockFetchPreview(...args),
}));

import {
  clearThumbnailCache,
  extractBestThumbnail,
  getCachedThumbnail,
  getThumbCacheKey,
  hydrateHotThumbnails,
} from './hotThumbnailHydrator';

function makeSummary(board: string, id: string, extra: Partial<ArticleSummary> = {}): ArticleSummary {
  return {
    id,
    board,
    title: `Title ${id}`,
    category: null,
    cleanTitle: `Title ${id}`,
    author: 'tester',
    date: '12/26',
    pushRaw: '50',
    pushScore: 50,
    url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
    aid: null,
    isDeleted: false,
    isPinned: false,
    isReply: false,
    ...extra,
  };
}

function makeDetail(board: string, id: string, extra: Partial<ArticleDetail> = {}): ArticleDetail {
  return {
    id,
    board,
    aid: null,
    title: `Title ${id}`,
    category: null,
    cleanTitle: `Title ${id}`,
    author: 'tester',
    authorId: 'tester',
    date: 'Sat Dec 26 2026',
    url: `https://www.ptt.cc/bbs/${board}/${id}.html`,
    lines: [],
    pushes: [],
    media: [],
    stats: { push: 0, boo: 0, arrow: 0, total: 0, score: 0 },
    ...extra,
  };
}

function createDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('hotThumbnailHydrator', () => {
  beforeEach(() => {
    clearThumbnailCache();
    mockFetchPreview.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('extracts thumbnails in priority order: body image > YouTube > push image > null', () => {
    const withAll = makeDetail('Beauty', 'M.1.A.1', {
      media: [
        { id: 'p1', url: 'https://i.imgur.com/push.jpg', originalUrl: 'https://i.imgur.com/push.jpg', source: 'push', floor: 1 },
        { id: 'b1', url: 'https://i.imgur.com/body.jpg', originalUrl: 'https://i.imgur.com/body.jpg', source: 'body' },
      ],
      lines: [
        {
          segments: [
            { type: 'youtube', url: 'https://youtu.be/dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' },
          ],
        },
      ],
    });
    expect(extractBestThumbnail(withAll)).toBe('https://i.imgur.com/body.jpg');

    const ytOverPush = makeDetail('C_Chat', 'M.2.A.1', {
      media: [
        { id: 'p1', url: 'https://i.imgur.com/push.jpg', originalUrl: 'https://i.imgur.com/push.jpg', source: 'push', floor: 2 },
      ],
      lines: [
        {
          segments: [
            { type: 'youtube', url: 'https://youtu.be/abc123XYZ00', videoId: 'abc123XYZ00' },
          ],
        },
      ],
    });
    expect(extractBestThumbnail(ytOverPush)).toBe('https://i.ytimg.com/vi/abc123XYZ00/mqdefault.jpg');

    const pushOnly = makeDetail('Beauty', 'M.3.A.1', {
      media: [
        { id: 'p1', url: 'https://i.imgur.com/pushOnly.png', originalUrl: 'https://i.imgur.com/pushOnly.png', source: 'push', floor: 1 },
      ],
    });
    expect(extractBestThumbnail(pushOnly)).toBe('https://i.imgur.com/pushOnly.png');

    expect(extractBestThumbnail(makeDetail('Stock', 'M.4.A.1'))).toBeNull();
  });

  it('deduplicates concurrent in-flight fetches across overlapping hydration restarts', async () => {
    const deferred = createDeferred<ArticleDetail>();
    mockFetchPreview.mockReturnValue(deferred.promise);

    const art = makeSummary('Beauty', 'M.10.A.1');
    const firstBatch = vi.fn();
    const secondBatch = vi.fn();

    const cancelFirst = hydrateHotThumbnails({
      articles: [art],
      over18: true,
      onBatch: firstBatch,
    });

    // Simulate progressive onProgress cancelling #1 and restarting #2 for the same article
    cancelFirst();
    const cancelSecond = hydrateHotThumbnails({
      articles: [art],
      over18: true,
      onBatch: secondBatch,
    });

    expect(mockFetchPreview).toHaveBeenCalledTimes(1);

    deferred.resolve(
      makeDetail('Beauty', 'M.10.A.1', {
        media: [
          { id: 'b1', url: 'https://i.imgur.com/shared.jpg', originalUrl: 'https://i.imgur.com/shared.jpg', source: 'body' },
        ],
      }),
    );

    await vi.waitFor(() => {
      expect(secondBatch).toHaveBeenCalledWith({
        [getThumbCacheKey('Beauty', 'M.10.A.1')]: 'https://i.imgur.com/shared.jpg',
      });
    });

    // Cancelled first hydrator never receives updates
    expect(firstBatch).not.toHaveBeenCalled();
    expect(getCachedThumbnail('Beauty', 'M.10.A.1')).toBe('https://i.imgur.com/shared.jpg');
    cancelSecond();
  });

  it('batches multiple thumbnail updates and suppresses callbacks after cancel', async () => {
    const articles = [
      makeSummary('Stock', 'M.1.A.1'),
      makeSummary('Stock', 'M.2.A.1'),
      makeSummary('Stock', 'M.3.A.1'),
      makeSummary('Stock', 'M.4.A.1', { isDeleted: true }),
    ];

    mockFetchPreview.mockImplementation(async ({ board, articleId }: { board: string; articleId: string }) =>
      makeDetail(board, articleId, {
        media: [
          {
            id: 'img',
            url: `https://i.imgur.com/${articleId}.jpg`,
            originalUrl: `https://i.imgur.com/${articleId}.jpg`,
            source: 'body',
          },
        ],
      }),
    );

    const batches: Array<Record<string, string>> = [];
    hydrateHotThumbnails({
      articles,
      over18: true,
      concurrency: 3,
      batchDelayMs: 500,
      onBatch: (updates) => batches.push(updates),
    });

    await vi.waitFor(() => {
      expect(batches.length).toBeGreaterThan(0);
    });

    // Deleted article skipped; all 3 live articles delivered in a single flush on worker completion
    expect(mockFetchPreview).toHaveBeenCalledTimes(3);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toEqual({
      'stock:M.1.A.1': 'https://i.imgur.com/M.1.A.1.jpg',
      'stock:M.2.A.1': 'https://i.imgur.com/M.2.A.1.jpg',
      'stock:M.3.A.1': 'https://i.imgur.com/M.3.A.1.jpg',
    });

    // Subsequent call serves cached entries immediately without any network calls
    mockFetchPreview.mockClear();
    const cachedBatch = vi.fn();
    hydrateHotThumbnails({
      articles,
      over18: true,
      onBatch: cachedBatch,
    });
    expect(mockFetchPreview).not.toHaveBeenCalled();
    expect(cachedBatch).toHaveBeenCalledTimes(1);
    expect(cachedBatch).toHaveBeenCalledWith(batches[0]);
  });

  it('does not cache requiresOver18 responses and respects cancellation before flush', async () => {
    const d1 = createDeferred<ArticleDetail>();
    mockFetchPreview.mockReturnValueOnce(d1.promise);

    const art = makeSummary('Gossiping', 'M.99.A.1');
    const onThumb = vi.fn();

    hydrateHotThumbnails({
      articles: [art],
      over18: false,
      onThumbnail: onThumb,
    });

    d1.resolve(makeDetail('Gossiping', 'M.99.A.1', { requiresOver18: true }));
    await Promise.resolve();
    await Promise.resolve();

    expect(getCachedThumbnail('Gossiping', 'M.99.A.1')).toBeUndefined();
    expect(onThumb).not.toHaveBeenCalled();

    // Now test cancelling while a fetch is still pending
    const d2 = createDeferred<ArticleDetail>();
    mockFetchPreview.mockReturnValueOnce(d2.promise);
    const onAfterCancel = vi.fn();

    const cancel = hydrateHotThumbnails({
      articles: [art],
      over18: true,
      onThumbnail: onAfterCancel,
      onBatch: onAfterCancel,
    });
    cancel();

    d2.resolve(
      makeDetail('Gossiping', 'M.99.A.1', {
        media: [
          { id: 'i1', url: 'https://i.imgur.com/after.jpg', originalUrl: 'https://i.imgur.com/after.jpg', source: 'body' },
        ],
      }),
    );
    await new Promise((r) => setTimeout(r, 80));
    expect(onAfterCancel).not.toHaveBeenCalled();
  });

  it('isolates cached thumbnails between over18=true and over18=false', async () => {
    mockFetchPreview.mockResolvedValueOnce(
      makeDetail('Gossiping', 'M.77.A.1', {
        media: [
          {
            id: 'i1',
            url: 'https://i.imgur.com/adult.jpg',
            originalUrl: 'https://i.imgur.com/adult.jpg',
            source: 'body',
          },
        ],
      }),
    );

    const onBatch = vi.fn();
    hydrateHotThumbnails({
      articles: [makeSummary('Gossiping', 'M.77.A.1')],
      over18: true,
      onBatch,
    });

    await vi.waitFor(() => {
      expect(onBatch).toHaveBeenCalledTimes(1);
    });
    expect(getCachedThumbnail('Gossiping', 'M.77.A.1', true)).toBe('https://i.imgur.com/adult.jpg');
    expect(getCachedThumbnail('Gossiping', 'M.77.A.1', false)).toBeUndefined();
  });
});

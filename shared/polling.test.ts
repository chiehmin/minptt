import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ArticleDetail, MediaItem, PushItem } from './types.js';
import { parsePushDelta } from '../server/pttParser.js';
import {
  appendPushesToArticleDetail,
  awaitCoalescedPoll,
  buildLongPollHeaders,
  buildPollingDeltaCandidates,
  buildRefollowPollUrl,
  dedupeNestPushesByFloor,
  extractArticlePollingMeta,
  formatUtc8ArticleDate,
  formatUtc8PushTime,
  isArticleLikelyStale,
  shouldReloadArticleOnPollDelta,
  slicePolledDeltaFromDetail,
  splicePollingContentHtml,
  type CoalescedPollEntry,
} from './polling.js';

function makeDetail(overrides: Partial<ArticleDetail> = {}): ArticleDetail {
  return {
    id: 'M.1798303652.A.D8E',
    board: 'Test',
    aid: '#1hB--asE',
    author: 'OpAuthor (Author)',
    authorId: 'OpAuthor',
    title: '[測試] Polling Unit Test',
    category: '測試',
    cleanTitle: 'Polling Unit Test',
    date: 'Sun Dec 27 00:47:30 2026',
    url: 'https://www.ptt.cc/bbs/Test/M.1798303652.A.D8E.html',
    lines: [],
    pushes: [],
    media: [],
    stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
    ...overrides,
  };
}

function makePush(overrides: Partial<PushItem> = {}): PushItem {
  return {
    floor: 1,
    tag: '推',
    userId: 'alice',
    content: 'hello',
    segments: [{ type: 'text', text: 'hello' }],
    ipDatetime: '12/27 12:00',
    isOp: false,
    media: [],
    ...overrides,
  };
}

describe('extractArticlePollingMeta', () => {
  it('extracts unescaped pollUrl, longPollUrl, offset, and tagStart', () => {
    const html = `
      <div id="main-content">body</div>
      <div id="article-polling" data-pollurl="/poll/Test/M.1.A.1.html?cacheKey=1-2&amp;offset=320&amp;offset-sig=abc" data-longpollurl="/v1/longpoll?id=xyz&amp;ch=1" data-offset="320"></div>
    `;
    const meta = extractArticlePollingMeta(html);
    expect(meta).not.toBeNull();
    expect(meta!.pollUrl).toBe('/poll/Test/M.1.A.1.html?cacheKey=1-2&offset=320&offset-sig=abc');
    expect(meta!.longPollUrl).toBe('/v1/longpoll?id=xyz&ch=1');
    expect(meta!.offset).toBe(320);
    expect(html.slice(meta!.tagStart)).toMatch(/^<div id="article-polling"/);
  });

  it('rejects missing attributes, protocol-relative URLs, and external URLs', () => {
    expect(extractArticlePollingMeta('<div>no polling tag</div>')).toBeNull();
    expect(
      extractArticlePollingMeta(
        '<div id="article-polling" data-pollurl="//evil.test/p" data-longpollurl="/v1/longpoll" data-offset="10"></div>',
      ),
    ).toBeNull();
    expect(
      extractArticlePollingMeta(
        '<div id="article-polling" data-pollurl="/poll/Test/M.1.A.1.html" data-longpollurl="https://evil.test/lp" data-offset="10"></div>',
      ),
    ).toBeNull();
    expect(
      extractArticlePollingMeta(
        '<div id="article-polling" data-pollurl="/poll/Test/M.1.A.1.html" data-longpollurl="/v1/longpoll" data-offset="NaN"></div>',
      ),
    ).toBeNull();
  });
});

describe('splicePollingContentHtml', () => {
  it('splices delta HTML immediately before #main-content closing tag across deeply nested <div>s', () => {
    const html = [
      '<div id="main-content" class="bbs-screen">',
      '  <div class="article-metaline"><div class="nested"><span>meta</span></div></div>',
      '  <div class="push"><div class="inner">1F</div></div>',
      '</div>',
      '<div class="footer-banner"><div>footer</div></div>',
      '<div id="article-polling" data-pollurl="/poll/Test/M.1.A.1.html" data-longpollurl="/v1/longpoll" data-offset="100"></div>',
    ].join('');

    const meta = extractArticlePollingMeta(html)!;
    const delta = '<div class="push">2F</div>';
    const spliced = splicePollingContentHtml(html, meta.tagStart, delta);

    expect(spliced).toBe(
      [
        '<div id="main-content" class="bbs-screen">',
        '  <div class="article-metaline"><div class="nested"><span>meta</span></div></div>',
        '  <div class="push"><div class="inner">1F</div></div>',
        '<div class="push">2F</div>',
        '</div>',
        '<div class="footer-banner"><div>footer</div></div>',
        '<div id="article-polling" data-pollurl="/poll/Test/M.1.A.1.html" data-longpollurl="/v1/longpoll" data-offset="100"></div>',
      ].join(''),
    );
  });

  it('splices right before #article-polling when #article-polling is placed inside #main-content', () => {
    const html =
      '<div id="main-content"><div class="push">1F</div><div id="article-polling" data-pollurl="/poll/a" data-longpollurl="/lp" data-offset="10"></div></div>';
    const meta = extractArticlePollingMeta(html)!;
    const spliced = splicePollingContentHtml(html, meta.tagStart, '<div class="push">2F</div>');
    expect(spliced).toBe(
      '<div id="main-content"><div class="push">1F</div><div class="push">2F</div><div id="article-polling" data-pollurl="/poll/a" data-longpollurl="/lp" data-offset="10"></div></div>',
    );
  });

  it('returns original html unchanged when contentHtml is blank', () => {
    const html = '<div id="main-content">body</div><div id="article-polling"></div>';
    expect(splicePollingContentHtml(html, html.indexOf('<div id="article-polling"'), '   \n  ')).toBe(
      html,
    );
  });
});

describe('buildPollingDeltaCandidates, buildRefollowPollUrl, buildLongPollHeaders', () => {
  it('prepends updated cacheKey candidate when live longPollCacheKey differs from pollUrl', () => {
    expect(
      buildPollingDeltaCandidates(
        '/poll/Gossiping/M.1.A.1.html?cacheKey=100-50&offset=10&offset-sig=a',
        25,
        'sig25',
        '100-49',
      ),
    ).toEqual([
      '/poll/Gossiping/M.1.A.1.html?cacheKey=100-49&offset=10&offset-sig=a&size=25&size-sig=sig25',
      '/poll/Gossiping/M.1.A.1.html?cacheKey=100-50&offset=10&offset-sig=a&size=25&size-sig=sig25',
    ]);

    expect(
      buildPollingDeltaCandidates(
        '/poll/Gossiping/M.1.A.1.html?cacheKey=100-50&offset=10&offset-sig=a',
        25,
        'sig25',
        '100-50',
      ),
    ).toEqual([
      '/poll/Gossiping/M.1.A.1.html?cacheKey=100-50&offset=10&offset-sig=a&size=25&size-sig=sig25',
    ]);

    expect(buildPollingDeltaCandidates('/poll/Gossiping/M.1.A.1.html', 25, 'sig25')).toEqual([
      '/poll/Gossiping/M.1.A.1.html?size=25&size-sig=sig25',
    ]);
  });

  it('builds safe refollow poll URLs and rejects unsafe or incomplete inputs', () => {
    expect(
      buildRefollowPollUrl(
        '/poll/Gossiping/M.1.A.1.html?cacheKey=old&offset=10&offset-sig=s1',
        200,
        's2',
        '2119-88',
      ),
    ).toBe('/poll/Gossiping/M.1.A.1.html?cacheKey=2119-88&offset=200&offset-sig=s2');

    expect(buildRefollowPollUrl('//evil.test/poll', 200, 's2', 'k')).toBeNull();
    expect(buildRefollowPollUrl('/poll/a', Number.NaN, 's2', 'k')).toBeNull();
    expect(buildRefollowPollUrl('/poll/a', 200, '', 'k')).toBeNull();
    expect(buildRefollowPollUrl('/poll/a', 200, 's2', '')).toBeNull();
  });

  it('pairs If-Modified-Since with If-None-Match (defaulting to "0") for nchan compatibility', () => {
    expect(buildLongPollHeaders()).toEqual({ Accept: 'application/json, */*' });
    expect(buildLongPollHeaders({ lastModified: '  ', etag: '"5"' })).toEqual({
      Accept: 'application/json, */*',
    });
    expect(
      buildLongPollHeaders({ lastModified: 'Sun, 27 Dec 2026 12:00:00 GMT', etag: null }),
    ).toEqual({
      Accept: 'application/json, */*',
      'If-Modified-Since': 'Sun, 27 Dec 2026 12:00:00 GMT',
      'If-None-Match': '0',
    });
    expect(
      buildLongPollHeaders({ lastModified: 'Sun, 27 Dec 2026 12:00:00 GMT', etag: '"9"' }),
    ).toEqual({
      Accept: 'application/json, */*',
      'If-Modified-Since': 'Sun, 27 Dec 2026 12:00:00 GMT',
      'If-None-Match': '"9"',
    });
  });
});

describe('isArticleLikelyStale & shouldReloadArticleOnPollDelta', () => {
  it('detects stale snapshots for positive and negative board scores', () => {
    const empty = makeDetail();
    expect(isArticleLikelyStale(empty, undefined)).toBe(false);
    expect(isArticleLikelyStale(empty, 0)).toBe(false);
    expect(isArticleLikelyStale(empty, Number.NaN)).toBe(false);
    expect(isArticleLikelyStale(empty, 5)).toBe(true);
    expect(isArticleLikelyStale(empty, -10)).toBe(true);

    const fresh = makeDetail({
      pushes: [makePush({ floor: 1 }), makePush({ floor: 2 })],
      stats: { total: 2, push: 2, boo: 0, arrow: 0, score: 2 },
    });
    expect(isArticleLikelyStale(fresh, 2)).toBe(false);
    expect(isArticleLikelyStale(fresh, 3)).toBe(true);
  });

  it('triggers full reload when payload.success is false or nextSize < previousOffset', () => {
    expect(shouldReloadArticleOnPollDelta({ success: false })).toBe(true);
    expect(shouldReloadArticleOnPollDelta({ success: true }, 500, 480)).toBe(true);
    expect(shouldReloadArticleOnPollDelta(null, 500, 499)).toBe(true);
    expect(shouldReloadArticleOnPollDelta({ success: true }, 500, 500)).toBe(false);
    expect(shouldReloadArticleOnPollDelta({ success: true }, 500, 620)).toBe(false);
  });
});

describe('appendPushesToArticleDetail', () => {
  it('matches isOp case-insensitively, re-numbers floors, deduplicates media, and updates stats/rating', () => {
    const existingMedia: MediaItem = {
      id: 'body-0',
      url: 'https://i.imgur.com/existing.jpg',
      originalUrl: 'https://i.imgur.com/existing.jpg',
      source: 'body',
    };
    const base = makeDetail({
      authorId: 'OpAuthor',
      pushes: [makePush({ floor: 1, tag: '推', userId: 'alice', content: 'first' })],
      media: [existingMedia],
      stats: { total: 1, push: 1, boo: 0, arrow: 0, score: 1 },
      rating: { enabled: true, upvotes: 3, downvotes: 1, score: 2, commentCount: 1 },
    });

    const dupMedia: MediaItem = {
      id: 'tmp-0',
      url: 'https://i.imgur.com/existing.jpg',
      originalUrl: 'https://i.imgur.com/existing.jpg',
      source: 'push',
      floor: 2,
    };
    const newMedia: MediaItem = {
      id: 'tmp-1',
      url: 'https://i.imgur.com/fresh.png',
      originalUrl: 'https://i.imgur.com/fresh.png',
      source: 'push',
      floor: 2,
    };

    const next = appendPushesToArticleDetail(
      base,
      [
        makePush({
          floor: 99,
          tag: '→',
          userId: 'opauthor', // different casing vs 'OpAuthor'
          content: 'op reply',
          media: [dupMedia, newMedia],
        }),
        makePush({
          floor: 100,
          tag: '噓',
          userId: 'OPAUTHOR', // uppercase casing vs 'OpAuthor'
          content: 'op self boo',
          mode: 'nest',
        }),
      ],
      [newMedia],
    );

    // Original remains unmutated
    expect(base.pushes).toHaveLength(1);
    expect(base.media).toHaveLength(1);

    expect(next.pushes).toHaveLength(3);
    expect(next.pushes[1]).toMatchObject({ floor: 2, userId: 'opauthor', isOp: true });
    expect(next.pushes[2]).toMatchObject({ floor: 100, userId: 'OPAUTHOR', isOp: true, mode: 'nest' });
    expect(next.commentMode).toBe('nest');

    // Media deduplicated: existing body image reused, only fresh image added
    expect(next.media.map((m) => m.url)).toEqual([
      'https://i.imgur.com/existing.jpg',
      'https://i.imgur.com/fresh.png',
    ]);
    expect(next.pushes[1].media[0].id).toBe('body-0');
    expect(next.pushes[1].media[1].id).toBe('push-1');

    expect(next.stats).toEqual({ total: 3, push: 1, boo: 1, arrow: 1, score: 0 });
    expect(next.rating?.commentCount).toBe(3);
  });

  it('returns the same reference when deltaPushes is empty', () => {
    const base = makeDetail();
    expect(appendPushesToArticleDetail(base, [])).toBe(base);
  });
});

describe('isArticleLikelyStale on CONFIG_NEST', () => {
  it('compares rating.score instead of stats.score or comment count', () => {
    const nestFresh = makeDetail({
      commentMode: 'nest',
      pushes: [],
      stats: { total: 0, push: 0, boo: 0, arrow: 0, score: 0 },
      rating: { enabled: true, upvotes: 12, downvotes: 2, score: 10, commentCount: 0 },
    });
    expect(isArticleLikelyStale(nestFresh, 10)).toBe(false);
    expect(isArticleLikelyStale(nestFresh, 8)).toBe(false);
    expect(isArticleLikelyStale(nestFresh, 11)).toBe(true);
    expect(isArticleLikelyStale(nestFresh, 0)).toBe(false);

    const nestDownvoted = makeDetail({
      commentMode: 'nest',
      pushes: [makePush({ floor: 1, tag: '→', mode: 'nest' })],
      stats: { total: 1, push: 0, boo: 0, arrow: 1, score: 0 },
      rating: { enabled: true, upvotes: 1, downvotes: 6, score: -5, commentCount: 1 },
    });
    expect(isArticleLikelyStale(nestDownvoted, -5)).toBe(false);
    expect(isArticleLikelyStale(nestDownvoted, -10)).toBe(true);
    expect(isArticleLikelyStale(nestDownvoted, -2)).toBe(false);

    const nestNoRating = makeDetail({ commentMode: 'nest', pushes: [] });
    expect(isArticleLikelyStale(nestNoRating, 3)).toBe(true);
    expect(isArticleLikelyStale(nestNoRating, -3)).toBe(true);
  });
});

describe('formatUtc8PushTime & formatUtc8ArticleDate', () => {
  it('formats timestamps in fixed UTC+8 across midnight and year boundaries', () => {
    expect(formatUtc8PushTime(new Date('2026-04-04T15:59:00.000Z'))).toBe('04/04 23:59');
    expect(formatUtc8ArticleDate(new Date('2026-04-04T15:59:00.000Z'))).toBe('4/04');

    expect(formatUtc8PushTime(new Date('2026-04-04T16:00:00.000Z'))).toBe('04/05 00:00');
    expect(formatUtc8ArticleDate(new Date('2026-04-04T16:00:00.000Z'))).toBe('4/05');

    expect(formatUtc8PushTime(new Date('2026-12-31T16:05:00.000Z'))).toBe('01/01 00:05');
    expect(formatUtc8ArticleDate(new Date('2026-12-31T16:05:00.000Z'))).toBe('1/01');
  });
});

describe('dedupeNestPushesByFloor & slicePolledDeltaFromDetail', () => {
  it('deduplicates Nest pushes strictly by floor while keeping identical same-minute content on distinct floors', () => {
    const dupImg: MediaItem = {
      id: 'm1',
      url: 'https://i.imgur.com/dup.jpg',
      originalUrl: 'https://i.imgur.com/dup.jpg',
      source: 'push',
      floor: 2,
    };
    const freshImg: MediaItem = {
      id: 'm2',
      url: 'https://i.imgur.com/fresh.jpg',
      originalUrl: 'https://i.imgur.com/fresh.jpg',
      source: 'push',
      floor: 3,
    };
    const existing = [
      makePush({ floor: 2, tag: '→', userId: 'alice', content: '+1', mode: 'nest', media: [dupImg] }),
    ];
    const incoming = [
      makePush({ floor: 2, tag: '→', userId: 'alice', content: '+1', mode: 'nest', media: [dupImg] }),
      makePush({ floor: 3, tag: '→', userId: 'alice', content: '+1', mode: 'nest', media: [freshImg] }),
      makePush({ floor: 3, tag: '→', userId: 'alice', content: '+1', mode: 'nest' }),
    ];
    const res = dedupeNestPushesByFloor(existing, incoming, [dupImg, freshImg], true);
    expect(res.pushes.map((p) => p.floor)).toEqual([3]);
    expect(res.media.map((m) => m.url)).toEqual(['https://i.imgur.com/fresh.jpg']);
  });

  it('slices missing trailing pushes and only newly introduced media from hydratedDetail', () => {
    const bodyImg: MediaItem = {
      id: 'body-0',
      url: 'https://i.imgur.com/body.jpg',
      originalUrl: 'https://i.imgur.com/body.jpg',
      source: 'body',
    };
    const img1: MediaItem = {
      id: 'push-1',
      url: 'https://i.imgur.com/p1.jpg',
      originalUrl: 'https://i.imgur.com/p1.jpg',
      source: 'push',
      floor: 1,
    };
    const img2: MediaItem = {
      id: 'push-2',
      url: 'https://i.imgur.com/p2.jpg',
      originalUrl: 'https://i.imgur.com/p2.jpg',
      source: 'push',
      floor: 2,
    };
    const detail = makeDetail({
      media: [bodyImg, img1, img2],
      pushes: [
        makePush({ floor: 1, content: 'p1', media: [img1] }),
        makePush({ floor: 2, content: 'p2', media: [bodyImg, img1, img2] }),
      ],
    });
    expect(slicePolledDeltaFromDetail(detail, 2)).toBeNull();
    expect(slicePolledDeltaFromDetail(detail, 3)).toBeNull();
    expect(slicePolledDeltaFromDetail(detail, -1)).toBeNull();

    const sliced = slicePolledDeltaFromDetail(detail, 1);
    expect(sliced).not.toBeNull();
    expect(sliced!.basePushCount).toBe(1);
    expect(sliced!.totalPushes).toBe(2);
    expect(sliced!.pushes.map((p) => p.content)).toEqual(['p2']);
    expect(sliced!.media.map((m) => m.url)).toEqual(['https://i.imgur.com/p2.jpg']);
  });
});

describe('awaitCoalescedPoll', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps upstream alive when one waiter aborts or hits a shorter timeout, and aborts upstream when last waiter leaves', async () => {
    vi.useFakeTimers();
    let resolveUpstream!: (v: { status: string }) => void;
    const entry: CoalescedPollEntry<object, { status: string }> = {
      session: {},
      controller: new AbortController(),
      timeoutMs: 22_000,
      waiters: 0,
      promise: new Promise((resolve) => {
        resolveUpstream = resolve;
      }),
    };

    const c1 = new AbortController();
    const w1 = awaitCoalescedPoll(entry, 22_000, c1.signal, { status: 'timeout' });
    const w2 = awaitCoalescedPoll(entry, 2_000, undefined, { status: 'timeout' });
    const w3 = awaitCoalescedPoll(entry, 22_000, undefined, { status: 'timeout' });

    c1.abort();
    await expect(w1).rejects.toMatchObject({ name: 'AbortError' });
    expect(entry.controller.signal.aborted).toBe(false);

    vi.advanceTimersByTime(2_000);
    await expect(w2).resolves.toEqual({ status: 'timeout' });
    expect(entry.controller.signal.aborted).toBe(false);

    resolveUpstream({ status: 'updated' });
    await expect(w3).resolves.toEqual({ status: 'updated' });

    // Last waiter aborting aborts upstream
    const soloEntry: CoalescedPollEntry<object, { status: string }> = {
      session: {},
      controller: new AbortController(),
      timeoutMs: 22_000,
      waiters: 0,
      promise: new Promise(() => {}),
    };
    const soloCtrl = new AbortController();
    const soloWait = awaitCoalescedPoll(soloEntry, 22_000, soloCtrl.signal, { status: 'timeout' });
    soloCtrl.abort();
    await expect(soloWait).rejects.toMatchObject({ name: 'AbortError' });
    expect(soloEntry.controller.signal.aborted).toBe(true);
  });
});

describe('Nest deleted-floor gap polling deltas', () => {
  it('assigns maxFloor + 1 (not length + 1) to legacy/unnumbered delta comments after a deleted floor gap', () => {
    const base = makeDetail({
      commentMode: 'nest',
      pushes: [
        { floor: 1, tag: '推', userId: 'a', content: 'f1', segments: [], ipDatetime: '12/31 01:00', isOp: false, media: [], mode: 'nest' },
        { floor: 3, tag: '推', userId: 'c', content: 'f3', segments: [], ipDatetime: '12/31 01:02', isOp: false, media: [], mode: 'nest' },
      ],
      stats: { total: 2, push: 2, boo: 0, arrow: 0, score: 2 },
    });

    // Simulate polling client passing startFloor = maxExistingFloor (3) instead of pushes.length (2)
    const maxExistingFloor = base.pushes.reduce((m, p) => Math.max(m, p.floor), 0);
    const parsed = parsePushDelta(
      '<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">d</span><span class="f3 push-content">: legacy after gap</span><span class="push-ipdatetime"> 12/31 01:05</span></div>',
      base.authorId,
      maxExistingFloor,
    );
    expect(parsed.pushes).toHaveLength(1);
    expect(parsed.pushes[0].floor).toBe(4);

    const deduped = dedupeNestPushesByFloor(base.pushes, parsed.pushes, parsed.media, true);
    expect(deduped.pushes).toHaveLength(1);

    const updated = appendPushesToArticleDetail(base, deduped.pushes, deduped.media);
    expect(updated.pushes.map((p) => p.floor)).toEqual([1, 3, 4]);
    expect(updated.stats.total).toBe(3);

    // parsePushDelta also advances past an explicit floor within the same delta
    const multi = parsePushDelta(
      '<div class="comment" data-comment-floor="7"><span class="comment-userid">e</span><span class="comment-content">seven</span></div>' +
        '<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">f</span><span class="f3 push-content">: eight</span><span class="push-ipdatetime"> 12/31 01:06</span></div>',
      base.authorId,
      4,
    );
    expect(multi.pushes.map((p) => p.floor)).toEqual([7, 8]);

    // Duplicate explicit floors inside the same delta keep their floor for dedup (no phantom floor)
    const dupDelta = parsePushDelta(
      '<div class="comment" data-comment-floor="3"><span class="comment-userid">c</span><span class="comment-content">f3</span></div>' +
        '<div class="comment" data-comment-floor="3"><span class="comment-userid">c</span><span class="comment-content">f3 dup</span></div>',
      base.authorId,
      3,
    );
    expect(dupDelta.pushes.map((p) => p.floor)).toEqual([3, 3]);
    expect(dedupeNestPushesByFloor(base.pushes, dupDelta.pushes, dupDelta.media, true).pushes).toHaveLength(0);

    // First migrated Nest delta on a legacy article preserves monotonic floor order for trailing .push
    const legacyBase = makeDetail({
      commentMode: undefined,
      pushes: [
        { floor: 1, tag: '推', userId: 'a', content: 'f1', segments: [], ipDatetime: '12/31 01:00', isOp: false, media: [] },
        { floor: 2, tag: '推', userId: 'b', content: 'f2', segments: [], ipDatetime: '12/31 01:01', isOp: false, media: [] },
      ],
      stats: { total: 2, push: 2, boo: 0, arrow: 0, score: 2 },
    });
    const migratedDelta = parsePushDelta(
      '<div class="comment" data-comment-floor="5"><span class="comment-userid">e</span><span class="comment-content">f5</span></div>' +
        '<div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">f</span><span class="f3 push-content">: f6</span><span class="push-ipdatetime"> 12/31 01:06</span></div>',
      legacyBase.authorId,
      2,
    );
    const migratedUpdated = appendPushesToArticleDetail(legacyBase, migratedDelta.pushes, migratedDelta.media);
    expect(migratedUpdated.commentMode).toBe('nest');
    expect(migratedUpdated.pushes.map((p) => p.floor)).toEqual([1, 2, 5, 6]);
  });
});
